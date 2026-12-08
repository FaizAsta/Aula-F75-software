// Light glass: Realistic glass with Refraction at 0 is painted with a plain blur and a painted light edge (css/glass-normal.css), in
// place of the per-surface bending filters. There is no separate "Normal" type of glass any more (it was removed, with its button in
// Settings > Theme > Liquid glass): Realistic is the only one. glass.js needs a browser, so it is run here against a tiny fake page;
// the stylesheet, the page and app.js are checked from their source.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function loadGlass(saved) {
  const classes = new Set();
  const vars = new Map();
  const root = {
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    style: { setProperty: (k, v) => vars.set(k, v), removeProperty: (k) => vars.delete(k), getPropertyValue: (k) => vars.get(k) || '' },
  };
  const window = { aulaHost: null };
  const ctx = {
    window,
    document: { documentElement: root, readyState: 'complete', body: null, addEventListener() {} },
    localStorage: { getItem: () => (saved ? JSON.stringify(saved) : null) },
    ResizeObserver: class { observe() {} unobserve() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 0,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(src('js', 'glass.js'), ctx);
  return { G: window.AulaGlass, classes, vars };
}

// Like loadGlass, but with just enough page for glass to build its SVG holder (a Realistic that bends), and timers that do not keep
// the test alive.
function loadGlassDom(saved) {
  const classes = new Set();
  const vars = new Map();
  const root = {
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    style: { setProperty: (k, v) => vars.set(k, v), removeProperty: (k) => vars.delete(k), getPropertyValue: (k) => vars.get(k) || '' },
  };
  const window = { aulaHost: null };
  const ctx = {
    window,
    document: {
      documentElement: root,
      readyState: 'complete',
      body: { append() {} },
      addEventListener() {},
      querySelectorAll: () => [],
      createElement: () => ({
        set innerHTML(_) {
          this.firstChild = { firstChild: { isConnected: true, append() {}, replaceChildren() {} } };
        },
      }),
    },
    localStorage: { getItem: () => null },
    ResizeObserver: class { observe() {} unobserve() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 0,
    setTimeout: (f, ms) => {
      const t = setTimeout(f, ms);
      if (t && t.unref) t.unref();
      return t;
    },
    clearTimeout,
  };
  ctx.localStorage.getItem = () => (saved ? JSON.stringify(saved) : null);
  vm.runInNewContext(src('js', 'glass.js'), ctx);
  return { G: window.AulaGlass, classes, vars };
}

// ---- glass.js

test('glass.js: there is one type of glass, Realistic: no type API is left, and a saved glassType is ignored', () => {
  const { G } = loadGlassDom({ style: 'glass', glassType: 'normal' });
  for (const gone of ['type', 'setType', 'cleanType', 'TYPES', 'DEFAULT_TYPE', 'NORMAL', 'normalBlur']) assert.strictEqual(G[gone], undefined, `${gone} is gone`);
  // an old saved 'normal' (what most people had: it was the default) is Realistic now, which bends: it is not light glass
  assert.strictEqual(G.isLight(), false);
  const js = src('js', 'glass.js');
  assert.ok(!/saved\.glassType/.test(js), 'the saved type is not read');
  assert.ok(!/type === 'normal'|type !== 'normal'|setType/.test(js), 'nothing in glass.js asks for a type');
});

test('glass.js: html carries glass-normal (the light paint) only while glass is on and Refraction is 0, so Classic and a bending Realistic never see it', () => {
  assert.strictEqual(loadGlass(null).classes.has('glass-normal'), false, 'Classic');
  assert.strictEqual(loadGlass({ style: 'classic', glass: { amount: 0 } }).classes.has('glass-normal'), false, 'Classic, whatever the sliders say');
  const light = loadGlass({ style: 'glass', glass: { blur: 2.5, bezel: 14, amount: 0, chroma: 30 } });
  assert.ok(light.classes.has('glass') && light.classes.has('glass-normal'));
  const bends = loadGlassDom({ style: 'glass' });
  assert.ok(bends.classes.has('glass') && !bends.classes.has('glass-normal'));
});

test('glass.js: set() puts the light paint on and takes it off with glass, and Classic leaves no blur on html', () => {
  const { G, classes, vars } = loadGlass({ style: 'classic', glass: { blur: 2.5, bezel: 14, amount: 0, chroma: 30 } });
  assert.strictEqual(classes.has('glass-normal'), false, 'still Classic: no glass-normal');
  G.set(true);
  assert.ok(classes.has('glass') && classes.has('glass-normal'));
  G.setParams({ blur: 3 }); // the fake page has no document.querySelectorAll, so the first paint is not run here: a setting is
  assert.strictEqual(vars.get('--ag-filter'), 'blur(3px)');
  G.set(false);
  assert.ok(!classes.has('glass') && !classes.has('glass-normal'), 'switching back to Classic removes both');
  assert.strictEqual(vars.has('--ag-filter'), false, 'Classic: the blur is gone from html');
});

test('glass.js: in light glass the Blur setting is the whole look: a point of the slider is a pixel of blur, 0 is clear, and it follows the slider', () => {
  const { G, classes, vars } = loadGlass({ style: 'glass', glass: { blur: 2.5, bezel: 14, amount: 0, chroma: 30 } });
  assert.ok(classes.has('glass-normal'));
  for (const b of [0, 2.5, 4, 9, G.LIMITS.blur[1]]) {
    G.setParams({ blur: b });
    assert.strictEqual(vars.get('--ag-filter'), `blur(${b}px)`);
  }
  G.setParams({ blur: G.LIMITS.blur[1] + 50 });
  assert.strictEqual(vars.get('--ag-filter'), `blur(${G.LIMITS.blur[1]}px)`, 'held to its limit');
});

test('glass.js: light glass builds nothing per surface: its flush only marks, before any filter, map or defs are made', () => {
  const js = src('js', 'glass.js');
  const flush = js.slice(js.indexOf('function flush()'), js.indexOf('function paint('));
  const lightBranch = flush.indexOf('isLight()');
  assert.ok(lightBranch > 0, 'flush has a light-glass branch');
  assert.ok(lightBranch < flush.indexOf('ensureDefs()'), 'the light branch comes before the filters are made');
  assert.ok(/markNormal\(el\)/.test(flush.slice(lightBranch, flush.indexOf('ensureDefs()'))));
  // start(): light glass does not build the SVG holder or warm up maps
  const start = js.slice(js.indexOf('function start()'), js.indexOf('function leaveRealistic'));
  assert.ok(/isLight\(\)\) applyNormal\(\);\s*else ensureDefs\(\)/.test(start));
  assert.ok(/!isLight\(\)\) warm\(\)/.test(start), 'only the filters remember surface sizes and draw maps ahead of time');
  // a change of pixel density only matters to the smoothing blur of the filters
  assert.ok(/on && !isLight\(\)\) repaintAll\(\)/.test(js));
});

test('glass.js: Refraction reaching 0 drops every filter and inline filter, and leaving 0 brings them back, without rebuilding the surfaces', () => {
  const js = src('js', 'glass.js');
  const leave = js.slice(js.indexOf('function leaveRealistic'), js.indexOf('function enterRealistic'));
  for (const part of ['drop(el)', "removeProperty('--ag-filter')", 'filters.clear()', 'maps.clear()', 'applyNormal()', 'warmRun++'])
    assert.ok(leave.includes(part), `leaving the filters: ${part}`);
  const enter = js.slice(js.indexOf('function enterRealistic'), js.indexOf('window.AulaGlass'));
  for (const part of ['ensureDefs()', 'ro.observe(el)', 'repaintAll()', 'rootBlurStale = true'])
    assert.ok(enter.includes(part), `entering the filters: ${part}`);
  // the blur on html stays until each surface has its own filter, so a change never shows a frame without glass
  assert.ok(/if \(rootBlurStale\) \{[\s\S]*?clearNormal\(\)/.test(js.slice(js.indexOf('function flush()'))));
  // the Realistic code is all still there
  for (const part of ['function makeFilter', 'function mapUrl', 'function rimMapUrl', 'function rimPass']) assert.ok(js.includes(part), part);
});

test('glass.js: the public settings of Realistic: the four numbers, the three looks (Clear, Default, Frosted), and Default as the default look', () => {
  const { G } = loadGlass({ style: 'glass', glass: { amount: 0 } });
  assert.deepStrictEqual({ ...G.DEFAULTS }, { blur: 2.5, bezel: 14, amount: 60, chroma: 0 });
  assert.strictEqual(G.presetOf(G.DEFAULTS), 'default');
  assert.deepStrictEqual(Object.keys(G.PRESETS), ['clear', 'default', 'frosted']);
});

// ---- glass-normal.css

test('glass-normal.css: every rule starts with html.glass.glass-normal, so Classic and Realistic are untouched', () => {
  const css = noComments(src('css', 'glass-normal.css'));
  let rules = 0;
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    const prelude = m[1].trim();
    if (prelude.startsWith('@')) continue;
    for (const sel of prelude.split(',').map((x) => x.trim())) {
      rules++;
      assert.ok(/^html\.glass\.glass-normal\b/.test(sel), `selector outside html.glass.glass-normal: ${sel}`);
    }
  }
  assert.ok(rules >= 3);
});

test('glass-normal.css: the edge is painted (a hairline, a lit crescent top left, a bounce bottom right), in both themes', () => {
  const css = noComments(src('css', 'glass-normal.css'));
  const rule = (sel) => {
    const m = css.match(new RegExp(`${sel.replace(/[.[\]"=]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `${sel} not found`);
    return m[1];
  };
  for (const sel of ['html.glass.glass-normal', 'html.glass.glass-normal[data-theme="light"]']) {
    const rim = rule(sel).match(/--ag-rim:([^;]*);/);
    assert.ok(rim, `${sel} sets --ag-rim`);
    const layers = rim[1].split(/,(?![^(]*\))/).map((x) => x.trim());
    assert.ok(layers.every((l) => l.startsWith('inset')), 'all of it is inside the edge, so the shape never grows');
    assert.ok(layers.some((l) => /^inset 0 0 0 1px/.test(l)), 'a hairline all round');
    assert.ok(layers.some((l) => /^inset 1px 1px 0/.test(l)), 'the lit edge, top left');
    assert.ok(layers.some((l) => /^inset -1px -1px 0/.test(l)), 'the bounce, bottom right');
  }
  // the default blur is there for the first paint, before glass.js has set the real one
  assert.ok(/--ag-filter:\s*blur\(\d+(\.\d+)?px\)/.test(rule('html.glass.glass-normal')));
  // the held slider lens stays sharp enough to see the bar through
  assert.ok(/\.range-lens\.ag\.held\s*\{\s*--ag-filter:\s*blur\(0?\.?\d+px\)/.test(css));
});

test('glass-normal.css: nothing in it bends or splits the picture (no url(#filter), no displacement)', () => {
  const css = noComments(src('css', 'glass-normal.css'));
  assert.ok(!/url\(/.test(css));
  assert.ok(!/displace|feImage|hue-rotate/i.test(css));
});

test('index.html: glass-normal.css comes right after glass.css (and after lite.css), and Settings has no Glass type switch', () => {
  const html = src('index.html');
  const sheet = (f) => html.indexOf(`<link rel="stylesheet" href="css/${f}">`);
  assert.ok(sheet('glass-normal.css') > sheet('glass.css') && sheet('glass.css') > sheet('lite.css'));
  for (const gone of ['segGlassType', 'data-glass-type', 'glassTypeHint', 'Glass type', 'data-glass-real'])
    assert.ok(!html.includes(gone), `${gone} is gone from the page`);
  assert.ok(!/>Normal</.test(html), 'there is no Normal button');
  assert.ok(html.includes('id="glassCustomHint"') && html.includes('id="segGlass"'), 'the four looks and the Customise hint are still there');
});

test('index.html: Blur, edge width, refraction and colour fringe are always shown (Settings and the first-run question)', () => {
  const html = src('index.html');
  for (const id of ['gBlur', 'gBezel', 'gAmount', 'gChroma', 'spGBlur', 'spGBezel', 'spGAmount', 'spGChroma']) assert.ok(html.includes(`id="${id}"`), id);
  const app = src('js', 'app.js');
  assert.ok(!/row\.hidden = !realistic/.test(app));
  assert.ok(!/row\.hidden = draftState/.test(src('js', 'stylepick-ui.js')));
});

// ---- app.js and the first-run question

test('app.js: the old glassType choice is dropped on load, and nothing sets or sends a type any more', () => {
  const app = src('js', 'app.js');
  assert.ok(/delete prefs\.glassType;/.test(app));
  assert.ok(!/setGlassType|G\.setType|G\.cleanType|G\.TYPES|GLASS_TYPE_HINT|segGlassType/.test(app));
  assert.ok(!/glassType/.test(app.replace(/delete prefs\.glassType;[^\n]*/, '')), 'no other use of glassType');
  // one set of look hints
  assert.ok(/const GLASS_PRESET_HINT = \{\s*clear:/.test(app));
  assert.ok(/GLASS_PRESET_HINT\[preset\]/.test(app));
});

test('stylepick-ui.js: the question and its live pictures carry the four numbers only, no type', () => {
  const ui = src('js', 'stylepick-ui.js');
  assert.ok(!/glassType/.test(ui));
  assert.ok(/glass: draftState\.glass \}/.test(ui), 'the live picture is told when a slider moves');
});


// ---- Realistic with Refraction 0: nothing bends, so it is painted as light glass (no SVG filter on any surface)

test('glass.js: Realistic with Refraction 0 is light glass: it carries glass-normal and one plain blur on html, at Realistic\'s own blur scale', () => {
  const { G, classes, vars } = loadGlass({ style: 'glass', glass: { blur: 2.5, bezel: 14, amount: 0, chroma: 30 } });
  assert.strictEqual(G.isLight(), true);
  assert.ok(classes.has('glass') && classes.has('glass-normal'), 'painted as light glass');
  G.setParams({ blur: 4 });
  assert.strictEqual(vars.get('--ag-filter'), 'blur(4px)', 'a point of the slider is a pixel, as it was inside the filters');
});

test('glass.js: a Realistic that bends (any Refraction above 0) is not light, so no glass-normal and no blur on html', () => {
  const { G, classes, vars } = loadGlassDom({ style: 'glass', glass: { blur: 2.5, bezel: 14, amount: 1, chroma: 0 } });
  assert.strictEqual(G.isLight(), false);
  assert.ok(classes.has('glass') && !classes.has('glass-normal'));
  assert.strictEqual(vars.has('--ag-filter'), false);
  // and so is the default look
  assert.strictEqual(loadGlassDom({ style: 'glass' }).G.isLight(), false);
});

test('glass.js: dragging Refraction to 0 drops every filter for the plain blur, and off 0 brings the filters back', () => {
  const { G, classes, vars } = loadGlassDom({ style: 'glass' });
  assert.strictEqual(G.isLight(), false);
  assert.ok(!classes.has('glass-normal'));
  G.setParams({ amount: 0 }); // filters -> plain blur
  assert.strictEqual(G.isLight(), true);
  assert.ok(classes.has('glass-normal'));
  assert.strictEqual(vars.get('--ag-filter'), 'blur(2.5px)');
  G.setParams({ amount: 12 }); // plain blur -> filters
  assert.strictEqual(G.isLight(), false);
  assert.ok(!classes.has('glass-normal'), 'the painted edge of light glass goes, the reflection in the filters takes over');
  G.setParams({ amount: 0 });
  assert.ok(classes.has('glass-normal'));
  G.set(false);
  assert.ok(!classes.has('glass') && !classes.has('glass-normal'), 'Classic: neither class');
  assert.strictEqual(vars.has('--ag-filter'), false);
});

test('glass.js: the path is chosen in one place (isLight), and Realistic boxes keep their extra frost without the bending', () => {
  const js = src('js', 'glass.js');
  assert.ok(/const isLight = \(\) => params\.amount === 0 \|\| frostNow;/.test(js), 'light glass: Refraction 0, or the window is frosted (glass-frost.css)');
  const mark = js.slice(js.indexOf('function markNormal'), js.indexOf('// ---- displacement map'));
  assert.ok(mark.includes('panelFrost(true)'), 'a box of Realistic keeps its extra frost');
  const move = js.slice(js.indexOf('function moveTo'), js.indexOf('window.AulaGlass'));
  assert.ok(move.includes('leaveRealistic()') && move.includes('enterRealistic()') && move.includes('repaintAll()'));
  // glass-normal.css and the Customise hint say it
  assert.ok(/Refraction is 0/.test(src('css', 'glass-normal.css')));
  assert.ok(/Refraction at 0/.test(src('index.html')));
});
