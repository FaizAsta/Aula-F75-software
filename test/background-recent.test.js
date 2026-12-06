'use strict';

/*
 * Recently used backgrounds (Settings > Theme > Background).
 *
 * The tiles are None, the + box (second), the pictures / videos / GIFs used lately (newest first), then the built-in pictures.
 * The desktop app keeps those recent ones as files in its data folder and remembers only their names. These tests check the name and
 * list rules, the real saving, reading and tidying on a real folder, and that the page, the preload and the main process are wired.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BG = require('../src/js/background.js');
const bgvideo = require('../bgvideo.js');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aula-bgrecent-'));
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(32, 1)]);

// ------------------------------------------------------------------ names and the list

test('a kept picture has its own name shape, and every kept file (picture, video, GIF) counts as a recent name', () => {
  const name = BG.newPictureName(1732190000000);
  assert.equal(name, 'bgp-1732190000000.webp');
  assert.ok(BG.isPictureName(name));
  assert.ok(BG.isRecentName(name) && BG.isRecentName('bg-1732190000000.mp4') && BG.isRecentName('bg-1732190000000.gif'));
  for (const bad of ['', null, undefined, 42, 'bgp-1.webp', 'bgp-1732190000000.png', '../bgp-1732190000000.webp', 'bgp-1732190000000.webp/x', 'photo.webp', 'bg-notes.mp4']) {
    assert.equal(BG.isRecentName(bad), false, `${bad} is not a kept file`);
  }
  assert.equal(BG.isVideoName(name), false, 'a picture copy is never played as a video');
});

test('the kind, caption, time and address of a kept file follow from its name', () => {
  assert.equal(BG.recentKind('bgp-1732190000000.webp'), 'image');
  assert.equal(BG.recentKind('bg-1732190000000.mp4'), 'video');
  assert.equal(BG.recentKind('bg-1732190000000.gif'), 'animated');
  assert.equal(BG.recentKind('x.mp4'), null);
  assert.equal(BG.recentLabel('bgp-1732190000000.webp'), 'Your picture');
  assert.equal(BG.recentLabel('bg-1732190000000.mp4'), 'Your video');
  assert.equal(BG.recentLabel('bg-1732190000000.gif'), 'Your GIF');
  assert.equal(BG.recentTime('bgp-1732190000000.webp'), 1732190000000);
  assert.equal(BG.recentTime('bg-1732190000001.mp4'), 1732190000001);
  assert.equal(BG.recentTime('nope'), 0);
  const base = 'file:///C:/Users/me/AppData/Roaming/Aula%20Control/backgrounds/';
  assert.equal(BG.recentUrl(base, 'bgp-1732190000000.webp'), `${base}bgp-1732190000000.webp`);
  assert.equal(BG.recentCss(base, 'bgp-1732190000000.webp'), `url("${base}bgp-1732190000000.webp")`);
  assert.equal(BG.recentUrl('', 'bgp-1732190000000.webp'), '', 'no folder, no address');
  assert.equal(BG.recentUrl('https://evil.example/', 'bgp-1732190000000.webp'), '', 'only the app\'s own folder');
  assert.equal(BG.recentUrl(base, '../secret.webp'), '', 'only kept names');
});

test('the recent list: newest first, no repeats, at most MAX_RECENT, bad entries dropped', () => {
  assert.equal(BG.MAX_RECENT, 6);
  const n = (i) => `bg-${1732190000000 + i}.mp4`;
  assert.deepEqual(BG.parseRecent(undefined), []);
  assert.deepEqual(BG.parseRecent('not json'), []);
  assert.deepEqual(BG.parseRecent('{"a":1}'), []);
  assert.deepEqual(BG.parseRecent(JSON.stringify([n(1), '../x', n(2), n(1), 7, null])), [n(1), n(2)]);
  assert.equal(BG.parseRecent(JSON.stringify(Array.from({ length: 20 }, (_, i) => n(i)))).length, 6);
  // adding: a new name goes first, an old one moves to the front, the oldest is pushed out
  let r = BG.pushRecent([n(1), n(2)], n(3));
  assert.deepEqual(r, { list: [n(3), n(1), n(2)], dropped: [] });
  r = BG.pushRecent(r.list, n(2));
  assert.deepEqual(r.list, [n(2), n(3), n(1)]);
  let full = Array.from({ length: 6 }, (_, i) => n(i));
  r = BG.pushRecent(full, n(9));
  assert.equal(r.list.length, 6);
  assert.equal(r.list[0], n(9));
  assert.deepEqual(r.dropped, [n(5)], 'the oldest one goes, and its file with it');
  assert.deepEqual(BG.pushRecent(full, n(3)).dropped, [], 'using one that is already there drops nothing');
  assert.deepEqual(BG.pushRecent([n(1)], 'junk'), { list: [n(1)], dropped: [] }, 'a name that is not a kept file is not added');
  assert.deepEqual(BG.dropRecent([n(1), n(2), n(3)], n(2)), [n(1), n(3)]);
});

test('only WebP bytes are accepted as a kept picture', () => {
  assert.ok(BG.isWebpBytes(WEBP));
  assert.ok(BG.isWebpBytes(new Uint8Array(WEBP)));
  for (const bad of [null, undefined, Buffer.alloc(0), Buffer.from('RIFF'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.from('\x89PNG\r\n\x1a\n0000'), Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(8)])]) {
    assert.equal(BG.isWebpBytes(bad), false);
  }
});

// ------------------------------------------------------------------ real files

test('savePicture() keeps a WebP under a new bgp- name, never overwrites, and refuses anything else', async () => {
  const dir = path.join(tmp(), 'backgrounds'); // the folder does not exist yet
  const a = await bgvideo.savePicture(WEBP, dir, 1732190000000);
  assert.deepEqual(a, { ok: true, name: 'bgp-1732190000000.webp' });
  assert.deepEqual(fs.readFileSync(path.join(dir, a.name)), WEBP);
  // the same millisecond: the next free name, the first file untouched
  const b = await bgvideo.savePicture(new Uint8Array(WEBP), dir, 1732190000000);
  assert.equal(b.ok, true);
  assert.notEqual(b.name, a.name);
  assert.ok(BG.isPictureName(b.name));
  assert.deepEqual(fs.readFileSync(path.join(dir, a.name)), WEBP);
  // ArrayBuffer works too
  assert.equal((await bgvideo.savePicture(WEBP.buffer.slice(WEBP.byteOffset, WEBP.byteOffset + WEBP.length), dir, 1732190000100)).ok, true);
  // not a picture we keep: nothing is written
  const before = fs.readdirSync(dir).length;
  for (const bad of [undefined, null, 'RIFF....WEBP', {}, Buffer.alloc(0), Buffer.from('GIF89a'), Buffer.alloc(BG.MAX_STORED + 1, 0x52)]) {
    const r = await bgvideo.savePicture(bad, dir, 1732190009999);
    assert.equal(r.ok, false);
    assert.ok(r.error);
  }
  assert.equal(fs.readdirSync(dir).length, before, 'refused pictures leave no file behind');
});

test('readPicture() gives a kept picture back by name, and only by a bgp- name', async () => {
  const dir = tmp();
  const { name } = await bgvideo.savePicture(WEBP, dir, 1732190000000);
  const r = await bgvideo.readPicture(name, dir);
  assert.equal(r.ok, true);
  assert.equal(r.type, 'image/webp');
  assert.deepEqual(Buffer.from(r.data), WEBP);
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'bg-1732190000000.mp4'), 'video');
  for (const bad of ['secret.txt', '../secret.txt', 'bg-1732190000000.mp4', `../${path.basename(dir)}/${name}`, '', null, undefined, 'bgp-1732190000999.webp']) {
    const x = await bgvideo.readPicture(bad, dir);
    assert.equal(x.ok, false, `${bad} is refused`);
  }
  assert.match((await bgvideo.readPicture('bgp-1732190000999.webp', dir)).error, /gone/, 'a missing file says so');
  fs.writeFileSync(path.join(dir, 'bgp-1732190000555.webp'), 'not a webp file at all');
  assert.equal((await bgvideo.readPicture('bgp-1732190000555.webp', dir)).ok, false, 'a damaged file is not served');
});

test('tidy() keeps every name in the list, deletes the other kept files, and never touches anything else', async () => {
  const dir = tmp();
  const names = ['bg-1732190000001.mp4', 'bg-1732190000002.gif', 'bgp-1732190000003.webp', 'bgp-1732190000004.webp', 'bg-1732190000005.webm'];
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
  fs.writeFileSync(path.join(dir, 'bg-holiday.mp4'), 'mine too');
  const gone = await bgvideo.tidy(dir, [names[0], names[2]]);
  assert.deepEqual(gone.sort(), [names[1], names[3], names[4]].sort());
  assert.deepEqual(fs.readdirSync(dir).sort(), ['bg-1732190000001.mp4', 'bg-holiday.mp4', 'bgp-1732190000003.webp', 'notes.txt'].sort());
  // a single name still works, and so does an empty list
  assert.deepEqual(await bgvideo.tidy(dir, 'bg-1732190000001.mp4'), ['bgp-1732190000003.webp']);
  assert.deepEqual(await bgvideo.tidy(dir, []), ['bg-1732190000001.mp4']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['bg-holiday.mp4', 'notes.txt']);
});

// ------------------------------------------------------------------ the page, the preload and the main process

test('the + box is inside the tile grid and the page puts it second, right after None, ahead of the recent tiles and the built-in pictures', () => {
  const html = read('src', 'index.html');
  const set = html.slice(html.indexOf('id="bgPresetSet"'), html.indexOf('</section>', html.indexOf('id="bgPresetSet"')));
  assert.match(set, /<div class="bg-presets" id="bgPresets" role="radiogroup"[^>]*>\s*<button class="bg-tile bg-add" id="bgPick"/, 'the + box lives in the grid the page fills');
  const app = read('src', 'js', 'app.js');
  assert.match(app, /bgBox\.replaceChildren\(none, pickBtn, customTile, \.\.\.recent, \.\.\.presets\)/, 'None, +, (your own without a tile), recent, built-in');
  assert.match(app, /const pickBtn = \$\('#bgPick'\);/);
  assert.doesNotMatch(app, /const pickBtn = \$\('#bgPick'\); \/\/ the "\+" box at the end/, 'the + box is no longer the last tile');
});

test('picking a new picture or video keeps it for the list, and the list is saved, capped and cleaned', () => {
  const app = read('src', 'js', 'app.js');
  // the list is remembered under its own key, as names only
  assert.match(app, /const BG_RECENT_KEY = 'aula\.bgRecent'/);
  assert.match(app, /let bgRecent = BG\.parseRecent\(store\.getItem\(BG_RECENT_KEY\)\)/);
  assert.match(app, /store\.setItem\(BG_RECENT_KEY, JSON\.stringify\(bgRecent\)\)/);
  // only where the desktop app can keep files
  assert.match(app, /const canKeepRecent = \(\) => !!\(host && host\.bgVideoBase && host\.saveBackgroundPicture && host\.readBackgroundPicture && host\.tidyBackgroundVideo\)/);
  // a new still picture is saved as a file; a new video / GIF already is one
  assert.match(app, /const kept = await keepPictureFile\(data\);[\s\S]*?setBackground\('custom', data, kept\);[\s\S]*?showRecent\(kept\);/);
  assert.match(app, /setBackground\('video', r\.name\);\s*showRecent\(r\.name\);/);
  // newest first; a used one moves to the front; the pushed-out one's file goes
  assert.match(app, /const r = BG\.pushRecent\(bgRecent, name\);/);
  assert.match(app, /if \(r\.dropped\.length\) syncKeptFiles\(\);/);
  // the files that stay are the list plus the video in use, and the delete waits for the previews to let go
  assert.match(app, /host\.tidyBackgroundVideo\(\[\.\.\.bgRecent, \.\.\.\(BG\.isVideoName\(active\) \? \[active\] : \[\]\)\]\)/);
  assert.match(app, /setTimeout\(\(\) => \{[\s\S]*?tidyBackgroundVideo[\s\S]*?\}, 400\)/);
  const tiles = app.slice(app.indexOf('function renderBgTiles'), app.indexOf('function renderBgPresets'));
  assert.match(tiles, /for \(const v of \$\$\('\.bg-tile-wrap video', bgBox\)\) \{\s*v\.removeAttribute\('src'\);\s*v\.load\(\);/, 'the small video previews let go of their files before the tiles are replaced');
});

test('a recent tile brings its picture or video back; the x and the Delete key forget it', () => {
  const app = read('src', 'js', 'app.js');
  const choose = app.slice(app.indexOf('async function chooseRecent'), app.indexOf('// An older version kept one picture'));
  assert.match(choose, /host\.readBackgroundPicture\(name\)/, 'a picture is read back from its kept file');
  assert.match(choose, /BG\.isDataImage\(data\) \|\| data\.length > BG\.MAX_STORED/, 'and checked like any picture');
  assert.match(choose, /setBackground\('custom', data, name\)/);
  assert.match(choose, /setBackground\('video', name\)/);
  assert.match(choose, /forgetRecent\(name\); \/\/ its file is gone or damaged/);
  assert.match(app, /const x = e\.target\.closest\('\.bg-tile-x'\);\s*if \(x\) \{\s*forgetRecent\(x\.dataset\.forget\);/);
  assert.match(app, /e\.key === 'Delete' \|\| e\.key === 'Backspace'\) && tiles\[i\]\.dataset\.recent/);
  // forgetting the one in use puts the background back to None first, so no player holds the file
  const forget = app.slice(app.indexOf('function forgetRecent'), app.indexOf('// A shrunk picture (a data URL)'));
  assert.match(forget, /recentActive\(currentBackground\(\), name\)[\s\S]*?setBackground\('none'\);\s*renderBackground\(\);/);
  assert.match(forget, /bgRecent = BG\.dropRecent\(bgRecent, name\);[\s\S]*?syncKeptFiles\(\)/);
  // the + box, inside the grid now, is not mistaken for None when it is tapped
  assert.match(app, /if \(!t \|\| t === pickBtn \|\| t === customTile\) return;/);
  // a recent tile is selected when it is the picture / video in use
  assert.match(app, /function recentActive\(cur, name\) \{\s*return \(cur\.kind === 'video' && cur\.name === name\) \|\| \(cur\.kind === 'custom' && cur\.pic === name\);/);
});

test('a picture or video kept by an older version becomes the first recent one at start', () => {
  const app = read('src', 'js', 'app.js');
  const adopt = app.slice(app.indexOf('async function adoptCurrentBackground'), app.indexOf('  function renderBackground') > 0 ? app.indexOf('function renderBgTiles') : undefined);
  assert.match(adopt, /if \(BG\.isVideoName\(vname\) && !bgRecent\.includes\(vname\)\) showRecent\(vname\)/);
  assert.match(adopt, /keepPictureFile\(data\)/);
  assert.match(adopt, /store\.setItem\(BG_PIC_KEY, name\)/);
  assert.match(app, /adoptCurrentBackground\(\)\.catch\(\(\) => \{\}\);/);
  // the first thing drawn is None and the + box, before the folder of built-in pictures is listed
  assert.match(app, /renderBgTiles\(\); \/\/ None, the \+ box and the recently used ones come first[\s\S]*?host\.listBackgrounds/);
});

test('the preload and the main process offer the three picture calls, and every name is checked', () => {
  const pre = read('preload.js');
  assert.match(pre, /saveBackgroundPicture: \(bytes\) => ipcRenderer\.invoke\('host:save-bg-picture', bytes\)/);
  assert.match(pre, /readBackgroundPicture: \(name\) => ipcRenderer\.invoke\('host:read-bg-picture', String\(name \|\| ''\)\)/);
  const main = read('main.js');
  assert.match(main, /ipcMain\.handle\('host:save-bg-picture', async \(_e, bytes\) =>[\s\S]*?bgVideo\.savePicture\(bytes, bgVideoDir\(\)\)/);
  assert.match(main, /ipcMain\.handle\('host:read-bg-picture', async \(_e, name\) =>[\s\S]*?bgVideo\.readPicture\(name, bgVideoDir\(\)\)/);
  // at start the list and the video in use are protected; everything else kept is deleted
  assert.match(main, /bgLib\.parseRecent\(mem\['aula\.bgRecent'\], Infinity\)/);
  assert.match(main, /if \(bgLib\.isVideoName\(mem\['aula\.bgVideo'\]\)\) names\.push\(mem\['aula\.bgVideo'\]\)/);
  assert.match(main, /bgVideo\.tidy\(bgVideoDir\(\), keptBgNames\(\)\)/);
  // the new keys are allowed in the remembered-data file
  assert.match(main, /\^aula\\\.\[\\w\.-\]\{1,60\}\$/, 'any aula.* key of a sensible length is stored, so aula.bgRecent and aula.bgPicName are too');
});

test('the recent tiles look like the other tiles, with a small x that shows on hover or focus', () => {
  const css = read('src', 'css', 'app.css');
  assert.match(css, /\.bg-tile-wrap \{ position: relative;/);
  assert.match(css, /\.bg-tile-x \{[^}]*opacity: 0;/);
  assert.match(css, /\.bg-tile-wrap:hover \.bg-tile-x, \.bg-tile-x:focus-visible \{ opacity: 1; \}/);
  assert.match(css, /\.bg-tile-wrap \.bg-tile-pic \{ overflow: hidden; \}/, 'a video preview is clipped to the rounded corners');
  const ru = read('src', 'js', 'i18n-ru.js');
  const ar = read('src', 'js', 'i18n-ar.js');
  for (const k of ['"Remove from recent"', '"That picture is gone."', '"Could not open that picture."']) assert.ok(ru.includes(k) && ar.includes(k), `${k} is translated`);
});
