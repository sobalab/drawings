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
    this.present = false; // the subject is in the frame
    this.coverage = 0; // share of the frame the subject covers
    this.subject = 'person'; // person | cat | dog | pet | anything
    this.subjectLoading = false; // DeepLab (for non-person subjects) is still loading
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
        else if (m.type === 'subject-ready') this.subjectLoading = false;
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
  run(el, srcAspect, p, outW, outH, subject = 'person') {
    if (subject !== this.subject) {
      this.subject = subject;
      this.lastKey = '';
      this.mask?.fill(0);
      this.target = null;
      this.pose = null;
      this.poseTarget = null;
      if (subject !== 'person' && !this.deeplabAsked) { this.deeplabAsked = true; this.subjectLoading = true; }
    }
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
    this.worker.postMessage({ type: 'frame', bitmap, w, h, subject: this.subject }, [bitmap]);
  }

  /**
   * A hard cut (or a seek): the old shot's outline and body points are wrong for the new
   * one, so drop them now and take the next result as is instead of easing into it.
   */
  cut() {
    this.lastKey = '';
    this.stale = this.busy; // a frame from the old shot may still be in the worker
    this.snap = true;
    this.target = null;
    this.poseTarget = null;
    this.pose = null;
    this.present = false;
    this.coverage = 0;
    this.inside = [];
    this.edge = [];
    if (this.mask) {
      this.mask.fill(0);
      this.bytes.fill(0);
      this.texture.needsUpdate = true;
    }
  }

  #takeResult({ w, h, mask, pose, subject }) {
    this.busy = false;
    if (this.stale) { this.stale = false; this.lastKey = ''; return; } // from before the cut
    const now = performance.now();
    const dt = this.lastResult ? Math.min(0.2, (now - this.lastResult) / 1000) : 1 / 30;
    this.lastResult = now;
    this.rate += (1 / dt - this.rate) * 0.1;
    if (w !== this.w || h !== this.h || subject !== this.subject) return; // changed meanwhile
    if (!mask) this.lastKey = ''; // e.g. DeepLab still loading: ask again next frame
    if (mask && mask.length === this.w * this.h) this.target = mask;
    this.poseTarget = pose ? pose.map(([x, y, v]) => [x * this.outW, y * this.outH, v]) : null;
    if (pose) this.poseSeen = now;
  }

  /**
   * Called every drawn frame. Results arrive at ~30 fps (and a frame or two late); easing
   * toward them at the drawing's own rate keeps the mask and body points gliding instead
   * of stepping, and settles the small jitter models have when nothing is moving.
   */
  tick(dt) {
    const snap = this.snap && (this.target || this.poseTarget);
    if (snap) { this.snap = false; dt = 10; } // first result after a cut: no easing
    if (this.target) this.#easeMask(dt);
    if (snap) this.pose = null;
    this.#easePose(dt);
  }

  /** person 0..1 at frame pixel (x, y) */
  maskAt(x, y) {
    if (!this.mask) return 0;
    // bilinear, so anything reading the mask (or its slope) moves smoothly too
    const fx = (x / this.outW) * this.w - 0.5;
    const fy = (y / this.outH) * this.h - 0.5;
    if (fx < -0.5 || fy < -0.5 || fx > this.w - 0.5 || fy > this.h - 0.5) return 0;
    const x0 = Math.max(0, Math.floor(fx));
    const y0 = Math.max(0, Math.floor(fy));
    const x1 = Math.min(this.w - 1, x0 + 1);
    const y1 = Math.min(this.h - 1, y0 + 1);
    const tx = Math.min(1, Math.max(0, fx - x0));
    const ty = Math.min(1, Math.max(0, fy - y0));
    const m = this.mask;
    const a = m[y0 * this.w + x0] + (m[y0 * this.w + x1] - m[y0 * this.w + x0]) * tx;
    const b = m[y1 * this.w + x0] + (m[y1 * this.w + x1] - m[y1 * this.w + x0]) * tx;
    return a + (b - a) * ty;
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
    this.target = null;
    this.bytes = new Uint8Array(w * h * 4);
    this.texture?.dispose();
    this.texture = new THREE.DataTexture(this.bytes, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
  }

  #easeMask(dt) {
    const { w, h, mask, bytes } = this;
    const m = this.target;
    const k = 1 - Math.exp(-dt * 14); // ~70 ms to catch up: smooth, but doesn't trail
    let sum = 0;
    for (let i = 0; i < m.length; i++) {
      mask[i] += (m[i] - mask[i]) * k;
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

  // Speed-aware easing (the idea behind the "one euro" filter): small wobbles are smoothed
  // a lot, real movement is followed quickly, so hands don't lag behind a fast gesture.
  #easePose(dt) {
    const tgt = this.poseTarget;
    if (!tgt) {
      // keep the last pose briefly through a missed detection, then let go
      if (this.pose && performance.now() - (this.poseSeen ?? 0) > 300) this.pose = null;
      return;
    }
    const k = Math.max(dt, 1 / 240);
    if (!this.pose || this.pose.length !== tgt.length) {
      this.pose = tgt.map(([x, y, v]) => ({ x, y, v, vx: 0, vy: 0 }));
      return;
    }
    const s = this.outW / 1080; // speeds in 1080-wide units
    for (let i = 0; i < tgt.length; i++) {
      const o = this.pose[i];
      const [tx, ty, tv] = tgt[i];
      const dist = Math.hypot(tx - o.x, ty - o.y) / s;
      const a = 1 - Math.exp(-dt * (5 + dist * 0.25));
      const nx = o.x + (tx - o.x) * a;
      const ny = o.y + (ty - o.y) * a;
      const b = 1 - Math.exp(-dt * 10);
      o.vx += ((nx - o.x) / k - o.vx) * b;
      o.vy += ((ny - o.y) / k - o.vy) * b;
      o.x = nx;
      o.y = ny;
      o.v += (tv - o.v) * b;
    }
  }
}
