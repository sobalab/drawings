import * as THREE from 'three';
import { makeTarget, runPass, shader } from './stage.js';

// The shared look: source → grade + downsample to the pixel grid → bloom (at grid
// resolution, so the halo is pixelated too) → dither + palette → nearest upscale.
// Every study feeds its frame through this, so they all share one visual language.

export const MAX_PALETTE = 8;

const COMMON = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

// Maps a point on the output frame (0..1) to source UV with fit (cover/contain), zoom and pan.
const COVER = /* glsl */ `
  uniform vec2 uFrameScale; // from frameScale() below
  uniform float uZoom;
  uniform vec2 uPan;
  vec2 coverUV(vec2 uvOut) {
    return (uvOut - 0.5) * uFrameScale / uZoom + 0.5 + uPan;
  }
`;

/**
 * How much of the source (in source UV) one unit of output UV spans, before zoom.
 * cover: fills the frame and crops; contain: shows the whole source with black bars.
 */
/** In cover mode, keeps the pan inside the footage so no empty edge shows. */
export function clampPan(p, scale) {
  if (p.fit !== 'cover') return [p.panX, p.panY];
  return [p.panX, p.panY].map((v, i) => {
    const lim = Math.max(0, 0.5 - scale[i] / (2 * p.zoom));
    return Math.min(lim, Math.max(-lim, v));
  });
}

export function frameScale(srcAspect, outAspect, fit = 'cover') {
  const outWider = outAspect > srcAspect;
  return (fit === 'cover') !== outWider ? [outAspect / srcAspect, 1] : [1, srcAspect / outAspect];
}

const DOWNSAMPLE_FRAG = COMMON + COVER + /* glsl */ `
  uniform sampler2D uSrc;
  uniform vec2 uOutSize;   // full output size in px
  uniform vec2 uOffset;    // grid offset in px, centres the grid on the frame
  uniform float uPx;       // size of one grid cell in output px
  uniform float uTaps;     // samples per axis inside each cell
  uniform bool uGrade;
  uniform float uExposure, uContrast, uSaturation, uBlacks, uGamma;

  vec3 grade(vec3 c) {
    c *= uExposure;
    c = (c - 0.5) * uContrast + 0.5;
    c = mix(vec3(luma(c)), c, uSaturation);
    c = max(c - uBlacks, 0.0) / max(1.0 - uBlacks, 1e-3);
    return pow(max(c, 0.0), vec3(uGamma));
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy);
    vec4 acc = vec4(0.0); // premultiplied rgb + alpha, so transparent layers average correctly
    for (float j = 0.0; j < 8.0; j++) {
      if (j >= uTaps) break;
      for (float i = 0.0; i < 8.0; i++) {
        if (i >= uTaps) break;
        vec2 outPx = (cell + (vec2(i, j) + 0.5) / uTaps) * uPx + uOffset;
        vec2 suv = coverUV(outPx / uOutSize);
        vec4 s = texture2D(uSrc, suv);
        bool inside = all(greaterThanEqual(suv, vec2(0.0))) && all(lessThanEqual(suv, vec2(1.0)));
        acc += inside ? vec4(s.rgb * s.a, s.a) : vec4(0.0);
      }
    }
    acc /= uTaps * uTaps;
    vec3 c = acc.rgb / max(acc.a, 1e-5);
    gl_FragColor = vec4((uGrade ? grade(c) : c) * acc.a, acc.a);
  }
`;

// Box-averages FACTOR×FACTOR grid cells into one: a coarse map of local brightness.
const BOX_FRAG = COMMON + /* glsl */ `
  uniform sampler2D uSrc;
  uniform vec2 uSrcSize;
  uniform float uFactor;
  void main() {
    vec2 origin = floor(gl_FragCoord.xy) * uFactor;
    vec3 acc = vec3(0.0);
    float n = 0.0;
    for (float j = 0.0; j < 16.0; j++) {
      if (j >= uFactor) break;
      for (float i = 0.0; i < 16.0; i++) {
        if (i >= uFactor) break;
        vec2 px = origin + vec2(i, j) + 0.5;
        if (px.x < uSrcSize.x && px.y < uSrcSize.y) { acc += texture2D(uSrc, px / uSrcSize).rgb; n++; }
      }
    }
    gl_FragColor = vec4(acc / max(n, 1.0), 1.0);
  }
`;

// Picks what glows. adaptive = 0: anything above the threshold. adaptive = 1: only
// what is brighter than its surroundings (0.5 = same as its neighbourhood), so a
// bright wall stays put while eyes, glints and light sources bloom.
const BRIGHT_FRAG = COMMON + /* glsl */ `
  uniform sampler2D uSrc;
  uniform sampler2D uMean;
  uniform float uThreshold, uKnee, uAdaptive;
  void main() {
    vec3 c = texture2D(uSrc, vUv).rgb;
    float l = max(max(c.r, c.g), c.b);
    vec3 m = texture2D(uMean, vUv).rgb;
    float lm = max(max(m.r, m.g), m.b);
    float key = mix(l, l - lm + 0.5, uAdaptive);
    float w = smoothstep(uThreshold - uKnee, uThreshold + uKnee, key);
    gl_FragColor = vec4(c * w, 1.0);
  }
`;

const BLUR_FRAG = COMMON + /* glsl */ `
  uniform sampler2D uSrc;
  uniform vec2 uDir; // texel step, already scaled by spread
  void main() {
    vec3 c = texture2D(uSrc, vUv).rgb * 0.227027;
    c += texture2D(uSrc, vUv + uDir * 1.0).rgb * 0.1945946;
    c += texture2D(uSrc, vUv - uDir * 1.0).rgb * 0.1945946;
    c += texture2D(uSrc, vUv + uDir * 2.0).rgb * 0.1216216;
    c += texture2D(uSrc, vUv - uDir * 2.0).rgb * 0.1216216;
    c += texture2D(uSrc, vUv + uDir * 3.0).rgb * 0.054054;
    c += texture2D(uSrc, vUv - uDir * 3.0).rgb * 0.054054;
    c += texture2D(uSrc, vUv + uDir * 4.0).rgb * 0.016216;
    c += texture2D(uSrc, vUv - uDir * 4.0).rgb * 0.016216;
    gl_FragColor = vec4(c, 1.0);
  }
`;

const COMPOSITE_FRAG = COMMON + /* glsl */ `
  uniform sampler2D uBase;
  uniform sampler2D uBloom;
  uniform float uBloomStrength;
  uniform vec3 uBloomTint;
  uniform int uPattern;      // 0 none, 1 bayer2, 2 bayer4, 3 bayer8, 4 noise (IGN)
  uniform float uDitherAmount;
  uniform vec2 uDitherShift; // per-frame shift when dither is animated
  uniform int uMode;         // 0 off, 1 ramp, 2 nearest, 3 levels
  uniform vec3 uPal[${MAX_PALETTE}];
  uniform int uPalN;
  uniform float uLevels;
  uniform bool uLayer;       // treating a transparent drawn layer instead of footage

  float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
  float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
  float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }
  float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

  // Returns a threshold in (0, 1); 0.5 means "no dither".
  float threshold(vec2 cell) {
    vec2 p = cell + uDitherShift;
    float t = 0.5;
    if (uPattern == 1) t = bayer2(p) + 0.125;
    else if (uPattern == 2) t = bayer4(p) + 0.03125;
    else if (uPattern == 3) t = bayer8(p) + 0.0078125;
    else if (uPattern == 4) t = ign(p);
    return mix(0.5, t, uDitherAmount);
  }

  vec3 ramp(float l, float t) {
    float steps = float(uPalN - 1);
    float f = clamp(l, 0.0, 1.0) * steps;
    float i = floor(f);
    i += step(t, f - i);
    i = min(i, steps);
    vec3 c = uPal[0];
    for (int k = 1; k < ${MAX_PALETTE}; k++) if (float(k) == i) c = uPal[k];
    return c;
  }

  vec3 nearest(vec3 c, float t) {
    c += (t - 0.5) / max(float(uPalN - 1), 1.0); // t already carries the dither amount
    vec3 best = uPal[0];
    float bd = 1e9;
    for (int k = 0; k < ${MAX_PALETTE}; k++) {
      if (k >= uPalN) break;
      vec3 d = (c - uPal[k]) * vec3(0.30, 0.59, 0.11);
      float dd = dot(d, d);
      if (dd < bd) { bd = dd; best = uPal[k]; }
    }
    return best;
  }

  vec3 levels(vec3 c, float t) {
    float n = max(uLevels - 1.0, 1.0);
    vec3 f = clamp(c, 0.0, 1.0) * n;
    vec3 i = floor(f) + step(vec3(t), fract(f));
    return i / n;
  }

  vec3 palettize(vec3 c, float t) {
    if (uMode == 1) return ramp(luma(c), t);
    if (uMode == 2) return nearest(c, t);
    if (uMode == 3) return levels(c, t);
    return clamp(c, 0.0, 1.0);
  }

  void main() {
    vec4 base = texture2D(uBase, vUv);
    vec3 glow = texture2D(uBloom, vUv).rgb * uBloomTint * uBloomStrength;
    float t = threshold(gl_FragCoord.xy);
    if (!uLayer) {
      gl_FragColor = vec4(palettize(base.rgb + glow, t), 1.0);
      return;
    }
    // Layer: solid where the dithered alpha says so, plus a stepped, dithered glow halo.
    // Output is premultiplied so it can go straight over the footage.
    float a = base.a;
    vec3 col = palettize(base.rgb / max(a, 1e-4), t);
    float solid = step(t, a);
    // faint glow is dropped (otherwise the dither leaves a dot grid over the whole frame)
    float gl = max(max(glow.r, glow.g), glow.b);
    vec3 g = clamp(glow * smoothstep(0.04, 0.14, gl), 0.0, 1.0);
    vec3 halo = floor(g * 5.0 + t * 0.98) / 5.0;
    gl_FragColor = vec4(min(col * solid + halo, 1.0), solid);
  }
`;

const UPSCALE_FRAG = COMMON + /* glsl */ `
  uniform sampler2D uLow;
  uniform vec2 uLowSize;
  uniform vec2 uOffset;
  uniform float uPx;
  void main() {
    vec2 cell = floor((gl_FragCoord.xy - uOffset) / uPx);
    gl_FragColor = vec4(texture2D(uLow, (cell + 0.5) / uLowSize).rgb, 1.0);
  }
`;

// Frames the source onto the output (fit, zoom, pan) and blends a drawn layer over it.
const FRAME_FRAG = COMMON + COVER + /* glsl */ `
  uniform sampler2D uSrc;
  uniform sampler2D uLayer;
  uniform vec2 uOutSize;
  uniform bool uHasLayer;
  uniform int uBlend; // 0 add, 1 screen, 2 normal
  void main() {
    vec2 uv = gl_FragCoord.xy / uOutSize;
    vec2 suv = coverUV(uv);
    bool inside = all(greaterThanEqual(suv, vec2(0.0))) && all(lessThanEqual(suv, vec2(1.0)));
    vec3 c = inside ? texture2D(uSrc, suv).rgb : vec3(0.0);
    if (uHasLayer) {
      vec4 l = texture2D(uLayer, uv);
      if (uBlend == 0) c += l.rgb * l.a;
      else if (uBlend == 1) c = 1.0 - (1.0 - c) * (1.0 - l.rgb * l.a);
      else c = mix(c, l.rgb, l.a);
    }
    gl_FragColor = vec4(c, 1.0);
  }
`;

// Clean footage at full resolution, with the treated (pixelated) layer blended on top.
const OVER_FRAG = COMMON + COVER + /* glsl */ `
  uniform sampler2D uSrc;
  uniform sampler2D uLow;
  uniform vec2 uLowSize, uOffset, uOutSize;
  uniform float uPx;
  uniform int uBlend;
  uniform bool uShowLayer;
  uniform float uOpacity;               // tone the drawing down
  uniform int uMaskMode;                // 0 none, 1 light, 2 dark, 3 motion, 4 paint, 5 subject, 6 not subject
  uniform float uMaskLo, uMaskHi;
  uniform bool uMaskInvert, uMaskShow;
  uniform sampler2D uMotion, uPaint, uPerson;
  uniform vec4 uFace;                   // face ellipse in frame uv: centre xy, radii zw
  uniform bool uFaceClear;              // keep drawings off the face

  // Where the drawing may show (0..1), sampled once per grid cell so edges stay pixelated.
  float maskAt(vec2 uv) {
    float m = 1.0;
    if (uMaskMode == 1 || uMaskMode == 2) {
      float l = luma(texture2D(uSrc, coverUV(uv)).rgb);
      m = smoothstep(uMaskLo, uMaskHi, l);
      if (uMaskMode == 2) m = 1.0 - m;
    } else if (uMaskMode == 3) {
      m = smoothstep(uMaskLo, uMaskHi, texture2D(uMotion, uv).r);
    } else if (uMaskMode == 4) {
      m = texture2D(uPaint, uv).r;
    } else if (uMaskMode >= 5) {
      m = smoothstep(uMaskLo, uMaskHi, texture2D(uPerson, uv).r);
      if (uMaskMode == 6) m = 1.0 - m;
    }
    return uMaskInvert ? 1.0 - m : m;
  }

  void main() {
    vec2 suv = coverUV(gl_FragCoord.xy / uOutSize);
    bool inside = all(greaterThanEqual(suv, vec2(0.0))) && all(lessThanEqual(suv, vec2(1.0)));
    vec3 f = inside ? texture2D(uSrc, suv).rgb : vec3(0.0);
    vec2 cell = floor((gl_FragCoord.xy - uOffset) / uPx);
    vec2 cuv = ((cell + 0.5) * uPx + uOffset) / uOutSize;
    float m = uMaskMode > 0 ? maskAt(cuv) : 1.0;
    if (uFaceClear) m *= smoothstep(0.8, 1.25, length((cuv - uFace.xy) / uFace.zw)); // soft-edged, per grid cell
    if (uShowLayer) {
      vec4 l = texture2D(uLow, (cell + 0.5) / uLowSize) * (m * uOpacity);
      if (uBlend == 0) f += l.rgb;
      else if (uBlend == 1) f = 1.0 - (1.0 - f) * (1.0 - l.rgb);
      else f = f * (1.0 - l.a) + l.rgb;
    }
    if (uMaskShow && uMaskMode > 0) f = mix(f, vec3(0.55, 0.1, 0.12), (1.0 - m) * 0.45); // hidden areas go red
    gl_FragColor = vec4(clamp(f, 0.0, 1.0), 1.0);
  }
`;

const BLENDS = { add: 0, screen: 1, normal: 2 };
const MASKS = { none: 0, light: 1, dark: 2, motion: 3, paint: 4, subject: 5, 'not subject': 6 };
export const MASK_MODES = Object.keys(MASKS);
MASKS.person = 5; // older saved settings
MASKS['not person'] = 6;
const PATTERNS = { none: 0, bayer2: 1, bayer4: 2, bayer8: 3, noise: 4 };
const MODES = { off: 0, ramp: 1, nearest: 2, levels: 3 };

export const DITHER_PATTERNS = Object.keys(PATTERNS);
export const PALETTE_MODES = Object.keys(MODES);

export class Look {
  constructor(renderer) {
    this.renderer = renderer;
    this.size = { lowW: 0, lowH: 0, px: 0, outW: 0, outH: 0 };
    this.frameCount = 0;

    const v2 = () => ({ value: new THREE.Vector2() });
    this.down = shader(DOWNSAMPLE_FRAG, {
      uSrc: { value: null },
      uFrameScale: v2(),
      uZoom: { value: 1 },
      uPan: v2(),
      uOutSize: v2(),
      uOffset: v2(),
      uPx: { value: 1 },
      uTaps: { value: 4 },
      uGrade: { value: true },
      uExposure: { value: 1 },
      uContrast: { value: 1 },
      uSaturation: { value: 1 },
      uBlacks: { value: 0 },
      uGamma: { value: 1 },
    });
    this.box = shader(BOX_FRAG, { uSrc: { value: null }, uSrcSize: v2(), uFactor: { value: 8 } });
    this.bright = shader(BRIGHT_FRAG, {
      uSrc: { value: null },
      uMean: { value: null },
      uThreshold: { value: 0.6 },
      uKnee: { value: 0.2 },
      uAdaptive: { value: 0 },
    });
    this.blur = shader(BLUR_FRAG, { uSrc: { value: null }, uDir: v2() });
    this.composite = shader(COMPOSITE_FRAG, {
      uBase: { value: null },
      uBloom: { value: null },
      uBloomStrength: { value: 1 },
      uBloomTint: { value: new THREE.Color(1, 1, 1) },
      uPattern: { value: 2 },
      uDitherAmount: { value: 1 },
      uDitherShift: v2(),
      uMode: { value: 1 },
      uPal: { value: Array.from({ length: MAX_PALETTE }, () => new THREE.Color()) },
      uPalN: { value: 2 },
      uLevels: { value: 6 },
      uLayer: { value: false },
    });
    this.over = shader(OVER_FRAG, {
      uSrc: { value: null },
      uLow: { value: null },
      uFrameScale: v2(),
      uZoom: { value: 1 },
      uPan: v2(),
      uLowSize: v2(),
      uOffset: v2(),
      uOutSize: v2(),
      uPx: { value: 1 },
      uBlend: { value: 0 },
      uShowLayer: { value: true },
      uOpacity: { value: 1 },
      uMaskMode: { value: 0 },
      uMaskLo: { value: 0.4 },
      uMaskHi: { value: 0.6 },
      uMaskInvert: { value: false },
      uMaskShow: { value: false },
      uMotion: { value: null },
      uPaint: { value: null },
      uPerson: { value: null },
      uFace: { value: new THREE.Vector4() },
      uFaceClear: { value: false },
    });
    this.frameMat = shader(FRAME_FRAG, {
      uSrc: { value: null },
      uLayer: { value: null },
      uFrameScale: v2(),
      uZoom: { value: 1 },
      uPan: v2(),
      uOutSize: v2(),
      uHasLayer: { value: false },
      uBlend: { value: 0 },
    });
    this.up = shader(UPSCALE_FRAG, {
      uLow: { value: null },
      uLowSize: v2(),
      uOffset: v2(),
      uPx: { value: 1 },
    });
  }

  #resize(outW, outH, px) {
    const s = this.size;
    if (s.outW === outW && s.outH === outH && s.px === px) return;
    const lowW = Math.ceil(outW / px);
    const lowH = Math.ceil(outH / px);
    Object.assign(s, { outW, outH, px, lowW, lowH });
    s.offset = new THREE.Vector2((outW - lowW * px) / 2, (outH - lowH * px) / 2);
    for (const k of ['base', 'bloomA', 'bloomB', 'out', 'meanA', 'meanB']) this[k]?.dispose();
    s.meanFactor = 8;
    s.meanW = Math.ceil(lowW / s.meanFactor);
    s.meanH = Math.ceil(lowH / s.meanFactor);
    this.meanA = makeTarget(s.meanW, s.meanH);
    this.meanB = makeTarget(s.meanW, s.meanH);
    this.base = makeTarget(lowW, lowH);
    this.bloomA = makeTarget(lowW, lowH);
    this.bloomB = makeTarget(lowW, lowH);
    this.out = makeTarget(lowW, lowH, { filter: THREE.NearestFilter, type: THREE.UnsignedByteType });
  }

  /**
   * Frames the source onto an output-sized target and blends a drawn layer over it.
   * Feed the result to render() with UNFRAMED params (the framing is already applied).
   */
  frame(texture, srcAspect, p, out, layer = null) {
    if (!this.frameRT || this.frameRT.width !== out.width || this.frameRT.height !== out.height) {
      this.frameRT?.dispose();
      this.frameRT = makeTarget(out.width, out.height);
    }
    const f = this.frameMat.uniforms;
    const scale = frameScale(srcAspect, out.width / out.height, p.fit);
    f.uSrc.value = texture;
    f.uFrameScale.value.set(...scale);
    f.uZoom.value = p.zoom;
    f.uPan.value.set(...clampPan(p, scale));
    f.uOutSize.value.set(out.width, out.height);
    f.uHasLayer.value = !!layer?.texture;
    f.uLayer.value = layer?.texture ?? null;
    f.uBlend.value = BLENDS[layer?.blend] ?? 0;
    runPass(this.renderer, this.frameMat, this.frameRT);
    return this.frameRT.texture;
  }

  /**
   * Reads back a small framed copy of the source so sketches can ask "how bright is the
   * footage here?". Returns { w, h, data (RGBA bytes, bottom row first) }.
   */
  probe(texture, srcAspect, p, out, w = 72) {
    const h = Math.max(1, Math.round((w * out.height) / out.width));
    if (!this.probeRT || this.probeRT.width !== w || this.probeRT.height !== h) {
      this.probeRT?.dispose();
      this.probeRT = makeTarget(w, h, { type: THREE.UnsignedByteType });
      this.probeData = new Uint8Array(w * h * 4);
    }
    const d = this.down.uniforms;
    const scale = frameScale(srcAspect, out.width / out.height, p.fit);
    d.uSrc.value = texture;
    d.uFrameScale.value.set(...scale);
    d.uZoom.value = p.zoom;
    d.uPan.value.set(...clampPan(p, scale));
    d.uOutSize.value.set(out.width, out.height);
    d.uOffset.value.set(0, 0);
    d.uPx.value = out.width / w;
    d.uTaps.value = 3;
    d.uGrade.value = false;
    runPass(this.renderer, this.down, this.probeRT);
    this.renderer.readRenderTargetPixels(this.probeRT, 0, 0, w, h, this.probeData);
    return { w, h, data: this.probeData };
  }

  /**
   * @param {THREE.Texture} texture  the frame to treat
   * @param {number} srcAspect       its width / height
   * @param {object} p               the study's params (see DEFAULT_LOOK)
   * @param {{width:number,height:number}} out  output size in px
   * @param {boolean} raw            bypass the look (A/B compare)
   */
  render(texture, srcAspect, p, out, raw = false) {
    const scale = frameScale(srcAspect, out.width / out.height, p.fit);
    if (raw) {
      const d = this.down.uniforms;
      d.uSrc.value = texture;
      d.uFrameScale.value.set(...scale);
      d.uZoom.value = p.zoom;
      d.uPan.value.set(...clampPan(p, scale));
      d.uOutSize.value.set(out.width, out.height);
      d.uOffset.value.set(0, 0);
      d.uPx.value = 1;
      d.uTaps.value = 1;
      d.uGrade.value = false;
      runPass(this.renderer, this.down, null);
      return;
    }
    this.#treat(texture, scale, p.zoom, clampPan(p, scale), p, out, false);

    // nearest upscale to the frame
    const s = this.size;
    const u = this.up.uniforms;
    u.uLow.value = this.out.texture;
    u.uLowSize.value.set(s.lowW, s.lowH);
    u.uOffset.value.copy(s.offset);
    u.uPx.value = s.px;
    runPass(this.renderer, this.up, null);
  }

  /**
   * Footage stays untouched (full resolution, no grade); only the drawn layer gets the look,
   * then it is blended over the footage.
   * @param {THREE.Texture} footage
   * @param {number} srcAspect      footage width / height
   * @param {THREE.Texture} layer   frame-sized, transparent (e.g. a p5 canvas)
   * @param {'add'|'screen'|'normal'} blend
   * @param {boolean} raw           hide the layer (A/B compare)
   * @param {{motion?: THREE.Texture, paint?: THREE.Texture, person?: THREE.Texture, face?: {x, y, rx, ry}}} maps
   *   textures for the masks, and the face ellipse in frame px (kept clear when p.faceClear)
   */
  renderOver(footage, srcAspect, layer, p, out, blend = 'add', raw = false, maps = {}) {
    if (layer && !raw) this.#treat(layer, [1, 1], 1, [0, 0], p, out, true);
    else this.#resize(out.width, out.height, Math.max(1, Math.round(p.pixel)));
    const s = this.size;
    const scale = frameScale(srcAspect, out.width / out.height, p.fit);
    const o = this.over.uniforms;
    o.uSrc.value = footage;
    o.uLow.value = this.out.texture;
    o.uFrameScale.value.set(...scale);
    o.uZoom.value = p.zoom;
    o.uPan.value.set(...clampPan(p, scale));
    o.uLowSize.value.set(s.lowW, s.lowH);
    o.uOffset.value.copy(s.offset);
    o.uOutSize.value.set(out.width, out.height);
    o.uPx.value = s.px;
    o.uBlend.value = BLENDS[blend] ?? 0;
    o.uShowLayer.value = !!layer && !raw;
    o.uOpacity.value = p.layerOpacity ?? 1;
    const mode = MASKS[p.maskMode] ?? 0;
    const need = { 3: maps.motion, 4: maps.paint, 5: maps.person, 6: maps.person };
    // a mask whose map isn't there yet (tracking still loading) hides nothing rather than everything
    o.uMaskMode.value = mode in need && !need[mode] ? 0 : mode;
    const soft = Math.max(0.005, p.maskSoftness ?? 0.2) / 2;
    o.uMaskLo.value = (p.maskThreshold ?? 0.5) - soft;
    o.uMaskHi.value = (p.maskThreshold ?? 0.5) + soft;
    o.uMaskInvert.value = !!p.maskInvert;
    o.uMaskShow.value = !!p.maskShow;
    o.uMotion.value = maps.motion ?? null;
    o.uPaint.value = maps.paint ?? null;
    o.uPerson.value = maps.person ?? null;
    const face = p.faceClear ? maps.face : null;
    o.uFaceClear.value = !!face;
    if (face) o.uFace.value.set(face.x / out.width, 1 - face.y / out.height, face.rx / out.width, face.ry / out.height);
    runPass(this.renderer, this.over, null);
  }

  // grade + downsample onto the grid → bloom → dither + palette, into this.out
  #treat(texture, scale, zoom, pan, p, out, layerMode) {
    const r = this.renderer;
    const px = Math.max(1, Math.round(p.pixel));
    this.#resize(out.width, out.height, px);
    const s = this.size;
    this.frameCount++;

    // 1. grade + downsample onto the grid
    const d = this.down.uniforms;
    d.uSrc.value = texture;
    d.uFrameScale.value.set(...scale);
    d.uZoom.value = zoom;
    d.uPan.value.set(...pan);
    d.uOutSize.value.set(out.width, out.height);
    d.uOffset.value.copy(s.offset);
    d.uPx.value = px;
    d.uTaps.value = Math.min(8, Math.max(2, px)); // dense sampling keeps fine texture (fur, grain) from crawling
    d.uGrade.value = true;
    d.uExposure.value = p.exposure;
    d.uContrast.value = p.contrast;
    d.uSaturation.value = p.saturation;
    d.uBlacks.value = p.blacks;
    d.uGamma.value = p.gamma;
    runPass(r, this.down, this.base);

    // 2. bloom at grid resolution
    const bl = this.blur.uniforms;
    if (p.bloomAdaptive > 0) {
      // local brightness: box-average onto a coarse grid, then soften it
      const bx = this.box.uniforms;
      bx.uSrc.value = this.base.texture;
      bx.uSrcSize.value.set(s.lowW, s.lowH);
      bx.uFactor.value = s.meanFactor;
      runPass(r, this.box, this.meanA);
      bl.uSrc.value = this.meanA.texture;
      bl.uDir.value.set(1 / s.meanW, 0);
      runPass(r, this.blur, this.meanB);
      bl.uSrc.value = this.meanB.texture;
      bl.uDir.value.set(0, 1 / s.meanH);
      runPass(r, this.blur, this.meanA);
    }
    const b = this.bright.uniforms;
    b.uSrc.value = this.base.texture;
    b.uMean.value = this.meanA.texture;
    b.uThreshold.value = p.bloomThreshold;
    b.uKnee.value = p.bloomKnee;
    b.uAdaptive.value = p.bloomAdaptive ?? 0;
    runPass(r, this.bright, this.bloomA);
    for (let i = 0; i < p.bloomRadius; i++) {
      const spread = p.bloomSpread * (1 + i * 0.5);
      bl.uSrc.value = this.bloomA.texture;
      bl.uDir.value.set(spread / s.lowW, 0);
      runPass(r, this.blur, this.bloomB);
      bl.uSrc.value = this.bloomB.texture;
      bl.uDir.value.set(0, spread / s.lowH);
      runPass(r, this.blur, this.bloomA);
    }

    // 3. composite + dither + palette
    const c = this.composite.uniforms;
    c.uBase.value = this.base.texture;
    c.uBloom.value = this.bloomA.texture;
    c.uBloomStrength.value = p.bloomRadius > 0 ? p.bloomStrength : 0;
    c.uBloomTint.value.set(p.bloomTint);
    c.uPattern.value = PATTERNS[p.dither] ?? 0;
    c.uDitherAmount.value = p.ditherAmount;
    if (p.ditherAnimate) c.uDitherShift.value.set((this.frameCount * 3) % 8, (this.frameCount * 5) % 8);
    else c.uDitherShift.value.set(0, 0);
    c.uMode.value = MODES[p.paletteMode] ?? 0;
    c.uPalN.value = Math.max(2, Math.min(MAX_PALETTE, p.paletteCount));
    for (let i = 0; i < MAX_PALETTE; i++) c.uPal.value[i].set(p.palette[i] ?? '#000000');
    c.uLevels.value = p.levels;
    c.uLayer.value = layerMode;
    runPass(r, this.composite, this.out);
  }

}

export const DEFAULT_LOOK = {
  filterFootage: false, // the footage stays as shot; only drawn layers get the look
  // drawn layer: tone down, size, and where it may show
  layerOpacity: 0.75, // drawings are accents: start a little under full
  layerScale: 1,
  maskMode: 'none',
  maskThreshold: 0.5,
  maskSoftness: 0.2,
  maskInvert: false,
  maskShow: false,
  faceClear: true, // keep drawings off a person's face (uses tracking)
  trackPerson: false, // MediaPipe tracking; also turns on by itself when something needs it
  trackSubject: 'person', // person (mask + pose) | cat | dog | pet | anything (DeepLab)
  fit: 'cover',
  zoom: 1,
  panX: 0,
  panY: 0,
  pixel: 6,
  exposure: 1,
  contrast: 1.1,
  saturation: 1,
  blacks: 0.02,
  gamma: 0.8,
  bloomThreshold: 0.68,
  bloomKnee: 0.25,
  bloomStrength: 1.0,
  bloomRadius: 3,
  bloomSpread: 1,
  bloomAdaptive: 0,
  bloomTint: '#d8ffe0',
  dither: 'bayer4',
  ditherAmount: 1,
  ditherAnimate: false,
  paletteMode: 'ramp',
  paletteCount: 8,
  palette: ['#05070f', '#0b1622', '#0f2a2a', '#17473a', '#2f7448', '#76b85a', '#c9f0a8', '#ffffff'],
  levels: 6,
};
