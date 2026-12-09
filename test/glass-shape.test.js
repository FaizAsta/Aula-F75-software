// Liquid glass > Customise > Edge shape (Circle or Squircle): how the bend falls off from the rim to the inside of the Edge width.
// The default shape is the look the glass always had, so a person who never touches it must see exactly what they saw before.
// glass.js needs a browser, so it is run here against a tiny fake page; the shader and the page are checked from their source.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');

function loadGlass(saved) {
  const classes = new Set();
  const root = { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) } };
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
  return window.AulaGlass;
}

test('glass.js: two shapes, and Circle (the old look) is the default', () => {
  const G = loadGlass(null);
  assert.deepStrictEqual(Object.keys(G.SHAPES), ['circle', 'squircle']);
  assert.strictEqual(G.DEFAULT_SHAPE, 'circle');
  assert.strictEqual(G.shape(), 'circle', 'nothing saved: Circle');
});

test('glass.js: the saved shape is read, and anything unknown is the default', () => {
  assert.strictEqual(loadGlass({ glassShape: 'squircle' }).shape(), 'squircle');
  for (const bad of ['lip', 'Squircle', '', null, 7, {}, '__proto__', 'toString']) assert.strictEqual(loadGlass({ glassShape: bad }).shape(), 'circle', `${String(bad)}`);
  const G = loadGlass(null);
  for (const bad of ['lip', undefined, null, 'constructor']) assert.strictEqual(G.cleanShape(bad), 'circle');
});

test('glass.js: setShape changes the shape, ignores nonsense, and leaves the four numbers alone', () => {
  const G = loadGlass({ glass: { blur: 4, bezel: 20, amount: 45, chroma: 10 } }); // Classic here: nothing is painted, so the fake page can stay tiny
  G.setShape('squircle');
  assert.strictEqual(G.shape(), 'squircle');
  assert.deepStrictEqual({ ...G.params() }, { blur: 4, bezel: 20, amount: 45, chroma: 10 }, 'params() is still exactly the four numbers');
  G.setShape('nonsense');
  assert.strictEqual(G.shape(), 'circle', 'an unknown shape is the default');
  G.setShape('squircle');
  G.setParams({ blur: 1 });
  assert.strictEqual(G.shape(), 'squircle', 'moving a slider does not change the shape');
});

test('glass.js: a ready-made look is only the four numbers, whatever the shape', () => {
  const G = loadGlass({ glassShape: 'squircle' });
  assert.strictEqual(G.presetOf(G.PRESETS.clear), 'clear');
  assert.strictEqual(G.presetOf(null), 'default', 'Default stays lit with Squircle picked');
  assert.deepStrictEqual({ ...G.clean(null) }, { ...G.DEFAULTS });
  assert.deepStrictEqual({ ...G.fromSaved({ blur: 2.5, bezel: 14, amount: 60, chroma: 30 }) }, { ...G.DEFAULTS });
});

test('glass.js: the bend profile: full pull on the rim, nothing at the end of the edge width, Circle is the old (1 - t)^2', () => {
  const G = loadGlass(null);
  for (const shape of Object.keys(G.SHAPES)) {
    assert.strictEqual(G.bend(shape, 0), 1, `${shape}: the rim gets the whole Refraction`);
    assert.strictEqual(G.bend(shape, 1), 0, `${shape}: nothing where the bend ends`);
    assert.strictEqual(G.bend(shape, 2), 0, `${shape}: and nothing beyond`);
    assert.strictEqual(G.bend(shape, -1), 1, `${shape}: and no more than the rim's`);
    let last = 2;
    for (let i = 0; i <= 100; i++) {
      const v = G.bend(shape, i / 100);
      assert.ok(v <= last + 1e-12, `${shape}: never rises going in`);
      last = v;
    }
  }
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    assert.ok(Math.abs(G.bend('circle', t) - (1 - t) * (1 - t)) < 1e-12, `Circle at ${t} is exactly what the glass always did`);
  }
});

test('glass.js: Squircle packs the bend against the rim and keeps the middle flat (less pull than Circle at every depth inside)', () => {
  const G = loadGlass(null);
  for (let i = 1; i < 20; i++) {
    const t = i / 20;
    assert.ok(G.bend('squircle', t) < G.bend('circle', t), `at ${t}`);
  }
  assert.ok(G.bend('squircle', 0.5) < 0.1, 'halfway in there is hardly any bend left');
  assert.ok(G.bend('circle', 0.5) > 0.2, 'where Circle still bends');
});

test('glass.js: the maps and the filters are keyed by shape, and the default keeps its old key', () => {
  const js = src('js', 'glass.js');
  assert.ok(/function mapUrl\(w, h, r, bezel, shape\)/.test(js));
  assert.ok(/const mag = bend\(shape, t\);/.test(js), 'the map takes its fall-off from the shape');
  assert.ok(!/const mag = \(1 - t\) \* \(1 - t\);/.test(js), 'no fixed quadratic left in the map');
  const mapKey = js.match(/function mapUrl[\s\S]*?const key = `([^`]*)`/)[1];
  assert.ok(mapKey.includes('${shape === DEFAULT_SHAPE'), 'a squircle map is not a circle map');
  assert.ok(mapKey.startsWith('${w}x${h}r${Math.round(r)}b${bezel}'), 'the old part of the key is unchanged');
  const descKey = js.match(/function describe[\s\S]*?const key = `([^`]*)`/)[1];
  assert.ok(descKey.includes('shape === DEFAULT_SHAPE'), 'a squircle filter is not a circle filter');
  assert.ok(/\$\{dpr\(\)\}$/.test(descKey), 'the pixel density still ends the key');
  assert.ok(/makeFilter\(id, w, h, d\.r, d\.bezel, d\.blur, d\.amount, d\.ca, d\.kind, d\.shape\)/.test(js), 'the filter is made for the shape it was asked for');
  assert.ok(/setShape\(next\)[\s\S]*?maps\.clear\(\);[\s\S]*?repaintAll\(\)/.test(js), 'a new shape drops the old maps and repaints');
});

test('glass.js: the graphics card gets the shape as the power of the fall-off', () => {
  const js = src('js', 'glass.js');
  assert.ok(/gpu\.set\(el, \{[^}]*curve: SHAPES\[d\.shape\]/.test(js));
  const gpu = src('js', 'glass-gpu.js');
  assert.ok(gpu.includes('uniform float uCurve;'));
  assert.ok(/gl\.uniform1f\(U\('uCurve'\), d\.curve \|\| 2\)/.test(gpu), 'no curve given: the old square');
  // the bend, the stretch (which picks how wide a blur the rim reads) and the bevel all follow the same curve
  assert.ok(gpu.includes('float mag = t < 1.0 ? fall(1.0 - t) : 0.0;'));
  assert.ok(gpu.includes('uAmount * dfall(1.0 - min(t, 1.0)) / uBezel'));
  assert.ok(gpu.includes('float slope = uAmount * dfall(1.0 - t) / uBezel;'));
  assert.ok(gpu.includes('float fall(float u) { return uCurve == 2.0 ? u * u : pow(u, uCurve); }'), 'power 2 is the plain square, as before');
  assert.ok(gpu.includes('float dfall(float u) { return uCurve == 2.0 ? 2.0 * u : uCurve * pow(u, uCurve - 1.0); }'), 'and its slope is the old 2u');
  assert.ok(!/\(1\.0 - t\) \* \(1\.0 - t\)/.test(gpu), 'no fixed quadratic left in the shader');
});

test('the shader curve and the map curve are the same sum (checked by running both)', () => {
  const G = loadGlass(null);
  const gpu = src('js', 'glass-gpu.js');
  const fall = gpu.match(/float fall\(float u\) \{ return (.*) \}/)[1];
  const dfall = gpu.match(/float dfall\(float u\) \{ return (.*) \}/)[1];
  // the two one-liners are valid JavaScript once their GLSL spellings are swapped
  const js = (e) => e.replace(/pow\(/g, 'Math.pow(').replace(/\d\.\d/g, (n) => String(parseFloat(n)));
  const f = new Function('uCurve', 'u', `return ${js(fall)};`);
  const df = new Function('uCurve', 'u', `return ${js(dfall)};`);
  for (const [name, power] of Object.entries(G.SHAPES)) {
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const u = 1 - t;
      assert.ok(Math.abs(f(power, u) - G.bend(name, t)) < 1e-9, `${name} ${t}: value`);
      assert.ok(Math.abs(df(power, u) - power * Math.pow(u, power - 1)) < 1e-9, `${name} ${t}: slope`);
    }
  }
});

test('index.html + app.js: Edge shape sits in Customise, and the look buttons keep it while Reset puts it back', () => {
  const html = src('index.html');
  const row = html.slice(html.indexOf('<b>Edge shape</b>'));
  assert.ok(html.indexOf('id="gBezel"') < html.indexOf('<b>Edge shape</b>') && html.indexOf('<b>Edge shape</b>') < html.indexOf('id="gAmount"'), 'after Edge width, before Refraction');
  assert.ok(html.indexOf('id="glassCustom"') < html.indexOf('<b>Edge shape</b>') && html.indexOf('<b>Edge shape</b>') < html.indexOf('id="glassReset"'), 'inside Customise');
  assert.ok(row.includes('id="segGlassShape"') && row.includes('role="radiogroup"') && row.includes('aria-label="Edge shape"'));
  assert.ok(row.includes('data-glass-shape="circle"') && row.includes('data-glass-shape="squircle"'));
  assert.ok(!/data-glass="shape"/.test(html), 'it is not one of the four sliders');
  const app = src('js', 'app.js');
  assert.ok(/prefs\.glassShape = G\.cleanShape\(prefs\.glassShape\)/.test(app), 'saved value is cleaned on start');
  assert.ok(/for \(const b of \$\$\('#segGlassShape \.seg-btn'\)\)/.test(app));
  assert.ok(/G\.setShape\(prefs\.glassShape\);\s*savePrefs\(\);\s*renderStyle\(\);/.test(app), 'a click applies, saves and repaints');
  const look = app.slice(app.indexOf("for (const b of $$('#segGlass .seg-btn'))"), app.indexOf("$('#glassCustomBtn')"));
  assert.ok(!/glassShape|setShape/.test(look), 'a ready-made look does not touch the shape');
  const reset = app.slice(app.indexOf("$('#glassReset')"), app.indexOf('// theme page: background'));
  assert.ok(/prefs\.glassShape = G\.DEFAULT_SHAPE/.test(reset) && /G\.setShape\(prefs\.glassShape\)/.test(reset), 'Reset goes back to Circle too');
  assert.ok(/G\.setShape\(prefs\.glassShape\);\s*G\.set\(prefs\.style === 'glass'\);/.test(app), 'applied on start');
  assert.ok(/function renderGlassShape\(\)/.test(app) && /renderGlassShape\(\);\s*renderGlassPreset\(\);/.test(app));
});
