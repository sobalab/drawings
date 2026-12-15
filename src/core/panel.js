// Helpers that make the lil-gui settings panel easier to read and use:
//  - sections with a colour (what kind of thing they change) and a one-line description
//  - help text for every control, shown in a strip at the bottom of the panel on hover
//  - "simple" / "all" view: rarely needed controls are marked advanced and hidden in simple
//  - a ↺ on each section that puts its values back to the current preset
//  - sections remember whether they were open

/**
 * Tones: what a section changes.
 *   footage  your clip (framing only; it is never filtered)
 *   drawing  the generative layer: what's drawn, how strong, where
 *   track    MediaPipe tracking
 *   look     the pixel / dither / glow treatment of the drawing
 *   output   presets, recording
 */

export function createPanel(gui, { id, getDefaults, onReset }) {
  const openKey = `drawings:${id}:panel-open`;
  const viewKey = 'drawings:panel-view';
  let openState = {};
  try { openState = JSON.parse(localStorage.getItem(openKey)) ?? {}; } catch { /* fresh */ }

  const root = gui.domElement;
  root.classList.add('panel');

  // ---- top bar: simple / all, collapse all ----
  const bar = document.createElement('div');
  bar.className = 'panel-bar';
  bar.innerHTML = `
    <div class="seg" role="radiogroup" aria-label="How many controls to show">
      <button data-view="simple" role="radio">Simple</button>
      <button data-view="all" role="radio">All</button>
    </div>
    <button class="collapse" title="Close every section">Collapse all</button>`;
  gui.$children.prepend(bar);
  const setView = (v) => {
    document.body.dataset.panelView = v;
    localStorage.setItem(viewKey, v);
    bar.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.view === v)));
  };
  setView(localStorage.getItem(viewKey) ?? 'simple');
  bar.addEventListener('click', (e) => {
    const v = e.target.closest('[data-view]')?.dataset.view;
    if (v) setView(v);
    if (e.target.closest('.collapse')) gui.foldersRecursive().forEach((f) => f.close());
  });

  // ---- help strip: says what the hovered control does ----
  const help = document.createElement('div');
  help.className = 'panel-help';
  const idle = 'Point at a control to see what it does.';
  help.textContent = idle;
  root.append(help);
  root.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-help]');
    help.textContent = el ? el.dataset.help : idle;
    help.classList.toggle('on', !!el);
  });
  root.addEventListener('mouseleave', () => { help.textContent = idle; help.classList.remove('on'); });

  gui.onOpenClose((f) => {
    if (f === gui || !f._title) return;
    openState[f._title] = !f._closed;
    localStorage.setItem(openKey, JSON.stringify(openState));
  });

  /**
   * A top-level (or nested) section.
   * @param {object} o
   * @param {string} o.tone     footage | drawing | track | look | output
   * @param {string} [o.desc]   one line under the title
   * @param {boolean} [o.open]  open the first time (afterwards it remembers)
   * @param {boolean} [o.advanced] hide the whole section in simple view
   * @param {boolean} [o.reset] show a ↺ that restores this section from the preset
   */
  function section(parent, title, { tone, desc, open = false, advanced = false, reset = true } = {}) {
    const f = parent.addFolder(title);
    f.domElement.dataset.tone = tone;
    if (advanced) f.domElement.classList.add('adv');
    if (desc) {
      const d = document.createElement('div');
      d.className = 'panel-desc';
      d.textContent = desc;
      f.$children.prepend(d);
    }
    if (reset) {
      const r = document.createElement('span');
      r.className = 'panel-reset';
      r.textContent = '↺';
      r.title = `Put "${title}" back to the preset's values`;
      r.dataset.help = `↺ puts every value in "${title}" back to how the current preset has it.`;
      r.addEventListener('click', (e) => {
        e.stopPropagation();
        const defaults = getDefaults();
        for (const c of f.controllersRecursive()) {
          if (c.property in defaults && typeof defaults[c.property] !== 'object') c.setValue(defaults[c.property]);
        }
        onReset?.();
      });
      f.$title.append(r);
    }
    const remembered = openState[title];
    if (remembered === undefined ? !open : !remembered) f.close();
    return f;
  }

  /** Attach help (and optionally mark advanced) to a controller. Returns the controller. */
  function tip(ctrl, text, { advanced = false } = {}) {
    ctrl.domElement.dataset.help = text;
    if (advanced) ctrl.domElement.classList.add('adv');
    return ctrl;
  }

  return { section, tip, setView };
}
