import * as THREE from 'three';
import { makeTarget, runPass, shader } from './stage.js';

// The input layer: a procedural demo scene, a dropped video or image, or the webcam.
// Everything downstream reads `source.texture` and `source.aspect` (width / height).

const DEMO_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform vec2 uRes;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
    return v;
  }
  // A leaf: an ellipse rotated around its base.
  float leaf(vec2 p, vec2 base, float ang, float len, float wid) {
    vec2 d = p - base;
    float c = cos(ang), s = sin(ang);
    d = vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
    d.x -= len * 0.5;
    float e = (d.x * d.x) / (len * len * 0.25) + (d.y * d.y) / (wid * wid);
    return smoothstep(1.0, 0.7, e);
  }

  void main() {
    vec2 uv = vUv;
    vec2 p = vec2(uv.x * uRes.x / uRes.y, uv.y); // x in [0, aspect], y in [0, 1]
    float t = uTime;

    // night sky / canopy
    vec3 col = mix(vec3(0.02, 0.03, 0.06), vec3(0.05, 0.08, 0.12), uv.y);
    float canopy = fbm(vec2(p.x * 2.5, p.y * 1.2 + 4.0));
    col += vec3(0.02, 0.05, 0.05) * smoothstep(0.55, 0.8, canopy) * smoothstep(0.5, 0.95, uv.y);
    // hanging vines
    float vine = abs(p.y - 0.82 - 0.06 * sin(p.x * 7.0 + 0.4 * sin(t * 0.3)));
    col += vec3(0.04, 0.1, 0.08) * smoothstep(0.006, 0.0, vine);

    // mossy mound
    float ground = 0.36 + 0.07 * sin(p.x * 2.2 + 0.5) + 0.05 * fbm(vec2(p.x * 4.0, 1.0));
    float inGround = smoothstep(ground + 0.004, ground - 0.004, p.y);
    float moss = fbm(p * vec2(18.0, 26.0));
    vec3 groundCol = mix(vec3(0.05, 0.14, 0.10), vec3(0.22, 0.46, 0.24), moss);
    groundCol *= 0.6 + 0.6 * smoothstep(ground - 0.25, ground, p.y);
    col = mix(col, groundCol, inGround);

    // sprouts that grow and breathe
    float cx = 0.5 * uRes.x / uRes.y;
    float spread = max(1.0, uRes.x / uRes.y * 1.2); // wider frames: spread the sprouts out
    vec3 glow = vec3(0.0);
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float x = cx + ((fi - 2.5) * 0.07 + 0.02 * sin(fi * 3.1)) * spread;
      float gy = 0.36 + 0.07 * sin(x * 2.2 + 0.5);
      float grow = smoothstep(0.0, 1.0, fract(t * 0.07 + fi * 0.17) * 1.6);
      float h = (0.06 + 0.05 * hash(vec2(fi, 2.0))) * grow;
      float sway = 0.01 * sin(t * 0.8 + fi);
      vec2 base = vec2(x, gy - 0.01);
      vec2 tip = base + vec2(sway, h);
      // stem
      vec2 pa = p - base, ba = tip - base;
      float k = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
      float stem = smoothstep(0.004, 0.0, length(pa - ba * k));
      float pulse = 0.6 + 0.4 * sin(t * 1.3 + fi * 1.7);
      float l = leaf(p, tip, 0.5 + 0.2 * sin(t + fi), 0.05 * grow, 0.014 * grow)
              + leaf(p, tip, 2.6 + 0.2 * sin(t * 0.9 + fi), 0.045 * grow, 0.013 * grow);
      glow += vec3(0.75, 1.0, 0.7) * (stem * 0.8 + l) * (0.6 + 0.8 * pulse * grow);
    }
    // cyan pools on the moss
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      vec2 c = vec2(cx + (fi - 1.0) * 0.16 * spread, 0.32 - 0.02 * fi);
      float d = length((p - c) * vec2(1.0, 3.0));
      glow += vec3(0.4, 0.95, 1.0) * smoothstep(0.03, 0.0, d) * (0.7 + 0.3 * sin(t * 2.0 + fi));
    }
    col += glow;

    // drifting spores
    vec2 g = p * vec2(40.0, 40.0) + vec2(0.0, -t * 0.6);
    vec2 cell = floor(g);
    float r = hash(cell);
    vec2 sp = fract(g) - 0.5 - 0.3 * vec2(sin(t + r * 6.28), cos(t * 0.7 + r * 6.28));
    float spore = step(0.93, r) * smoothstep(0.08, 0.0, length(sp)) * smoothstep(0.75, 0.35, uv.y) * smoothstep(0.2, 0.4, uv.y);
    col += vec3(0.8, 1.0, 0.85) * spore * (0.5 + 0.5 * sin(t * 3.0 + r * 40.0));

    gl_FragColor = vec4(col, 1.0);
  }
`;

export class Source {
  constructor(renderer) {
    this.renderer = renderer;
    this.kind = 'demo';
    this.label = 'demo scene';
    this.aspect = 16 / 9;
    this.video = null;
    this.stream = null;

    this.demoTarget = makeTarget(1280, 720, { type: THREE.UnsignedByteType });
    this.demoMat = shader(DEMO_FRAG, {
      uTime: { value: 0 },
      uRes: { value: new THREE.Vector2(1280, 720) },
    });
    this.texture = this.demoTarget.texture;
  }

  get playing() {
    return this.video ? !this.video.paused : true;
  }

  togglePlay() {
    if (!this.video) return;
    if (this.video.paused) this.video.play();
    else this.video.pause();
  }

  restart() {
    if (this.video && this.kind === 'video') this.video.currentTime = 0;
    this.t0 = performance.now() / 1000;
  }

  // time: seconds, from performance.now() / 1000
  update(time) {
    if (this.kind === 'demo') {
      this.demoMat.uniforms.uTime.value = time - (this.t0 ?? 0);
      runPass(this.renderer, this.demoMat, this.demoTarget);
    }
  }

  useDemo() {
    this.#teardown();
    this.kind = 'demo';
    this.label = 'demo scene';
    this.aspect = 16 / 9;
    this.texture = this.demoTarget.texture;
  }

  async useFile(file) {
    if (file.type.startsWith('video/')) return this.#useVideoURL(URL.createObjectURL(file), file.name);
    if (file.type.startsWith('image/')) return this.#useImageURL(URL.createObjectURL(file), file.name);
    throw new Error(`Not a video or image: ${file.name}`);
  }

  async useWebcam() {
    this.#teardown();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    const video = this.#makeVideo();
    video.srcObject = stream;
    await video.play();
    this.stream = stream;
    this.#adoptVideo(video, 'webcam', 'webcam');
  }

  async #useVideoURL(url, name) {
    this.#teardown();
    const video = this.#makeVideo();
    video.src = url;
    video.loop = true;
    await new Promise((res, rej) => {
      video.onloadeddata = res;
      video.onerror = () => rej(new Error(`Could not decode ${name}`));
    });
    await video.play();
    this.#adoptVideo(video, 'video', name);
  }

  async #useImageURL(url, name) {
    this.#teardown();
    const img = new Image();
    img.src = url;
    await img.decode();
    const tex = new THREE.Texture(img);
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.kind = 'image';
    this.label = name;
    this.aspect = img.naturalWidth / img.naturalHeight;
    this.texture = tex;
  }

  /**
   * The clip's sound as a MediaStreamTrack, for recording. The first call (it must come
   * from a click or key press) routes the clip's audio through Web Audio; after that
   * `hear` decides whether you also hear it while you work.
   */
  audioTrack() {
    const v = this.video;
    if (!v || this.kind !== 'video') return null;
    if (this.audio?.video !== v) {
      this.audioCtx ??= new AudioContext();
      const node = this.audioCtx.createMediaElementSource(v);
      const out = this.audioCtx.createMediaStreamDestination();
      const monitor = this.audioCtx.createGain();
      monitor.gain.value = this.hearing ? 1 : 0;
      node.connect(out);
      node.connect(monitor).connect(this.audioCtx.destination);
      v.muted = false; // a muted element feeds silence to Web Audio
      this.audio = { video: v, out, monitor };
    }
    this.audioCtx.resume();
    return this.audio.out.stream.getAudioTracks()[0] ?? null;
  }

  /** hear the clip's sound (call from a click or key press) */
  set hear(on) {
    this.hearing = on;
    if (on) this.audioTrack();
    if (this.audio) this.audio.monitor.gain.value = on ? 1 : 0;
  }
  get hear() {
    return !!this.hearing;
  }

  #makeVideo() {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    return video;
  }

  #adoptVideo(video, kind, label) {
    const tex = new THREE.VideoTexture(video);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    this.video = video;
    this.kind = kind;
    this.label = label;
    this.aspect = video.videoWidth / video.videoHeight;
    this.texture = tex;
  }

  #teardown() {
    if (this.texture && this.texture !== this.demoTarget.texture) this.texture.dispose();
    if (this.video) {
      this.video.pause();
      if (this.video.src.startsWith('blob:')) URL.revokeObjectURL(this.video.src);
      this.video.removeAttribute('src');
      this.video.srcObject = null;
      this.video = null;
      this.audio = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }
}
