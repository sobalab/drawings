import { createStudio } from '../../src/core/studio.js';
import { DEFAULT_LOOK } from '../../src/core/look.js';
import { p5Layer } from '../../src/core/layer-p5.js';

// Study 02: spores. Glowing motes come out of the footage itself: from its light, from
// whatever moves, or both. More movement in the shot releases more of them, and motion
// stirs the ones already floating. With person tracking (MediaPipe) they can also come off
// a person's body, outline or hands, flow around the body and get swept by moving hands.
// Press or drag to release more; hovering pushes or pulls.
// Drawn in p5. Only the spores get the pixel look; the footage stays as shot.

const SPORES = {
  seed: 7,
  emitFrom: 'both', // light | motion | both | body | outline | hands: where spores are born
  rate: 30, // spores per second, always
  motionRate: 260, // extra spores per second at full movement in the shot
  emitAbove: 0.55, // light: only footage brighter than this emits
  motionKick: 700, // how hard movement in the footage stirs nearby spores
  ambient: 0.1, // share of spores that appear anywhere, bright or not
  size: 9, // core size in frame px (the grid is ~6 px, so 1–2 cells)
  sizeJitter: 0.6,
  rise: 70, // px / s upward
  drift: 45, // noise-field wander, px / s
  life: 4.5, // seconds
  flicker: 0.45,
  halo: 0.35, // soft disc around each core
  sporeColor: '#e9ffd9',
  fromFootage: 0.35, // 0 = sporeColor, 1 = colour of the footage where it was born
  bodyPush: 0, // spores inside a person drift out to their outline (0 = off)
  handSweep: 0, // moving hands sweep nearby spores along (0 = off)
  hover: 'repel', // what the pointer does while hovering: repel | attract | off
  hoverForce: 900,
  hoverRadius: 240,
  burst: 30, // spores per press
  stream: 90, // spores per second while dragging
};

const MAX = 2500;

const sketch = (p, ctx) => {
  const P = ctx.params;
  let spores = [];
  let carry = 0;
  let seeded = null;

  const reseed = () => {
    p.randomSeed(P.seed);
    p.noiseSeed(P.seed);
    spores = [];
    seeded = P.seed;
  };

  function spawn(x, y) {
    if (spores.length >= MAX) spores.shift();
    const base = p.color(P.sporeColor);
    const [r, g, b] = ctx.colorAt(x, y);
    const k = P.fromFootage;
    spores.push({
      x, y,
      vx: p.random(-10, 10),
      vy: p.random(-20, 0),
      age: 0,
      life: P.life * p.random(0.6, 1.3),
      size: P.size * (1 + p.random(-P.sizeJitter, P.sizeJitter) * 0.8),
      phase: p.random(1000),
      col: [
        p.lerp(p.red(base), Math.max(r, 140), k),
        p.lerp(p.green(base), Math.max(g, 140), k),
        p.lerp(p.blue(base), Math.max(b, 140), k),
      ],
    });
  }

  // How much a spot in the footage wants to give birth to a spore (0..1).
  function birthScore(x, y) {
    const light = Math.max(0, (ctx.brightness(x, y) - P.emitAbove) / (1 - P.emitAbove + 1e-3));
    const move = ctx.motion(x, y);
    if (P.emitFrom === 'light') return light;
    if (P.emitFrom === 'motion') return move;
    return Math.max(light, move);
  }

  // A few random tries, kept in proportion to the score: spores come from where the video is.
  function emitFromFootage() {
    if (p.random() < P.ambient) return spawn(p.random(p.width), p.random(p.height));
    const s = p.width / 1080;
    if (P.emitFrom === 'body' || P.emitFrom === 'outline') {
      const at = ctx.person.randomPoint(P.emitFrom === 'outline', () => p.random());
      return at && spawn(at.x, at.y); // nobody in frame: nothing
    }
    if (P.emitFrom === 'hands') {
      const hs = ctx.person.hands();
      if (!hs.length) return;
      const h = hs[Math.floor(p.random(hs.length))];
      return spawn(h.x + p.random(-25, 25) * s, h.y + p.random(-25, 25) * s);
    }
    for (let i = 0; i < 16; i++) {
      const x = p.random(p.width);
      const y = p.random(p.height);
      const k = birthScore(x, y);
      if (k > 0.04 && p.random() < k + 0.15) return spawn(x, y);
    }
  }

  p.setup = () => reseed();

  p.draw = () => {
    if (seeded !== P.seed) reseed();
    const dt = ctx.dt;
    const t = ctx.time;
    const pt = ctx.pointer;
    const s = p.width / 1080; // keep sizes and speeds in 1080-wide units on any aspect

    carry += (P.rate + P.motionRate * Math.min(1, ctx.motionLevel * 4)) * dt;
    while (carry >= 1) { emitFromFootage(); carry--; }
    if (pt.pressed) for (let i = 0; i < P.burst; i++) spawn(pt.x + p.random(-30, 30) * s, pt.y + p.random(-30, 30) * s);
    if (pt.down) {
      ctx._stream = (ctx._stream ?? 0) + P.stream * dt;
      while (ctx._stream >= 1) { spawn(pt.x + p.random(-12, 12) * s, pt.y + p.random(-12, 12) * s); ctx._stream--; }
    }

    p.clear();
    p.noStroke();
    p.blendMode(p.ADD);

    const nz = 0.0028 / s;
    const hands = P.handSweep > 0 ? ctx.person.hands() : [];
    const gr = 20 * s;
    for (let i = spores.length - 1; i >= 0; i--) {
      const o = spores[i];
      o.age += dt;
      if (o.age > o.life || o.y < -50) { spores.splice(i, 1); continue; }

      const a = p.noise(o.x * nz, o.y * nz, t * 0.15) * p.TWO_PI * 2;
      let ax = Math.cos(a) * P.drift * s;
      let ay = Math.sin(a) * P.drift * s - P.rise * s;

      // movement in the footage under a spore stirs it: a lift plus a sideways shove
      const m = ctx.motion(o.x, o.y);
      if (m > 0.05) {
        o.vx += p.random(-1, 1) * P.motionKick * m * s * dt;
        o.vy -= P.motionKick * 0.6 * m * s * dt;
      }

      // inside a person: drift out along the mask's slope, so spores flow around the body
      if (P.bodyPush > 0) {
        const pm = ctx.person.mask(o.x, o.y);
        if (pm > 0.3) {
          const gx = ctx.person.mask(o.x + gr, o.y) - ctx.person.mask(o.x - gr, o.y);
          const gy = ctx.person.mask(o.x, o.y + gr) - ctx.person.mask(o.x, o.y - gr);
          const gl = Math.hypot(gx, gy);
          const f = P.bodyPush * s * pm * dt;
          if (gl > 1e-3) { o.vx -= (gx / gl) * f; o.vy -= (gy / gl) * f; } else o.vy -= f;
        }
      }
      // moving hands sweep nearby spores along with them
      for (const h of hands) {
        const dx = o.x - h.x, dy = o.y - h.y;
        const r = 170 * s;
        const d2 = dx * dx + dy * dy;
        if (d2 < r * r) {
          const k = (1 - Math.sqrt(d2) / r) * P.handSweep * dt * 4;
          o.vx += (h.vx - o.vx) * Math.min(1, k);
          o.vy += (h.vy - o.vy) * Math.min(1, k);
        }
      }

      if (pt.inside && P.hover !== 'off' && !pt.down) {
        const dx = o.x - pt.x, dy = o.y - pt.y;
        const d2 = dx * dx + dy * dy;
        const r = P.hoverRadius * s;
        if (d2 < r * r && d2 > 1) {
          const f = (1 - Math.sqrt(d2) / r) * P.hoverForce * s * (P.hover === 'repel' ? 1 : -1);
          const d = Math.sqrt(d2);
          o.vx += (dx / d) * f * dt;
          o.vy += (dy / d) * f * dt;
        }
      }

      o.vx += (ax - o.vx) * Math.min(1, dt * 1.5);
      o.vy += (ay - o.vy) * Math.min(1, dt * 1.5);
      o.x += o.vx * dt;
      o.y += o.vy * dt;

      const u = o.age / o.life;
      const fade = Math.min(1, u * 5) * Math.min(1, (1 - u) * 3);
      const flick = 1 - P.flicker * (0.5 + 0.5 * Math.sin(t * 9 + o.phase));
      const alpha = 255 * fade * flick;
      const [r, g, b] = o.col;
      if (P.halo > 0) {
        p.fill(r, g, b, alpha * P.halo * 0.35);
        p.circle(o.x, o.y, o.size * 3.2 * s * P.layerScale);
      }
      p.fill(r, g, b, alpha);
      p.circle(o.x, o.y, o.size * s * P.layerScale); // Layer → scale sizes every spore
    }
    p.blendMode(p.BLEND);
  };
};

createStudio({
  id: '02-spores',
  title: '02 · spores',
  defaults: { ...DEFAULT_LOOK, aspect: '9:16', ...SPORES },
  presets: import.meta.glob('/presets/02-spores/*.json', { eager: true }),
  defaultPreset: 'night-spores',
  layer: p5Layer(sketch, { blend: 'add', interactive: true }),
  hints: [['drag', 'release spores'], ['shift-drag', 'pan']],
  wantsTracking: (P) => ['body', 'outline', 'hands'].includes(P.emitFrom) || P.bodyPush > 0 || P.handSweep > 0,
  addControls(gui, params) {
    for (const f of gui.folders) if (['Grade', 'Dither', 'Palette'].includes(f._title)) f.close();
    const f = gui.addFolder('Spores');
    f.add(params, 'seed', 1, 999, 1);
    f.add(params, 'emitFrom', ['light', 'motion', 'both', 'body', 'outline', 'hands']).name('born from');
    f.add(params, 'rate', 0, 300, 1).name('per second');
    f.add(params, 'motionRate', 0, 1000, 1).name('+ per second moving');
    f.add(params, 'emitAbove', 0, 1, 0.01).name('light above');
    f.add(params, 'motionKick', 0, 3000, 10).name('motion stirs');
    f.add(params, 'ambient', 0, 1, 0.01);
    f.add(params, 'size', 2, 40, 0.5);
    f.add(params, 'sizeJitter', 0, 1, 0.01).name('size jitter');
    f.add(params, 'rise', -100, 300, 1);
    f.add(params, 'drift', 0, 200, 1);
    f.add(params, 'life', 0.5, 12, 0.1);
    f.add(params, 'flicker', 0, 1, 0.01);
    f.add(params, 'halo', 0, 1, 0.01);
    f.addColor(params, 'sporeColor').name('colour');
    f.add(params, 'fromFootage', 0, 1, 0.01).name('colour from footage');
    f.add(params, 'bodyPush', 0, 2000, 10).name('flow around body');
    f.add(params, 'handSweep', 0, 5, 0.05).name('hands sweep');
    f.add(params, 'hover', ['repel', 'attract', 'off']);
    f.add(params, 'hoverForce', 0, 3000, 10).name('hover force');
    f.add(params, 'hoverRadius', 20, 600, 1).name('hover radius');
    f.add(params, 'burst', 0, 200, 1).name('per press');
    f.add(params, 'stream', 0, 400, 1).name('per second dragging');
  },
});
