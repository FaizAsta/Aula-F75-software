'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const M = require('../src/js/music-core.js');

test('a live frame is R G B per LED, made from the three planes', () => {
  assert.deepStrictEqual([...M.interleave(Uint8Array.from([1, 2, 3, 4, 5, 6]))], [1, 3, 5, 2, 4, 6]);
});

test('ColorFull off gives the chosen colour, on gives a drifting rainbow', () => {
  assert.deepStrictEqual(M.colorAt(0.5, 0, { colorful: false, color: [9, 8, 7] }), [9, 8, 7]);
  assert.notDeepStrictEqual(M.colorAt(0.5, 0, {}), M.colorAt(0.5, 2000, {}));
});

test('Electron is allowed to capture the system sound', () => {
  const main = fs.readFileSync(require.resolve('../main.js'), 'utf8');
  assert.match(main, /display-capture/);
});
