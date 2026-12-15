// p5's friendly-error messages fetch a translation file when p5 loads, falling back to a
// CDN. Seed p5's own cache with the copy that ships in node_modules so the app never goes
// online (and the console stays free of 404s). Must be imported before 'p5'.
import en from '../../node_modules/p5/translations/en/extracted.json';
import pkg from '../../node_modules/p5/package.json';

try {
  localStorage.setItem(`${navigator.language}-${pkg.version}`, JSON.stringify(en));
} catch {
  // storage unavailable: p5 will just try to fetch, which is harmless
}
