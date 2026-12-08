'use strict';

/*
 * Liquid glass over the frosted window: while <html> carries .frost (js/frost.js, Windows' own acrylic behind the page) the glass is the
 * LIGHT kind (one plain blur, the tint and a lit edge): no SVG filters and no graphics-card canvas, which would paint an opaque backdrop
 * over the desktop. js/frost.js calls AulaGlass.syncFrost() when the window is frosted or made solid, and the glass moves between the
 * paints with its surfaces kept in place. glass.js is run here against the same tiny fake page as glass-gpu.test.js.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');

function loadGlass(saved, { frost = false, gpuFactory } = {}) {
  const classes = new Set(frost ? ['frost'] : []);
  const vars = new Map();
  const root = {
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    style: { setProperty: (k, v) => vars.set(k, v), removeProperty: (k) => vars.delete(k), getPropertyValue: (k) => vars.get(k) || '' },
  };
  const window = { aulaHost: null };
  if (gpuFactory) window.AulaGpuGlass = { create: gpuFactory };
  const ctx = {
    window,
    document: {
      documentElement: root,
      readyState: 'complete',
      body: { append() {} },
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({
        set innerHTML(_) {
          this.firstChild = { firstChild: { isConnected: true, append() {}, replaceChildren() {} } };
        },
      }),
    },
    localStorage: { getItem: () => (saved ? JSON.stringify(saved) : null) },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 0,
    setTimeout: () => 0,
    clearTimeout() {},
  };
  vm.runInNewContext(src('js', 'glass.js'), ctx);
  return { G: window.AulaGlass, classes, vars, window };
}

const fakeRenderer = () => {
  const r = { created: 0, destroyed: 0 };
  r.make = () => {
    r.created++;
    return { set() {}, remove() {}, kick() {}, invalidate() {}, ready: () => true, stats: () => ({}), destroy: () => { r.destroyed++; } };
  };
  return r;
};

test('glass over a frosted window from the first paint: light glass, and the graphics card is not started', () => {
  const r = fakeRenderer();
  const { G, classes, vars } = loadGlass({ style: 'glass' }, { frost: true, gpuFactory: r.make });
  assert.strictEqual(G.gpuActive(), false, 'no canvas over the desktop');
  assert.strictEqual(r.created, 0);
  assert.ok(classes.has('glass-normal'), 'the light paint of glass-normal.css');
  assert.ok(!classes.has('glass-gpu'));
  assert.ok(vars.has('--ag-filter'), 'one plain blur for every surface');
});

test('glass on a solid window keeps the graphics card, and the frost switch moves it to light glass and back', () => {
  const r = fakeRenderer();
  const { G, classes, window } = loadGlass({ style: 'glass' }, { gpuFactory: r.make });
  assert.strictEqual(G.gpuActive(), true);
  assert.ok(!classes.has('glass-normal'));
  classes.add('frost'); // js/frost.js: the window is frosted
  G.syncFrost();
  assert.strictEqual(G.gpuActive(), false, 'the canvas is let go');
  assert.strictEqual(r.destroyed, 1);
  assert.ok(classes.has('glass-normal'));
  assert.ok(!classes.has('glass-gpu'));
  classes.delete('frost'); // and made solid again
  G.syncFrost();
  assert.strictEqual(G.gpuActive(), true, 'the graphics card draws it again');
  assert.ok(!classes.has('glass-normal'));
  assert.ok(classes.has('glass-gpu'));
  assert.ok(window.AulaGlass === G);
});

test('syncFrost does nothing while the glass is off, and the frost is remembered for when it goes on', () => {
  const r = fakeRenderer();
  const { G, classes } = loadGlass({ style: 'classic' }, { gpuFactory: r.make });
  classes.add('frost');
  G.syncFrost(); // Classic: no glass to repaint
  assert.strictEqual(r.created, 0);
  G.set(true); // the person picks Liquid glass over the frosted window
  assert.strictEqual(G.gpuActive(), false);
  assert.ok(classes.has('glass-normal'));
  classes.delete('frost');
  G.syncFrost();
  assert.strictEqual(G.gpuActive(), true);
});

test('Refraction 0 stays light with or without the frost', () => {
  const r = fakeRenderer();
  const saved = { style: 'glass', glass: { amount: 0 } };
  const { G, classes } = loadGlass(saved, { gpuFactory: r.make });
  assert.ok(classes.has('glass-normal'));
  classes.add('frost');
  G.syncFrost();
  assert.ok(classes.has('glass-normal'));
  classes.delete('frost');
  G.syncFrost();
  assert.ok(classes.has('glass-normal'), 'nothing to bend: still light');
  assert.strictEqual(r.created, 0);
});
