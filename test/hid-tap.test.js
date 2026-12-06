'use strict';

/*
 * The HID tap (src/js/hid-tap.js) sees every report that goes through WebHID without changing any of them.
 *
 * Why this is tested: the traffic recorder is only worth anything if (a) it records what the app really sent, with the real report id
 * and bytes, on every kind of call, (b) the app behaves exactly as if it were not there (same results, same errors), and (c) its
 * passive listening never gets in the way of the app opening the device. And the install function is sent as text into the official
 * driver's web page, so it must not lean on anything outside itself.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { install } = require('../src/js/hid-tap.js');
const { makeRoot } = require('./fake-webhid-root.js');

const setup = (opts = {}) => {
  const root = makeRoot();
  const records = [];
  const tap = install((r) => records.push(r), { root, ...opts });
  return { root, records, tap };
};
const kinds = (records) => records.map((r) => r.k);
const u8 = (...b) => Uint8Array.from(b);

test('every call on a device is recorded, in order, with the real report id and bytes', async () => {
  const { root, records } = setup();
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(0x04, 0x01, 0x00, 0x00));
  d.say(0x13, [0x04, 0x01, 0x55]);
  await d.sendFeatureReport(0x06, u8(1, 2, 3));
  d.feature = [9, 8, 7];
  await d.receiveFeatureReport(0x06);
  await d.close();

  assert.deepEqual(kinds(records), ['dev', 'open', 'tx', 'rx', 'ftx', 'frx', 'close']);
  const [dev, , tx, rx, ftx, frx] = records;
  assert.equal(dev.vid, 0x3554);
  assert.equal(dev.pid, 0xfa09);
  assert.equal(dev.name, 'AULA F75');
  assert.match(dev.x, /ff02\/0002 in\[0x13:19B\] out\[0x13:19B\] feature\[\]/, 'the interfaces are read from the descriptor');
  assert.deepEqual([tx.rid, tx.len, tx.h], [0x13, 4, '04 01 00 00']);
  assert.deepEqual([rx.rid, rx.len, rx.h], [0x13, 3, '04 01 55']);
  assert.deepEqual([ftx.rid, ftx.h], [0x06, '01 02 03']);
  assert.deepEqual([frx.rid, frx.h], [0x06, '09 08 07']);
  assert.ok(records.every((r) => r.src === 'app' && Number.isFinite(r.t)));
  assert.ok(records.slice(1).every((r) => r.n === 1), 'the device keeps its number');
});

test('the app gets exactly what it would get without the tap: the same bytes go out, the same value comes back', async () => {
  const { root, records } = setup();
  const d = new root.HIDDevice({ feature: [5, 6] });
  await d.open();
  const out = await d.sendReport(0x13, u8(7, 7));
  assert.equal(out, undefined);
  assert.deepEqual(d.sent, [['out', 0x13, u8(7, 7)]]);
  const back = await d.receiveFeatureReport(0x06);
  assert.ok(back instanceof DataView);
  assert.deepEqual([...new Uint8Array(back.buffer)], [5, 6]);
  assert.ok(records.length > 0);
});

test('a failed call is recorded with its error and still fails for the app', async () => {
  const { root, records } = setup();
  const d = new root.HIDDevice();
  await assert.rejects(d.sendReport(0x13, u8(1)), /Failed to write/); // not open
  await d.open();
  d.failSend = true;
  await assert.rejects(d.sendReport(0x13, u8(1)), { name: 'NotAllowedError' });
  await assert.rejects(d.open(), { name: 'InvalidStateError' });
  const errs = records.filter((r) => r.k === 'err' || (r.k === 'open' && r.e));
  assert.equal(errs.length, 3);
  assert.match(errs[0].e, /NotAllowedError: Failed to write/);
  assert.match(errs[2].e, /InvalidStateError/);
  // the failed send was written down before it was tried, so a send that hangs is still on record
  assert.equal(records.filter((r) => r.k === 'tx').length, 2);
});

test('a big report (the F75 Max picture chunks) is recorded as its start, its size and a checksum of all of it', async () => {
  const { root, records } = setup();
  const d = new root.HIDDevice();
  await d.open();
  const big = new Uint8Array(4096).map((_, i) => i % 251);
  await d.sendReport(0, big);
  const small = new Uint8Array(1024).fill(7);
  await d.sendReport(0, small);
  const [a, b] = records.filter((r) => r.k === 'tx');
  assert.equal(a.len, 4096);
  assert.equal(a.h.split(' ').length, 128);
  let h = 0x811c9dc5;
  for (const x of big) h = Math.imul(h ^ x, 0x01000193) >>> 0;
  assert.equal(a.sum, h.toString(16).padStart(8, '0'), 'FNV-1a of every byte, so two uploads can be compared');
  assert.equal(b.len, 1024);
  assert.equal(b.h.split(' ').length, 1024, 'up to 1024 bytes is kept whole');
  assert.equal(b.sum, undefined);
});

test('switched off, nothing is recorded and the calls still go through; switched on, the device is announced first', async () => {
  const { root, records, tap } = setup({ enabled: false });
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(1, 2));
  d.say(0x13, [3]);
  assert.equal(records.length, 0);
  assert.equal(d.sent.length, 1);
  tap.setEnabled(true);
  await d.sendReport(0x13, u8(4));
  assert.deepEqual(kinds(records), ['dev', 'tx']);
  assert.equal(records[1].n, records[0].n);
});

test('a slow call gets a line of its own; a quick one does not', async () => {
  const root = makeRoot();
  const records = [];
  const quick = root.HIDDevice.prototype.sendReport;
  root.HIDDevice.prototype.sendReport = async function (id, data) {
    if (data[0] === 0x99) await new Promise((r) => setTimeout(r, 60));
    return quick.call(this, id, data);
  };
  install((r) => records.push(r), { root, slowMs: 30 });
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(1));
  assert.equal(records.filter((r) => r.k === 'done').length, 0);
  await d.sendReport(0x13, u8(0x99));
  const slow = records.filter((r) => r.k === 'done');
  assert.equal(slow.length, 1);
  assert.equal(slow[0].x, 'sendReport');
  assert.ok(slow[0].ms >= 30);
});

test('listening only: a closed AULA interface can be opened just to read, and its reports are recorded', async () => {
  const { root, records, tap } = setup();
  const d = new root.HIDDevice();
  tap.attach(d);
  const r = await tap.passiveOpen(d);
  assert.deepEqual(r, { ok: true });
  assert.equal(d.opened, true);
  assert.equal(tap.owner(d), 'passive');
  d.say(0x13, [0xaa, 0xbb]);
  assert.deepEqual(kinds(records), ['dev', 'open', 'rx']);
  assert.equal(records[1].x, 'listening only');
  assert.equal(records[2].h, 'aa bb');
});

test('the app opening a device the tap is listening on never meets "already open": the tap lets go first', async () => {
  const { root, records, tap } = setup();
  const d = new root.HIDDevice();
  await tap.passiveOpen(d);
  assert.equal(d.opened, true);
  await d.open(); // the app's own open()
  assert.equal(d.opened, true);
  assert.equal(d.opens, 2, 'closed and opened again');
  assert.equal(d.closes, 1);
  assert.equal(tap.owner(d), 'app');
  assert.equal(records.filter((r) => r.e).length, 0, 'no error on the way');
  // and it still hears the keyboard through the handle the app opened
  d.say(0x13, [1]);
  assert.equal(records.at(-1).k, 'rx');
});

test('a device the app has open or has just used is left alone by the listener', async () => {
  const { root, tap } = setup();
  const open = new root.HIDDevice();
  await open.open();
  assert.deepEqual(await tap.passiveOpen(open), { ok: false, error: 'already open' });
  const used = new root.HIDDevice();
  await used.open();
  await used.sendReport(0x13, u8(1));
  await used.close();
  assert.match((await tap.passiveOpen(used)).error, /a moment ago/);
  assert.equal(used.opened, false);
});

test('after the app has left a closed device alone for a while, the listener may take it again', async () => {
  const { root, tap } = setup({ idleMs: 20 });
  const d = new root.HIDDevice();
  await d.open();
  await d.close();
  assert.equal((await tap.passiveOpen(d)).ok, false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await tap.passiveOpen(d)).ok, true);
});

test('a failed listening open is recorded and reported, not thrown', async () => {
  const root = makeRoot();
  const records = [];
  root.HIDDevice.prototype.open = async function () {
    throw new DOMException('Failed to open the device.', 'NotAllowedError');
  };
  const tap = install((r) => records.push(r), { root });
  const d = new root.HIDDevice();
  const r = await tap.passiveOpen(d);
  assert.equal(r.ok, false);
  assert.match(r.error, /NotAllowedError: Failed to open/);
  const open = records.find((x) => x.k === 'open');
  assert.equal(open.x, 'listening only');
  assert.match(open.e, /NotAllowedError/);
  assert.equal(tap.owner(d), 'none');
});

test('passiveClose lets go only of what the tap opened', async () => {
  const { root, tap } = setup();
  const mine = new root.HIDDevice();
  await tap.passiveOpen(mine);
  assert.equal(await tap.passiveClose(mine), true);
  assert.equal(mine.opened, false);
  const theirs = new root.HIDDevice();
  await theirs.open();
  assert.equal(await tap.passiveClose(theirs), false);
  assert.equal(theirs.opened, true);
});

test('installing twice gives the same control; uninstall puts everything back', async () => {
  const root = makeRoot();
  const before = {};
  for (const n of ['open', 'close', 'sendReport', 'sendFeatureReport', 'receiveFeatureReport']) before[n] = root.HIDDevice.prototype[n];
  const beforeRequest = root.navigator.hid.requestDevice;
  const a = install(() => {}, { root });
  const b = install(() => {}, { root });
  assert.equal(a, b);
  assert.notEqual(root.HIDDevice.prototype.sendReport, before.sendReport);
  a.uninstall();
  for (const n of Object.keys(before)) assert.equal(root.HIDDevice.prototype[n], before[n], `${n} is the original again`);
  assert.equal(root.navigator.hid.requestDevice, beforeRequest);
  assert.equal(root.hidListenerCount(), 0);
});

test('without WebHID there is nothing to tap, and that is said, not thrown', () => {
  assert.deepEqual(install(() => {}, { root: {} }), { ok: false, reason: 'WebHID is not available in this window' });
  assert.equal(install(null, { root: makeRoot() }).ok, false);
});

test('a sink that throws never breaks the keyboard link', async () => {
  const root = makeRoot();
  install(() => {
    throw new Error('disk full');
  }, { root });
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(1));
  assert.equal(d.sent.length, 1);
});

test('plug and unplug events and requestDevice are recorded', async () => {
  const { root, records } = setup();
  const d = new root.HIDDevice({ vendorId: 0x38a6, productId: 0x2729, productName: 'AULA F75 HE' });
  root.navigator.hid.requestResult = [d];
  const got = await root.navigator.hid.requestDevice({ filters: [{ vendorId: 1 }, { vendorId: 2 }] });
  assert.deepEqual(got, [d]);
  root.fireHid('connect', { device: d });
  root.fireHid('disconnect', { device: d });
  const xs = records.filter((r) => r.k === 'req' || r.k === 'hot').map((r) => r.x);
  assert.deepEqual(xs, ['requestDevice with 2 filter(s)', 'requestDevice gave 1 device(s): 38a6:2729 "AULA F75 HE"', 'plugged in: 38a6:2729 "AULA F75 HE"', 'unplugged: 38a6:2729 "AULA F75 HE"']);
  // a device the page got from requestDevice is listened to from then on
  d.say(0, [1]);
  assert.equal(records.at(-1).k, 'rx');
});

test('web page mode: clicks and changed switches are recorded, typed text never is', () => {
  const { root, records } = setup({ clicks: true });
  const el = (tag, extra = {}) => ({ tagName: tag, className: '', id: '', innerText: '', getAttribute: () => null, closest() { return this; }, parentElement: null, ...extra });
  root.fireDoc('click', { target: el('BUTTON', { id: 'go', className: 'btn primary extra', innerText: '  Apply   effect \n now ' }) });
  root.fireDoc('change', { target: el('INPUT', { type: 'range', value: '7', name: 'brightness' }) });
  root.fireDoc('change', { target: el('INPUT', { type: 'checkbox', checked: true, id: 'sw' }) });
  root.fireDoc('change', { target: el('INPUT', { type: 'text', value: 'my secret' }) });
  root.fireDoc('change', { target: el('INPUT', { type: 'password', value: 'hunter2' }) });
  const ui = records.filter((r) => r.k === 'ui').map((r) => r.x);
  assert.deepEqual(ui, ['click button#go.btn.primary "Apply effect now"', 'changed input[range] "brightness" = 7', 'changed input[checkbox] "sw" = true']);
  assert.ok(!JSON.stringify(records).includes('secret') && !JSON.stringify(records).includes('hunter2'));
});

test('install is one self-contained function: it runs as plain text with nothing around it', async () => {
  // This is how the official driver's window gets it: the source text, evaluated in a page that has none of this file.
  const text = install.toString();
  const fn = vm.runInNewContext(`(${text})`, Object.create(null));
  const root = makeRoot();
  const records = [];
  const control = fn((r) => records.push(r), { root, plain: true, src: 'official' });
  assert.equal(JSON.stringify(control), '{"ok":true}'); // (compared as text: it was made in another realm)
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(0xde, 0xad));
  d.say(0x13, [0xbe, 0xef]);
  assert.deepEqual(records.filter((r) => r.k === 'tx' || r.k === 'rx').map((r) => [r.k, r.src, r.h]), [['tx', 'official', 'de ad'], ['rx', 'official', 'be ef']]);
  assert.equal(JSON.stringify(fn(() => {}, { root, plain: true })), '{"ok":true,"already":true}');
});
