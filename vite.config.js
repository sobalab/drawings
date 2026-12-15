import { resolve } from 'node:path';
import { readdirSync, existsSync } from 'node:fs';
import { defineConfig } from 'vite';

// Every studies/<name>/index.html becomes its own page.
const studies = readdirSync(resolve(import.meta.dirname, 'studies'))
  .filter((d) => existsSync(resolve(import.meta.dirname, 'studies', d, 'index.html')))
  .map((d) => [d, resolve(import.meta.dirname, 'studies', d, 'index.html')]);

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: { main: resolve(import.meta.dirname, 'index.html'), ...Object.fromEntries(studies) },
    },
  },
});
