'use strict';

/* The texts the F75 Max / F75 HE key assignment card adds (max-ui.js, keys-ui.js, max.js, he.js, keyassign.js, keys.js) have a Russian and an Arabic entry,
 * and the code still says them exactly that way (so an entry cannot go stale unnoticed). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dict = {};
global.window = { AulaI18n: { add: (code, d) => (dict[code] = d), plural: { ru: () => '', ar: () => '' } } };
require('../src/js/i18n-ru.js');
require('../src/js/i18n-ar.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'js', f), 'utf8');
const code = ['max-ui.js', 'keys-ui.js', 'max.js', 'he.js', 'keyassign.js', 'keys.js'].map(src).join('\n').replace(/\\u2019/g, '\u2019');

const TEXTS = [
  'Key assignment',
  'Factory default',
  'Reading keys',
  'That key is outside this keyboard\u2019s key table.',
  'Key sent to the keyboard. It cannot be read back, so it is not checked.',
  'The keyboard accepted every step. It cannot be read back, so the keys themselves are not checked.',
  'The keyboard acknowledged every page of the key table.',
  'The keyboard changed while its keys were being read.',
  'Key assignment needs the USB-C cable. The 2.4G dongle only carries 32 bytes at a time.',
  'Key assignment needs the USB-C cable: the 2.4G dongle carries 32 bytes at a time and a key table is 576.',
  'Changes go to the keyboard when you press Apply. Restore puts keys back to what the keyboard makes them. The Fn key is never changed.',
  'Key assignment is experimental and has not been tried on a real F75 Max yet. It needs the USB-C cable. Nothing is sent until you press Apply.',
];

test('every text the key assignment card adds is in the Russian and the Arabic dictionary', () => {
  for (const t of TEXTS) {
    // the card's own long texts are written across lines in the code; compare without the line breaks
    assert.ok(code.replace(/'\s*\+\s*'/g, '').includes(t) || code.includes(t.replace(/\.\s/g, '. ')), `the code still says: ${t.slice(0, 50)}`);
    for (const l of ['ru', 'ar']) assert.ok(typeof dict[l][t] === 'string' && dict[l][t].length > 3, `${l}: ${t.slice(0, 50)}`);
  }
});

test('the patterns keep their holes in both languages', () => {
  const n = '{#n} keys sent to the keyboard. It cannot be read back, so they are not checked.';
  const m = 'The key table was not acknowledged by the keyboard ({name})';
  for (const l of ['ru', 'ar']) {
    assert.match(dict[l][n], /\{n\}/, `${l} count`);
    assert.match(dict[l][m], /\{name\}/, `${l} name`);
  }
  assert.ok(code.includes('keys sent to the keyboard. It cannot be read back, so they are not checked.'));
  assert.ok(code.includes('The key table was not acknowledged by the keyboard ('));
});
