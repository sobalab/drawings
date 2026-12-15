import * as THREE from 'three';

// Work in plain display values end to end: hex colours from the GUI go to the
// shaders untouched, and video frames are sampled as they are.
THREE.ColorManagement.enabled = false;

// Output sizes for each aspect. The canvas renders at this size (so recordings
// come out at full resolution) and CSS scales it down to fit the window.
export const ASPECTS = {
  '9:16': [1080, 1920],
  '4:5': [1080, 1350],
  '1:1': [1080, 1080],
  '16:9': [1920, 1080],
};

export function createStage(container) {
  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    alpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // shaders output display values as-is
  renderer.autoClear = false;

  const canvas = renderer.domElement;
  canvas.className = 'stage';
  container.appendChild(canvas);

  const stage = {
    renderer,
    canvas,
    width: 1080,
    height: 1920,
    aspectName: '9:16',
    reserveBottom: 0, // px kept free under the canvas
    // name: a key of ASPECTS, or 'source' to match the footage (sourceAspect = width / height)
    setAspect(name, sourceAspect = 9 / 16) {
      const size = name === 'source' ? sizeFor(sourceAspect) : ASPECTS[name] ?? ASPECTS['9:16'];
      stage.aspectName = name;
      stage.sourceAspect = sourceAspect;
      [stage.width, stage.height] = size;
      renderer.setSize(stage.width, stage.height, false);
      fit();
    },
  };

  // Fits the canvas into the window, leaving room for the tabs (left) and settings (right).
  function fit() {
    const margin = 24;
    const clean = document.body.classList.contains('clean');
    const panel = clean ? 0 : 340; // settings on the right (320 wide + its 15px inset)
    const side = clean ? 0 : 170; // study tabs and HUD on the left
    const availW = window.innerWidth - panel - side - margin * 2;
    const bottom = clean ? 0 : stage.reserveBottom; // the timeline under a video
    const availH = window.innerHeight - margin * 2 - bottom;
    const s = Math.min(availW / stage.width, availH / stage.height);
    canvas.style.width = `${Math.floor(stage.width * s)}px`;
    canvas.style.height = `${Math.floor(stage.height * s)}px`;
    canvas.style.marginRight = `${panel}px`;
    canvas.style.marginLeft = `${side}px`;
    canvas.style.marginBottom = `${bottom}px`;
  }
  stage.fit = fit;
  window.addEventListener('resize', fit);
  stage.setAspect('9:16');
  return stage;
}

// Long side 1920, short side rounded to an even number (encoders want even sizes).
function sizeFor(aspect) {
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  return aspect >= 1 ? [1920, even(1920 / aspect)] : [even(1920 * aspect), 1920];
}

// Fullscreen-triangle helper shared by every pass.
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.BufferGeometry();
quadGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
quadGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
const quad = new THREE.Mesh(quadGeo);
quad.frustumCulled = false;
const quadScene = new THREE.Scene();
quadScene.add(quad);

export const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export function shader(fragmentShader, uniforms) {
  return new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
  });
}

export function runPass(renderer, material, target) {
  quad.material = material;
  renderer.setRenderTarget(target ?? null);
  renderer.render(quadScene, quadCam);
}

export function makeTarget(w, h, { filter = THREE.LinearFilter, type = THREE.HalfFloatType } = {}) {
  return new THREE.WebGLRenderTarget(w, h, {
    minFilter: filter,
    magFilter: filter,
    type,
    depthBuffer: false,
    generateMipmaps: false,
  });
}

// Small seeded RNG so happy accidents can be reproduced.
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
