/*
 * Stock / Custom: the switch that sits right above the small effect pictures on the Lighting tab.
 *
 *   Stock   the effects built into the keyboard (the pictures that were always there).
 *   Custom  lighting effects made in this app. Their pictures take the place of the stock ones, in the same block.
 *
 * Only the effect pictures change. The Effect title, Brightness, Speed, Direction, Colour and the F75 Max / HE screen cards stay
 * exactly where they are in both modes. The switch is not a bar for the whole page.
 *
 * It works on every keyboard (F75, F75 Pro, F87, F75 Max, F75 HE). Each effects grid on the Lighting tab gets one with
 * mount(grid): the F75 page's grid is mounted right here, and max-ui.js mounts the Max / HE grid every time it builds its page.
 * mount() puts the switch before the grid, the custom pictures after it and hides the grid's own note while Custom is on.
 * All mounted switches follow the same saved choice.
 *
 * Adding a custom effect later is one call, and every mounted block draws its picture:
 *
 *   AulaCustomFx.add({
 *     id: 'aurora',                 // unique
 *     name: 'Aurora',               // the picture's title
 *     tag: 'Multicolour',           // optional small line under the title
 *     info: 'Slow green waves.',    // optional tooltip
 *     draw(canvas) {},              // optional: paints the picture (224 x 76)
 *     select() {},                  // runs when the picture is picked
 *   });
 */
(() => {
  'use strict';

  const KEY = 'aula.fxSource';
  const SOURCES = ['stock', 'custom'];
  const LABELS = {
    stock: { text: 'Stock', title: 'The keyboard’s own lighting effects' },
    custom: { text: 'Custom', title: 'Lighting effects made in this app' },
  };

  const host = window.aulaHost;
  const preview = window.AULA_PREVIEW || null; // the small live pictures on the "Which UI do you want to use?" cards: no saving, always Stock

  // ---------------------------------------------------------------- saved choice
  function load() {
    if (preview) return 'stock';
    let raw = null;
    try {
      if (host && host.loadMemory) raw = (host.loadMemory() || {})[KEY] ?? null;
    } catch (_) {
      raw = null;
    }
    if (raw == null) {
      try {
        raw = localStorage.getItem(KEY);
      } catch (_) {
        raw = null;
      }
    }
    return SOURCES.includes(raw) ? raw : 'stock';
  }

  function save(value) {
    if (preview) return;
    try {
      if (host && host.setMemory) host.setMemory(KEY, value);
    } catch (_) {
      /* not remembered: the choice still applies for this run */
    }
    try {
      localStorage.setItem(KEY, value);
    } catch (_) {
      /* no localStorage */
    }
  }

  let source = load();
  const effects = []; // the custom effects, in the order they were added
  let mounts = []; // one per effects grid: { grid, note, bar, seg, list, empty, tiles }
  let picked = null; // id of the custom effect that was picked last
  const watchers = []; // called with the new source whenever Stock / Custom changes (a custom effect's own controls follow it)

  // ---------------------------------------------------------------- the switch
  const buttons = (m) => Array.from(m.seg.querySelectorAll('.seg-btn'));

  /** Shows the stock pictures or the custom ones in one block, and moves the switch's pill. */
  function sync(m) {
    const custom = source === 'custom';
    m.grid.hidden = custom;
    if (m.note) m.note.hidden = custom;
    m.list.hidden = !custom;
    m.empty.hidden = !custom || effects.length > 0;
    const i = SOURCES.indexOf(source);
    m.seg.style.setProperty('--i', String(i));
    buttons(m).forEach((b, n) => {
      const on = n === i;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1; // one stop in the tab order, the arrow keys move inside the switch
    });
  }

  function setSource(next) {
    if (!SOURCES.includes(next) || next === source) return false;
    source = next;
    save(source);
    mounts = mounts.filter((m) => m.grid.isConnected); // an earlier build of the Max / HE page leaves its block behind
    mounts.forEach(sync);
    for (const f of watchers) {
      try {
        f(source);
      } catch (_) {
        /* one watcher failing must not stop the switch */
      }
    }
    return true;
  }

  function buildSwitch(m) {
    const seg = document.createElement('div');
    seg.className = 'seg seg-2 fx-source';
    seg.style.setProperty('--n', '2');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', 'Lighting effects to show');
    for (const s of SOURCES) {
      const b = document.createElement('button');
      b.className = 'seg-btn';
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', 'false');
      b.dataset.source = s;
      b.title = LABELS[s].title;
      b.textContent = LABELS[s].text;
      b.addEventListener('click', () => setSource(s));
      seg.append(b);
    }
    seg.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      if (!step) return;
      // Arabic runs right to left: the left arrow goes to the next one there
      const rtl = document.documentElement.dir === 'rtl' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') ? -1 : 1;
      const n = Math.max(0, Math.min(SOURCES.length - 1, SOURCES.indexOf(source) + step * rtl));
      if (setSource(SOURCES[n])) buttons(m)[n].focus();
      e.preventDefault();
    });
    // Hold and drag on the switch, like the other pill controls (dragseg.js)
    if (window.AulaDragSeg) window.AulaDragSeg.attach(seg, { pick: (i) => setSource(SOURCES[i]) });
    return seg;
  }

  // ---------------------------------------------------------------- the custom pictures
  function renderList(m) {
    m.list.textContent = '';
    m.tiles.clear();
    effects.forEach((e, n) => {
      const c = document.createElement('canvas');
      c.width = 224;
      c.height = 76;
      c.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'effect-name';
      const nameText = document.createElement('span');
      nameText.textContent = e.name;
      name.append(nameText);
      const tag = document.createElement('span');
      tag.className = 'effect-tag';
      tag.textContent = e.tag || '';
      const b = document.createElement('button');
      b.className = 'effect';
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', e.id === picked ? 'true' : 'false');
      b.dataset.id = e.id;
      b.style.setProperty('--n', String(n));
      if (e.info) b.title = e.info;
      b.append(c, name, tag);
      b.addEventListener('click', () => pick(e.id));
      m.list.append(b);
      m.tiles.set(e.id, { b, c, e });
      if (typeof e.draw === 'function') {
        try {
          e.draw(c);
        } catch (_) {
          /* a picture that fails to draw leaves the tile plain */
        }
      }
    });
    sync(m);
  }

  function pick(id) {
    const e = effects.find((x) => x.id === id);
    if (!e) return false;
    picked = id;
    for (const m of mounts) for (const [k, t] of m.tiles) t.b.setAttribute('aria-checked', k === id ? 'true' : 'false');
    if (typeof e.select === 'function') e.select();
    return true;
  }

  /** Adds a custom effect. Returns false when it has no id or name, or the id is taken. */
  function add(e) {
    if (!e || !e.id || !e.name || effects.some((x) => x.id === e.id)) return false;
    effects.push(e);
    mounts.forEach(renderList);
    return true;
  }

  // ---------------------------------------------------------------- putting it on a page
  /**
   * Puts the switch above an effects grid and the custom pictures under it. Safe to call again for the same grid.
   * The grid must already be inside its block (it needs a parent). Its note (the .note that follows it) is hidden while Custom is on.
   */
  function mount(grid) {
    if (!grid || !grid.parentNode) return false;
    if (mounts.some((m) => m.grid === grid)) return true;
    mounts = mounts.filter((m) => m.grid.isConnected);

    const m = { grid, note: null, bar: null, seg: null, list: null, empty: null, tiles: new Map() };
    const next = grid.nextElementSibling;
    if (next && next.classList.contains('note')) m.note = next;

    m.seg = buildSwitch(m);
    m.bar = document.createElement('div');
    m.bar.className = 'fx-source-bar';
    m.bar.append(m.seg);

    m.list = document.createElement('div');
    m.list.className = 'effects fx-custom-list';
    m.list.setAttribute('role', 'radiogroup');
    m.list.setAttribute('aria-label', 'Custom lighting effect');

    m.empty = document.createElement('p');
    m.empty.className = 'note';
    m.empty.textContent = 'No custom effects yet. The ones you add will show here.';

    grid.before(m.bar);
    grid.after(m.list, m.empty);
    mounts.push(m);
    renderList(m);
    return true;
  }

  // the F75 pages' own effects grid (index.html: #effects)
  mount(document.getElementById('effects'));

  window.AulaCustomFx = {
    mount,
    source: () => source,
    setSource,
    onSource: (fn) => {
      if (typeof fn === 'function') watchers.push(fn);
    },
    add,
    pick,
    effects: () => effects.slice(),
  };
})();
