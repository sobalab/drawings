import { ImageSegmenter, PoseLandmarker } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import segmenterModel from '../models/selfie_segmenter.tflite?url';
import poseModel from '../models/pose_landmarker_lite.task?url';

// Runs MediaPipe off the main thread so drawing keeps its frame rate. Gets small frames
// (ImageBitmaps of exactly what's in the frame) and answers with a person mask and pose.

let segmenter = null;
let poser = null;
let lastTs = 0;

async function load() {
  // In a module worker the runtime script is an ES module, which only runs once, while
  // MediaPipe expects to find (and then clears) self.ModuleFactory for every task it
  // makes. So load the runtime once here and hand it over before each task.
  const { default: factory } = await import(/* @vite-ignore */ wasmLoaderPath);
  const fileset = { wasmLoaderPath: '', wasmBinaryPath };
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
  return delegate;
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
    const { bitmap, w, h, id } = msg;
    let ts = performance.now();
    if (ts <= lastTs) ts = lastTs + 1; // MediaPipe needs rising timestamps
    lastTs = ts;
    let mask = null;
    let pose = null;
    try {
      const seg = segmenter.segmentForVideo(bitmap, ts);
      const m = seg.confidenceMasks?.[0]?.getAsFloat32Array();
      if (m && m.length === w * h) mask = new Float32Array(m);
      seg.close();
      const res = poser.detectForVideo(bitmap, ts);
      const lm = res.landmarks?.[0];
      if (lm) pose = lm.map((l) => [l.x, l.y, l.visibility ?? 1]);
    } finally {
      bitmap.close();
    }
    self.postMessage({ type: 'result', id, w, h, mask, pose }, mask ? [mask.buffer] : []);
  }
};
