import { createStudio } from '../../src/core/studio.js';
import { DEFAULT_LOOK } from '../../src/core/look.js';

// Study 01: the look on its own. Footage → grade → pixel grid → bloom → dither → palette.
// No extra layers; this is where the shared treatment gets tuned.

createStudio({
  id: '01-look',
  title: '01 · look',
  defaults: { ...DEFAULT_LOOK, aspect: 'source' },
  presets: import.meta.glob('/presets/01-look/*.json', { eager: true }),
  defaultPreset: 'night-glow',
});
