import { createStudio } from '../../src/core/studio.js';
import { DEFAULT_LOOK } from '../../src/core/look.js';
import { p5Layer } from '../../src/core/layer-p5.js';

// Study 02: spores. Glowing motes rise out of the bright parts of the footage and
// drift on a noise field. Press or drag on the canvas to release more; hovering pushes or
// pulls them. Drawn in p5, then treated by the shared look like everything else.

const SPORES = {
  seed: 7,
  rate: 45, // spores per second emitted from the footage
  emitAbove: 0.55, // only footage brighter than this emits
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

  // Look for a bright spot in the footage: a few random tries, weighted by brightness.
  function emitFromFootage() {
    if (p.random() < P.ambient) return spawn(p.random(p.width), p.random(p.height));
    for (let i = 0; i < 14; i++) {
      const x = p.random(p.width);
      const y = p.random(p.height);
      const b = ctx.brightness(x, y);
      if (b > P.emitAbove && p.random() < (b - P.emitAbove) / (1 - P.emitAbove + 1e-3) + 0.15) return spawn(x, y);
    }
  }

  p.setup = () => reseed();

  p.draw = () => {
    if (seeded !== P.seed) reseed();
    const dt = ctx.dt;
    const t = ctx.time;
    const pt = ctx.pointer;
    const s = p.width / 1080; // keep sizes and speeds in 1080-wide units on any aspect

    carry += P.rate * dt;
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
    for (let i = spores.length - 1; i >= 0; i--) {
      const o = spores[i];
      o.age += dt;
      if (o.age > o.life || o.y < -50) { spores.splice(i, 1); continue; }

      const a = p.noise(o.x * nz, o.y * nz, t * 0.15) * p.TWO_PI * 2;
      let ax = Math.cos(a) * P.drift * s;
      let ay = Math.sin(a) * P.drift * s - P.rise * s;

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
        p.circle(o.x, o.y, o.size * 3.2 * s);
      }
      p.fill(r, g, b, alpha);
      p.circle(o.x, o.y, o.size * s);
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
  addControls(gui, params) {
    for (const f of gui.folders) if (['Grade', 'Dither', 'Palette'].includes(f._title)) f.close();
    const f = gui.addFolder('Spores');
    f.add(params, 'seed', 1, 999, 1);
    f.add(params, 'rate', 0, 300, 1).name('per second');
    f.add(params, 'emitAbove', 0, 1, 0.01).name('emit above');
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
    f.add(params, 'hover', ['repel', 'attract', 'off']);
    f.add(params, 'hoverForce', 0, 3000, 10).name('hover force');
    f.add(params, 'hoverRadius', 20, 600, 1).name('hover radius');
    f.add(params, 'burst', 0, 200, 1).name('per press');
    f.add(params, 'stream', 0, 400, 1).name('per second dragging');
  },
});
