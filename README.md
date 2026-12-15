# drawings

Practice canvas for pixel-glow motion studies: generative, interactive layers over footage for a motion reel. See [PLAN.md](PLAN.md) for the roadmap.

## Run

Needs Node 20.19 or newer.

```bash
npm install
npm run dev
```

Open the address it prints (normally http://localhost:5173), then pick a study. `npm run build` makes a static copy in `dist/`.

## Using a study

- **Footage:** drag a video or image onto the page, or use *Source → open file… / webcam*. Without footage it runs a built-in demo scene. Keep your clips in `media/` (gitignored).
- **Framing:** drag the canvas to pan, scroll to zoom, double-click to reset. *Frame → fit* switches between cover (crop to fill) and contain (letterbox), and *aspect → source* matches the clip. Each clip remembers its own framing, and presets don't change it.
- **Glow on everyday footage:** raise *Bloom → adaptive* so only what is brighter than its surroundings glows (eyes, glints, lamps), instead of every bright wall. The `everyday`, `night-glow` and `warm` presets are tuned this way.
- **Keys:** `space` raw / treated · `P` play / pause · `0` restart · `[` `]` pixel size · `R` record · `S` still PNG · `H` hide UI
- **Presets:** *save as…* keeps a preset in this browser (marked ★). *export json* downloads it. Drop the file into `presets/<study>/` and commit it, and it becomes a built-in preset.
- Your current tweaks survive a reload.
- **Recording:** MP4 (H.264) where the browser supports it, otherwise WebM. Output is 1080×1920 for 9:16. Set the length under *Record*; 0 means record until you press `R` again.

## Layout

```
src/core/      shared harness: stage, source, look (the post pass), presets, recorder, GUI
studies/NN-*/  one folder per study: index.html, main.js, notes.md
presets/NN-*/  built-in presets per study (JSON)
media/         your clips, not committed
```

## Stack

- **three.js** runs the footage and the shared look (GPU shader passes), so 4K clips stay smooth.
- **p5.js** draws the generative layers. Each p5 sketch draws on a transparent canvas the size of the frame, which is blended over the footage *before* the look, so drawn things get the same pixel grid, glow, dither and palette.
- **lil-gui** for settings, **Vite** for the dev server.

## Adding a study

Copy `studies/02-spores/` and change the sketch. A layer is a normal p5 instance-mode sketch (`p.setup`, `p.draw`) that gets a `ctx`:

| `ctx.` | what |
|---|---|
| `params` | the study's settings (look + your own knobs from `addControls`) |
| `time`, `dt` | seconds; use `dt` for motion so recordings match playback |
| `pointer` | `{ x, y, inside, down, pressed, released }` in frame pixels |
| `brightness(x, y)` | footage brightness 0..1 at a frame pixel |
| `colorAt(x, y)` | footage colour `[r, g, b]` at a frame pixel |

Don't call `createCanvas`: the canvas already exists at frame size. `p5Layer(sketch, { blend: 'add' | 'screen' | 'normal', interactive })` sets how the layer sits on the footage, and whether plain drags go to the sketch (shift-drag still pans).
