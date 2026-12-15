# drawings

Practice canvas for pixel-glow motion studies: generative, interactive layers over footage for a motion reel. See [PLAN.md](PLAN.md) for the roadmap.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:5173, then pick a study.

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

To add a study, copy `studies/01-look/` and pass a `draw(ctx)` to `createStudio`. It renders your layers over `ctx.source.texture` and returns `{ texture, aspect }`. The look is applied after that, so new layers pick up the same pixel grid, dither and palette.
