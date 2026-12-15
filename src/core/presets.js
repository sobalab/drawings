// Presets: built-in ones are JSON files in presets/<study>/ (committed to git);
// ones you save while iterating live in localStorage until you export them.

const clone = (o) => JSON.parse(JSON.stringify(o));

export class Presets {
  /**
   * @param {string} studyId
   * @param {Record<string, any>} globbed  result of import.meta.glob('/presets/<id>/*.json', { eager: true })
   * @param {object} defaults            full param set; presets are merged over it
   */
  constructor(studyId, globbed, defaults) {
    this.key = `drawings:${studyId}`;
    this.defaults = clone(defaults);
    this.builtin = {};
    for (const [path, mod] of Object.entries(globbed)) {
      const name = path.split('/').pop().replace(/\.json$/, '');
      this.builtin[name] = mod.default ?? mod;
    }
  }

  get local() {
    try {
      return JSON.parse(localStorage.getItem(`${this.key}:presets`)) ?? {};
    } catch {
      return {};
    }
  }

  names() {
    return [...Object.keys(this.builtin).sort(), ...Object.keys(this.local).sort().map((n) => `★ ${n}`)];
  }

  get(name) {
    const raw = name.startsWith('★ ') ? this.local[name.slice(2)] : this.builtin[name];
    if (!raw) return null;
    const merged = { ...clone(this.defaults), ...clone(raw) };
    // palettes always carry 8 slots so the colour pickers have somewhere to write
    merged.palette = [...merged.palette, ...this.defaults.palette].slice(0, this.defaults.palette.length);
    return merged;
  }

  isLocal(name) {
    return name.startsWith('★ ');
  }

  saveLocal(name, params) {
    const all = this.local;
    all[name] = clone(params);
    localStorage.setItem(`${this.key}:presets`, JSON.stringify(all));
    return `★ ${name}`;
  }

  deleteLocal(name) {
    const all = this.local;
    delete all[name.replace(/^★ /, '')];
    localStorage.setItem(`${this.key}:presets`, JSON.stringify(all));
  }

  // The working state survives reloads so you never lose a tweak.
  saveLast(presetName, params) {
    localStorage.setItem(`${this.key}:last`, JSON.stringify({ presetName, params }));
  }

  loadLast() {
    try {
      return JSON.parse(localStorage.getItem(`${this.key}:last`));
    } catch {
      return null;
    }
  }

  download(name, params) {
    const blob = new Blob([JSON.stringify(params, null, 2) + '\n'], { type: 'application/json' });
    downloadBlob(blob, `${name.replace(/^★ /, '').replace(/[^\w-]+/g, '-')}.json`);
  }
}

export function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
