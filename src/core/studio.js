import GUI from 'lil-gui';
import * as THREE from 'three';
import { ASPECTS, createStage } from './stage.js';
import { Source } from './source.js';
import { DITHER_PATTERNS, Look, MASK_MODES, MAX_PALETTE, PALETTE_MODES, clampPan, frameScale } from './look.js';
import { Presets, downloadBlob } from './presets.js';
import { Recorder, stamp } from './record.js';
import { STUDIES } from './studies.js';
import { forgetClip, loadClip, loadClipTime, saveClip, saveClipTime } from './clipstore.js';
import { createPerson } from './person.js';
import './ui.css';

/**
 * The shared harness every study runs in: stage, source, the look, GUI, presets,
 * recording, A/B compare and keyboard shortcuts.
 *
 * @param {object} cfg
 * @param {string} cfg.id            e.g. '01-look'
 * @param {string} cfg.title
 * @param {object} cfg.defaults      full param set (look params + the study's own)
 * @param {Record<string, any>} cfg.presets   import.meta.glob of this study's preset JSON
 * @param {string} [cfg.defaultPreset]
 * @param {[string, string][]} [cfg.hints]  extra [key, what it does] pairs for the HUD
 * @param {(gui: GUI, params: object) => void} [cfg.addControls]  study-specific knobs
 * @param {object} [cfg.layer]     a drawn layer, e.g. p5Layer(sketch) from layer-p5.js, blended
 *        over the framed footage before the look
 * @param {(params: object) => boolean} [cfg.wantsTracking]  turn person tracking on when this says so
 * @param {(ctx: object) => {texture: any, aspect: number} | void} [cfg.draw]
 *        Lower-level alternative to `layer`: per frame, return the texture to treat.
 */
const FRAMING = ['aspect', 'fit', 'zoom', 'panX', 'panY'];

export function createStudio(cfg) {
  const root = document.body;
  const stage = createStage(root);
  const source = new Source(stage.renderer);
  const look = new Look(stage.renderer);
  const recorder = new Recorder(stage.canvas);
  const presets = new Presets(cfg.id, cfg.presets, cfg.defaults);

  // ---- state -------------------------------------------------------------
  const last = presets.loadLast();
  const startName = last?.presetName ?? cfg.defaultPreset ?? presets.names()[0];
  const params = presets.get(startName) ?? structuredClone(cfg.defaults);
  if (last?.params) Object.assign(params, last.params);
  const ui = {
    preset: startName,
    aspect: params.aspect ?? '9:16',
    raw: false,
    recordSeconds: 6,
    recordFps: 60,
    restartOnRecord: true,
    paintMask: false,
    brush: 140,
    brushMode: 'hide',
    showTracking: false,
  };
  params.aspect = ui.aspect;
  stage.setAspect(ui.aspect, source.aspect);

  // ---- HUD -----------------------------------------------------------------
  const hud = el('div', 'hud');
  const status = el('div', 'hud-status');
  const keys = el('div', 'hud-keys');
  keys.innerHTML = [
    ['space', 'raw / treated'],
    ['P', 'play / pause'],
    ['0', 'restart'],
    ['[ ]', 'pixel size'],
    ['R', 'record'],
    ['S', 'still'],
    ['H', 'hide ui'],
    ...(cfg.layer ? [['M', 'paint mask'], ['T', 'show tracking']] : []),
    ...(cfg.hints ?? []),
  ]
    .map(([k, v]) => `<span><kbd>${k}</kbd> ${v}</span>`)
    .join('');
  const title = el('a', 'hud-title');
  title.href = '../../';
  title.textContent = '← all studies';
  hud.append(title, status, keys);

  // Study tabs: click, or press 1–9. Your clip comes with you.
  const tabs = el('nav', 'tabs');
  STUDIES.forEach((st, i) => {
    const a = el('a', st.id === cfg.id ? 'tab on' : 'tab');
    a.href = `../${st.id}/`;
    a.innerHTML = `<kbd>${i + 1}</kbd> ${st.id.slice(0, 2)} · ${st.name}`;
    tabs.append(a);
  });
  const goToStudy = (n) => {
    const st = STUDIES[n];
    if (st && st.id !== cfg.id) location.href = `../${st.id}/`;
  };
  addEventListener('pagehide', () => {
    if (source.video && source.kind === 'video') saveClipTime(source.label, source.video.currentTime);
  });

  const badge = el('div', 'badge');
  const drop = el('div', 'drop');
  drop.textContent = 'drop a video or image';
  root.append(tabs, hud, badge, drop);

  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = 'video/*,image/*';
  fileInput.hidden = true;
  fileInput.onchange = () => fileInput.files[0] && loadFile(fileInput.files[0]);
  root.append(fileInput);

  // ---- GUI ---------------------------------------------------------------
  const gui = new GUI({ title: cfg.title, width: 280 });
  const persist = () => {
    presets.saveLast(ui.preset, params);
    saveFraming();
  };
  gui.onFinishChange(persist);

  const fPreset = gui.addFolder('Preset');
  let presetCtl;
  const buildPresetCtl = () => {
    presetCtl?.destroy();
    presetCtl = fPreset.add(ui, 'preset', presets.names()).name('load').onChange(applyPreset);
    presetCtl.domElement.parentElement.prepend(presetCtl.domElement); // keep the dropdown on top
  };
  const presetActions = {
    save() {
      const name = prompt('Name this preset', ui.preset.replace(/^★ /, '') + ' 2');
      if (!name) return;
      ui.preset = presets.saveLocal(name.trim(), params);
      buildPresetCtl();
      persist();
    },
    revert() {
      applyPreset(ui.preset);
    },
    exportJson() {
      presets.download(ui.preset, params);
    },
    remove() {
      if (!presets.isLocal(ui.preset)) return alert('Built-in presets live in presets/ — delete the JSON file there.');
      if (!confirm(`Delete ${ui.preset}?`)) return;
      presets.deleteLocal(ui.preset);
      ui.preset = presets.names()[0];
      buildPresetCtl();
      applyPreset(ui.preset);
    },
  };
  fPreset.add(presetActions, 'save').name('save as…');
  fPreset.add(presetActions, 'revert').name('revert to saved');
  fPreset.add(presetActions, 'exportJson').name('export json');
  fPreset.add(presetActions, 'remove').name('delete');
  buildPresetCtl();

  const fSource = gui.addFolder('Source');
  const sourceActions = {
    open: () => fileInput.click(),
    webcam: () => source.useWebcam().then(() => { forgetClip(); restoreFraming(); }, (e) => flash(e.message)),
    demo: () => { source.useDemo(); forgetClip(); restoreFraming(); },
  };
  fSource.add(sourceActions, 'open').name('open file…');
  fSource.add(sourceActions, 'webcam');
  fSource.add(sourceActions, 'demo').name('demo scene');

  // Framing belongs to the clip, not the look: presets leave it alone, and each
  // clip remembers its own. Drag the canvas to pan, scroll to zoom, double-click to reset.
  const fFrame = gui.addFolder('Frame');
  fFrame.add(ui, 'aspect', [...Object.keys(ASPECTS), 'source']).name('aspect').onChange((a) => {
    params.aspect = a;
    stage.setAspect(a, source.aspect);
  });
  fFrame.add(params, 'fit', ['cover', 'contain']);
  fFrame.add(params, 'zoom', 0.25, 4, 0.01);
  fFrame.add(params, 'panX', -1, 1, 0.001).name('pan x');
  fFrame.add(params, 'panY', -1, 1, 0.001).name('pan y');
  fFrame.add({ reset: () => resetFraming() }, 'reset').name('reset framing');
  fFrame.add(params, 'pixel', 1, 24, 1).name('pixel size');
  fFrame.add(params, 'filterFootage').name('filter footage too');

  const fGrade = gui.addFolder('Grade');
  fGrade.add(params, 'exposure', 0, 3, 0.01);
  fGrade.add(params, 'contrast', 0.3, 2.5, 0.01);
  fGrade.add(params, 'saturation', 0, 2, 0.01);
  fGrade.add(params, 'blacks', 0, 0.5, 0.005).name('crush blacks');
  fGrade.add(params, 'gamma', 0.4, 2.5, 0.01);

  const fBloom = gui.addFolder('Bloom');
  fBloom.add(params, 'bloomThreshold', 0, 1.5, 0.01).name('threshold');
  fBloom.add(params, 'bloomKnee', 0, 0.5, 0.01).name('softness');
  fBloom.add(params, 'bloomAdaptive', 0, 1, 0.01).name('adaptive');
  fBloom.add(params, 'bloomStrength', 0, 5, 0.01).name('strength');
  fBloom.add(params, 'bloomRadius', 0, 8, 1).name('radius');
  fBloom.add(params, 'bloomSpread', 0.25, 3, 0.01).name('spread');
  fBloom.addColor(params, 'bloomTint').name('tint');

  const fDither = gui.addFolder('Dither');
  fDither.add(params, 'dither', DITHER_PATTERNS).name('pattern');
  fDither.add(params, 'ditherAmount', 0, 1, 0.01).name('amount');
  fDither.add(params, 'ditherAnimate').name('shimmer');

  const fPalette = gui.addFolder('Palette');
  const swatches = [];
  const syncPalette = () => {
    const usesPal = params.paletteMode === 'ramp' || params.paletteMode === 'nearest';
    countCtl.show(usesPal);
    levelsCtl.show(params.paletteMode === 'levels');
    swatches.forEach((s, i) => s.show(usesPal && i < params.paletteCount));
  };
  fPalette.add(params, 'paletteMode', PALETTE_MODES).name('mode').onChange(syncPalette);
  const levelsCtl = fPalette.add(params, 'levels', 2, 16, 1).name('levels / channel');
  const countCtl = fPalette.add(params, 'paletteCount', 2, MAX_PALETTE, 1).name('colours').onChange(syncPalette);
  for (let i = 0; i < MAX_PALETTE; i++) {
    swatches.push(fPalette.addColor(params.palette, i).name(i === 0 ? 'darkest' : i === MAX_PALETTE - 1 ? 'lightest' : `${i + 1}`));
  }
  fPalette.add({ flip: () => { params.palette.splice(0, params.paletteCount, ...params.palette.slice(0, params.paletteCount).reverse()); refresh(); } }, 'flip').name('reverse order');

  cfg.addControls?.(gui, params);

  if (cfg.layer) {
    // Tone the drawing down, size it, and choose where it may show.
    const fLayer = gui.addFolder('Layer');
    fLayer.add(params, 'layerOpacity', 0, 1, 0.01).name('amount');
    fLayer.add(params, 'layerScale', 0.25, 4, 0.01).name('scale');
    fLayer.add(params, 'maskMode', MASK_MODES).name('mask');
    fLayer.add(params, 'maskThreshold', 0, 1, 0.01).name('mask threshold');
    fLayer.add(params, 'maskSoftness', 0, 1, 0.01).name('mask softness');
    fLayer.add(params, 'maskInvert').name('invert mask');
    fLayer.add(params, 'maskShow').name('show mask (red = hidden)');
    fLayer.add(ui, 'paintMask').name('paint mask  (M)').onChange(setPaint);
    fLayer.add(ui, 'brushMode', ['hide', 'show']).name('brush (alt flips)');
    fLayer.add(ui, 'brush', 10, 600, 1).name('brush size');
    fLayer.add({ show: () => fillPaint('#fff') }, 'show').name('paint: show everywhere');
    fLayer.add({ hide: () => fillPaint('#000') }, 'hide').name('paint: hide everywhere');

    // MediaPipe: where the person is, and their body points. Loads on first use.
    const fTrack = gui.addFolder('Tracking');
    fTrack.add(params, 'trackPerson').name('track person');
    fTrack.add(ui, 'showTracking').name('show tracking  (T)');
  }

  const fRecord = gui.addFolder('Record');
  fRecord.add(ui, 'recordSeconds', 0, 60, 1).name('seconds (0 = until R)');
  fRecord.add(ui, 'recordFps', [24, 30, 60]).name('fps');
  fRecord.add(ui, 'restartOnRecord').name('restart clip first');
  fRecord.add({ rec: () => toggleRecord() }, 'rec').name('● record  (R)');
  fRecord.add({ still: () => (wantStill = true) }, 'still').name('save still  (S)');
  if (!recorder.mime) flash('This browser cannot record the canvas');

  for (const f of [fSource, fGrade, fRecord]) f.close();
  syncPalette();

  // ---- framing -------------------------------------------------------------
  const framingKey = `drawings:${cfg.id}:framing`;
  const framingStore = () => { try { return JSON.parse(localStorage.getItem(framingKey)) ?? {}; } catch { return {}; } };
  function saveFraming() {
    const all = framingStore();
    all[source.label] = Object.fromEntries(['fit', 'zoom', 'panX', 'panY'].map((k) => [k, params[k]]));
    localStorage.setItem(framingKey, JSON.stringify(all));
  }
  function restoreFraming() {
    Object.assign(params, { fit: 'cover', zoom: 1, panX: 0, panY: 0 }, framingStore()[source.label]);
    if (ui.aspect === 'source') stage.setAspect('source', source.aspect);
    refresh();
  }
  function resetFraming() {
    Object.assign(params, { zoom: 1, panX: 0, panY: 0 });
    refresh();
  }
  const redraw = () => gui.controllersRecursive().forEach((c) => c.updateDisplay());

  // Pointer in frame pixels (top-left origin, same as p5). Interactive layers get plain
  // drags; everywhere else a drag pans. Shift-drag always pans.
  const pointer = { x: 0, y: 0, inside: false, down: false, pressed: false, released: false };
  const toFrame = (e) => {
    const r = stage.canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * stage.width;
    pointer.y = ((e.clientY - r.top) / r.height) * stage.height;
  };
  stage.canvas.addEventListener('pointerenter', () => (pointer.inside = true));
  stage.canvas.addEventListener('pointerleave', () => (pointer.inside = false));
  stage.canvas.addEventListener('pointermove', toFrame);

  // Paint mask: a quarter-resolution canvas, white = drawing shows, black = hidden.
  // In paint mode a drag hides, alt-drag brings it back, shift-drag still pans.
  let paint = null;
  let paintTex = null;
  let stroke = null;
  function ensurePaint() {
    const w = Math.round(stage.width / 4);
    const h = Math.round(stage.height / 4);
    if (paint && paint.width === w && paint.height === h) return;
    const next = document.createElement('canvas');
    next.width = w;
    next.height = h;
    const g = next.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    if (paint) g.drawImage(paint, 0, 0, w, h); // keep what you painted across aspect changes
    paint = next;
    paintTex?.dispose();
    paintTex = new THREE.CanvasTexture(paint);
    paintTex.minFilter = paintTex.magFilter = THREE.LinearFilter;
    paintTex.generateMipmaps = false;
  }
  function fillPaint(color) {
    ensurePaint();
    const g = paint.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, paint.width, paint.height);
    paintTex.needsUpdate = true;
    params.maskMode = 'paint';
    refresh();
  }
  function paintTo(x, y, reveal) {
    ensurePaint();
    const k = paint.width / stage.width;
    const g = paint.getContext('2d');
    g.strokeStyle = reveal ? '#fff' : '#000';
    g.lineCap = 'round';
    g.lineWidth = ui.brush * k;
    g.beginPath();
    g.moveTo((stroke?.x ?? x) * k, (stroke?.y ?? y) * k);
    g.lineTo(x * k + 0.01, y * k);
    g.stroke();
    stroke = { x, y };
    paintTex.needsUpdate = true;
  }
  const reveals = (e) => (ui.brushMode === 'show') !== e.altKey;
  function setPaint(on) {
    ui.paintMask = on;
    if (on) {
      ensurePaint();
      params.maskMode = 'paint';
      params.maskShow = true;
    } else {
      params.maskShow = false;
    }
    stage.canvas.style.cursor = on ? 'crosshair' : '';
    refresh();
  }

  let drag = null;
  stage.canvas.addEventListener('pointerdown', (e) => {
    stage.canvas.setPointerCapture(e.pointerId);
    toFrame(e);
    if (ui.paintMask && !e.shiftKey) {
      stroke = null;
      paintTo(pointer.x, pointer.y, reveals(e));
      stroke = { x: pointer.x, y: pointer.y };
      return;
    }
    if (cfg.layer?.interactive && !e.shiftKey) {
      pointer.down = pointer.pressed = true;
      return;
    }
    drag = { x: e.clientX, y: e.clientY };
  });
  const endPointer = () => {
    stroke = null;
    if (pointer.down) { pointer.down = false; pointer.released = true; }
  };
  stage.canvas.addEventListener('pointermove', (e) => {
    if (stroke) paintTo(pointer.x, pointer.y, reveals(e));
  });
  stage.canvas.addEventListener('pointerup', endPointer);
  stage.canvas.addEventListener('pointercancel', endPointer);
  stage.canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = stage.canvas.getBoundingClientRect();
    const [fx, fy] = frameScale(source.aspect, stage.width / stage.height, params.fit);
    params.panX -= ((e.clientX - drag.x) / r.width) * fx / params.zoom;
    params.panY += ((e.clientY - drag.y) / r.height) * fy / params.zoom;
    [params.panX, params.panY] = clampPan(params, [fx, fy]); // no sticky over-drag past the edge
    drag = { x: e.clientX, y: e.clientY };
    redraw();
  });
  const endDrag = () => { if (drag) { drag = null; persist(); } };
  stage.canvas.addEventListener('pointerup', endDrag);
  stage.canvas.addEventListener('pointercancel', endDrag);
  let wheelTimer;
  stage.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    params.zoom = Math.min(4, Math.max(0.25, params.zoom * Math.exp(-e.deltaY * 0.0015)));
    redraw();
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(persist, 300);
  }, { passive: false });
  stage.canvas.addEventListener('dblclick', (e) => {
    if (!cfg.layer?.interactive || e.shiftKey) resetFraming();
  });

  function refresh() {
    gui.controllersRecursive().forEach((c) => c.updateDisplay());
    syncPalette();
    persist();
  }

  function applyPreset(name) {
    const p = presets.get(name);
    if (!p) return;
    ui.preset = name;
    const palette = params.palette;
    for (const k of FRAMING) delete p[k];
    Object.assign(params, p);
    palette.splice(0, palette.length, ...p.palette); // keep the array the swatches point at
    params.palette = palette;
    refresh();
  }

  // ---- input -------------------------------------------------------------
  async function loadFile(file, { remember = true, at = 0 } = {}) {
    try {
      await source.useFile(file);
      if (at && source.video) source.video.currentTime = at;
      restoreFraming();
      flash(file.name);
      if (remember) saveClip(file);
    } catch (e) {
      flash(e.message);
    }
  }

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; drop.classList.add('on'); });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; drop.classList.remove('on'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    drop.classList.remove('on');
    const file = e.dataTransfer.files[0];
    if (file) loadFile(file);
  });

  function toggleRecord() {
    if (recorder.recording) return recorder.stop();
    if (ui.restartOnRecord) source.restart();
    const name = `${cfg.id}_${ui.preset.replace(/^★ /, '').replace(/[^\w-]+/g, '-')}_${stamp()}`;
    recorder.start({ fps: Number(ui.recordFps), seconds: ui.recordSeconds, filename: name });
  }
  recorder.onchange = (on) => document.body.classList.toggle('recording', on);

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); ui.raw = !ui.raw; }
    else if (k === 'p') source.togglePlay();
    else if (k === '0') source.restart();
    else if (k === '[') { params.pixel = Math.max(1, params.pixel - 1); refresh(); }
    else if (k === ']') { params.pixel = Math.min(24, params.pixel + 1); refresh(); }
    else if (k === 'r') toggleRecord();
    else if (k === 's') wantStill = true;
    else if (k === 'h') { document.body.classList.toggle('clean'); stage.fit(); }
    else if (k === 'm' && cfg.layer) setPaint(!ui.paintMask);
    else if (k === 't' && cfg.layer) { ui.showTracking = !ui.showTracking; refresh(); }
    else if (/^[1-9]$/.test(k)) goToStudy(Number(k) - 1);
  });

  // Pick up the clip from the last study (or the last visit), where you left it.
  loadClip().then((file) => file && loadFile(file, { remember: false, at: loadClipTime(file.name) }));

  // ---- loop --------------------------------------------------------------
  let wantStill = false;
  let lastT = performance.now() / 1000;
  let fps = 60;
  const layer = cfg.layer ?? null;
  const person = createPerson(stage);
  const wantsTracking = () => params.trackPerson || ui.showTracking
    || String(params.maskMode).includes('person') || !!cfg.wantsTracking?.(params);
  const ctx = {
    stage, source, look, params, pointer, time: 0, dt: 0,
    person: person.api,
    probe: null,
    /** footage brightness 0..1 at frame pixel (x, y) */
    brightness(x, y) {
      const i = probeIndex(x, y);
      if (i < 0) return 0;
      const d = ctx.probe.data;
      return Math.max(d[i], d[i + 1], d[i + 2]) / 255;
    },
    /** footage colour [r, g, b] 0..255 at frame pixel (x, y) */
    colorAt(x, y) {
      const i = probeIndex(x, y);
      if (i < 0) return [0, 0, 0];
      const d = ctx.probe.data;
      return [d[i], d[i + 1], d[i + 2]];
    },
  };
  // Motion: how much each probe cell's brightness changed, held briefly so it reads as a
  // trail rather than flicker (video often runs at 30 fps under a 60 fps loop).
  let prevLum = null;
  let motionMap = null;
  let motionBytes = null;
  let motionTex = null;
  ctx.motionLevel = 0;
  /** footage motion 0..1 at frame pixel (x, y) */
  ctx.motion = (x, y) => {
    const i = probeIndex(x, y);
    return i < 0 || !motionMap ? 0 : motionMap[i >> 2];
  };
  function readMotion(dt) {
    const pr = ctx.probe;
    const n = pr.w * pr.h;
    if (!motionMap || motionMap.length !== n) {
      motionMap = new Float32Array(n);
      prevLum = null;
      motionBytes = new Uint8Array(n * 4);
      motionTex?.dispose();
      motionTex = new THREE.DataTexture(motionBytes, pr.w, pr.h, THREE.RGBAFormat, THREE.UnsignedByteType);
      motionTex.minFilter = motionTex.magFilter = THREE.LinearFilter;
    }
    const hold = Math.exp(-dt * 5);
    const d = pr.data;
    const lum = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      lum[i] = (d[j] * 0.3 + d[j + 1] * 0.59 + d[j + 2] * 0.11) / 255;
      const change = prevLum ? Math.min(1, Math.max(0, (Math.abs(lum[i] - prevLum[i]) - 0.02) * 8)) : 0;
      motionMap[i] = Math.max(change, motionMap[i] * hold);
      motionBytes[i * 4] = motionMap[i] * 255;
      sum += motionMap[i];
    }
    motionTex.needsUpdate = true;
    prevLum = lum;
    ctx.motionLevel = sum / n;
  }

  function probeIndex(x, y) {
    const pr = ctx.probe;
    if (!pr) return -1;
    const px = Math.floor((x / stage.width) * pr.w);
    const py = pr.h - 1 - Math.floor((y / stage.height) * pr.h); // GL rows are bottom-up
    if (px < 0 || py < 0 || px >= pr.w || py >= pr.h) return -1;
    return (py * pr.w + px) * 4;
  }

  let busy = false;
  async function frame() {
    requestAnimationFrame(frame);
    if (busy) return; // a slow p5 frame never stacks up
    busy = true;
    try {
      await step();
    } finally {
      busy = false;
    }
  }

  async function step() {
    const t = performance.now() / 1000;
    const dt = Math.min(0.1, t - lastT);
    lastT = t;
    fps += (1 / Math.max(dt, 1e-3) - fps) * 0.05;

    source.update(t);
    if (ui.aspect === 'source' && stage.sourceAspect !== source.aspect) stage.setAspect('source', source.aspect);
    ctx.time = t;
    ctx.dt = dt;
    if (layer) {
      if (!layer.instance) layer.init(ctx, stage.width, stage.height);
      layer.resize(stage.width, stage.height);
      ctx.probe = look.probe(source.texture, source.aspect, params, stage);
      readMotion(dt);
      if (wantsTracking()) person.track(source, params, dt);
      person.overlay(ui.showTracking && !document.body.classList.contains('clean'));
      await layer.update();
      pointer.pressed = pointer.released = false;
      if (params.filterFootage) {
        // opt-in: treat footage and layer together
        const framed = look.frame(source.texture, source.aspect, params, stage, layer);
        look.render(framed, stage.width / stage.height, { ...params, fit: 'cover', zoom: 1, panX: 0, panY: 0 }, stage, ui.raw);
      } else {
        // default: footage as shot, only the drawing gets the look
        if (params.maskMode === 'paint') ensurePaint();
        look.renderOver(source.texture, source.aspect, layer.texture, params, stage, layer.blend, ui.raw, {
          motion: motionTex,
          paint: paintTex,
          person: person.texture(),
        });
      }
    } else if (cfg.draw) {
      const input = cfg.draw(ctx);
      look.render(input.texture, input.aspect, params, stage, ui.raw);
    } else if (params.filterFootage) {
      look.render(source.texture, source.aspect, params, stage, ui.raw);
    } else {
      look.renderOver(source.texture, source.aspect, null, params, stage);
    }

    if (wantStill) {
      wantStill = false;
      stage.canvas.toBlob((b) => downloadBlob(b, `${cfg.id}_${stamp()}.png`), 'image/png');
    }

    const s = look.size;
    status.textContent = `${source.label} · grid ${s.lowW}×${s.lowH} · ${stage.width}×${stage.height} · ${Math.round(fps)} fps`
      + (layer ? ` · motion ${ctx.motionLevel.toFixed(2)}` : '')
      + (wantsTracking() ? ` · ${person.status()}` : '');
    badge.textContent = recorder.recording
      ? `● REC ${recorder.elapsed.toFixed(1)}s`
      : ui.raw ? 'RAW' : '';
    badge.className = `badge ${recorder.recording ? 'rec' : ui.raw ? 'raw' : ''}`;
  }
  requestAnimationFrame(frame);

  let flashTimer;
  function flash(msg) {
    hud.dataset.flash = msg;
    hud.classList.add('flashing');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => hud.classList.remove('flashing'), 2500);
  }

  const api = { stage, source, look, gui, params, ui, applyPreset, refresh, loadFile };
  if (import.meta.env.DEV) window.studio = api; // poke at it from the console while iterating
  return api;
}

function el(tag, cls) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}
