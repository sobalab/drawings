// The studio's side of person tracking: loads the MediaPipe tracker the first time it's
// needed (so studies that never use it don't download the models), hands sketches a
// simple `ctx.person`, and draws a debug overlay (mask + skeleton) that is never recorded.

const NAMES = {
  nose: 0, leftEye: 2, rightEye: 5, leftShoulder: 11, rightShoulder: 12, leftElbow: 13,
  rightElbow: 14, leftWrist: 15, rightWrist: 16, leftIndex: 19, rightIndex: 20, leftHip: 23,
  rightHip: 24, leftKnee: 25, rightKnee: 26, leftAnkle: 27, rightAnkle: 28,
};
const HANDS = [15, 16, 19, 20];

export function createPerson(stage) {
  let tracker = null;
  let loading = null;
  let failed = false;
  let mod = null;

  function start() {
    if (loading) return;
    loading = import('./tracker.js').then(async (m) => {
      mod = m;
      const t = new m.Tracker();
      await t.load();
      if (t.ready) tracker = t;
      else failed = true;
    }).catch((e) => {
      failed = true;
      console.error('tracking failed to load', e);
    });
  }

  const api = {
    /** tracking is running */
    get ready() { return !!tracker; },
    /** a person is in the frame */
    get present() { return !!tracker?.present; },
    /** share of the frame the person covers, 0..1 */
    get coverage() { return tracker?.coverage ?? 0; },
    /** person 0..1 at frame pixel (x, y) */
    mask: (x, y) => tracker?.maskAt(x, y) ?? 0,
    /** a random frame point inside the person, or on their outline; null when nobody's there */
    randomPoint: (onEdge = false, rand = Math.random) => tracker?.randomPoint(onEdge, rand) ?? null,
    /** 33 body points [{x, y, v (visibility 0..1), vx, vy (px/s)}], or null */
    get pose() { return tracker?.pose ?? null; },
    /** one body point by name, e.g. 'leftWrist'; null when not seen */
    point(name) {
      const p = tracker?.pose?.[NAMES[name]];
      return p && p.v > 0.4 ? p : null;
    },
    /** wrists and index fingers that are visible */
    hands() {
      const pose = tracker?.pose;
      return pose ? HANDS.map((i) => pose[i]).filter((p) => p.v > 0.4) : [];
    },
  };

  // Overlay: a DOM canvas laid over the stage, so it never ends up in recordings or stills.
  const ov = document.createElement('canvas');
  ov.className = 'track-overlay';
  Object.assign(ov.style, { position: 'fixed', pointerEvents: 'none', zIndex: 5, display: 'none' });
  document.body.append(ov);
  const g = ov.getContext('2d');
  const maskCanvas = document.createElement('canvas');
  const mg = maskCanvas.getContext('2d');

  function overlay(on) {
    ov.style.display = on ? '' : 'none';
    if (!on) return;
    const r = stage.canvas.getBoundingClientRect();
    const dpr = devicePixelRatio || 1;
    const W = Math.round(r.width * dpr);
    const H = Math.round(r.height * dpr);
    if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; }
    Object.assign(ov.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    g.clearRect(0, 0, W, H);
    if (!tracker) return;

    // the mask, tinted cyan
    if (tracker.mask) {
      const { w, h, mask } = tracker;
      if (maskCanvas.width !== w || maskCanvas.height !== h) { maskCanvas.width = w; maskCanvas.height = h; }
      const img = mg.createImageData(w, h);
      for (let i = 0; i < mask.length; i++) {
        img.data[i * 4] = 60;
        img.data[i * 4 + 1] = 220;
        img.data[i * 4 + 2] = 255;
        img.data[i * 4 + 3] = mask[i] * 110;
      }
      mg.putImageData(img, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(maskCanvas, 0, 0, W, H);
    }

    // the skeleton
    const pose = tracker.pose;
    if (pose) {
      const k = W / stage.width;
      g.lineWidth = 2 * dpr;
      g.strokeStyle = 'rgba(182, 242, 154, 0.9)';
      for (const [a, b] of mod.BONES) {
        if (pose[a].v < 0.4 || pose[b].v < 0.4) continue;
        g.beginPath();
        g.moveTo(pose[a].x * k, pose[a].y * k);
        g.lineTo(pose[b].x * k, pose[b].y * k);
        g.stroke();
      }
      for (let i = 0; i < pose.length; i++) {
        const p = pose[i];
        if (p.v < 0.4 || (i > 0 && i < 11 && i !== 2 && i !== 5)) continue;
        g.fillStyle = HANDS.includes(i) ? '#ffd27a' : '#e9ffd9';
        g.beginPath();
        g.arc(p.x * k, p.y * k, (HANDS.includes(i) ? 5 : 3.5) * dpr, 0, Math.PI * 2);
        g.fill();
      }
    }
  }

  return {
    api,
    track(source, params, dt) {
      start();
      if (!tracker) return;
      const el = source.kind === 'image' ? source.texture?.image : source.video;
      if (!el) { tracker.present = false; tracker.pose = null; return; }
      tracker.run(el, source.aspect, params, stage.width, stage.height);
    },
    texture: () => tracker?.texture ?? null,
    overlay,
    status() {
      if (failed) return 'tracking failed (see console)';
      if (!tracker) return 'tracking: loading…';
      if (!tracker.present) return 'no person';
      return `person ${Math.round(tracker.coverage * 100)}%${tracker.pose ? ' · pose' : ''} · ${Math.round(tracker.rate)} fps tracked`;
    },
  };
}
