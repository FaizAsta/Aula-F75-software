'use strict';

/*
 * A preview whose panel is hidden or tiny (a screen that is not showing, a window dragged very small) is still drawn. A
 * browser's canvas throws when an arc or a rounded corner is given a negative radius, and such a size used to give one, so
 * this test draws every model at those sizes on a canvas that throws as the browser does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const L = require('../src/js/layout.js');
const V = require('../src/js/preview.js');

const FINITE = (args, name) => {
  for (const a of args) if (typeof a === 'number' && !Number.isFinite(a)) throw new TypeError(`${name} was given ${args.join(', ')}`);
};

/** A 2D context that records nothing but throws where the browser's does. */
function strictContext() {
  const state = {};
  const stop = { addColorStop: (offset, colour) => {
    if (!(offset >= 0 && offset <= 1)) throw new RangeError(`colour stop at ${offset}`);
    if (/NaN|undefined|Infinity/.test(String(colour))) throw new SyntaxError(`colour ${colour}`);
  } };
  return new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'arcTo') return (...a) => { FINITE(a, 'arcTo'); if (a[4] < 0) throw new RangeError(`arcTo radius ${a[4]}`); };
      if (k === 'arc') return (...a) => { FINITE(a, 'arc'); if (a[2] < 0) throw new RangeError(`arc radius ${a[2]}`); };
      if (k === 'ellipse') return (...a) => { if (a[2] < 0 || a[3] < 0) throw new RangeError('ellipse radius'); };
      if (k === 'createRadialGradient') return (...a) => { FINITE(a, 'radial gradient'); if (a[2] < 0 || a[5] < 0) throw new RangeError(`gradient radius ${a.join(', ')}`); return stop; };
      if (k === 'createLinearGradient') return (...a) => { FINITE(a, 'linear gradient'); return stop; };
      return () => {};
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  });
}

function viewOf(w, h, opts) {
  const host = { addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }) };
  const canvas = { getContext: () => strictContext(), parentElement: host, style: {}, addEventListener() {}, removeEventListener() {}, width: 0, height: 0 };
  return new V.KeyboardView(canvas, opts);
}

const PAL = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255], [255, 255, 255]];
const lit = { mode: 1, brightness: 4, speed: 2, colorIndex: 0, palette: PAL, colors: null, selection: new Set(), legends: null, dim: false };

test.beforeEach(() => {
  globalThis.window = { devicePixelRatio: 2 };
  globalThis.cancelAnimationFrame = () => {};
});
test.afterEach(() => L.use('f75'));

test('every model is drawn without an error when its panel is hidden or very small', () => {
  for (const m of L.MODELS) {
    L.use(m.id);
    for (const [w, h] of [[0, 0], [10, 10], [40, 25]]) {
      for (const flat of [false, true]) {
        assert.doesNotThrow(() => {
          const view = viewOf(w, h, { animate: false, flat });
          for (const mode of [0, 1, 11, 16]) {
            view.setState({ ...lit, mode });
            view.draw();
          }
          view.setState({ ...lit, dim: true });
          view.draw();
        }, `${m.id} at ${w}x${h}${flat ? ' (flat)' : ''}`);
      }
    }
  }
});
