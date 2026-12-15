# Practice canvas: pixel-glow motion studies

A browser sandbox for sketching generative, interactive layers that sit on top of (or inside) video for a motion reel. You iterate on them here until they feel right, then record clips out.

## What the reference is doing

From the recording (a glowing forest-floor clip, about 8 s):

| Ingredient | What you see | How to build it |
|---|---|---|
| **Low internal resolution** | Everything sits on a coarse pixel grid (about 1/4 to 1/6 of the display size), scaled up with hard edges | Render to a small framebuffer, upscale with nearest-neighbour |
| **Ordered dither** | A visible dot or checker pattern in the dark gradients rather than smooth falloff | 4×4 or 8×8 Bayer threshold in a fragment shader |
| **Limited palette** | Deep navy blacks, 3–4 greens, cyan accents, near-white highlights | Quantize to a palette LUT after the dither |
| **Bloom on the brightest things** | Leaves and caps blow out to white with a soft halo that's still pixel-snapped | Bright-pass, blur at low res, add back *before* the pixelation so the halo gets dithered too |
| **Slow growth** | Sprouts rise and leaves unfurl and brighten over a few seconds | Procedural stems (bezier or L-system) with a `grow` parameter running 0→1 |
| **Ambient life** | Spores drifting up, leaves tumbling down, tiny figures idling | Particle systems on a noise field, positions snapped to the pixel grid |
| **Restraint** | Most of the frame is dark and still; light marks the subject | Effects driven by a mask (brightness or motion) instead of being everywhere |

The pixel and dither treatment is about 80% of the look. Get that right first, and every other layer passes through it and looks like it belongs.

## Architecture

```
drawings/
  index.html            launcher: a list of studies
  src/core/
    stage.js            renderer, output size per aspect, fullscreen-pass helpers, seeded RNG
    source.js           input: demo scene, video or image (drag and drop), webcam
    look.js             the shared post pass: grade → pixel grid → bloom → dither → palette
    studio.js           harness: GUI, presets, keys, HUD, A/B, record, layers
    layer-p5.js         wraps a p5 sketch as a layer over the footage
    presets.js          built-in JSON presets plus ones saved in the browser
    record.js           MediaRecorder takes (MP4/WebM)
  studies/
    01-look/            index.html, main.js, notes.md
    02-spores/          first p5 layer
  presets/01-look/      saved settings you like, one JSON file per preset
  media/                your clips (gitignored)
```

**Stack:** Vite (Node) + three.js for footage and the shared look + p5.js for drawn layers + lil-gui. Each study is a p5 sketch layered over the footage before the look. `look.js` is shared, so changing the palette or the dither changes every study at once.

**Output:** Default to the clip's own shape (no crop). 9:16 (1080×1920), 4:5, 1:1 and 16:9 are there when a crop is wanted.

## The studies (sketch menu)

Each one is small, has 4–8 knobs, and can run over any clip.

1. **Look**: footage only, through the pixel grid, dither, palette, and bloom. Knobs: pixel size, Bayer 4/8 vs blue noise, palette, bloom threshold and strength, contrast.
2. **Spores**: motes rising from bright areas of the video. Knobs: density, drift and curl, lifespan, flicker, colour.
3. **Bloom-grow**: click or tap to sprout a glowing plant that unfurls over N seconds. Knobs: branching, leaf shape, growth curve, glow ramp.
4. **Leaf fall**: tumbling sprites with flutter physics that catch the light as they flip.
5. **Motion-reactive**: frame differencing on the video, so particles or glow appear only where something moves. This is the "adds to the content" piece.
6. **Edge light**: Sobel edges of the footage become thin pixel outlines that glow for a beat and then fade.
7. **Dither dissolve**: a transition between two clips where the dither threshold sweeps. Good for reel cuts.
8. **Audio pulse** (later): bloom and spawn rate follow an audio track's envelope.

## Phases

| Phase | Goal | Done when |
|---|---|---|
| **0. Harness** | Canvas, video drop-in, low-res target, GUI, record button | You can drop a clip in and record a 5 s webm |
| **1. The look** | Study 01 until the stills feel like the reference | 3+ saved presets you like (for example "forest", "cold", "ember") |
| **2. Life layers** | Studies 02–04 | Each one looks native inside the look, not pasted on top |
| **3. Content-aware** | Studies 05–06 | Effects follow what's in the footage |
| **4. Reel tools** | Study 07, export at 1080×1920 at 30/60 fps, frame-accurate PNG sequence | A 10 s clip renders cleanly into your editor |

## How to iterate

- **Change one knob at a time, then save the preset.** Name presets for the feeling, not the numbers.
- **Seeded randomness**: every study takes a seed, so a happy accident can be reproduced.
- **A/B toggle** (`space`) switches between the raw clip and the treated one, so you can judge whether the treatment adds to the content.
- **Keep a notes log** in each study's folder: what you tried, what felt off, what to try next.
- **Contact sheet export**: a key renders the current study with 9 random seeds in a grid, so you can pick the good ones quickly.

## Open questions

- Footage: your own clips, or start with stills or webcam?
- Interaction in the final reel: is "interactive" a way to perform the take live (you drag and click while recording), or should it be purely generative on playback?
- Palette: match the reference's night-forest greens, or build your own per project?
