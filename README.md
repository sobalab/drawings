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
- **Your footage stays as shot.** Only drawn layers (spores, …) get the pixel grid, dither, palette and glow; they're blended over the clean, full-resolution clip. *Frame → filter footage too* treats the footage as well, if you ever want that.
- **Layer panel** (studies with a drawn layer):
  - *amount* tones the drawing down.
  - *scale* sizes what's drawn.
  - *mask* limits where it shows: over *light* or *dark* parts of the footage, where it *moves*, or where you *paint*.
  - Press `M` to paint: drag hides, alt-drag (or *brush → show*) brings it back. *Show mask* tints hidden areas red. The painted mask lasts until you reload.
- **The settings panel** (right): sections are colour-coded by what they change.
  - Blue *Clip*: your video and its framing.
  - Green *Spores* and *Strength & where it shows*: the drawing.
  - Cyan *Tracking*.
  - Amber *Pixel look*: grid, glow, dither, colours.
  - Off-white *Preset* / *Record*.
  - Point at any control and the strip at the bottom says what it does.
  - *Simple* shows the controls you'll use most; *All* shows everything.
  - ↺ on a section title puts that section back to the preset.
  - Controls that don't apply right now are hidden (for example *cut-off* when drawings show everywhere).
- **Footage is never cropped by default:** *Frame → aspect* starts on *source*, so the frame takes the clip's own shape. Pick 9:16 / 4:5 / 1:1 only when you want a crop for a reel.
- **Drawings are accents:**
  - Every preset starts at about 75% strength (*Strength & where it shows → strength*), with low spawn rates and a *most at once* ceiling.
  - Spawning eases off in close-ups.
  - "Bright spots" and "movement" mean brighter, or moving more, than the rest of the shot, so a bright room or a shaky camera doesn't light up everywhere.
- **Keep face clear** (on by default): drawings fade out over a person's face, found by tracking. Press `T` to see the clear zone (dashed outline).
- **Tracking** (MediaPipe, runs locally): *Tracking → tracking on*, or it turns on by itself when a mask or spore mode needs it.
  - *subject*: **person** (a sharp person mask plus 33 body points), or **cat**, **dog**, **pet** or **anything** (DeepLab v3; a mask only, no body points; loads the first time you pick one).
  - Press `T` to see the mask and skeleton drawn over the frame; the overlay never gets recorded.
  - Layer → mask *subject* / *not subject* keeps drawings on, or around, whatever is tracked.
  - Runs in a background worker, so drawing stays at full frame rate. Results (~25–30 a second) are eased toward every drawn frame, so the mask and body points glide rather than step. The models are in `src/models/` and load the first time tracking is used.
  - The person mask is a "selfie" model: it can mistake a close-up pet for a person. Pick *cat* for cat footage.
- **Glow on everyday footage:** raise *Bloom → adaptive* so only what is brighter than its surroundings glows (eyes, glints, lamps), instead of every bright wall. The `everyday`, `night-glow` and `warm` presets are tuned this way.
- **Switching studies:** click a tab at the top left, or press `1`–`9`. The clip you loaded comes with you and keeps playing from the same moment. It's remembered across reloads too, until you pick *demo scene* or *webcam*.
- **Edited videos (many shots, music):** a timeline sits under the canvas for any video: play/pause, scrub, *loop shot*, and *sound on/off* (what you hear while working).
  - Cuts are found as the video plays and marked as ticks on the timeline. They are remembered for that file, so after one play-through you can jump straight between shots.
  - At a cut, the motion trail and tracking start over, so a cut never sets off a burst and the outline doesn't slide from one shot to the next. *Spores → at a cut* fades the old spores out (default), clears them, or lets them carry on.
  - A cut means the picture changes a lot and its lights and darks no longer line up. That catches jump cuts, but not exposure jumps, flashes or a shaky camera.
  - `←` `→` jump to the previous / next cut, `shift ←` `→` step one frame, `L` loops the shot you're in.
- **Keys:** `space` raw / treated · `P` play / pause · `0` restart · `[` `]` pixel size · `R` record · `S` still PNG · `H` hide UI · `← →` cuts · `L` loop shot
- **Presets:** *save as…* keeps a preset in this browser (marked ★). *export json* downloads it. Drop the file into `presets/<study>/` and commit it, and it becomes a built-in preset.
- Your current tweaks survive a reload.
- **Recording:** MP4 (H.264) where the browser supports it, otherwise WebM. Output matches the frame: by default the clip's own shape (1920×1080 for your 4K clips, long side 1920), or 1080×1920 if you pick 9:16. With a video loaded, *whole video, start to end* (on by default) rewinds it, records it once through and stops at the end. *with sound* includes the clip's audio (MP4 with AAC). Turn *whole video* off to record a set number of seconds instead; 0 means until you press `R` again. Frames are captured live, so keep the tab in front while it records.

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

Copy `studies/02-spores/`, change the sketch, and add it to `src/core/studies.js` so it gets a tab and a number key. A layer is a normal p5 instance-mode sketch (`p.setup`, `p.draw`) that gets a `ctx`:

| `ctx.` | what |
|---|---|
| `params` | the study's settings (look + your own knobs from `addControls`) |
| `time`, `dt` | seconds; use `dt` for motion so recordings match playback |
| `pointer` | `{ x, y, inside, down, pressed, released }` in frame pixels |
| `brightness(x, y)` | footage brightness 0..1 at a frame pixel |
| `colorAt(x, y)` | footage colour `[r, g, b]` at a frame pixel |
| `motion(x, y)` | how much the footage is moving there, 0..1 (held briefly, so it trails) |
| `motionLevel` | overall movement in the shot, 0..1 |
| `params.layerScale` | the Layer → scale knob; multiply your sizes by it |
| `person.mask(x, y)` | how much a person is there, 0..1 (when tracking is on) |
| `person.randomPoint(onEdge)` | a random point inside the person, or on their outline; `null` if nobody's there |
| `person.pose`, `person.point('leftWrist')`, `person.hands()` | body points `{x, y, v, vx, vy}` in frame px |
| `person.present`, `person.coverage` | whether the subject is in frame, and how much of it |
| `person.subject` | what's tracked: person, cat, dog, pet or anything (masks work for all; pose only for person) |

To make a study turn tracking on by itself, pass `wantsTracking: (params) => …` to `createStudio`.

Don't call `createCanvas`: the canvas already exists at frame size. `p5Layer(sketch, { blend: 'add' | 'screen' | 'normal', interactive })` sets how the layer sits on the footage, and whether plain drags go to the sketch (shift-drag still pans).
