import GUI from 'lil-gui';
import * as THREE from 'three';
import { createStage } from './stage.js';
import { Source } from './source.js';
import { Look, MAX_PALETTE, clampPan, frameScale } from './look.js';
import { Presets, downloadBlob } from './presets.js';
import { Recorder, stamp } from './record.js';
import { STUDIES } from './studies.js';
import { forgetClip, loadClip, loadClipTime, saveClip, saveClipTime } from './clipstore.js';
import { createPerson } from './person.js';
import { createPanel } from './panel.js';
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
 * @param {(gui: GUI, params: object, panel: {section, tip}) => (void | (() => void))} [cfg.addControls]
 *   study-specific knobs; may return a function that shows/hides controls by mode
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
  // Settings saved before the toned-down "accents" presets are dropped once, so old,
  // louder values don't keep overriding the new defaults.
  const SETTINGS_VERSION = `drawings:${cfg.id}:settings-v2`;
  let last = presets.loadLast();
  if (!localStorage.getItem(SETTINGS_VERSION)) {
    last = null;
    localStorage.removeItem(`drawings:${cfg.id}:framing`);
    localStorage.setItem(SETTINGS_VERSION, '1');
  }
  const startName = last?.presetName ?? cfg.defaultPreset ?? presets.names()[0];
  const params = presets.get(startName) ?? structuredClone(cfg.defaults);
  if (last?.params) Object.assign(params, last.params);
  // The frame always starts in the clip's own shape (no crop). Picking 9:16 etc. lasts
  // for the session only; position and zoom are remembered per clip (see framing below).
  Object.assign(params, { aspect: 'source', fit: 'cover', zoom: 1, panX: 0, panY: 0 });
  const ui = {
    preset: startName,
    aspect: params.aspect ?? 'source',
    raw: false,
    recordSeconds: 6,
    recordFps: 60,
    restartOnRecord: true,
    recordWhole: true, // a video: record it once, start to end
    recordSound: true, // with the clip's sound
    loopShot: false,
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
    ['← →', 'prev / next cut'],
    ['L', 'loop this shot'],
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
  // Sections are colour-coded by what they change (see panel.js): footage, drawing,
  // tracking, pixel look, output. "Simple" hides the controls you rarely need.
  const gui = new GUI({ title: cfg.title, width: 320 });
  const persist = () => {
    presets.saveLast(ui.preset, params);
    saveFraming();
  };
  gui.onFinishChange(persist);
  const panel = createPanel(gui, {
    id: cfg.id,
    getDefaults: () => presets.get(ui.preset) ?? cfg.defaults,
    onReset: () => refresh(),
  });
  const { section, tip } = panel;
  const syncs = []; // keep controls that only matter in some modes hidden otherwise

  // Preset
  const fPreset = section(gui, 'Preset', { tone: 'output', open: true, reset: false,
    desc: 'Saved starting points. Change anything below, then save it as your own.' });
  let presetCtl;
  const buildPresetCtl = () => {
    presetCtl?.destroy();
    presetCtl = tip(fPreset.add(ui, 'preset', presets.names()).name('preset').onChange(applyPreset),
      'Pick a starting point. ★ marks presets you saved in this browser.');
    const desc = fPreset.$children.querySelector('.panel-desc');
    desc.after(presetCtl.domElement); // keep the dropdown first, under the description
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
  tip(fPreset.add(presetActions, 'save').name('save as new…'), 'Save everything as a new ★ preset in this browser.');
  tip(fPreset.add(presetActions, 'revert').name('undo my changes'), 'Go back to the preset as it was saved.');
  tip(fPreset.add(presetActions, 'exportJson').name('download as file'),
    'Download this preset as JSON. Drop it in presets/ to make it built in.', { advanced: true });
  tip(fPreset.add(presetActions, 'remove').name('delete preset'), 'Delete a ★ preset you saved.', { advanced: true });
  buildPresetCtl();

  // Clip: what you're drawing over, and how it sits in the frame. Framing belongs to the
  // clip, not the look: presets leave it alone, and each clip remembers its own.
  const fClip = section(gui, 'Clip', { tone: 'footage', reset: false,
    desc: 'Your video, shown as shot (never filtered). Drag to move it, scroll to zoom.' });
  const sourceActions = {
    open: () => fileInput.click(),
    webcam: () => source.useWebcam().then(() => { forgetClip(); restoreFraming(); }, (e) => flash(e.message)),
    demo: () => { source.useDemo(); forgetClip(); restoreFraming(); },
  };
  tip(fClip.add(sourceActions, 'open').name('open a video or image…'), 'Choose a file. You can also drop one anywhere on the page.');
  tip(fClip.add(sourceActions, 'webcam').name('use webcam'), 'Draw over your live camera.', { advanced: true });
  tip(fClip.add(sourceActions, 'demo').name('demo scene'), 'A built-in test scene, for when no clip is loaded.', { advanced: true });
  tip(fClip.add(ui, 'aspect', {
    'clip shape (no crop)': 'source', '9:16 reel': '9:16', '4:5 portrait': '4:5', '1:1 square': '1:1', '16:9 wide': '16:9',
  }).name('frame shape').onChange((a) => {
    params.aspect = a;
    stage.setAspect(a, source.aspect);
  }), 'The shape of the output. "Clip shape" shows the whole video; the others crop it to that shape.');
  tip(fClip.add(params, 'fit', { 'fill the frame': 'cover', 'whole clip (bars)': 'contain' }).name('fit'),
    'Fill: the clip covers the frame (crops if shapes differ). Whole clip: everything visible, with bars.', { advanced: true });
  tip(fClip.add(params, 'zoom', 0.25, 4, 0.01).name('zoom'), 'Zoom into the clip. Scrolling on the canvas does the same.', { advanced: true });
  tip(fClip.add(params, 'panX', -1, 1, 0.001).name('move ← →'), 'Slide the clip sideways. Dragging on the canvas does the same.', { advanced: true });
  tip(fClip.add(params, 'panY', -1, 1, 0.001).name('move ↑ ↓'), 'Slide the clip up or down.', { advanced: true });
  tip(fClip.add({ reset: () => resetFraming() }, 'reset').name('reset position'), 'Back to zoom 1, centred. Double-click the canvas does the same.');

  // The study's own drawing controls (e.g. Spores) come next: what's drawn.
  const studySync = cfg.addControls?.(gui, params, panel);
  if (studySync) syncs.push(studySync);

  if (cfg.layer) {
    // How strong the drawing is, and where it's allowed to show.
    const fLayer = section(gui, 'Strength & where it shows', { tone: 'drawing', open: true,
      desc: 'Keep drawings subtle, and choose which parts of the frame they appear in.' });
    tip(fLayer.add(params, 'layerOpacity', 0, 1, 0.01).name('strength'), 'How visible the drawing is. 0 = gone, 1 = full.');
    tip(fLayer.add(params, 'layerScale', 0.25, 4, 0.01).name('size'), 'Makes everything drawn bigger or smaller.');
    tip(fLayer.add(params, 'faceClear').name('keep face clear'),
      'Drawings fade out over a person\'s face (found by tracking). Works with any "show drawings" choice.');
    const maskCtl = tip(fLayer.add(params, 'maskMode', {
      everywhere: 'none',
      'on the subject': 'subject',
      'around the subject': 'not subject',
      'where it moves': 'motion',
      'on bright areas': 'light',
      'on dark areas': 'dark',
      'where I paint': 'paint',
    }).name('show drawings').onChange(() => syncAll()),
    'Limit where the drawing appears. "Subject" uses tracking (set what to track below).');
    const thrCtl = tip(fLayer.add(params, 'maskThreshold', 0, 1, 0.01).name('cut-off'),
      'Where the limit falls: higher = only the strongest areas (brightest, most movement, most certain subject).');
    const softCtl = tip(fLayer.add(params, 'maskSoftness', 0, 1, 0.01).name('edge softness'), 'How gradually drawings fade out at the edge of the area.');
    const invCtl = tip(fLayer.add(params, 'maskInvert').name('flip the area'), 'Swap shown and hidden areas.', { advanced: true });
    const prevCtl = tip(fLayer.add(params, 'maskShow').name('preview the area'), 'Tints hidden areas red so you can see the limit.');

    const fPaint = section(fLayer, 'Paint the area', { tone: 'drawing', open: true, reset: false,
      desc: 'Press M, then drag on the canvas. Alt-drag does the opposite brush.' });
    tip(fPaint.add(ui, 'paintMask').name('painting on  (M)').onChange(setPaint), 'Turn the brush on. While it is on, dragging paints instead of releasing spores.');
    tip(fPaint.add(ui, 'brushMode', { 'hide drawings': 'hide', 'show drawings': 'show' }).name('brush'), 'What the brush does where you paint.');
    tip(fPaint.add(ui, 'brush', 10, 600, 1).name('brush size'), 'Brush size in frame pixels.');
    tip(fPaint.add({ show: () => fillPaint('#fff') }, 'show').name('show everywhere'), 'Clear the painting: drawings show everywhere.');
    tip(fPaint.add({ hide: () => fillPaint('#000') }, 'hide').name('hide everywhere'), 'Start empty, then paint where drawings should show.');

    syncs.push(() => {
      const m = params.maskMode;
      const graded = ['light', 'dark', 'motion', 'subject', 'not subject', 'person', 'not person'].includes(m);
      thrCtl.show(graded);
      softCtl.show(graded);
      invCtl.show(m !== 'none');
      prevCtl.show(m !== 'none');
      fPaint.show(m === 'paint');
      maskCtl.updateDisplay();
    });

    // MediaPipe: where the subject is, and a person's body points. Loads on first use.
    const fTrack = section(gui, 'Tracking', { tone: 'track',
      desc: 'Finds a person or animal in the clip so drawings can follow it. Turns on by itself when needed.' });
    tip(fTrack.add(params, 'trackSubject', {
      'person (body + hands)': 'person', cat: 'cat', dog: 'dog', 'cat or dog': 'pet', 'anything in front': 'anything',
    }).name('what to track'), 'Person also gives body points (hands, shoulders…). The others give an outline only.');
    tip(fTrack.add(ui, 'showTracking').name('show what it sees  (T)'), 'Draws the tracked outline (cyan) and body points over the canvas. Never recorded.');
    tip(fTrack.add(params, 'trackPerson').name('keep tracking on'),
      'Track even when nothing needs it (for sketches that read ctx.person).', { advanced: true });
  }

  // The pixel treatment applied to drawings (and to the footage only if you ask).
  const fLook = section(gui, 'Pixel look', { tone: 'look',
    desc: 'How drawings are rendered: pixel grid, glow, dither, colours.' });
  tip(fLook.add(params, 'pixel', 1, 24, 1).name('pixel size'), 'Size of each pixel in the grid. Keys [ and ] do the same.');
  tip(fLook.add(params, 'filterFootage').name('also pixelate the clip'), 'Apply the look to your video as well. Off keeps the clip as shot.', { advanced: !!cfg.layer });

  const fBloom = section(fLook, 'Glow', { tone: 'look', open: true });
  tip(fBloom.add(params, 'bloomStrength', 0, 5, 0.01).name('glow strength'), 'How much light spills around bright pixels.');
  tip(fBloom.add(params, 'bloomRadius', 0, 8, 1).name('glow size'), 'How far the glow reaches.');
  tip(fBloom.addColor(params, 'bloomTint').name('glow colour'), 'Tints the glow.');
  tip(fBloom.add(params, 'bloomThreshold', 0, 1.5, 0.01).name('glows above'), 'Only pixels brighter than this glow. Lower = more glow.', { advanced: true });
  tip(fBloom.add(params, 'bloomKnee', 0, 0.5, 0.01).name('glow falloff'), 'Softens the step between glowing and not glowing.', { advanced: true });
  tip(fBloom.add(params, 'bloomAdaptive', 0, 1, 0.01).name('adapt to scene'), 'Glow from what is bright locally, not overall. Helps on bright everyday footage.', { advanced: true });
  tip(fBloom.add(params, 'bloomSpread', 0.25, 3, 0.01).name('glow spread'), 'Stretches the glow without making it stronger.', { advanced: true });

  const fDither = section(fLook, 'Dither', { tone: 'look' });
  tip(fDither.add(params, 'dither', {
    off: 'none', 'checker 2×2': 'bayer2', 'grid 4×4': 'bayer4', 'grid 8×8': 'bayer8', noise: 'noise',
  }).name('pattern'), 'The dot pattern used to fake in-between shades with few colours.');
  tip(fDither.add(params, 'ditherAmount', 0, 1, 0.01).name('dither strength'), 'How visible the pattern is.');
  tip(fDither.add(params, 'ditherAnimate').name('shimmer'), 'Let the pattern crawl over time.', { advanced: true });

  const fPalette = section(fLook, 'Colours', { tone: 'look' });
  const swatches = [];
  const syncPalette = () => {
    const usesPal = params.paletteMode === 'ramp' || params.paletteMode === 'nearest';
    countCtl.show(usesPal);
    levelsCtl.show(params.paletteMode === 'levels');
    swatches.forEach((s, i) => s.show(usesPal && i < params.paletteCount));
    flipCtl.show(usesPal);
  };
  tip(fPalette.add(params, 'paletteMode', {
    'original colours': 'off', 'palette by brightness': 'ramp', 'closest palette colour': 'nearest', 'fewer shades': 'levels',
  }).name('colours').onChange(syncPalette),
  'By brightness: dark→light maps along the palette. Closest: each pixel snaps to the nearest swatch. Fewer shades: posterize.');
  const levelsCtl = tip(fPalette.add(params, 'levels', 2, 16, 1).name('shades per channel'), 'Fewer = flatter, more graphic.');
  const countCtl = tip(fPalette.add(params, 'paletteCount', 2, MAX_PALETTE, 1).name('how many colours').onChange(syncPalette), 'How many swatches below are used.');
  for (let i = 0; i < MAX_PALETTE; i++) {
    swatches.push(tip(fPalette.addColor(params.palette, i).name(i === 0 ? 'darkest' : i === MAX_PALETTE - 1 ? 'lightest' : `colour ${i + 1}`),
      'A palette colour. The list runs from darkest to lightest.'));
  }
  const flipCtl = tip(fPalette.add({ flip: () => { params.palette.splice(0, params.paletteCount, ...params.palette.slice(0, params.paletteCount).reverse()); refresh(); } }, 'flip').name('reverse palette'),
    'Flip the palette, darkest ↔ lightest.');

  const fGrade = section(fLook, 'Tone', { tone: 'look', advanced: true,
    desc: 'Brightness and contrast of the drawing before it is pixelated.' });
  tip(fGrade.add(params, 'exposure', 0, 3, 0.01).name('brightness'), 'Overall brightness.');
  tip(fGrade.add(params, 'contrast', 0.3, 2.5, 0.01).name('contrast'), 'Separation between darks and lights.');
  tip(fGrade.add(params, 'saturation', 0, 2, 0.01).name('saturation'), 'Colour intensity. 0 = grey.');
  tip(fGrade.add(params, 'blacks', 0, 0.5, 0.005).name('deepen blacks'), 'Pushes the darkest values to pure black.');
  tip(fGrade.add(params, 'gamma', 0.4, 2.5, 0.01).name('midtones'), 'Brightens (lower) or darkens (higher) the middle values.');

  // Output
  const fRecord = section(gui, 'Record', { tone: 'output', reset: false,
    desc: 'Saves the canvas at full size, without the panels or tracking overlay.' });
  tip(fRecord.add({ rec: () => toggleRecord() }, 'rec').name('● record  (R)'), 'Start or stop recording a video.');
  tip(fRecord.add(ui, 'recordWhole').name('whole video, start to end').onChange(() => syncRecord()),
    'Rewinds your clip and records it once through, stopping by itself at the end. Off: record a set number of seconds.');
  tip(fRecord.add(ui, 'recordSound').name('with sound'), "Includes the clip's own sound (music) in the recording.");
  tip(fRecord.add({ still: () => (wantStill = true) }, 'still').name('save still  (S)'), 'Save the current frame as a PNG.');
  const lengthCtl = tip(fRecord.add(ui, 'recordSeconds', 0, 60, 1).name('length (s)'), 'Stops by itself after this many seconds. 0 = until you press R again.');
  tip(fRecord.add(ui, 'recordFps', [24, 30, 60]).name('frame rate'), 'Frames per second of the recording.', { advanced: true });
  const restartCtl = tip(fRecord.add(ui, 'restartOnRecord').name('start clip from the top'), 'Rewind the clip when recording starts.', { advanced: true });
  const syncRecord = () => {
    const whole = ui.recordWhole && source.kind === 'video';
    lengthCtl.show(!whole);
    restartCtl.show(!whole);
  };
  syncs.push(syncRecord);
  if (!recorder.mime) flash('This browser cannot record the canvas');

  syncs.push(syncPalette);
  const syncAll = () => syncs.forEach((s) => s());
  syncAll();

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
    syncAll();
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
      if (remember && source.hear) source.hear = true; // you dropped it: keep the sound on
      watchVideo();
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

  // A whole take: rewind, record the clip once through, stop at its end.
  let wholeTake = null;
  async function toggleRecord() {
    if (recorder.recording) return recorder.stop();
    if (wholeTake) return; // still rewinding
    const v = source.kind === 'video' ? source.video : null;
    const audio = v && ui.recordSound ? source.audioTrack() : null;
    const name = `${cfg.id}_${ui.preset.replace(/^★ /, '').replace(/[^\w-]+/g, '-')}_${stamp()}`;
    const opts = { fps: Number(ui.recordFps), seconds: ui.recordSeconds, filename: name, audio };
    if (v && ui.recordWhole) {
      const end = () => recorder.stop();
      wholeTake = { v, end };
      setLoopShot(false);
      v.pause();
      v.loop = false;
      await seekTo(0);
      v.addEventListener('ended', end);
      if (!recorder.start({ ...opts, seconds: 0 })) return finishWholeTake();
      v.play();
      return;
    }
    if (ui.restartOnRecord) source.restart();
    recorder.start(opts);
  }
  function finishWholeTake() {
    if (!wholeTake) return;
    const { v, end } = wholeTake;
    wholeTake = null;
    v.removeEventListener('ended', end);
    v.loop = true;
    if (source.video === v && v.paused) v.play();
  }
  recorder.onchange = (on) => {
    document.body.classList.toggle('recording', on);
    if (!on) finishWholeTake();
  };

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); ui.raw = !ui.raw; }
    else if (k === 'p') source.togglePlay();
    else if (k === '0') source.restart();
    else if (k === 'arrowleft' || k === 'arrowright') {
      e.preventDefault();
      const dir = k === 'arrowleft' ? -1 : 1;
      if (e.shiftKey) stepFrame(dir);
      else jumpCut(dir);
    }
    else if (k === 'l') setLoopShot(!ui.loopShot);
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
    || /subject|person/.test(params.maskMode) || !!cfg.wantsTracking?.(params)
    || (!!layer && params.faceClear && (params.trackSubject ?? 'person') === 'person');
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
  ctx.meanBrightness = 0; // average footage brightness 0..1, for "brighter than the rest" tests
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
    let lumSum = 0;
    let diffSum = 0;
    let changed = 0;
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0; // for how alike the two pictures are
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      lum[i] = (d[j] * 0.3 + d[j + 1] * 0.59 + d[j + 2] * 0.11) / 255;
      const diff = prevLum ? Math.abs(lum[i] - prevLum[i]) : 0;
      diffSum += diff;
      if (diff > 0.1) changed++;
      if (prevLum) {
        const a = lum[i], b = prevLum[i];
        sx += a; sy += b; sxx += a * a; syy += b * b; sxy += a * b;
      }
      const change = Math.min(1, Math.max(0, (diff - 0.02) * 8));
      motionMap[i] = Math.max(change, motionMap[i] * hold);
      motionBytes[i * 4] = motionMap[i] * 255;
      sum += motionMap[i];
      lumSum += lum[i];
    }
    prevLum = lum;
    ctx.motionLevel = sum / n;
    ctx.meanBrightness = lumSum / n;

    // A hard cut: most of the picture changes at once, far more than the usual frame to
    // frame change. Movement there isn't movement, so it must not set the drawings off.
    const meanDiff = diffSum / n;
    // Either most cells change clearly, or part of it changes enormously (a dark corner
    // can stay put across a cut). Both measured against how busy the shot has been.
    const big = (changed / n > CUT.changed && meanDiff > Math.max(CUT.diff, diffAvg * CUT.spike))
      || meanDiff > Math.max(CUT.bigDiff, diffAvg * CUT.bigSpike);
    // ...and the layout of lights and darks no longer lines up. The same shot getting
    // brighter or darker (auto exposure, a flash) changes a lot but still lines up.
    const vx = sxx - (sx * sx) / n, vy = syy - (sy * sy) / n;
    const alike = vx > 1e-6 && vy > 1e-6 ? (sxy - (sx * sy) / n) / Math.sqrt(vx * vy) : 0;
    const isCut = big && alike < CUT.alike;
    if (meanDiff > 0.002) diffAvg += (meanDiff - diffAvg) * 0.15; // frames that changed at all
    cutStats = { meanDiff, changed: changed / n, diffAvg, alike };
    if (isCut) onCut(performance.now() / 1000 < seekGuard ? null : frameTime);
    motionTex.needsUpdate = true;
  }

  // ---- cuts, seeking and the timeline ------------------------------------
  // Tuned on a 59 s, 52-cut edit: every cut found (cuts scored alike ≤ 0.42), none on
  // handheld shake, fast movement or an exposure jump (alike 0.93).
  const CUT = { changed: 0.35, diff: 0.08, spike: 1.8, bigDiff: 0.2, bigSpike: 3.5, alike: 0.6 };
  let diffAvg = 0;
  let cutStats = null;
  let frameTime = 0; // media time of the frame on screen
  let seekGuard = 0; // a seek looks like a cut; don't mark it as one
  let cuts = []; // known cut times in the clip, seconds, sorted
  let loopRange = null;

  /** start over cleanly: no motion trail, no tracking or drawings carried across */
  function onCut(at) {
    motionMap?.fill(0);
    motionBytes?.fill(0);
    ctx.motionLevel = 0;
    ctx.cut = true;
    person.cut();
    if (at == null || at < 0.1 || !source.video) return; // the clip starting over isn't a cut
    if (!cuts.some((c) => Math.abs(c - at) < 0.2)) {
      cuts.push(at);
      cuts.sort((a, b) => a - b);
      saveCuts();
      drawTicks();
    }
    // looping a shot whose end we hadn't seen yet: that's its end
    if (loopRange && at > loopRange[0] + 0.1 && at < loopRange[1]) {
      loopRange[1] = at;
      seekTo(loopRange[0]);
    }
  }

  const cutsKey = () => `drawings:cuts:${source.label}:${source.video?.duration?.toFixed(2)}`;
  function saveCuts() {
    try { localStorage.setItem(cutsKey(), JSON.stringify(cuts.map((c) => +c.toFixed(3)))); } catch { /* full */ }
  }
  function loadCuts() {
    try { cuts = JSON.parse(localStorage.getItem(cutsKey())) ?? []; } catch { cuts = []; }
    drawTicks();
  }

  function shotAt(t) {
    let a = 0;
    let b = source.video?.duration || 0;
    for (const c of cuts) {
      if (c <= t + 0.01) a = c;
      else { b = c; break; }
    }
    return [a, b];
  }

  function seekTo(t) {
    const v = source.video;
    if (!v) return Promise.resolve();
    seekGuard = performance.now() / 1000 + 0.4;
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, 800);
      v.addEventListener('seeked', done, { once: true });
      v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.001));
    });
  }

  function jumpCut(dir) {
    const v = source.video;
    if (!v) return;
    const t = frameTime || v.currentTime;
    const [a] = shotAt(t);
    let to;
    if (dir < 0) to = t - a > 0.4 ? a : shotAt(a - 0.05)[0];
    else to = cuts.find((c) => c > t + 0.05);
    if (to == null) return flash(cuts.length ? 'last shot' : 'no cuts found yet: play it through once');
    if (ui.loopShot) loopRange = shotAt(to);
    seekTo(to);
  }

  function stepFrame(dir) {
    const v = source.video;
    if (!v) return;
    v.pause();
    seekTo(v.currentTime + dir / 30);
  }

  function setLoopShot(on) {
    ui.loopShot = on && !!source.video;
    loopRange = ui.loopShot ? shotAt(frameTime || source.video.currentTime) : null;
    timeline.loop.classList.toggle('on', ui.loopShot);
  }

  // Seeks (scrubbing, the clip looping round) and new clips reset like a cut.
  let watched = null;
  function watchVideo() {
    const v = source.kind === 'video' ? source.video : null;
    if (v === watched) return;
    watched = v;
    timeline.root.hidden = !v;
    stage.reserveBottom = v ? 40 : 0;
    stage.fit();
    syncRecord();
    if (!v) return;
    v.addEventListener('seeked', () => {
      seekGuard = Math.max(seekGuard, performance.now() / 1000 + 0.25);
      prevLum = null;
      onCut(null);
    });
    const onFrame = (now, meta) => {
      if (source.video !== v) return;
      frameTime = meta.mediaTime;
      v.requestVideoFrameCallback(onFrame);
    };
    v.requestVideoFrameCallback?.(onFrame);
    const ready = () => { loadCuts(); setLoopShot(false); };
    if (v.readyState >= 1) ready();
    else v.addEventListener('loadedmetadata', ready, { once: true });
  }

  const timeline = (() => {
    const root = el('div', 'timeline');
    root.hidden = true;
    const play = el('button', 'tl-btn');
    const time = el('span', 'tl-time');
    const track = el('div', 'tl-track');
    const ticks = el('div', 'tl-ticks');
    const range = el('div', 'tl-range');
    const head = el('div', 'tl-head');
    track.append(range, ticks, head);
    const shot = el('span', 'tl-shot');
    const loop = el('button', 'tl-btn');
    loop.textContent = 'loop shot';
    loop.title = 'Loop the shot you are in (L). ← → jump between cuts, shift ← → one frame.';
    const sound = el('button', 'tl-btn');
    root.append(play, time, track, shot, loop, sound);
    document.body.append(root);

    play.onclick = () => source.togglePlay();
    loop.onclick = () => setLoopShot(!ui.loopShot);
    sound.onclick = () => { source.hear = !source.hear; };
    track.title = 'Click or drag to scrub. Ticks are cuts found so far.';
    let scrub = null;
    const scrubTo = (e) => {
      const v = source.video;
      const r = track.getBoundingClientRect();
      const t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (v?.duration || 0);
      if (!v) return;
      if (ui.loopShot) loopRange = shotAt(t);
      seekTo(t);
    };
    track.addEventListener('pointerdown', (e) => {
      if (!source.video) return;
      track.setPointerCapture(e.pointerId);
      scrub = { playing: !source.video.paused };
      source.video.pause();
      scrubTo(e);
    });
    track.addEventListener('pointermove', (e) => scrub && scrubTo(e));
    const end = () => {
      if (!scrub) return;
      if (scrub.playing) source.video?.play();
      scrub = null;
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);

    // sits just under the canvas: as wide as it, but never too cramped to use
    const place = () => {
      const r = stage.canvas.getBoundingClientRect();
      const colL = parseFloat(stage.canvas.style.marginLeft) || 0;
      const colR = innerWidth - (parseFloat(stage.canvas.style.marginRight) || 0);
      const w = Math.min(colR - colL - 24, Math.max(r.width, 560));
      const mid = r.left + r.width / 2;
      root.style.left = `${Math.max(colL + 12, Math.min(mid - w / 2, colR - 12 - w))}px`;
      root.style.width = `${w}px`;
      root.style.top = `${r.bottom + 8}px`;
    };
    new ResizeObserver(place).observe(stage.canvas);
    addEventListener('resize', place);

    const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
    function update() {
      const v = source.video;
      if (!v || root.hidden) return;
      const dur = v.duration || 0;
      const t = v.currentTime;
      play.textContent = v.paused ? '▶' : '❚❚';
      time.textContent = `${fmt(t)} / ${fmt(dur)}`;
      head.style.left = `${dur ? (t / dur) * 100 : 0}%`;
      const i = cuts.filter((c) => c <= t + 0.01).length;
      shot.textContent = cuts.length ? `shot ${i + 1} of ${cuts.length + 1}` : 'no cuts found yet';
      sound.textContent = source.hear ? 'sound on' : 'sound off';
      sound.classList.toggle('on', source.hear);
      range.hidden = !loopRange;
      if (loopRange && dur) {
        range.style.left = `${(loopRange[0] / dur) * 100}%`;
        range.style.width = `${((loopRange[1] - loopRange[0]) / dur) * 100}%`;
      }
    }
    return { root, ticks, loop, update, place };
  })();

  function drawTicks() {
    const dur = source.video?.duration || 0;
    timeline.ticks.innerHTML = dur ? cuts.map((c) => `<i style="left:${(c / dur) * 100}%"></i>`).join('') : '';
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
    ctx.cut = false; // set for one frame when the footage cuts or jumps
    watchVideo();
    const lv = source.video;
    if (loopRange && lv && !lv.paused && !lv.seeking
      && (lv.currentTime >= loopRange[1] - 0.04 || lv.currentTime < loopRange[0] - 0.1)) seekTo(loopRange[0]);
    timeline.update();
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
          face: person.api.face(),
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
    const v = source.video;
    const clipSize = v?.videoWidth ? `${v.videoWidth}×${v.videoHeight} → ` : '';
    status.textContent = `${source.label} · ${clipSize}frame ${stage.width}×${stage.height} (${ui.aspect === 'source' ? 'clip shape' : ui.aspect}) · ${Math.round(fps)} fps`
      + (layer ? ` · motion ${ctx.motionLevel.toFixed(2)}` : '')
      + (wantsTracking() ? ` · ${person.status()}` : '');
    badge.textContent = recorder.recording
      ? `● REC ${recorder.elapsed.toFixed(1)}s${wholeTake ? ` / ${wholeTake.v.duration.toFixed(1)}s` : ''}`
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

  const api = { stage, source, look, gui, params, ui, person: person.api, applyPreset, refresh, loadFile,
    get cuts() { return cuts; }, get cutStats() { return cutStats; }, CUT };
  if (import.meta.env.DEV) window.studio = api; // poke at it from the console while iterating
  return api;
}

function el(tag, cls) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}
