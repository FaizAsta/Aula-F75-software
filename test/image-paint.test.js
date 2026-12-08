'use strict';

/*
 * Image paint (js/image-paint.js): the frame on the picture and the colour each key takes from it. No page is needed: the picture is a
 * made-up block of pixels, and the keys are the real ones of the layouts.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const L = require('../src/js/layout.js');
const IP = require('../src/js/image-paint.js');

/** A picture w x h whose pixel colour is fn(x, y) -> [r, g, b]. */
function picture(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}
const near = (a, b, tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const keyOf = (name) => L.KEYS.find((k) => k.n === name);

// ------------------------------------------------------------------------------------------------ the frame

test('fitFrame: the biggest keyboard-shaped frame that fits, in the middle of the picture', () => {
  // a wide picture: the frame takes its full height
  const wide = IP.fitFrame(2000, 500, 16, 6);
  assert.equal(wide.h, 1);
  assert.ok(Math.abs((wide.w * 2000) / (wide.h * 500) - 16 / 6) < 1e-9, 'the frame has the keyboard shape');
  assert.ok(Math.abs(wide.x - (1 - wide.w) / 2) < 1e-9 && wide.y === 0, 'centred');
  // a tall picture: the frame takes its full width
  const tall = IP.fitFrame(500, 2000, 16, 6);
  assert.equal(tall.w, 1);
  assert.ok(Math.abs((tall.w * 500) / (tall.h * 2000) - 16 / 6) < 1e-9);
  assert.ok(Math.abs(tall.y - (1 - tall.h) / 2) < 1e-9 && tall.x === 0);
  // nothing usable to go on: the whole picture
  assert.deepEqual(IP.fitFrame(0, 0, 16, 6), { x: 0, y: 0, w: 1, h: 1 });
});

test('moveFrame stops at the picture edge and keeps the frame size', () => {
  const f = { x: 0.2, y: 0.2, w: 0.5, h: 0.4 };
  assert.deepEqual(IP.moveFrame(f, 0.1, -0.1), { x: 0.30000000000000004, y: 0.1, w: 0.5, h: 0.4 });
  const far = IP.moveFrame(f, 5, 5);
  assert.ok(far.x + far.w <= 1 + 1e-12 && far.y + far.h <= 1 + 1e-12);
  assert.equal(far.w, 0.5);
  const back = IP.moveFrame(f, -5, -5);
  assert.deepEqual([back.x, back.y], [0, 0]);
});

test('resizeFrame: the opposite side stays put, and the frame never gets smaller than MIN or leaves the picture', () => {
  const f = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
  const e = IP.resizeFrame(f, 'e', 0.1, 0.5); // dy does nothing to a side handle that has no north / south
  assert.ok(near([e.x, e.y, e.w, e.h], [0.2, 0.2, 0.5, 0.4], 1e-9));
  const nw = IP.resizeFrame(f, 'nw', -0.1, -0.1); // the south-east corner stays
  assert.ok(near([nw.x + nw.w, nw.y + nw.h], [0.6, 0.6], 1e-9));
  assert.ok(near([nw.x, nw.y], [0.1, 0.1], 1e-9));
  const squash = IP.resizeFrame(f, 'e', -5, 0); // dragged past the west side
  assert.ok(Math.abs(squash.w - IP.MIN) < 1e-9 && squash.x === 0.2);
  const out = IP.resizeFrame(f, 'se', 5, 5);
  assert.ok(Math.abs(out.x + out.w - 1) < 1e-9 && Math.abs(out.y + out.h - 1) < 1e-9);
  const out2 = IP.resizeFrame(f, 'nw', -5, -5);
  assert.deepEqual([out2.x, out2.y], [0, 0]);
});

test('clampFrame repairs a frame that is out of range or not a number', () => {
  const c = IP.clampFrame({ x: -1, y: 2, w: 3, h: NaN });
  assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= 1 && c.y + c.h <= 1 && c.w >= IP.MIN && c.h >= IP.MIN);
});

// ------------------------------------------------------------------------------------------------ the colours

test('sampleKeys: a picture of three stripes gives the left keys one colour, the middle another, the right a third', () => {
  L.use('f75');
  const px = picture(300, 120, (x) => (x < 100 ? [255, 0, 0] : x < 200 ? [0, 255, 0] : [0, 0, 255]));
  const colours = IP.sampleKeys(px, { x: 0, y: 0, w: 1, h: 1 }, L.KEYS, L.WIDTH, L.HEIGHT);
  assert.equal(colours.size, L.KEYS.length, 'every key has a colour');
  assert.deepEqual(colours.get(keyOf('Q').led), [255, 0, 0]); // x 2.5 of 16: the red third (x < 5.33)
  assert.deepEqual(colours.get(keyOf('G').led), [0, 255, 0]); // x about 8 of 16
  assert.deepEqual(colours.get(keyOf('Enter').led), [0, 0, 255]);
  for (const c of colours.values()) assert.ok(c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255));
});

test('sampleKeys: top and bottom rows take the top and bottom of the picture (the picture is not flipped)', () => {
  L.use('f75');
  const px = picture(160, 100, (x, y) => (y < 50 ? [255, 255, 255] : [0, 0, 0]));
  const colours = IP.sampleKeys(px, { x: 0, y: 0, w: 1, h: 1 }, L.KEYS, L.WIDTH, L.HEIGHT);
  assert.deepEqual(colours.get(keyOf('F1').led), [255, 255, 255]);
  assert.deepEqual(colours.get(keyOf('Space').led), [0, 0, 0]);
});

test('sampleKeys: the frame decides which part of the picture the keys see', () => {
  L.use('f75');
  const px = picture(300, 120, (x) => (x < 100 ? [255, 0, 0] : x < 200 ? [0, 255, 0] : [0, 0, 255]));
  const onBlue = IP.sampleKeys(px, { x: 0.7, y: 0.1, w: 0.25, h: 0.8 }, L.KEYS, L.WIDTH, L.HEIGHT);
  assert.ok([...onBlue.values()].every((c) => near(c, [0, 0, 255])), 'a frame entirely on the blue stripe makes every key blue');
  // half of the board over red, half over green: the keys on the seam are never a blend of the whole picture
  const seam = IP.sampleKeys(px, { x: 0.2, y: 0, w: 0.3, h: 1 }, L.KEYS, L.WIDTH, L.HEIGHT);
  assert.deepEqual(seam.get(keyOf('Tab').led), [255, 0, 0]);
  assert.deepEqual(seam.get(keyOf('PgUp').led), [0, 255, 0]);
});

test('sampleKeys: the gap between keys does not bleed a neighbour in', () => {
  L.use('f75');
  // a one-pixel-wide white line at the border of key Q and key W, black elsewhere: both keys stay black
  const q = keyOf('Q');
  const edge = q.x + q.w; // in key units
  const px = picture(1600, 630, (x) => (Math.abs((x / 1600) * L.WIDTH - edge) < 0.02 ? [255, 255, 255] : [0, 0, 0]));
  const colours = IP.sampleKeys(px, { x: 0, y: 0, w: 1, h: 1 }, L.KEYS, L.WIDTH, L.HEIGHT);
  assert.deepEqual(colours.get(q.led), [0, 0, 0]);
  assert.deepEqual(colours.get(keyOf('W').led), [0, 0, 0]);
});

test('sampleKeys works on every layout, and a tiny picture still gives every key a colour', () => {
  for (const id of ['f75', 'f87']) {
    if (!L.use(id) && L.id !== id) continue;
    const px = picture(2, 2, (x, y) => [x * 255, y * 255, 128]);
    const colours = IP.sampleKeys(px, { x: 0, y: 0, w: 1, h: 1 }, L.KEYS, L.WIDTH, L.HEIGHT);
    assert.equal(colours.size, L.KEYS.length, id);
  }
});

test('sampleKeys gives nothing for a missing picture or a layout of no size', () => {
  assert.equal(IP.sampleKeys(null, { x: 0, y: 0, w: 1, h: 1 }, [], 16, 6).size, 0);
  const px = picture(4, 4, () => [1, 2, 3]);
  assert.equal(IP.sampleKeys(px, { x: 0, y: 0, w: 1, h: 1 }, [{ led: 0, x: 0, y: 0, w: 1, h: 1 }], 0, 0).size, 0);
});

test('saturate: 1 is the colour as it is, 0 is grey, more is further from grey', () => {
  assert.deepEqual(IP.saturate([200, 100, 50], 1), [200, 100, 50]);
  const grey = IP.saturate([200, 100, 50], 0);
  assert.ok(grey[0] === grey[1] && grey[1] === grey[2]);
  const more = IP.saturate([200, 100, 50], 2);
  assert.ok(more[0] > 200 - 1 && more[2] < 50 + 1);
  assert.ok(more.every((v) => v >= 0 && v <= 255));
});

test('sampleKeys applies the saturation option', () => {
  const px = picture(4, 4, () => [240, 60, 60]);
  const keys = [{ led: 7, x: 0, y: 0, w: 1, h: 1 }];
  const grey = IP.sampleKeys(px, { x: 0, y: 0, w: 1, h: 1 }, keys, 1, 1, { saturation: 0 }).get(7);
  assert.ok(grey[0] === grey[1] && grey[1] === grey[2]);
  assert.deepEqual(IP.sampleKeys(px, { x: 0, y: 0, w: 1, h: 1 }, keys, 1, 1, { saturation: 1 }).get(7), [240, 60, 60]);
});
