import './p5-offline.js'; // before p5: keeps p5 from fetching translations at load
import p5 from 'p5';
import * as THREE from 'three';

/**
 * A drawn layer written in p5. It draws on its own transparent canvas the size of the
 * output frame, and the studio blends that canvas over the footage *before* the look,
 * so whatever you draw gets the same pixel grid, glow, dither and palette.
 *
 * The studio drives it: one p5 frame per studio frame (noLoop + redraw), so drawing
 * stays in step with the footage and with recordings.
 *
 * @param {(p: p5, ctx: object) => void} sketch  instance-mode sketch. Define p.setup / p.draw
 *   as usual. Don't call createCanvas: the canvas already exists at frame size. `ctx` holds
 *   params, time, dt, the pointer in frame pixels and a brightness probe of the footage
 *   (see studio.js).
 * @param {object} [opts]
 * @param {'add'|'screen'|'normal'} [opts.blend='add']  how the layer sits over the footage
 * @param {boolean} [opts.interactive=false]  plain drag goes to the sketch (shift-drag pans)
 */
export function p5Layer(sketch, { blend = 'add', interactive = false } = {}) {
  return {
    blend,
    interactive,
    texture: null,
    ready: false,
    instance: null,

    init(ctx, width, height) {
      const host = document.createElement('div');
      host.style.display = 'none';
      document.body.append(host);
      this.instance = new p5((p) => {
        sketch(p, ctx);
        const userSetup = p.setup;
        p.setup = async () => {
          p.createCanvas(width, height);
          p.pixelDensity(1);
          p.noLoop();
          await userSetup?.call(p);
          this.texture = new THREE.CanvasTexture(p.canvas);
          this.texture.minFilter = THREE.LinearFilter;
          this.texture.generateMipmaps = false;
          this.ready = true;
        };
      }, host);
    },

    resize(width, height) {
      const p = this.instance;
      if (!this.ready || (p.width === width && p.height === height)) return;
      p.resizeCanvas(width, height);
      this.texture.dispose();
      this.texture = new THREE.CanvasTexture(p.canvas);
      this.texture.minFilter = THREE.LinearFilter;
      this.texture.generateMipmaps = false;
      p.frameResized?.(); // optional hook in your sketch
    },

    async update() {
      if (!this.ready) return;
      await this.instance.redraw();
      this.texture.needsUpdate = true;
    },
  };
}
