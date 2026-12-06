'use strict';

/*
 * The capture files on disk (capture-store.js).
 *
 * Why this is tested: the recorder is on all the time, so it must never fill the disk, never lose what it was handed, and never stop
 * the keyboard link when the disk or the folder misbehaves.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, NAME_RE } = require('../capture-store.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aula-capture-test-'));
const at = (y, mo, d, h, mi, s) => new Date(y, mo - 1, d, h, mi, s).getTime();
const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');

test('the first write starts a file named by the time, with the header at the top; every write is on disk at once', () => {
  const dir = tmp();
  const s = createStore({ dir, now: () => at(2026, 12, 5, 17, 32, 10), header: (part) => `HEADER part ${part}\n` });
  assert.equal(s.file, null);
  assert.equal(s.write('one\n'), true);
  assert.equal(path.basename(s.file), 'aula-capture-2026-12-05_17-32-10.txt');
  assert.match(path.basename(s.file), NAME_RE);
  s.write('two\n');
  // read from another handle before anything is closed: nothing is held back in memory
  assert.equal(read(dir, 'aula-capture-2026-12-05_17-32-10.txt'), 'HEADER part 1\none\ntwo\n');
  s.close();
});

test('a file that gets big is closed and the run goes on in "-part2", with its own header; the order of the list is by time then part', () => {
  const dir = tmp();
  let t = at(2026, 12, 5, 8, 0, 0);
  const s = createStore({ dir, maxFileBytes: 100, now: () => t, header: (part) => `H${part}\n` });
  for (let i = 0; i < 12; i++) s.write(`line number ${i} ${'x'.repeat(20)}\n`);
  const names = s.list().map((r) => r.name);
  assert.ok(names.length >= 3, `rotated more than once: ${names}`);
  assert.equal(names[0], 'aula-capture-2026-12-05_08-00-00.txt');
  assert.equal(names[1], 'aula-capture-2026-12-05_08-00-00-part2.txt', '"-part2" comes after the plain name, not before it');
  assert.match(read(dir, names[1]), /^H2\n/);
  const all = s.readSession().toString();
  for (let i = 0; i < 12; i++) assert.ok(all.includes(`line number ${i} `), `line ${i} survived the rotation`);
  assert.ok(all.indexOf('line number 0 ') < all.indexOf('line number 11 '), 'in order');
  s.close();
});

test('old files go first when there are too many or they add up to too much; the one being written never goes', () => {
  const dir = tmp();
  for (let d = 1; d <= 5; d++) fs.writeFileSync(path.join(dir, `aula-capture-2026-11-0${d}_10-00-00.txt`), 'x'.repeat(1000));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not mine');
  const s = createStore({ dir, maxFiles: 3, maxTotalBytes: 10_000, now: () => at(2026, 12, 5, 1, 0, 0) });
  s.write('new\n');
  const left = s.list().map((r) => r.name);
  assert.deepEqual(left, ['aula-capture-2026-11-04_10-00-00.txt', 'aula-capture-2026-11-05_10-00-00.txt', 'aula-capture-2026-12-05_01-00-00.txt'], 'the three newest, oldest deleted first');
  assert.ok(fs.existsSync(path.join(dir, 'notes.txt')), 'a file that is not a capture is never touched');
  s.close();

  const dir2 = tmp();
  for (let d = 1; d <= 4; d++) fs.writeFileSync(path.join(dir2, `aula-capture-2026-11-0${d}_10-00-00.txt`), 'x'.repeat(4000));
  const s2 = createStore({ dir: dir2, maxTotalBytes: 9000, now: () => at(2026, 12, 5, 1, 0, 0) });
  s2.write('new\n');
  assert.ok(s2.totalBytes() <= 9000, `under the size limit: ${s2.totalBytes()}`);
  assert.ok(s2.list().some((r) => r.name.startsWith('aula-capture-2026-12-05')), 'the current file is still there');
  s2.close();
});

test('a limit smaller than the current file still keeps the current file', () => {
  const dir = tmp();
  const s = createStore({ dir, maxFileBytes: 10_000, maxTotalBytes: 50, maxFiles: 1, now: () => at(2026, 12, 5, 1, 0, 0) });
  s.write('x'.repeat(500) + '\n');
  assert.equal(s.list().length, 1);
  assert.ok(read(dir, s.list()[0].name).length >= 500);
  s.close();
});

test('tail gives the last lines of this run, across parts, without reading the whole file', () => {
  const dir = tmp();
  const s = createStore({ dir, maxFileBytes: 200, now: () => at(2026, 12, 5, 1, 0, 0) });
  for (let i = 1; i <= 40; i++) s.write(`row ${i}\n`);
  const t = s.tail(5).split('\n');
  assert.deepEqual(t, ['row 36', 'row 37', 'row 38', 'row 39', 'row 40']);
  assert.equal(s.tail(1000).split('\n').at(-1), 'row 40');
  s.close();
  assert.equal(createStore({ dir: tmp() }).tail(10), '', 'nothing written yet');
});

test('a run only reads its own files back, not an older run\'s', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'aula-capture-2026-11-01_10-00-00.txt'), 'OLD RUN\n');
  const s = createStore({ dir, now: () => at(2026, 12, 5, 1, 0, 0) });
  s.write('this run\n');
  assert.equal(s.readSession().toString(), 'this run\n');
  assert.ok(!s.tail(50).includes('OLD RUN'));
  s.close();
});

test('a copy for a developer is the end of the run when it is bigger than the limit', () => {
  const dir = tmp();
  const s = createStore({ dir, maxFileBytes: 1_000_000, now: () => at(2026, 12, 5, 1, 0, 0) });
  s.write('A'.repeat(500) + 'END\n');
  const b = s.readSession(100);
  assert.equal(b.length, 100);
  assert.ok(b.toString().endsWith('END\n'));
  s.close();
});

test('a write that fails is reported, not thrown, and the next write tries again when the folder is back', () => {
  const dir = tmp();
  const blocker = path.join(dir, 'in-the-way');
  fs.writeFileSync(blocker, 'a file where the folder should be');
  const s = createStore({ dir: path.join(blocker, 'captures'), now: () => at(2026, 12, 5, 1, 0, 0) });
  assert.equal(s.write('lost\n'), false);
  assert.match(s.error, /./);
  fs.rmSync(blocker);
  assert.equal(s.write('found again\n'), true);
  assert.equal(s.error, '');
  assert.ok(s.readSession().toString().includes('found again'));
  s.close();
});

test('clearOld deletes earlier runs and leaves the current one', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'aula-capture-2026-11-01_10-00-00.txt'), 'old');
  fs.writeFileSync(path.join(dir, 'aula-capture-2026-11-02_10-00-00.txt'), 'old');
  const s = createStore({ dir, now: () => at(2026, 12, 5, 1, 0, 0) });
  s.write('current\n');
  assert.equal(s.clearOld(), 2);
  assert.deepEqual(s.list().map((r) => r.name), ['aula-capture-2026-12-05_01-00-00.txt']);
  s.close();
});

test('empty text writes nothing and starts no file', () => {
  const dir = tmp();
  const s = createStore({ dir });
  assert.equal(s.write(''), true);
  assert.equal(s.file, null);
  assert.deepEqual(fs.readdirSync(dir), []);
});
