'use strict';

/* The key records of the F75 HE and F75 Max (src/js/keys.js family('he') / family('max')); the F75's own codec is left as it was. */

const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../src/js/keys.js');
const M = require('../src/js/max.js');

const he = K.family('he');
const mx = K.family('max');
const rec = (...b) => Uint8Array.from(b);
const hex = (b) => Buffer.from(b).toString('hex');

test('the F75 codec is what it was: family("f75") is the module\'s own', () => {
  const f = K.family('f75');
  assert.equal(f.decode, K.decode);
  assert.equal(f.encode, K.encode);
  assert.equal(f.LAYER_SIZE, 512);
  assert.equal(f.canDisable, true);
  assert.equal(K.family('anything else').id, 'f75');
  assert.equal(he.canDisable, false);
  assert.equal(mx.canDisable, false);
});

test('records decode the way the vendor driver writes them', () => {
  assert.equal(he.decode(rec(0x02, 0, 0x04, 0)).label, 'A');
  assert.equal(he.decode(rec(0x02, 0x01, 0x06, 0)).label, 'Left Ctrl + C');
  assert.equal(he.decode(rec(0x02, 0, 0xe1, 0)).label, 'Left Shift', 'a modifier as a usage, the way a real F75 HE keeps it');
  assert.equal(he.decode(rec(0x02, 0x02, 0, 0)).label, 'Left Shift', 'and as a mask, the way the F75 Max\'s driver writes it');
  assert.equal(he.decode(rec(0x03, 0xe2, 0, 0)).label, 'Mute');
  assert.equal(he.decode(rec(0, 0, 0, 0)).kind, 'none');
  assert.equal(he.decode(rec(0x06, 2, 1, 1)).kind, 'macro');
  assert.equal(he.decode(rec(0x06, 2, 1, 1)).protected, false);
});

test('anything this app does not know is shown and protected: mouse, snap keys, functions, odd bytes', () => {
  for (const r of [rec(0x01, 1, 0, 0), rec(0x08, 1, 2, 3), rec(0x09, 0, 0, 0), rec(0x0d, 0, 0, 1), rec(0x02, 0, 0xaf, 0), rec(0x02, 0, 0, 0), rec(0x02, 0, 4, 1), rec(0x03, 0x56, 0, 0), rec(0x00, 1, 0, 0), rec(0x02, 1, 0xe0, 0)]) {
    const d = he.decode(r);
    assert.equal(d.kind, 'unknown', hex(r));
    assert.equal(d.protected, true, hex(r));
  }
});

test('a modifier on its own is written the way each keyboard keeps it, and every record round-trips', () => {
  assert.equal(hex(he.encode({ kind: 'mods', mods: 0x01 })), '0200e000');
  assert.equal(hex(mx.encode({ kind: 'mods', mods: 0x01 })), '02010000');
  assert.equal(hex(he.encode({ kind: 'mods', mods: 0x05 })), '02050000', 'two modifiers at once are a mask');
  for (const c of [he, mx]) {
    for (const r of [rec(0x02, 0, 0x04, 0), rec(0x02, 0x03, 0x2c, 0), rec(0x03, 0xcd, 0, 0), rec(0, 0, 0, 0)]) assert.equal(hex(c.encode(c.decode(r))), hex(r));
  }
});

test('what cannot be written is refused, not guessed', () => {
  for (const c of [he, mx]) {
    assert.throws(() => c.encode({ kind: 'key', usage: 0xaf }), RangeError);
    assert.throws(() => c.encode({ kind: 'media', usage: 0x7fff }), RangeError);
    assert.throws(() => c.encode({ kind: 'mods', mods: 0 }), RangeError);
    assert.throws(() => c.encode({ kind: 'combo', usage: 0x04, mods: 0x1ff }), RangeError);
    assert.throws(() => c.encode({ kind: 'macro' }), RangeError);
    assert.throws(() => c.encode(null), RangeError);
  }
});

test('the F75 Max\'s factory keys cover its whole layout except Fn, and read as what the caps say', () => {
  const layout = M.keyLayout();
  const f = K.maxFactoryLayer();
  assert.equal(f.length, 576);
  const names = { Esc: 'Esc', Space: 'Space', Q: 'Q', Enter: 'Enter', Backspace: 'Backspace' };
  for (const k of layout) {
    const d = mx.decode(K.codeAt(f, k.led));
    if (k.legend === 'Fn') assert.equal(d.kind, 'none', 'Fn has no record: it is left alone');
    else assert.ok(['key', 'mods'].includes(d.kind), `${k.legend} is a key or a modifier`);
    if (names[k.legend]) assert.equal(d.label, names[k.legend]);
  }
  assert.equal(K.MAX_FACTORY.length, layout.length - 1);
  assert.deepEqual([...K.MAX_FACTORY.map(([i]) => i)].sort((a, b) => a - b), layout.filter((k) => k.legend !== 'Fn').map((k) => k.led).sort((a, b) => a - b));
});
