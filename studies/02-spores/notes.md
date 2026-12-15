# 02 · spores — notes

## 2026-12-14 · person tracking
- MediaPipe selfie segmenter + pose lite, in a worker: drawing stays at 60 fps, tracking runs ~25–30 fps on the 4K clips.
- New birth modes: body, outline, hands. *Flow around body* pushes spores out to the outline; *hands sweep* drags them along with moving hands.
- `aura` preset: spores off the outline, hidden over the body (mask: not person). Reads well on the mirror clip; additive glow is weak over the bright wall.
- The selfie model calls the cat close-up "person 85%". Fixed by Tracking → subject: cat (DeepLab v3, ~30 fps in the worker).
- `cat-aura`: outline spores around the cat. In tight close-ups the cat fills the frame, so 'not subject' hides almost everything; works when the cat is partly in shot.

## 2026-12-14 · reacting to the video, clean footage
- Footage is no longer filtered; only the spores get the look (crisp pixel sprites + dithered halo).
- Spores are born from light, motion or both. More movement in the shot = more spores, and motion under a spore stirs it.
- First pass had a faint dot grid over the whole frame from low-level glow; glow under ~0.04 is now dropped.
- Layer panel: amount, scale, mask (light / dark / motion / paint).
- Try next: motion *direction* (spores pushed along the way things move) instead of a random shove.

## 2026-12-14
- First pass: spores emit from bright footage (probe), rise on a noise field, press/drag to release, hover repels.
