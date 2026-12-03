'use strict';

/*
 * Stock / Custom: the switch that sits right above the small effect pictures on the Lighting tab. It is not a bar for the whole page:
 * it belongs to the Effect block (the F75 page's #effects grid, and the F75 Max / HE grid that max-ui.js builds), and it only swaps
 * that grid for the custom pictures. Everything else on the Lighting page stays as it is in both modes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('src/index.html');
const css = read('src/css/custom-fx.css');
const code = read('src/js/custom-fx.js');
const maxUi = read('src/js/max-ui.js');
const app = read('src/js/app.js');

// ---- a tiny page, just enough for custom-fx.js
function makeEl(tag = 'div', extra = {}) {
  let text = '';
  const el = {
    tag,
    hidden: false,
    dataset: {},
    style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
    attrs: {},
    children: [],
    listeners: {},
    className: '',
    tabIndex: 0,
    parentNode: null,
    isConnected: true,
    get textContent() { return text; },
    set textContent(v) { text = v; if (v === '') this.children.length = 0; },
    get nextElementSibling() {
      const p = this.parentNode;
      return p ? p.children[p.children.indexOf(this) + 1] || null : null;
    },
    classList: { contains: (c) => el.className.split(/\s+/).includes(c) },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); },
    append(...n) { for (const c of n) { c.parentNode = this; this.children.push(c); } },
    before(...n) { const p = this.parentNode; for (const c of n) c.parentNode = p; p.children.splice(p.children.indexOf(this), 0, ...n); },
    after(...n) { const p = this.parentNode; for (const c of n) c.parentNode = p; p.children.splice(p.children.indexOf(this) + 1, 0, ...n); },
    querySelectorAll(sel) { return sel === '.seg-btn' ? this.children.filter((c) => c.className === 'seg-btn') : []; },
    focus() { el.focused = true; },
    ...extra,
  };
  return el;
}

/** An Effect block as the pages build it: the effects grid, then the grid's own note. */
function makeBlock(id) {
  const block = makeEl('div');
  block.className = 'block';
  const grid = makeEl('div');
  grid.className = 'effects';
  grid.id = id;
  const note = makeEl('p');
  note.className = 'note';
  block.append(grid, note);
  return { block, grid, note };
}

function boot({ saved = null, preview = null } = {}) {
  const f75 = makeBlock('effects');
  const store = new Map(saved ? [['aula.fxSource', saved]] : []);
  const doc = {
    documentElement: { dir: 'ltr' },
    getElementById: (id) => (id === 'effects' ? f75.grid : null),
    createElement: (tag) => makeEl(tag),
  };
  const win = { aulaHost: null, AULA_PREVIEW: preview, AulaDragSeg: null };
  const ctx = {
    window: win,
    document: doc,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
  };
  vm.runInNewContext(code, ctx);
  const parts = (b) => {
    const [bar, , list, empty] = b.block.children;
    return { bar, seg: bar.children[0], btns: bar.children[0].children, list, empty };
  };
  return { fx: win.AulaCustomFx, f75, parts, store, doc, makeBlock };
}

// ---- where it sits in the page
test('the old page-wide bar and the separate Custom page are gone from index.html', () => {
  assert.ok(!html.includes('id="fxSourceBar"'), 'no bar between the keyboard picture and the pages');
  assert.ok(!html.includes('id="customFx"'), 'no second page for Custom');
  assert.ok(html.includes('href="css/custom-fx.css"'));
  assert.ok(html.includes('src="js/custom-fx.js"'));
  assert.ok(html.indexOf('js/custom-fx.js') < html.indexOf('js/app.js'), 'it loads before app.js');
});

test('the F75 page gets the switch above its effects grid, the custom pictures under it, and the grid’s note after those', () => {
  const t = boot();
  const names = t.f75.block.children.map((c) => c.className);
  assert.deepEqual(names, ['fx-source-bar', 'effects', 'effects fx-custom-list', 'note', 'note']);
  assert.equal(t.f75.block.children[1], t.f75.grid, 'the grid is still where it was, right under the switch');
  assert.equal(t.f75.block.children[4], t.f75.note, 'the grid’s own note comes last');
  const p = t.parts(t.f75);
  assert.equal(p.seg.attrs.role, 'radiogroup');
  assert.deepEqual(Array.from(p.btns, (b) => [b.dataset.source, b.textContent]), [['stock', 'Stock'], ['custom', 'Custom']]);
  assert.equal(p.seg.className, 'seg seg-2 fx-source', 'a plain .seg, so every look and the drag-to-pick treat it like the other pills');
});

test('the F75 Max / HE page mounts its own grid right after it builds the Effect block', () => {
  const i = maxUi.indexOf("el('p', { class: 'note', id: 'mxEffNote' })");
  const j = maxUi.indexOf('window.AulaCustomFx.mount(refs.effects)');
  const k = maxUi.indexOf('const controlsGroup');
  assert.ok(i > 0 && j > i && j < k, 'mounted between the Effect block and the lighting controls');
});

test('nothing else on the page knows about the switch: no page-wide hook in app.js, no page rules in the style sheet', () => {
  assert.ok(!/AulaCustomFx|\bCFX\b/.test(app), 'app.js has no hook');
  assert.ok(!/dataset\.fx|\.panels|\.shell/.test(code), 'the script only touches the blocks it is mounted in');
  assert.ok(!/\.panels|\.shell|data-fx|#maxRoot|fx-page/.test(css), 'the style sheet has no page-wide rules');
});

// ---- the switch
test('it starts on Stock: the grid and its note show, the custom pictures do not', () => {
  const t = boot();
  const p = t.parts(t.f75);
  assert.equal(t.fx.source(), 'stock');
  assert.equal(t.f75.grid.hidden, false);
  assert.equal(t.f75.note.hidden, false);
  assert.equal(p.list.hidden, true);
  assert.equal(p.empty.hidden, true);
  assert.equal(p.seg.style.props['--i'], '0');
  assert.deepEqual(Array.from(p.btns, (b) => b.getAttribute('aria-checked')), ['true', 'false']);
  assert.deepEqual(Array.from(p.btns, (b) => b.tabIndex), [0, -1]);
});

test('Custom swaps only the grid, its note and the custom pictures; Stock puts them back', () => {
  const t = boot();
  const p = t.parts(t.f75);
  assert.equal(t.fx.setSource('custom'), true);
  assert.equal(t.f75.grid.hidden, true);
  assert.equal(t.f75.note.hidden, true);
  assert.equal(p.list.hidden, false);
  assert.equal(p.empty.hidden, false, 'no custom effects yet: the note says so');
  assert.equal(p.bar.hidden, false, 'the switch itself always stays');
  assert.equal(p.seg.style.props['--i'], '1');
  assert.deepEqual(Array.from(p.btns, (b) => b.getAttribute('aria-checked')), ['false', 'true']);
  assert.equal(t.fx.setSource('custom'), false, 'picking what is already picked changes nothing');
  assert.equal(t.fx.setSource('nonsense'), false);
  p.btns[0].listeners.click[0]();
  assert.equal(t.fx.source(), 'stock');
  assert.equal(t.f75.grid.hidden, false);
  assert.equal(t.f75.note.hidden, false);
  assert.equal(p.list.hidden, true);
});

test('a second block (the F75 Max / HE grid) gets its own switch and follows the same choice; mounting twice adds nothing', () => {
  const t = boot();
  const mx = t.makeBlock('mxEffects');
  assert.equal(t.fx.mount(mx.grid), true);
  assert.equal(t.fx.mount(mx.grid), true);
  assert.equal(mx.block.children.length, 5, 'one switch and one list, however many times it is mounted');
  t.fx.setSource('custom');
  assert.equal(mx.grid.hidden, true);
  assert.equal(mx.note.hidden, true);
  assert.equal(t.f75.grid.hidden, true, 'the other block follows');
  const loose = makeEl('div');
  assert.equal(t.fx.mount(loose), false, 'a grid that is not inside a block yet cannot be mounted');
  assert.equal(t.fx.mount(null), false);
});

test('a new block opens on the saved choice, and a block left behind by an earlier build is dropped', () => {
  const t = boot({ saved: 'custom' });
  assert.equal(t.f75.grid.hidden, true, 'the F75 page opens on Custom');
  const old = t.makeBlock('mxEffects');
  t.fx.mount(old.grid);
  old.grid.isConnected = false; // the Max / HE page was rebuilt
  const fresh = t.makeBlock('mxEffects');
  t.fx.mount(fresh.grid);
  assert.equal(fresh.grid.hidden, true, 'the new block opens on Custom too');
  t.fx.setSource('stock');
  assert.equal(fresh.grid.hidden, false);
  assert.equal(old.grid.hidden, true, 'the dropped block is not touched any more');
});

test('the choice is remembered, and a preview card never saves or reads it', () => {
  const a = boot();
  a.fx.setSource('custom');
  assert.equal(a.store.get('aula.fxSource'), 'custom');
  assert.equal(boot({ saved: 'custom' }).fx.source(), 'custom');
  assert.equal(boot({ saved: 'nonsense' }).fx.source(), 'stock', 'an unknown value falls back to Stock');
  const p = boot({ saved: 'custom', preview: { lang: 'en' } });
  assert.equal(p.fx.source(), 'stock');
  p.fx.setSource('custom');
  assert.equal(p.store.get('aula.fxSource'), 'custom', 'the value that was there is left alone');
});

test('the arrow keys move between the two buttons, and left/right swap in right-to-left languages', () => {
  const t = boot();
  const p = t.parts(t.f75);
  const key = (k) => { const e = { key: k, prevented: false, preventDefault() { this.prevented = true; } }; p.seg.listeners.keydown[0](e); return e; };
  assert.equal(key('ArrowRight').prevented, true);
  assert.equal(t.fx.source(), 'custom');
  assert.equal(p.btns[1].focused, true, 'the focus follows');
  key('ArrowLeft');
  assert.equal(t.fx.source(), 'stock');
  assert.equal(key('Tab').prevented, false, 'other keys are left alone');
  t.doc.documentElement.dir = 'rtl';
  key('ArrowLeft');
  assert.equal(t.fx.source(), 'custom');
});

// ---- the custom effects
test('an effect added later gets a picture in every block, and the empty note goes', () => {
  const t = boot();
  const mx = t.makeBlock('mxEffects');
  t.fx.mount(mx.grid);
  t.fx.setSource('custom');
  const a = t.parts(t.f75);
  const b = t.parts(mx);
  assert.equal(a.empty.hidden, false);
  let selected = 0;
  let drawn = 0;
  assert.equal(t.fx.add({ id: 'aurora', name: 'Aurora', tag: 'Multicolour', draw: () => drawn++, select: () => selected++ }), true);
  assert.equal(t.fx.add({ id: 'aurora', name: 'Again' }), false, 'ids are unique');
  assert.equal(t.fx.add({ name: 'No id' }), false);
  assert.equal(t.fx.add(null), false);
  assert.equal(a.empty.hidden, true);
  assert.equal(b.empty.hidden, true);
  assert.equal(a.list.children.length, 1);
  assert.equal(b.list.children.length, 1);
  assert.equal(drawn, 2, 'each block paints its own picture');
  assert.equal(t.fx.pick('aurora'), true);
  assert.equal(selected, 1, 'select runs once, however many blocks show the picture');
  assert.equal(a.list.children[0].getAttribute('aria-checked'), 'true');
  assert.equal(b.list.children[0].getAttribute('aria-checked'), 'true');
  assert.equal(t.fx.pick('missing'), false);
});

test('a block mounted after an effect was added shows it at once', () => {
  const t = boot();
  t.fx.add({ id: 'aurora', name: 'Aurora' });
  const mx = t.makeBlock('mxEffects');
  t.fx.mount(mx.grid);
  assert.equal(t.parts(mx).list.children.length, 1);
  assert.equal(t.parts(mx).empty.hidden, true);
});

test('translations exist for the words the switch uses in Russian and Arabic', () => {
  for (const f of ['i18n-ru.js', 'i18n-ar.js']) {
    const s = read(`src/js/${f}`);
    for (const k of ['Stock', 'Custom', 'Lighting effects to show', 'Custom lighting effect', 'The keyboard’s own lighting effects', 'Lighting effects made in this app', 'No custom effects yet. The ones you add will show here.']) assert.ok(s.includes(`"${k}":`), `${f}: ${k}`);
  }
});
