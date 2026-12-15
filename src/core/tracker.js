import * as THREE from 'three';
import { clampPan, frameScale } from './look.js';

// Person tracking with MediaPipe: a "where is the person" mask and 33 body points.
// Everything runs locally: the wasm runtime comes from node_modules and the models
// from src/models, so nothing is fetched from the internet. MediaPipe itself runs in
// track-worker.js, off the main thread; results arrive a frame or two later.
//
// The tracker looks at exactly what's in the frame (after aspect, zoom and pan), shrunk
// to a small copy, so its results line up with frame pixels without any conversion.

const LONG_SIDE = 256; // both models work at about this size internally

/** Pose point indices by name (the person's own left/right). */
export const POSE = {
  nose: 0,
  leftEye: 2, rightEye: 5,
  leftShoulder: 11, rightShoulder: 12,
  leftElbow: 13, rightElbow: 14,
  leftWrist: 15, rightWrist: 16,
  leftIndex: 19, rightIndex: 20,
  leftHip: 23, rightHip: 24,
  leftKnee: 25, rightKnee: 26,
  leftAnkle: 27, rightAnkle: 28,
};
export const HANDS = [POSE.leftWrist, POSE.rightWrist, POSE.leftIndex, POSE.rightIndex];
export const BONES = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [15, 19], [16, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [0, 2], [0, 5],
];

export class Tracker {
  constructor() {
    this.ready = false;
    this.error = null;
    this.canvas = new OffscreenCanvas(1, 1);
    this.g = this.canvas.getContext('2d');
    this.busy = false; // a frame is with the worker
    this.delegate = '';
    this.rate = 0; // tracked frames per second
    this.lastResult = 0;
    this.w = 0;
    this.h = 0;
    this.mask = null; // Float32Array w*h, rows top-down, 0..1 person
    this.bytes = null;
    this.texture = null; // DataTexture of the mask, rows bottom-up (GL)
    this.pose = null; // [{x, y, v, vx, vy}] in frame px, or null
    this.present = false; // a person is in the frame
    this.coverage = 0; // share of the frame the person covers
    this.inside = []; // cell indices inside the person, for quick random picks
    this.edge = []; // cell indices on the outline
    this.outW = 1;
    this.outH = 1;
    this.lastKey = '';
  }

  load() {
    this.worker = new Worker(new URL('./track-worker.js', import.meta.url), { type: 'module' });
    return new Promise((resolve) => {
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') { this.ready = true; this.delegate = m.delegate; resolve(); }
        else if (m.type === 'error') { this.error = m.message; console.error('tracking failed to load:', m.message); resolve(); }
        else if (m.type === 'result') this.#takeResult(m);
      };
      this.worker.onerror = (e) => { this.error = e.message; console.error('tracking worker error', e); resolve(); };
      this.worker.postMessage({ type: 'init' });
    });
  }

  /**
   * Track one frame.
   * @param {HTMLVideoElement|HTMLImageElement} el  the footage element
   * @param {number} srcAspect
   * @param {object} p      look params (aspect fit, zoom, pan)
   * @param {number} outW   frame width in px
   * @param {number} outH
   * @param {number} dt
   */
  run(el, srcAspect, p, outW, outH) {
    if (!this.ready || !el || this.busy) return;
    const srcW = el.videoWidth || el.naturalWidth;
    const srcH = el.videoHeight || el.naturalHeight;
    if (!srcW || !srcH) return;

    // only redo the work when the picture changed (paused video costs nothing)
    const key = [el.currentTime ?? 0, srcW, outW, outH, p.fit, p.zoom, p.panX, p.panY].join('|');
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.outW = outW;
    this.outH = outH;

    const outA = outW / outH;
    const w = outA >= 1 ? LONG_SIDE : Math.round(LONG_SIDE * outA);
    const h = outA >= 1 ? Math.round(LONG_SIDE / outA) : LONG_SIDE;
    if (w !== this.w || h !== this.h) this.#resize(w, h);

    // The same crop the renderer shows (see coverUV in look.js), in top-down source coords.
    const s = frameScale(srcAspect, outA, p.fit);
    const [panX, panY] = clampPan(p, s);
    const rw = s[0] / p.zoom;
    const rh = s[1] / p.zoom;
    const rx = 0.5 - rw / 2 + panX;
    const ry = 0.5 - rh / 2 - panY;
    this.g.fillStyle = '#000';
    this.g.fillRect(0, 0, w, h);
    this.g.drawImage(el, rx * srcW, ry * srcH, rw * srcW, rh * srcH, 0, 0, w, h);

    this.busy = true;
    const bitmap = this.canvas.transferToImageBitmap();
    this.worker.postMessage({ type: 'frame', bitmap, w, h }, [bitmap]);
  }

  #takeResult({ w, h, mask, pose }) {
    this.busy = false;
    const now = performance.now();
    const dt = this.lastResult ? Math.min(0.2, (now - this.lastResult) / 1000) : 1 / 30;
    this.lastResult = now;
    this.rate += (1 / dt - this.rate) * 0.1;
    if (w !== this.w || h !== this.h) return; // the frame size changed meanwhile
    if (mask) this.#takeMask(mask);
    this.#takePose(pose, dt);
  }

  /** person 0..1 at frame pixel (x, y) */
  maskAt(x, y) {
    if (!this.mask) return 0;
    const px = Math.floor((x / this.outW) * this.w);
    const py = Math.floor((y / this.outH) * this.h);
    if (px < 0 || py < 0 || px >= this.w || py >= this.h) return 0;
    return this.mask[py * this.w + px];
  }

  /** a random frame point inside the person (or on its outline), or null */
  randomPoint(onEdge = false, rand = Math.random) {
    const list = onEdge ? this.edge : this.inside;
    if (!list.length) return null;
    const i = list[Math.floor(rand() * list.length)];
    const cw = this.outW / this.w;
    const ch = this.outH / this.h;
    return { x: ((i % this.w) + rand()) * cw, y: (Math.floor(i / this.w) + rand()) * ch };
  }

  #resize(w, h) {
    this.canvas.width = w;
    this.canvas.height = h;
    this.w = w;
    this.h = h;
    this.mask = new Float32Array(w * h);
    this.bytes = new Uint8Array(w * h * 4);
    this.texture?.dispose();
    this.texture = new THREE.DataTexture(this.bytes, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
  }

  #takeMask(m) {
    const { w, h, mask, bytes } = this;
    if (m.length !== w * h) return;
    let sum = 0;
    for (let i = 0; i < m.length; i++) {
      mask[i] += (m[i] - mask[i]) * 0.6; // a little smoothing against edge shimmer
      sum += mask[i];
    }
    this.coverage = sum / m.length;
    this.present = this.coverage > 0.01;
    const inside = [];
    const edge = [];
    for (let y = 0; y < h; y++) {
      const row = (h - 1 - y) * w; // GL textures are bottom-up
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const v = mask[i];
        bytes[(row + x) * 4] = v * 255;
        if (v > 0.5) {
          inside.push(i);
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1
            || mask[i - 1] <= 0.5 || mask[i + 1] <= 0.5 || mask[i - w] <= 0.5 || mask[i + w] <= 0.5) edge.push(i);
        }
      }
    }
    this.inside = inside;
    this.edge = edge;
    this.texture.needsUpdate = true;
  }

  #takePose(lm, dt) {
    if (!lm) {
      this.pose = null;
      return;
    }
    const prev = this.pose;
    this.pose = lm.map(([lx, ly, vis], i) => {
      const x = lx * this.outW;
      const y = ly * this.outH;
      const o = prev?.[i];
      const k = Math.max(dt, 1 / 120);
      return {
        x, y,
        v: vis,
        vx: o ? (o.vx + ((x - o.x) / k - o.vx) * 0.5) : 0,
        vy: o ? (o.vy + ((y - o.y) / k - o.vy) * 0.5) : 0,
      };
    });
  }
}
