'use strict';

/*
 * Keyboard pictures: every model has its own skin (so the F75 picture is never shown on another keyboard), the skins are
 * well formed, and the canvas preview really draws with the skin of the model in use.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const S = require('../src/js/skins.js');
const L = require('../src/js/layout.js');
const V = require('../src/js/preview.js');

test.afterEach(() => L.use('f75'));

const HEX = /^#[0-9a-f]{6}$/i;

function hexesOf(skin) {
  const out = [skin.case.top, skin.case.bottom, skin.plate.fill, skin.slot, ...skin.cap.face, ...skin.cap.body, skin.cap.legend];
  for (const a of Object.values(skin.accents)) out.push(...a.body);
  if (skin.knob) out.push(skin.knob.face, ...skin.knob.ring);
  return out;
}

test('every model in the layout registry has its own skin, and no two models share a picture', () => {
  const seen = new Set();
  for (const m of L.MODELS) {
    L.use(m.id);
    assert.equal(L.skin, m.skin, `${m.id}: layout reports its skin`);
    assert.ok(S.SKINS[m.skin], `${m.id}: skin "${m.skin}" exists`);
    const sig = JSON.stringify(S.get(L.skin));
    assert.ok(!seen.has(sig), `${m.id}: has the same picture as another model`);
    seen.add(sig);
  }
  assert.ok(S.SKINS.max, 'the F75 Max has a skin too');
  assert.ok(!seen.has(JSON.stringify(S.SKINS.max)), 'the F75 Max does not reuse another model\'s picture');
});

// The real F75 and F87 are made in the same navy, black and yellow, so their pictures share colours; what tells them apart is
// the layout (and on the F87 the AULA name), which the test above covers by comparing the whole skin.
const SAME_REAL_COLOURS = new Set(['f75|f87']);

test('skins differ where it shows: case colour, cap colour and accent colour are not shared between models, unless the real boards are coloured alike', () => {
  const ids = Object.keys(S.SKINS);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (SAME_REAL_COLOURS.has(`${ids[i]}|${ids[j]}`) || SAME_REAL_COLOURS.has(`${ids[j]}|${ids[i]}`)) continue;
      const a = S.SKINS[ids[i]];
      const b = S.SKINS[ids[j]];
      assert.notEqual(a.case.top, b.case.top, `${ids[i]} / ${ids[j]}: same case`);
      assert.notEqual(a.cap.face[0], b.cap.face[0], `${ids[i]} / ${ids[j]}: same caps`);
      const accA = Object.values(a.accents)[0].body[0];
      const accB = Object.values(b.accents)[0].body[0];
      assert.notEqual(accA, accB, `${ids[i]} / ${ids[j]}: same accent`);
    }
  }
});

test('skin colours are all #rrggbb, and unknown ids fall back to the F75 skin', () => {
  for (const skin of Object.values(S.SKINS)) for (const hex of hexesOf(skin)) assert.match(hex, HEX, `${skin.id}: ${hex}`);
  assert.equal(S.get('nope').id, 'f75');
  assert.equal(S.get(undefined).id, 'f75');
  assert.deepEqual(S.rgb('#ff8000'), [255, 128, 0]);
  assert.deepEqual(S.rgb('garbage'), [128, 128, 128]);
});

test('knob and screen: the F75, F75 Pro and F75 Max have a knob, the F87 has none, only the Max has a screen', () => {
  assert.ok(S.SKINS.f75.knob && S.SKINS.f75pro.knob && S.SKINS.max.knob);
  assert.equal(S.SKINS.f87.knob, null);
  assert.ok(S.SKINS.max.screen && S.SKINS.max.screen.w > 0 && S.SKINS.max.screen.h > 0);
  assert.equal(S.SKINS.f75.screen, undefined);
  // Models whose layout says there is a knob must have a skin that can draw it.
  for (const m of L.MODELS) assert.equal(!!S.SKINS[m.skin].knob, m.knob, `${m.id}: layout knob and skin knob agree`);
});

test('accent keys: gold Esc / Enter / arrows on the F75 (as in the vendor picture), case-insensitive, none on letters', () => {
  const f75 = S.SKINS.f75;
  for (const n of ['Esc', 'Enter', 'Up', 'Left', 'Down', 'Right', 'Space']) assert.equal(S.accentOf(f75, n), f75.accents.gold, n);
  for (const n of ['Backspace', 'Del', 'Tab', 'PgUp', 'Caps', 'PgDn', 'Shift', 'End', 'Ctrl', 'Win', 'Alt', 'Fn']) assert.equal(S.accentOf(f75, n), f75.accents.black, n);
  assert.equal(S.accentOf(f75, 'esc'), f75.accents.gold);
  assert.equal(S.accentOf(f75, 'Q'), null);
  assert.ok(S.accentOf(S.SKINS.max, 'enter'), 'the Max layout names keys in lower case');
});

test('legends: digits and punctuation carry both symbols, arrows are glyphs, Space is blank', () => {
  assert.deepEqual(S.legendOf('1'), { text: '1 !', align: 'left', stack: ['!', '1'] }); // the shifted symbol sits above, as printed
  assert.deepEqual(S.legendOf('['), { text: '[ {', align: 'left', stack: ['{', '['] });
  assert.equal(S.legendOf('Esc').text, 'Esc'); // as printed on the real cap
  assert.equal(S.legendOf('Caps').text, 'CapsLock');
  assert.equal(S.legendOf('Up').text, '↑');
  assert.equal(S.legendOf('Up').align, 'center');
  assert.equal(S.legendOf('Space').text, '');
  assert.equal(S.legendOf('Q').text, 'Q');
  // every key of every layout has a legend entry (an empty one only for Space)
  for (const m of L.MODELS) for (const k of m.keys) assert.ok(typeof S.legendOf(k.n).text === 'string');
});

test('cssVars gives the HTML board (the F75 Max screen) the same colours the canvas uses', () => {
  const v = S.cssVars(S.SKINS.max);
  assert.equal(v['--sk-case-top'], S.SKINS.max.case.top);
  assert.equal(v['--sk-face-a'], S.SKINS.max.cap.face[0]);
  assert.match(v['--sk-knob-ring'], /^linear-gradient/);
});

// ----------------------------------------------------------------------------------------------- drawing

function recorder() {
  const colours = [];
  const strokes = [];
  const state = {};
  const ctx = new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop: (_, c) => colours.push(c) });
      return () => {};
    },
    set(t, k, v) {
      t[k] = v;
      if (k === 'fillStyle' && typeof v === 'string') colours.push(v);
      if (k === 'strokeStyle' && typeof v === 'string') strokes.push(v);
      return true;
    },
  });
  return { ctx, colours, strokes };
}

function viewFor(ctx, opts = {}) {
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.cancelAnimationFrame = globalThis.cancelAnimationFrame || (() => {});
  const host = { addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 320 }) };
  const canvas = { getContext: () => ctx, parentElement: host, style: {}, addEventListener() {}, width: 0, height: 0 };
  return new V.KeyboardView(canvas, { animate: false, ...opts });
}

const PAL = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255], [255, 255, 255]];
const lit = { mode: 1, brightness: 4, speed: 2, colorIndex: 0, palette: PAL, colors: null, selection: new Set(), legends: null, dim: false };

test('the preview draws each model with that model\'s own case and cap colours', () => {
  for (const m of L.MODELS) {
    L.use(m.id);
    const skin = S.get(L.skin);
    const { ctx, colours } = recorder();
    const view = viewFor(ctx);
    view.setState(lit);
    view.draw();
    assert.ok(colours.includes(skin.case.top), `${m.id}: case colour ${skin.case.top} was drawn`);
    assert.ok(colours.includes(skin.cap.face[0]) || colours.some((c) => /^rgb\(/.test(c)), `${m.id}: caps were drawn`);
    for (const other of L.MODELS) {
      if (other.skin !== m.skin && S.get(other.skin).case.top !== skin.case.top) assert.ok(!colours.includes(S.get(other.skin).case.top), `${m.id}: must not use the ${other.id} case colour`);
    }
  }
});

test('switching the model switches the picture on the same canvas', () => {
  const { ctx, colours } = recorder();
  const view = viewFor(ctx);
  view.setState(lit);
  L.use('f75pro');
  view.draw();
  assert.ok(colours.includes(S.SKINS.f75pro.case.top));
  colours.length = 0;
  L.use('f87');
  view.resize();
  assert.ok(colours.includes(S.SKINS.f87.case.top), 'F87 case drawn after switching');
  assert.ok(!colours.includes(S.SKINS.f75pro.case.top), 'and nothing of the F75 Pro picture is left');
});

test('every drawing state works on every model: lit, dark, per-key (flat), key assignment legends, selection, intro', () => {
  for (const m of L.MODELS) {
    L.use(m.id);
    const legends = new Map(L.KEYS.map((k, i) => [k.led, { text: `Key ${i}`, mark: i % 3 === 0 ? 'pending' : i % 5 === 0 ? 'locked' : '' }]));
    const states = [
      [{}, {}],
      [{ dim: true, mode: 0 }, {}],
      [{ mode: 21, colors: null, selection: new Set([L.KEYS[2].led]) }, { flat: true }],
      [{ mode: 21, legends }, { flat: true }],
      [{ mode: 12 }, {}],
    ];
    for (const [patch, opts] of states) {
      const { ctx } = recorder();
      const view = viewFor(ctx, opts);
      view.hover = L.KEYS[1];
      view.press(L.KEYS[0].led);
      view.setState({ ...lit, ...patch });
      assert.doesNotThrow(() => view.draw(), `${m.id}: ${JSON.stringify(Object.keys(patch))}`);
    }
  }
});

test('F75 Max: the keyboard picture is lit exactly as the F75\'s is (same places, same strengths)', () => {
  // The Max's key table is registered by its screen (max-ui.js) the same way: under the F75's labels, with the Max skin.
  const MX = require('../src/js/max.js');
  const grid = MX.GRID || { w: 16, h: 6 };
  L.define('f75max', { name: 'F75 Max', skin: 'max', width: grid.w, height: grid.h, knob: true, keys: MX.keyLayout().map((k) => ({ n: k.legend, led: k.led, x: k.x, y: k.y, w: k.w })) });
  assert.equal(S.SKINS.max.cap.keepFace, true, 'the Max skin keeps its caps their own colour');
  assert.equal(S.SKINS.max.cap.lit, 0);
  assert.equal(S.SKINS.max.cap.skirtLight, undefined, 'no separate light drawing for the Max');
  assert.equal(S.SKINS.max.cap.glow, undefined);
  const RED = { ...lit, palette: [[255, 0, 0], ...PAL.slice(1)], colorIndex: 0 };
  // Every strength the red light is drawn at: fills and gradients (plate, face, under the cap) and strokes (the slot walls).
  const strengths = (id) => {
    L.use(id);
    assert.equal(L.skin, id === 'f75max' ? 'max' : id);
    const r = recorder();
    const v = viewFor(r.ctx);
    v.setState(RED);
    r.colours.length = 0;
    r.strokes.length = 0;
    v.draw();
    const red = (list) => [...new Set(list.filter((c) => /^rgba\(255,0,0,/.test(c)))].sort();
    return { fills: red(r.colours), strokes: red(r.strokes) };
  };
  const f75 = strengths('f75');
  const max = strengths('f75max');
  // the F75 also lays a very faint tint (under 8%) on its navy caps; on the Max's grey caps that would change their colour, so it has none
  const alpha = (c) => +c.slice(c.lastIndexOf(',') + 1, -1);
  const tint = (c) => alpha(c) > 0 && alpha(c) < 0.08;
  assert.ok(f75.strokes.length > 0 && f75.fills.some(tint), 'control: the F75 draws its light and its faint cap tint');
  assert.deepEqual(max.strokes, f75.strokes, 'the same light in the gaps round the keys');
  assert.deepEqual(max.fills, f75.fills.filter((c) => !tint(c)), 'the same light on the plate and under the caps, nothing on the cap tops');
  L.use('f75');
});

test('F75 HE: lighting shows under and round the keys, never on top of a cap, and at a strength close to the F75 (below full glow)', () => {
  const HE = require('../src/js/he.js');
  const grid = HE.GRID || { w: 16, h: 6 };
  L.define('f75he-test', { name: 'F75 HE', skin: 'f75he', width: grid.w, height: grid.h, knob: true, keys: HE.keyLayout().map((k) => ({ n: k.legend, led: k.led, x: k.x, y: k.y, w: k.w })) });
  L.use('f75he-test');
  assert.equal(L.skin, 'f75he');
  const skin = S.get('f75he');
  assert.equal(skin.cap.keepFace, true, 'the HE skin keeps its caps their own colour');
  assert.equal(skin.cap.lit, 0);
  assert.equal(skin.cap.skirtLight, true);
  assert.ok(skin.cap.glow > 0 && skin.cap.glow < 1, 'the HE light is drawn below full glow');
  const RED = { ...lit, palette: [[255, 0, 0], ...PAL.slice(1)], colorIndex: 0 };
  const { ctx, colours } = recorder();
  const view = viewFor(ctx);
  view.setState(RED);
  view.draw();
  assert.ok(colours.some((c) => /^rgba\(255,0,0,/.test(c)), 'the red light is drawn under / round the keys');
  const faint = colours.filter((c) => {
    const m = /^rgba\(255,0,0,([0-9.]+)\)$/.exec(c);
    return m && +m[1] > 0 && +m[1] < 0.08;
  });
  assert.deepEqual(faint, [], 'no tint or wash of the light colour on the HE caps');
  L.use('f75');
});

test('F87: pictured in the colours of the real board, navy letters, black modifiers and blocks, yellow Esc / Enter / space / arrows', () => {
  const sk = S.get('f87');
  assert.equal(sk.colourway, 'Navy, black and yellow');
  const f = (n) => { const a = S.accentOf(sk, n); return a ? a.body[0] : null; };
  for (const n of ['Esc', 'Enter', 'Space', 'Up', 'Left', 'Down', 'Right']) assert.equal(f(n), sk.accents.gold.body[0], `${n} is yellow`);
  for (const n of ['F5', 'F8', 'PrtSc', 'Pause', 'Ins', 'PgUp', 'Del', 'PgDn', 'Backspace', 'Tab', 'Caps', 'Shift', 'Ctrl', 'Win', 'Alt', 'Fn', 'Menu']) assert.equal(f(n), sk.accents.black.body[0], `${n} is black`);
  for (const n of ['F1', 'F4', 'F9', 'F12', 'Q', 'A', 'Z', '1', '`', '\\']) assert.equal(f(n), null, `${n} keeps the navy cap`);
  assert.equal(sk.cap.legend, '#f2b32b', 'the print is yellow');
  assert.ok(sk.logo && sk.logo.panel && sk.logo.mark && sk.logo.bar, 'the AULA name, its glass panel and the light bar are on the case');
  // the real caps print these words
  assert.equal(S.legendOf('PrtSc').text, 'Print');
  assert.equal(S.legendOf('ScrLk').text, 'Scroll');
  assert.equal(S.legendOf('Ins').text, 'Insert');
  assert.equal(S.legendOf('Menu').text, 'Super');
});

test('F87: the light bar beside the AULA name lies inside the glass panel, right of Enter', () => {
  L.use('f87');
  const sk = S.get('f87');
  const bar = sk.indicators.find((i) => i.kind === 'hbar');
  assert.ok(bar, 'the F87 has a horizontal light bar');
  const enter = L.KEYS.find((k) => k.n === 'Enter');
  assert.ok(bar.x > enter.x + enter.w, 'right of Enter');
  assert.ok(Math.abs(bar.y - (enter.y + 0.5)) < 0.01, 'on the Enter row');
  const lg = sk.logo;
  assert.ok(bar.x >= lg.panel.x && bar.x + bar.len <= lg.panel.x + lg.panel.w, 'the bar lies inside the glass panel');
  assert.ok(lg.mark.x + 1 < bar.x, 'the name is left of the bar');
  L.use('f75');
});

/** Draws the F87 once and returns the colours of the lit light bar, left to right ([] when it is not drawn). */
function barColours(patch) {
  const grads = [];
  const state = {};
  const ctx = new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'createLinearGradient') {
        return (...args) => {
          const g = { args, stops: [] };
          grads.push(g);
          return { addColorStop: (_, c) => g.stops.push(c) };
        };
      }
      if (k === 'createRadialGradient') return () => ({ addColorStop: () => {} });
      return () => {};
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  });
  const view = viewFor(ctx);
  view.setState({ ...lit, ...patch });
  view.draw();
  const bar = S.get('f87').indicators.find((i) => i.kind === 'hbar');
  const len = bar.len * view.layout.u;
  // the bar itself: the horizontal gradient as long as the bar, at full opacity
  const g = grads.find((x) => x.args[1] === 0 && x.args[3] === 0 && Math.abs(x.args[2] - x.args[0] - len) < 0.01 && x.stops.length && /,1\)$/.test(x.stops[0]));
  return g ? g.stops : [];
}

test('F87: the light bar follows the lighting: the colour and the effect of the keys, and dark when the lights are off', () => {
  L.use('f87');
  // one fixed colour: the bar shows that colour, all along
  const red = barColours({ mode: 1, colorIndex: 0 });
  assert.ok(red.length >= 2, 'the bar was drawn');
  assert.ok(red.every((c) => /^rgba\([1-9]\d*,0,0,1\)$/.test(c)), `red along the whole bar: ${red[0]}`);
  assert.equal(new Set(red).size, 1);
  // another fixed colour: the bar changes with it
  const green = barColours({ mode: 1, colorIndex: 1 });
  assert.ok(green.length >= 2 && green.every((c) => /^rgba\(0,[1-9]\d*,0,1\)$/.test(c)), 'green along the whole bar');
  // multicolour: the colours run along the bar, as the effect runs along the keys
  const multi = barColours({ mode: 1, colorIndex: 7 });
  assert.ok(new Set(multi).size > 4, 'the colours change along the bar');
  assert.notEqual(multi[0], multi[multi.length - 1], 'the left end and the right end show different colours, as the board does');
  // brighter lights, brighter bar
  const lum = (c) => Math.max(...c.match(/\d+/g).slice(0, 3).map(Number));
  assert.ok(lum(barColours({ mode: 1, colorIndex: 0, brightness: 4 })[0]) > lum(barColours({ mode: 1, colorIndex: 0, brightness: 1 })[0]), 'follows the brightness');
  // lights off: nothing lit on the bar
  assert.deepEqual(barColours({ dim: true, mode: 0 }), []);
  assert.deepEqual(barColours({ mode: 0 }), []);
  L.use('f75');
});

test('F87: effects that belong to single keys (reactive, per-key colours) give the bar the colour of the nearest key', () => {
  L.use('f87');
  const P = require('../src/js/protocol.js');
  const colors = new Uint8Array(378);
  for (const k of L.KEYS) P.setKeyColor(colors, k.led, [0, 0, 255]);
  const stops = barColours({ mode: 21, colors });
  assert.ok(stops.length >= 2, 'the bar was drawn');
  assert.ok(stops.every((c) => /^rgba\(0,0,[1-9]\d*,1\)$/.test(c)), 'blue, as the keys are');
  // and the reactive effect, with nothing pressed, draws without trouble
  assert.doesNotThrow(() => barColours({ mode: 12, colorIndex: 0 }));
  L.use('f75');
});

test('legendStyle: how each kind of key is printed on a rendered cap, as on the real board', () => {
  assert.equal(S.legendOf('Del').text, 'Delete');
  assert.deepEqual(S.legendStyle('Q', 1.5), { kind: 'letter' });
  assert.deepEqual(S.legendStyle('1', 1), { kind: 'stack' });
  assert.deepEqual(S.legendStyle('Up', 14), { kind: 'arrow', dir: 'up' });
  assert.deepEqual(S.legendStyle('Space', 3.75), { kind: 'none' });
  for (const [name, kind] of [['Tab', 'tab'], ['Shift', 'shift'], ['Enter', 'enter'], ['Backspace', 'back'], ['PgUp', 'word'], ['F10', 'word'], ['Esc', 'word']]) {
    assert.equal(S.legendStyle(name, 0).kind, kind, name);
  }
  assert.equal(S.legendStyle('Ctrl', 0).italic, true, 'the left Ctrl is printed slanted');
  assert.equal(S.legendStyle('Ctrl', 11.25).italic, false, 'the right one is not');
  // every key of every layout has a style
  for (const m of L.MODELS) for (const k of m.keys) assert.ok(S.legendStyle(k.n, k.x).kind, `${m.id} ${k.n}`);
});
