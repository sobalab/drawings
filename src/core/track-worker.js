import { ImageSegmenter, PoseLandmarker } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import segmenterModel from '../models/selfie_segmenter.tflite?url';
import poseModel from '../models/pose_landmarker_lite.task?url';
import deeplabModel from '../models/deeplab_v3.tflite?url';

// Runs MediaPipe off the main thread so drawing keeps its frame rate. Gets small frames
// (ImageBitmaps of exactly what's in the frame) and answers with a subject mask and pose.
//
// Subjects: 'person' uses the selfie segmenter (sharpest edges on people) plus pose.
// Anything else uses DeepLab v3, which knows 20 kinds of thing (PASCAL VOC), loaded the
// first time it's asked for.

// DeepLab's classes (from the labels inside the model file)
const CLASSES = { background: 0, cat: 8, dog: 12, person: 15 };
const SUBJECT_CLASSES = { cat: [CLASSES.cat], dog: [CLASSES.dog], pet: [CLASSES.cat, CLASSES.dog] };

let segmenter = null;
let poser = null;
let deeplab = null;
let deeplabLoading = null;
let factory = null;
let usedDelegate = 'GPU';
let fileset = null;
let lastTs = 0;

async function load() {
  // In a module worker the runtime script is an ES module, which only runs once, while
  // MediaPipe expects to find (and then clears) self.ModuleFactory for every task it
  // makes. So load the runtime once here and hand it over before each task.
  ({ default: factory } = await import(/* @vite-ignore */ wasmLoaderPath));
  fileset = { wasmLoaderPath: '', wasmBinaryPath };
  const make = async (delegate) => {
    self.ModuleFactory = factory;
    const seg = await ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: segmenterModel, delegate },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
    self.ModuleFactory = factory;
    const pose = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: poseModel, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
    return [seg, pose];
  };
  let delegate = 'GPU';
  try {
    [segmenter, poser] = await make('GPU');
  } catch {
    delegate = 'CPU';
    [segmenter, poser] = await make('CPU');
  }
  usedDelegate = delegate;
  return delegate;
}

function loadDeeplab() {
  deeplabLoading ??= (async () => {
    self.ModuleFactory = factory;
    deeplab = await ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: deeplabModel, delegate: usedDelegate },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
    self.postMessage({ type: 'subject-ready' });
  })().catch((err) => self.postMessage({ type: 'error', message: `DeepLab: ${err?.message ?? err}` }));
  return deeplabLoading;
}

// Sum of DeepLab's confidence for the subject's classes ('anything' = not background).
function deeplabMask(bitmap, ts, subject, n) {
  const seg = deeplab.segmentForVideo(bitmap, ts);
  const masks = seg.confidenceMasks ?? [];
  let out = null;
  if (masks.length) {
    out = new Float32Array(n);
    if (subject === 'anything') {
      const bg = masks[CLASSES.background].getAsFloat32Array();
      if (bg.length === n) for (let i = 0; i < n; i++) out[i] = 1 - bg[i];
    } else {
      for (const c of SUBJECT_CLASSES[subject] ?? [CLASSES.cat]) {
        const m = masks[c].getAsFloat32Array();
        if (m.length === n) for (let i = 0; i < n; i++) out[i] = Math.min(1, out[i] + m[i]);
      }
    }
  }
  seg.close();
  return out;
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      const delegate = await load();
      self.postMessage({ type: 'ready', delegate });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err?.message ?? err) });
    }
    return;
  }
  if (msg.type === 'frame') {
    const { bitmap, w, h, id, subject = 'person' } = msg;
    let ts = performance.now();
    if (ts <= lastTs) ts = lastTs + 1; // MediaPipe needs rising timestamps
    lastTs = ts;
    let mask = null;
    let pose = null;
    try {
      if (subject === 'person') {
        const seg = segmenter.segmentForVideo(bitmap, ts);
        const m = seg.confidenceMasks?.[0]?.getAsFloat32Array();
        if (m && m.length === w * h) mask = new Float32Array(m);
        seg.close();
        const res = poser.detectForVideo(bitmap, ts);
        const lm = res.landmarks?.[0];
        if (lm) pose = lm.map((l) => [l.x, l.y, l.visibility ?? 1]);
      } else if (deeplab) {
        mask = deeplabMask(bitmap, ts, subject, w * h);
      } else {
        loadDeeplab(); // answers with no mask until it's ready
      }
    } finally {
      bitmap.close();
    }
    self.postMessage({ type: 'result', id, w, h, subject, mask, pose }, mask ? [mask.buffer] : []);
  }
};
