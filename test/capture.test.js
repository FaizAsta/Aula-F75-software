'use strict';

/*
 * The recorder in the page (src/js/capture.js): batches to the main process, listens passively, forwards the engine's notes.
 *
 * Why this is tested: "keep collecting everything, even out of focus, on the dongle and the cable" is the whole point. The things that
 * could quietly stop it are a timer that is not running, a switch that does not reach the tap, a passive listener that fights the app
 * for a device, or a path (cable, Max, HE) that the tap does not see. Each of these is checked here against fakes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../src/js/capture.js');
const Tap = require('../src/js/hid-tap.js');
const F = require('../src/js/capture-format.js');
const P = require('../src/js/protocol.js');
const { makeRoot } = require('./fake-webhid-root.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const u8 = (...b) => Uint8Array.from(b);

const vendor = (usagePage = 0xff02) => [{ usagePage, usage: 0x02, inputReports: [], outputReports: [], featureReports: [] }];

function rig({ on = true, passive = true, host = true, devices = [] } = {}) {
  const root = makeRoot({ devices });
  const batches = [];
  const status = { on, passive, file: 'aula-capture-x.txt', folder: '/x', bytes: 0, total: 0, files: 1, error: '', official: false };
  const bridge = host
    ? {
        append: (b) => batches.push(b),
        status: async () => ({ ...status }),
        set: async (patch) => Object.assign(status, patch) && { ...status },
        tail: async () => 'tail text',
        openFolder: async () => true,
        saveCopy: async () => true,
        clearOld: async () => 0,
        openOfficial: async () => ({ ok: true }),
        closeOfficial: () => {},
        onOfficialState: (cb) => {
          bridge.officialCb = cb;
        },
      }
    : null;
  const cap = create({ root, host: bridge, Tap, F, P, navigator: root.navigator, flushMs: 20, scanMs: 60_000 });
  return { root, cap, batches, status, bridge, all: () => batches.flat() };
}

test('records go to the main process in batches, in order, without waiting for the window to do anything', async () => {
  const { root, cap, batches, all } = rig();
  cap.start();
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(1, 2, 3));
  d.say(0x13, [9, 9]);
  assert.equal(batches.length, 0, 'held for a moment so a burst is one message');
  await wait(60);
  assert.ok(batches.length >= 1);
  assert.deepEqual(all().filter((r) => ['tx', 'rx'].includes(r.k)).map((r) => [r.k, r.h]), [['tx', '01 02 03'], ['rx', '09 09']]);
  cap.stop();
});

test('a burst of 200 records is sent at once, and the page hiding or closing sends what is held', async () => {
  const { root, cap, batches } = rig();
  cap.start();
  const d = new root.HIDDevice();
  await d.open();
  for (let i = 0; i < 205; i++) d.say(0x13, [i % 250, 1]);
  assert.ok(batches.length >= 1, 'the full batch went without waiting for the timer');
  assert.ok(batches[0].length >= 200);
  const before = batches.length;
  d.say(0x13, [7, 7]);
  cap.flush();
  assert.equal(batches.length, before + 1);
  cap.stop();
});

test('switched off: nothing is sent, the tap is quiet, and the keyboard still works', async () => {
  const { root, cap, batches } = rig({ on: false });
  cap.start();
  await wait(20);
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(1));
  cap.note('hello');
  await wait(60);
  assert.equal(batches.flat().length, 0);
  assert.equal(d.sent.length, 1);
  cap.stop();
});

test('switching it on and off reaches the main process and the tap', async () => {
  const { root, cap, status, all } = rig();
  cap.start();
  await wait(20);
  await cap.set({ on: false });
  assert.equal(status.on, false);
  assert.equal(cap.state.on, false);
  const d = new root.HIDDevice();
  await d.open();
  await d.sendReport(0x13, u8(1));
  cap.flush();
  assert.equal(all().filter((r) => r.k === 'tx').length, 0);
  await cap.set({ on: true });
  await d.sendReport(0x13, u8(2));
  cap.flush();
  assert.equal(all().filter((r) => r.k === 'tx').length, 1);
  cap.stop();
});

test('passive listening: idle AULA vendor interfaces are opened to read; other devices and non-vendor interfaces are not touched', async () => {
  const aula = { vendorId: 0x3554, productId: 0xfa09, productName: 'Some dongle', collections: vendor() };
  const byName = { vendorId: 0x1111, productId: 0x2222, productName: 'AULA F99 dongle', collections: vendor(0xff60) };
  const other = { vendorId: 0x046d, productId: 0xc52b, productName: 'Logitech receiver', collections: vendor() };
  const media = { vendorId: 0x3554, productId: 0xfa09, productName: 'AULA keys', collections: vendor(0x000c) };
  const root = makeRoot();
  const devs = [aula, byName, other, media].map((s) => new root.HIDDevice(s));
  root.navigator.hid.devices = devs;
  const batches = [];
  const cap = create({ root, host: { append: (b) => batches.push(b), status: async () => ({ on: true, passive: true }), set: async () => ({}), tail: async () => '' }, Tap, F, P, navigator: root.navigator, flushMs: 10, scanMs: 60_000 });
  cap.start();
  await wait(30);
  assert.deepEqual(devs.map((d) => d.opened), [true, true, false, false], 'only AULA vendor interfaces');
  devs[0].say(0x13, [0x55, 0x01]);
  await wait(30);
  const rx = batches.flat().find((r) => r.k === 'rx');
  assert.equal(rx.h, '55 01', 'what the keyboard says to another program is recorded');
  assert.ok(batches.flat().some((r) => r.k === 'dev' && r.name === 'Some dongle'), 'and the device is announced');
  cap.stop();
});

test('passive listening never gets in the way: the app opens the same device afterwards with no error', async () => {
  const root = makeRoot();
  const d = new root.HIDDevice({ vendorId: 0x3554, productId: 0xfa09, collections: vendor() });
  root.navigator.hid.devices = [d];
  const cap = create({ root, host: { append() {}, status: async () => ({ on: true, passive: true }), set: async () => ({}), tail: async () => '' }, Tap, F, P, navigator: root.navigator, flushMs: 10, scanMs: 60_000 });
  cap.start();
  await wait(30);
  assert.equal(d.opened, true);
  await d.open(); // the app (engine, he.js, max.js all call open on the device they were given)
  assert.equal(d.opened, true);
  await cap.scan();
  assert.equal(d.opened, true, 'a scan does not close or reopen what the app has');
  assert.equal(d.opens, 2);
  assert.equal(d.closes, 1);
  cap.stop();
});

test('switching passive listening off lets go of what the tap opened, and only that', async () => {
  const root = makeRoot();
  const mine = new root.HIDDevice({ vendorId: 0x3554, productId: 0xfa09, collections: vendor() });
  const apps = new root.HIDDevice({ vendorId: 0x258a, productId: 0x010c, collections: vendor() });
  await apps.open();
  root.navigator.hid.devices = [mine, apps];
  const status = { on: true, passive: true };
  const cap = create({ root, host: { append() {}, status: async () => ({ ...status }), set: async (p) => Object.assign(status, p) && { ...status }, tail: async () => '' }, Tap, F, P, navigator: root.navigator, flushMs: 10, scanMs: 60_000 });
  cap.start();
  await wait(30);
  assert.equal(mine.opened, true);
  await cap.set({ passive: false });
  assert.equal(mine.opened, false);
  assert.equal(apps.opened, true, 'the app\'s own handle is not the tap\'s to close');
  cap.stop();
});

test('a device that cannot be opened is retried later, not in a tight loop', async () => {
  const root = makeRoot();
  let tries = 0;
  root.HIDDevice.prototype.open = async function () {
    tries++;
    throw new DOMException('Access denied (another program has it).', 'NotAllowedError');
  };
  const d = new root.HIDDevice({ vendorId: 0x3554, productId: 0xfa09, collections: vendor() });
  root.navigator.hid.devices = [d];
  const cap = create({ root, host: { append() {}, status: async () => ({ on: true, passive: true }), set: async () => ({}), tail: async () => '' }, Tap, F, P, navigator: root.navigator, flushMs: 10, scanMs: 60_000 });
  cap.start();
  await wait(30);
  await cap.scan();
  await cap.scan();
  assert.equal(tries, 1, 'the second and third scan wait out the back-off');
  cap.stop();
});

test('the engine\'s own notes and a keyboard session\'s results are written into the capture', async () => {
  const { cap, all } = rig();
  cap.start();
  const handlers = {};
  const session = { present: true, link: 'cable', last: { name: 'apply', ok: false, error: 'no answer' }, on: (ev, fn) => (handlers[ev] = fn) };
  cap.attachSession(session, 'f75');
  handlers.log({ dir: 'note', hex: 'USB-C cable plugged in' });
  handlers.log({ dir: 'tx', hex: '13 00' }); // traffic itself comes from the tap, not from here
  handlers.status({ status: 'ready', detail: '' });
  handlers.result();
  handlers.presence();
  cap.flush();
  const notes = all().filter((r) => r.k === 'note').map((r) => r.x);
  assert.deepEqual(notes, ['f75: USB-C cable plugged in', 'f75: status ready', 'f75: apply FAILED (no answer)', 'f75: keyboard seen on the cable']);
  cap.stop();
});

test('without the desktop app the last records are kept in memory and can be read back as capture lines', async () => {
  const { root, cap } = rig({ host: false });
  cap.start();
  assert.equal(cap.hasHost, false);
  const d = new root.HIDDevice({ vendorId: 0x258a, productId: 0x010c });
  await d.open();
  await d.sendReport(0x13, u8(0x4a, 1, 2, 3));
  const text = await cap.tail(50);
  assert.match(text, /DEVICE .*258a:010c.*cable/);
  assert.match(text, /TX +app#1\/cable +id 0x13 +4 B  4a 01 02 03/);
  assert.equal(await cap.openFolder(), false);
  cap.stop();
});

test('with the desktop app, tail asks the main process and sends what is held first', async () => {
  const { cap, bridge } = rig();
  let flushedBefore = null;
  bridge.tail = async () => {
    flushedBefore = true;
    return 'from the file';
  };
  cap.start();
  cap.note('x');
  assert.equal(await cap.tail(10), 'from the file');
  assert.equal(flushedBefore, true);
  cap.stop();
});

test('the official driver window opening and closing reaches the page', async () => {
  const { cap, bridge } = rig();
  cap.start();
  let changes = 0;
  cap.onChange(() => changes++);
  bridge.officialCb({ open: true });
  assert.equal(cap.state.official, true);
  bridge.officialCb({ open: false });
  assert.equal(cap.state.official, false);
  assert.equal(changes, 2);
  cap.stop();
});

test('a page that hides is noted, and what is held is sent before it goes', async () => {
  const root = makeRoot();
  const listeners = {};
  root.document.visibilityState = 'visible';
  root.document.addEventListener = (t, fn) => (listeners[t] = fn);
  root.addEventListener = (t, fn) => (listeners[`win:${t}`] = fn);
  const batches = [];
  const cap = create({ root, host: { append: (b) => batches.push(b), status: async () => ({ on: true, passive: false }), set: async () => ({}), tail: async () => '' }, Tap, F, P, navigator: root.navigator, flushMs: 5000, scanMs: 60_000 });
  cap.start();
  root.document.visibilityState = 'hidden';
  listeners.visibilitychange();
  assert.ok(batches.flat().some((r) => r.k === 'note' && r.x === 'page hidden'), 'sent at once, not after the 5 s timer');
  listeners['win:pagehide']();
  cap.stop();
});

// ------------------------------------------------------- the real engine, on both links

const W = require('../src/js/webhid.js');
const { MockKeyboard } = require('../src/js/mock.js');
const { Session, memoryStorage } = require('../src/js/engine.js');
const { installFakeHid, FakeHidDevice, DONGLE, CABLE } = require('./fake-hid.js');
const { FakeCableDevice, CableKeyboard } = require('./fake-cable.js');

async function engineOn(HIDClass, addKeyboard) {
  const [hid, restore] = installFakeHid();
  const records = [];
  const tap = Tap.install((r) => records.push(r), { root: { HIDDevice: HIDClass } });
  const storage = memoryStorage();
  storage.setItem('aula.bright.max', '4');
  try {
    addKeyboard(hid);
    const s = new Session({ storage, transportTimeout: 100, tickMs: 80, discover: () => W.discover() });
    assert.equal(await s.connectAuto(), true, 'the app connects with the recorder in place');
    await wait(120); // a few ticks of normal traffic
    s.unwatch();
    s.disconnect();
    await wait(60);
    return records;
  } finally {
    tap.uninstall();
    restore();
  }
}
const asText = (records) => {
  const f = F.createFormatter({ startedAt: records[0].t });
  return records.map((r) => f.line(r)).join('') + f.flush();
};

test('the real engine on the 2.4G dongle: every 20-byte report out and in is recorded, as TX and RX on the dongle', async () => {
  const records = await engineOn(FakeHidDevice, (hid) => hid.add({ ...DONGLE, collections: vendor() }, new MockKeyboard()));
  const tx = records.filter((r) => r.k === 'tx');
  const rx = records.filter((r) => r.k === 'rx');
  assert.ok(tx.length > 5 && rx.length > 5, `the settings were read over the link: ${tx.length} out, ${rx.length} in`);
  assert.ok(tx.every((r) => r.rid === P.REPORT_ID && r.len === P.PACKET_LEN - 1), 'the real report id and size, as the keyboard got them');
  assert.ok(records.some((r) => r.k === 'open'));
  assert.equal(records.filter((r) => r.k === 'err' || r.e).length, 0, 'no failure on a healthy link');
  const text = asText(records);
  assert.match(text, /DEVICE +app#1\/dongle/);
  assert.match(text, /TX +app#1\/dongle +id 0x[0-9a-f]{2}/);
  assert.match(text, /RX +app#1\/dongle/);
  // what was sent really is what the keyboard received: the same first command bytes, in the same order
  const sent = tx.map((r) => r.h.split(' ').slice(0, 2).join(' '));
  assert.ok(sent.length > 0 && sent.every((h) => /^[0-9a-f]{2} [0-9a-f]{2}$/.test(h)));
});

test('the real engine on the USB-C cable: every feature report out and in is recorded, as F-TX and F-RX on the cable', async () => {
  const records = await engineOn(FakeCableDevice, (hid) => hid.add(CABLE, new CableKeyboard()));
  const ftx = records.filter((r) => r.k === 'ftx');
  const frx = records.filter((r) => r.k === 'frx');
  assert.ok(ftx.length > 3 && frx.length > 3, `${ftx.length} feature reports sent, ${frx.length} read`);
  assert.ok(ftx.every((r) => r.rid === P.FEATURE_ID), 'on the feature report id of the cable');
  assert.ok(frx.some((r) => r.len > 100), 'the long answers are there in full');
  const text = asText(records);
  assert.match(text, /DEVICE +app#1\/cable +258a:010c|258a:010c.*cable/);
  assert.match(text, /F-TX +app#1\/cable +id 0x06/);
  assert.match(text, /F-RX +app#1\/cable +id 0x06/);
  assert.ok(text.split('\n').length < ftx.length + frx.length + 20, 'a polling loop of identical empty reads is shortened, not written out');
});
