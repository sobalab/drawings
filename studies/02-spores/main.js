import { createStudio } from '../../src/core/studio.js';
import { DEFAULT_LOOK } from '../../src/core/look.js';
import { p5Layer } from '../../src/core/layer-p5.js';

// Study 02: spores. Glowing motes come out of the footage itself: from its light, from
// whatever moves, or both. More movement in the shot releases more of them, and motion
// stirs the ones already floating. With tracking (MediaPipe) they can also come off the
// subject's body or outline (a person, a cat, …) or a person's hands, flow around the body
// and get swept along by moving hands.
// Press or drag to release more; hovering pushes or pulls.
// Drawn in p5. Only the spores get the pixel look; the footage stays as shot.

const SPORES = {
  seed: 7,
  emitFrom: 'both', // light | motion | both | body | outline | hands: where spores are born
  rate: 12, // spores per second, always (kept low: these are accents)
  maxCount: 250, // most spores at once: a hard ceiling, so close-ups never fill the screen
  motionRate: 110, // extra spores per second at full movement in the shot
  emitAbove: 0.55, // light: only footage brighter than this emits
  motionKick: 450, // how hard movement in the footage stirs nearby spores
  ambient: 0.02, // share of spores that appear anywhere, bright or not
  size: 7, // core size in frame px (the grid is ~6 px, so 1–2 cells)
  sizeJitter: 0.6,
  rise: 70, // px / s upward
  drift: 45, // noise-field wander, px / s
  life: 4.5, // seconds
  onCut: 'fade out', // when the video cuts to a new shot: fade out | clear | carry over
  flicker: 0.45,
  halo: 0.25, // soft disc around each core
  sporeColor: '#e9ffd9',
  fromFootage: 0.35, // 0 = sporeColor, 1 = colour of the footage where it was born
  bodyPush: 0, // spores inside a person drift out to their outline (0 = off)
  handSweep: 0, // moving hands sweep nearby spores along (0 = off)
  hover: 'repel', // what the pointer does while hovering: repel | attract | off
  hoverForce: 900,
  hoverRadius: 240,
  burst: 15, // spores per press
  stream: 90, // spores per second while dragging
};

const CUT_FADE = 0.35; // seconds spores take to fade at a cut
const MAX = 2500; // absolute ceiling (maxCount is the one you set)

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

  let face = null; // this frame's face ellipse, when keeping the face clear
  const inFace = (x, y) => face && ((x - face.x) / face.rx) ** 2 + ((y - face.y) / face.ry) ** 2 < 1;

  // Births from the footage stop at the ceiling; presses and drags make room instead.
  function spawn(x, y, forced = false) {
    if (spores.length >= Math.min(MAX, P.maxCount)) {
      if (!forced) return;
      spores.shift();
    }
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
  // "Bright" means brighter than the rest of the shot, so a bright room doesn't light up
  // everywhere: only lamps, windows, highlights stand out.
  function birthScore(x, y) {
    const above = Math.min(0.97, Math.max(P.emitAbove, ctx.meanBrightness + 0.3));
    const light = Math.max(0, (ctx.brightness(x, y) - above) / (1 - above + 1e-3));
    // likewise movement: only what moves more than the shot as a whole (not camera shake)
    const move = Math.max(0, (ctx.motion(x, y) - ctx.motionLevel * 2 - 0.05) / 0.6);
    if (P.emitFrom === 'light') return light;
    if (P.emitFrom === 'motion') return move;
    return Math.max(light, move);
  }

  // A few random tries, kept in proportion to the score: spores come from where the video is.
  function emitFromFootage() {
    if (p.random() < P.ambient) {
      const x = p.random(p.width), y = p.random(p.height);
      return inFace(x, y) || spawn(x, y);
    }
    const s = p.width / 1080;
    if (P.emitFrom === 'body' || P.emitFrom === 'outline') {
      for (let i = 0; i < 4; i++) {
        const at = ctx.person.randomPoint(P.emitFrom === 'outline', () => p.random());
        if (!at) return; // nobody in frame: nothing
        if (!inFace(at.x, at.y)) return spawn(at.x, at.y);
      }
      return;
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
      if (inFace(x, y)) continue;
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

    face = P.faceClear ? ctx.person.face() : null;
    // Close-ups (the subject filling the frame, a face moving near the lens) would otherwise
    // pour out spores from everywhere; ease off as the subject takes over the frame.
    const closeUp = ctx.person.present ? Math.min(1, Math.max(0, (ctx.person.coverage - 0.3) / 0.5)) : 0;
    const calm = 1 - 0.75 * closeUp * closeUp * (3 - 2 * closeUp);
    // extra spores for movement, but not for a shaky camera (where everything moves a little)
    const busy = Math.min(1, Math.max(0, ctx.motionLevel - 0.06) * 5);
    carry += (P.rate + P.motionRate * busy) * calm * dt;
    while (carry >= 1) { emitFromFootage(); carry--; }
    if (pt.pressed) for (let i = 0; i < P.burst; i++) spawn(pt.x + p.random(-30, 30) * s, pt.y + p.random(-30, 30) * s, true);
    if (pt.down) {
      ctx._stream = (ctx._stream ?? 0) + P.stream * dt;
      while (ctx._stream >= 1) { spawn(pt.x + p.random(-12, 12) * s, pt.y + p.random(-12, 12) * s, true); ctx._stream--; }
    }

    // a new shot: the old spores belong to the old picture
    if (ctx.cut && P.onCut === 'clear') spores.length = 0;
    else if (ctx.cut && P.onCut === 'fade out') for (const o of spores) o.out ??= CUT_FADE;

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
      if (o.out !== undefined && (o.out -= dt) <= 0) { spores.splice(i, 1); continue; }

      const a = p.noise(o.x * nz, o.y * nz, t * 0.15) * p.TWO_PI * 2;
      let ax = Math.cos(a) * P.drift * s;
      let ay = Math.sin(a) * P.drift * s - P.rise * s;

      // movement in the footage under a spore stirs it: a lift plus a sideways shove
      const m = Math.max(0, ctx.motion(o.x, o.y) - ctx.motionLevel * 2);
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
      const alpha = 255 * fade * flick * (o.out === undefined ? 1 : o.out / CUT_FADE);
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
  defaults: { ...DEFAULT_LOOK, aspect: 'source', ...SPORES },
  presets: import.meta.glob('/presets/02-spores/*.json', { eager: true }),
  defaultPreset: 'night-spores',
  layer: p5Layer(sketch, { blend: 'add', interactive: true }),
  hints: [['drag', 'release spores'], ['shift-drag', 'pan']],
  wantsTracking: (P) => ['body', 'outline', 'hands'].includes(P.emitFrom) || P.bodyPush > 0 || P.handSweep > 0,
  addControls(gui, params, { section, tip }) {
    const f = section(gui, 'Spores', { tone: 'drawing', open: true,
      desc: 'Glowing specks that come out of your clip. Drag on the canvas to release more.' });
    tip(f.add(params, 'emitFrom', {
      'bright spots + movement': 'both',
      'bright spots': 'light',
      movement: 'motion',
      'subject outline': 'outline',
      'inside the subject': 'body',
      'hands (person)': 'hands',
    }).name('born from').onChange(() => sync()),
    'Where new spores appear. Subject / hands use tracking, which turns on by itself.');
    tip(f.add(params, 'rate', 0, 300, 1).name('how many'), 'Spores per second, all the time.');
    tip(f.add(params, 'maxCount', 10, 1500, 10).name('most at once'), 'A ceiling on how many spores can be on screen. Keeps busy or close-up shots from filling up.');
    const moveCtl = tip(f.add(params, 'motionRate', 0, 1000, 1).name('extra when moving'), 'More spores per second when the clip has lots of movement.');
    tip(f.add(params, 'size', 2, 40, 0.5).name('spore size'), 'Size of each spore.');
    tip(f.add(params, 'life', 0.5, 12, 0.1).name('lifetime (s)'), 'How long each spore lasts before fading.');
    tip(f.add(params, 'onCut', ['fade out', 'clear', 'carry over']).name('at a cut'),
      'When your video cuts to a new shot: fade the old spores out, clear them at once, or let them drift on into the next shot.');
    tip(f.addColor(params, 'sporeColor').name('colour'), 'Spore colour.');
    tip(f.add(params, 'rise', -100, 300, 1).name('rise speed'), 'How fast spores float up. Negative = they fall.');

    const lightCtl = tip(f.add(params, 'emitAbove', 0, 1, 0.01).name('bright spots above'), 'How bright a spot must be to release spores. It also has to be clearly brighter than the shot overall.', { advanced: true });
    tip(f.add(params, 'motionKick', 0, 3000, 10).name('movement stirs them'), 'How hard movement in the clip pushes spores around.', { advanced: true });
    tip(f.add(params, 'ambient', 0, 1, 0.01).name('random ones'), 'Share of spores that appear anywhere, ignoring the clip.', { advanced: true });
    tip(f.add(params, 'sizeJitter', 0, 1, 0.01).name('size variety'), 'Mix of small and large spores.', { advanced: true });
    tip(f.add(params, 'drift', 0, 200, 1).name('wander'), 'How much spores meander side to side.', { advanced: true });
    tip(f.add(params, 'flicker', 0, 1, 0.01).name('twinkle'), 'How much each spore flickers.', { advanced: true });
    tip(f.add(params, 'halo', 0, 1, 0.01).name('soft halo'), 'A faint disc around each spore.', { advanced: true });
    tip(f.add(params, 'fromFootage', 0, 1, 0.01).name('colour from clip'), 'Tint spores with the clip colour where they were born. 0 = always the colour above.', { advanced: true });
    tip(f.add(params, 'seed', 1, 999, 1).name('random seed'), 'A different number gives a different arrangement.', { advanced: true });

    const fT = section(f, 'Around the subject', { tone: 'track',
      desc: 'Needs tracking. Spores flow around the subject and get swept by hands.' });
    tip(fT.add(params, 'bodyPush', 0, 2000, 10).name('flow around body'), 'Spores inside the subject drift out to its edge. 0 = off.');
    tip(fT.add(params, 'handSweep', 0, 5, 0.05).name('hands sweep'), 'Moving hands carry nearby spores along. Person only. 0 = off.');

    const fP = section(f, 'Mouse', { tone: 'drawing', advanced: true });
    tip(fP.add(params, 'hover', { 'push away': 'repel', 'pull in': 'attract', off: 'off' }).name('hovering'), 'What the pointer does to spores when you hover over the canvas.');
    tip(fP.add(params, 'hoverForce', 0, 3000, 10).name('hover strength'), 'How strongly hovering pushes or pulls.');
    tip(fP.add(params, 'hoverRadius', 20, 600, 1).name('hover reach'), 'How far from the pointer it works.');
    tip(fP.add(params, 'burst', 0, 200, 1).name('per click'), 'Spores released by one click.');
    tip(fP.add(params, 'stream', 0, 400, 1).name('per second dragging'), 'Spores released per second while dragging.');

    const sync = () => {
      lightCtl.show(['light', 'both'].includes(params.emitFrom));
      moveCtl.show(['motion', 'both'].includes(params.emitFrom));
    };
    return sync;
  },
});
