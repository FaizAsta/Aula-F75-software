'use strict';

/*
 * Starting a demo of one model (a card on the Demo keyboards screen, say the F87) switches the layout the app draws to that model. The
 * Connected devices screen must not follow it: a real F75 stays an F75 there, with the F75 picture, and the layout the person had
 * comes back when the demo ends, whether or not they had picked it by hand in Settings.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/js/layout.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'js', f), 'utf8');

test.afterEach(() => L.use('f75'));

test('deviceModel(): the model chosen in Settings wins, then the USB name, then the person\'s own model', () => {
  assert.equal(L.deviceModel('AULA F75', { modelSet: false, own: 'f87' }), 'f75', 'the name says F75, whatever the own model is');
  assert.equal(L.deviceModel('AULA F75 Pro', { own: 'f75' }), 'f75pro', 'the name says F75 Pro');
  assert.equal(L.deviceModel('AULA F87', { own: 'f75' }), 'f87');
  assert.equal(L.deviceModel('USB Keyboard', { own: 'f75pro' }), 'f75pro', 'a name that says nothing falls back to the own model');
  assert.equal(L.deviceModel('', { own: 'f87' }), 'f87', 'the Bluetooth card has no name');
  assert.equal(L.deviceModel('AULA F87', { modelSet: true, own: 'f75' }), 'f75', 'a model picked by hand is not second-guessed from the name');
  assert.equal(L.deviceModel('AULA F75'), 'f75', 'no state at all gives the default model');
  assert.equal(L.deviceModel('USB Keyboard', { own: 'nope' }), L.DEFAULT_MODEL, 'an unknown own model gives the default model');
});

test('deviceModel() does not look at the layout in use, so a demo F87 cannot turn a real F75 into an F87', () => {
  L.use('f87'); // what starting the demo F87 does
  assert.equal(L.id, 'f87');
  assert.equal(L.deviceModel('AULA F75', { own: 'f75' }), 'f75');
  assert.equal(L.deviceModel('Keyboard', { modelSet: true, own: 'f75' }), 'f75');
  assert.equal(L.deviceModel('Keyboard', { modelSet: false, own: 'f75' }), 'f75');
  L.use('f75pro');
  assert.equal(L.deviceModel('AULA F75', { own: 'f75' }), 'f75');
});

test('the Connected devices screen draws a real F75 family board from deviceModel, never from the layout in use', () => {
  const home = read('home.js');
  assert.doesNotMatch(home, /window\.AulaLayout\.id\) \? window\.AulaLayout\.id/, 'the old picture rule that followed the demo layout is gone');
  assert.match(home, /const modelPic = \(name\) => \{\s*const id = A\.modelFor \? A\.modelFor\(name\)/, 'the picture comes from the app\'s modelFor');
  assert.match(home, /pic: isMax \? d\.family : modelPic\(d\.name \|\| d\.label\)/, 'a real board is asked for by its own USB name');
  assert.match(home, /real: true, pic: modelPic\(''\)/, 'the Bluetooth card as well');
  assert.doesNotMatch(home, /modelPic\(\)/, 'every caller says which board it is');
});

test('app.js: the person\'s own model is what modelFor uses, and it is exported for the device screen', () => {
  const app = read('app.js');
  assert.match(app, /const ownModel = \(\) => \(prefs\.demo && L\.hasModel\(prefs\.modelBeforeDemo\) \? prefs\.modelBeforeDemo : prefs\.model\)/);
  assert.match(app, /const modelFor = \(name\) => L\.deviceModel\(name, \{ modelSet: prefs\.modelSet === true, own: ownModel\(\) \}\)/);
  assert.match(app, /window\.aulaApp = \{[^}]*\bownModel, modelFor\b/);
});

test('app.js: the model before a demo is kept in the prefs, so it survives a restart while the demo is on', () => {
  const app = read('app.js');
  assert.match(app, /if \(!prefs\.demo \|\| !L\.hasModel\(prefs\.modelBeforeDemo\)\) delete prefs\.modelBeforeDemo;/, 'dropped on load when there is no demo or the value is junk');
  assert.doesNotMatch(app, /let modelBeforeDemo\b/, 'no longer a variable that a restart loses');
  const start = app.match(/async function startDemo\(modelId\) \{[\s\S]*?\n  \}\n/)[0];
  assert.match(start, /if \(!L\.hasModel\(prefs\.modelBeforeDemo\)\) prefs\.modelBeforeDemo = prefs\.model;/, 'the first demo card remembers the model; a second card does not overwrite it');
});

test('app.js: ending the demo puts the model back even when the person had picked it by hand before, but not when they pick one during the demo', () => {
  const app = read('app.js');
  const set = app.match(/async function setDemo\(on, label = 'Demo keyboard'\) \{[\s\S]*?\n  \}\n/)[0];
  assert.match(set, /if \(!on\) \{\s*const back = prefs\.modelBeforeDemo;\s*delete prefs\.modelBeforeDemo;\s*if \(L\.hasModel\(back\) && back !== prefs\.model\) applyModel\(back\);/);
  assert.doesNotMatch(set, /modelSet/, 'a hand-picked model from before the demo no longer stops the restore (that left a real F75 drawn as the demo F87)');
  const apply = app.match(/function applyModel\(id, \{ manual = false \} = \{\}\) \{[\s\S]*?\n  \}\n/)[0];
  assert.match(apply, /if \(manual\) \{\s*prefs\.modelSet = true;\s*delete prefs\.modelBeforeDemo;/, 'a pick made in Settings during the demo is kept');
});
