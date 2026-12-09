// Liquid glass > Customise > Transparency: how see-through the glass is (0 fully solid, 100 fully clear, 50 the tint the glass always had).
// Like the edge shape it is not one of the four numbers, so a ready-made look and params() do not know about it, and it is saved on its own.
// glass.js needs a browser, so it is run here against a tiny fake page; the stylesheet, the page and app.js are checked from their source.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');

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

// Refraction 0 is the light glass: nothing to build, so the tiny page is enough while the glass is on.
const LIGHT = { blur: 2.5, bezel: 14, amount: 0, chroma: 0 };

test('glass.js: 50 is the tint the glass always had, 100 is fully clear, 0 is fully solid', () => {
  const { G } = loadGlass(null);
  assert.strictEqual(G.DEFAULT_TRANSPARENCY, 50);
  assert.deepStrictEqual([...G.TRANSPARENCY_LIMITS], [0, 100]);
  assert.strictEqual(G.tintScale(50), 1, 'the default multiplies every tint by 1: nothing changes for anybody');
  assert.strictEqual(G.solidScale(50), 0, 'and pushes none of them towards opaque');
  assert.strictEqual(G.tintScale(100), 0, 'fully clear: no tint at all');
  assert.strictEqual(G.solidScale(100), 0, 'fully clear: nothing is pushed towards opaque either');
  assert.strictEqual(G.solidScale(0), 1, 'fully solid: every tint is pushed all the way to opaque');
  assert.strictEqual(G.tintScale(0), 1, 'the tint itself keeps its old strength underneath, so the opaque end is reached by --ag-solid alone');
  // the solid half: more transparent, less solid; the clear half: more transparent, less tint
  let lastSolid = Infinity;
  let lastTint = Infinity;
  for (let t = 0; t <= 100; t += 5) {
    const solid = G.solidScale(t);
    const tint = G.tintScale(t);
    assert.ok(solid <= lastSolid, `${t}: more transparent, never more solid`);
    assert.ok(tint <= lastTint, `${t}: more transparent, never more tint`);
    assert.ok(solid === 0 || tint === 1, `${t}: only one of the two is away from its resting value`);
    lastSolid = solid;
    lastTint = tint;
  }
  assert.ok(G.solidScale(25) > 0 && G.solidScale(25) < 1, 'between 0 and 50 it is a step in between, not a switch');
  assert.ok(G.tintScale(75) > 0 && G.tintScale(75) < 1, 'and so is the clear half');
  assert.strictEqual(G.solidScale('x'), 0, 'nonsense is the default look');
});

test('glass.js: Transparency is cleaned: unknown values are the default, the rest is held to 0..100', () => {
  const { G } = loadGlass(null);
  for (const bad of [undefined, null, '', 'x', NaN, {}, [], Infinity]) assert.strictEqual(G.cleanTransparency(bad), 50, String(bad));
  assert.strictEqual(G.cleanTransparency(-20), 0);
  assert.strictEqual(G.cleanTransparency(250), 100);
  assert.strictEqual(G.cleanTransparency('35'), 35, 'text counts too');
  assert.strictEqual(G.tintScale('x'), 1, 'nonsense is the default look');
  assert.strictEqual(G.solidScale('x'), 0);
});

test('glass.js: the saved Transparency is read; nothing saved is the default', () => {
  assert.strictEqual(loadGlass(null).G.transparency(), 50);
  assert.strictEqual(loadGlass({ glassTransparency: 80 }).G.transparency(), 80);
  assert.strictEqual(loadGlass({ glassTransparency: 'junk' }).G.transparency(), 50);
  assert.strictEqual(loadGlass({ glassTransparency: 900 }).G.transparency(), 100);
});

test('glass.js: while the glass is on, --ag-tint and --ag-solid are on <html>; Classic never has them', () => {
  const on = loadGlass({ style: 'glass', glass: LIGHT });
  assert.strictEqual(on.vars.get('--ag-tint'), '1', 'default: the old tint, exactly');
  assert.strictEqual(on.vars.get('--ag-solid'), '0', 'default: nothing pushed towards opaque');
  const clear = loadGlass({ style: 'glass', glass: LIGHT, glassTransparency: 100 });
  assert.strictEqual(clear.vars.get('--ag-tint'), '0');
  assert.strictEqual(clear.vars.get('--ag-solid'), '0');
  const solid = loadGlass({ style: 'glass', glass: LIGHT, glassTransparency: 0 });
  assert.strictEqual(solid.vars.get('--ag-tint'), '1');
  assert.strictEqual(solid.vars.get('--ag-solid'), '1', '0 is fully solid');
  const classic = loadGlass({ style: 'classic', glass: LIGHT, glassTransparency: 20 });
  assert.ok(!classic.vars.has('--ag-tint') && !classic.vars.has('--ag-solid'), 'Classic paints nothing of it');
});

test('glass.js: setTransparency moves the tint at once, and switching the style on and off follows it', () => {
  const { G, vars } = loadGlass({ style: 'glass', glass: LIGHT });
  G.setTransparency(75);
  assert.strictEqual(G.transparency(), 75);
  assert.strictEqual(vars.get('--ag-tint'), String(G.tintScale(75)));
  assert.strictEqual(vars.get('--ag-solid'), '0', 'the clear half pushes nothing towards opaque');
  G.setTransparency('nonsense');
  assert.strictEqual(G.transparency(), 50, 'an unknown value is the default');
  assert.strictEqual(vars.get('--ag-tint'), '1');
  G.setTransparency(10);
  assert.strictEqual(vars.get('--ag-solid'), String(G.solidScale(10)), 'the solid half moves --ag-solid');
  G.set(false);
  assert.ok(!vars.has('--ag-tint') && !vars.has('--ag-solid'), 'Classic again: the variables are gone');
  G.set(true);
  assert.strictEqual(vars.get('--ag-tint'), String(G.tintScale(10)), 'and they are back, with the number that was chosen');
  assert.strictEqual(vars.get('--ag-solid'), String(G.solidScale(10)));
});

test('glass.js: Transparency is not one of the four numbers: params(), the looks and the old default are untouched', () => {
  const { G } = loadGlass({ style: 'glass', glass: { blur: 4, bezel: 20, amount: 0, chroma: 10 }, glassTransparency: 90 });
  assert.deepStrictEqual({ ...G.params() }, { blur: 4, bezel: 20, amount: 0, chroma: 10 }, 'still exactly four numbers');
  assert.deepStrictEqual(Object.keys(G.DEFAULTS), ['blur', 'bezel', 'amount', 'chroma']);
  G.setTransparency(5);
  G.setParams({ blur: 1 });
  assert.strictEqual(G.transparency(), 5, 'moving another slider does not change it');
  assert.strictEqual(G.presetOf(G.PRESETS.clear), 'clear');
  assert.strictEqual(G.presetOf(null), 'default', 'Default stays lit with another transparency picked');
});

test('css/glass.css: every surface tint runs from the old strength (50) to opaque (0) and to nothing (100)', () => {
  const css = src('css', 'glass.css');
  assert.ok(/html\.glass \{\s*--ag-tint: 1;\s*--ag-solid: 0;/.test(css), 'the stylesheet defaults are 1 and 0, so the first paint is the old look');
  // each tint that Transparency scales: [the colour it mixes, the old strength]; the rest up to 100 is what --ag-solid adds
  const pct = (colour, n) => `color-mix(in srgb, ${colour} calc(${n}% * var(--ag-tint) + ${100 - n}% * var(--ag-solid)), transparent)`;
  const alpha = (rgb, a) => `${rgb} / calc(${a} * var(--ag-tint) + ${Math.round((1 - a) * 1000) / 1000} * var(--ag-solid)))`;
  const scaled = [
    pct('var(--ag-surface)', 30), // the boxes before they are measured
    pct('var(--ag-surface)', 16), // the panel layer
    pct('var(--ag-surface)', 12), // the stage's panel layer
    alpha('rgb(255 255 255', 0.12), // the panel layer, light theme
    alpha('rgb(14 18 26', 0.34), // controls
    alpha('rgb(14 18 26', 0.46), // controls, hovered
    alpha('rgb(255 255 255', 0.3), // controls, light theme
    pct('var(--ag-card)', 40), // effect cards
    pct('var(--ag-surface-2)', 52), // effect cards, hovered or picked
    pct('rgb(var(--tile))', 40), // device tiles, UI cards
    alpha('rgb(14 18 26', 0.42), // messages
    pct('rgb(var(--pop))', 46), // the Support menu, the update dialogs
    pct('rgb(var(--pop))', 60), // the dropdown menu
    pct('rgb(var(--pop))', 50), // the apply bar
  ];
  for (const rule of scaled) assert.ok(css.includes(rule), rule);
  // and none of the plain old tints is left behind
  assert.ok(!/calc\([\d.]+%? \* var\(--ag-tint\)\)/.test(css), 'no tint is scaled by --ag-tint alone: it could never reach opaque');
  assert.ok(!/background: rgb\(14 18 26 \/ 0\.34\)/.test(css), 'the control tint is scaled');
  assert.ok(!/\.effect\.ag \{ background: color-mix\(in srgb, var\(--surface\) 40%/.test(css), 'the effect card tint is scaled');
  // a solid surface is opaque: at --ag-solid 1 every strength above comes to 100% (or alpha 1)
  const strengths = [...css.matchAll(/calc\(([\d.]+)(%?) \* var\(--ag-tint\) \+ ([\d.]+)%? \* var\(--ag-solid\)\)/g)];
  assert.ok(strengths.length >= 20, 'every tint was found');
  for (const m of strengths) assert.ok(Math.abs(+m[1] + +m[3] - (m[2] ? 100 : 1)) < 1e-9, `${m[0]} adds up to fully opaque`);
});

test('css/glass.css: the surface colours slide to their opaque twins as --ag-solid goes to 1', () => {
  const css = src('css', 'glass.css');
  for (const [name, twin, base] of [['--ag-surface', '--surface-solid', '--surface'], ['--ag-card', '--surface-2-solid', '--surface'], ['--ag-surface-2', '--surface-hi-solid', '--surface-2']]) {
    assert.ok(css.includes(`${name}: color-mix(in srgb, var(${twin}) calc(var(--ag-solid) * 100%), var(${base}));`), name);
  }
  const app = src('css', 'app.css');
  assert.strictEqual((app.match(/--surface-solid: /g) || []).length, 2, 'both themes have opaque surfaces (a frosted window makes --surface half see-through)');
  for (const v of ['--surface-solid', '--surface-2-solid', '--surface-hi-solid']) {
    for (const m of app.matchAll(new RegExp(`${v}: ([^;]+);`, 'g'))) assert.ok(/^#[0-9a-f]{6}$/i.test(m[1]), `${v} is a plain opaque colour`);
  }
});

test('css/glass.css: the lit edge, the lenses and the accent buttons are not scaled', () => {
  const css = src('css', 'glass.css');
  assert.ok(/\.tab-ind\.ag:hover \{\s*background: rgb\(255 255 255 \/ 0\.2\);/.test(css), 'the tab lens keeps its fill');
  assert.ok(css.includes('color-mix(in srgb, rgb(var(--ctl-ink)) 38%, transparent)'), 'the accent button keeps its fill');
  assert.ok(!/--ag-rim:[^;]*--ag-tint/.test(css), 'the edge light is not a tint');
});

test('css/glass-frost.css: the frosted window tints follow Transparency too', () => {
  const css = src('css', 'glass-frost.css');
  for (const n of ['0.055', '0.07', '0.12', '0.08']) assert.ok(css.includes(`calc(${n} * var(--ag-tint))`), n);
  assert.ok(!/background: rgb\(255 255 255 \/ 0\.0[78]\)/.test(css), 'no plain tint is left');
  assert.ok(!/(^|[^,(] )rgb\(255 255 255 \/ calc\([\d.]+ \* var\(--ag-tint\)\)\)/m.test(css.replace(/color-mix\([^;]*;/g, '')), 'every white veil is mixed with an opaque dark surface as --ag-solid rises, so solid is not white');
  assert.ok(css.includes('var(--surface-solid) calc(var(--ag-solid) * 100%)') && css.includes('var(--surface-2-solid) calc(var(--ag-solid) * 100%)'));
});

test('glass-gpu.js: the panels\' cached tint is read again when Transparency changes', () => {
  const js = src('js', 'glass-gpu.js');
  assert.ok(/getPropertyValue\('--ag-tint'\)/.test(js) && /getPropertyValue\('--ag-solid'\)/.test(js));
  assert.ok(/const sig = `[^`]*\$\{tintText\}[^`]*\$\{solidText\}`/.test(js), 'both are part of the signature that clears the cache (0 to 50 moves only --ag-solid)');
});

test('index.html + app.js: Transparency sits in Customise after Blur; the look buttons keep it and Reset puts it back', () => {
  const html = src('index.html');
  const at = (s) => html.indexOf(s);
  assert.ok(at('id="glassCustom"') < at('<b>Transparency</b>') && at('<b>Transparency</b>') < at('id="glassReset"'), 'inside Customise');
  assert.ok(at('id="gBlur"') < at('<b>Transparency</b>') && at('<b>Transparency</b>') < at('id="gBezel"'), 'after Blur, before Edge width');
  const row = html.slice(at('<b>Transparency</b>'), at('<b>Edge width</b>'));
  assert.ok(/id="gTransparency"[^>]*data-glass-transparency[^>]*type="range"[^>]*min="0"[^>]*max="100"[^>]*value="50"[^>]*aria-label="Transparency"/.test(row));
  assert.ok(row.includes('id="gTransparencyVal"'), 'it shows its number');
  assert.ok(!/data-glass="transparency"/.test(html), 'it is not one of the four sliders');
  assert.ok(html.includes('Set the blur, transparency, edge width'), 'the Customise hint names it');

  const app = src('js', 'app.js');
  assert.ok(/prefs\.glassTransparency = G\.cleanTransparency\(prefs\.glassTransparency\)/.test(app), 'the saved value is cleaned on start');
  assert.ok(/function renderGlassTransparency\(\)/.test(app) && /renderGlassTransparency\(\);\s*renderGlassShape\(\);/.test(app), 'drawn with the others');
  assert.ok(/G\.setTransparency\(prefs\.glassTransparency\);\s*G\.setShape\(prefs\.glassShape\);\s*G\.set\(prefs\.style === 'glass'\);/.test(app), 'applied on start');
  const input = app.slice(app.indexOf("const gTr = $('#gTransparency')"), app.indexOf("$('#glassCustomBtn').addEventListener"));
  assert.ok(/G\.setTransparency\(prefs\.glassTransparency\)/.test(input) && /addEventListener\('change', savePrefs\)/.test(input), 'follows the slider, saved on release');
  const look = app.slice(app.indexOf("for (const b of $$('#segGlass .seg-btn'))"), app.indexOf("const gTr = $('#gTransparency')"));
  assert.ok(look.length > 0 && !/setTransparency|glassTransparency/.test(look), 'a ready-made look does not touch it');
  const reset = app.slice(app.indexOf("$('#glassReset')"), app.indexOf('// theme page: background'));
  assert.ok(/prefs\.glassTransparency = G\.DEFAULT_TRANSPARENCY/.test(reset) && /G\.setTransparency\(prefs\.glassTransparency\)/.test(reset), 'Reset goes back to 50 too');
});

test('Transparency has a Russian and an Arabic text, and the Customise hint was renamed in both', () => {
  for (const code of ['ru', 'ar']) {
    const t = src('js', `i18n-${code}.js`);
    assert.ok(/^ {2}"Transparency": "[^"]+",$/m.test(t), `${code}: the label`);
    assert.ok(t.includes('"How see-through the glass is. Lower is more solid, higher shows more of the picture. 50% is the usual look."'), `${code}: the hint`);
    assert.ok(t.includes('"Set the blur, transparency, edge width, refraction and colour fringe yourself.'), `${code}: the Customise hint`);
    assert.ok(!t.includes('"Set the blur, edge width, refraction'), `${code}: the old hint is gone`);
  }
});
