'use strict';

/*
 * Key assignment on the AULA F75 Max: the bytes (src/js/max.js keyMapSteps), the USB-C write, and the write-only record of changes
 * (src/js/keyassign.js ProfileKeyAssign).
 *
 * The byte layout is the vendor driver's as decoded in rexdotsh/aula-f75-max-screen (docs/PROTOCOL.md) and written by
 * VitalyArt/Aula-F75-Max-Driver (Sources/AulaCore/Keymap.swift). The first test is that project's own test vector, so the two agree
 * byte for byte. Nobody has captured this write on a keyboard for this app, and the keyboard cannot be read, so these tests show what is
 * sent and refused, not that a real F75 Max keeps it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/js/max.js');
const K = require('../src/js/keys.js');
const KA = require('../src/js/keyassign.js');
const { memoryStorage } = require('../src/js/engine.js');
const { FakeCable, FakeDongle } = require('./fake-max.js');

const mx = K.family('max');
const layout = () => M.keyLayout();
const keys = () => layout().map((k) => ({ n: k.legend, led: k.led }));
const ledOf = (legend) => layout().find((k) => k.legend === legend).led;
const hex = (b) => Buffer.from(b).toString('hex');
const nz = (b) => [...b].flatMap((v, i) => (v ? [[i, v]] : []));

async function session(devices) {
  const s = new M.MaxSession({ hid: { getDevices: async () => devices.slice() }, storage: null, delayMs: 0 });
  await s.scan();
  return s;
}
const assigner = (s, storage = memoryStorage()) =>
  new KA.ProfileKeyAssign({ transport: () => s.keyTransport(), why: () => (s.dongle ? 'Key assignment needs the USB-C cable.' : ''), keys, model: () => 'f75max', storage, codec: mx });
/** The table the cable was sent for the last key write: the nine data packets after the layer header. */
const lastTable = (cable) => {
  const at = cable.sent.map((b) => b[0] === 0x04 && (b[1] === 0x11 || b[1] === 0x27)).lastIndexOf(true);
  const out = new Uint8Array(576);
  for (let i = 0; i < 9; i++) out.set(cable.sent[at + 1 + i], i * 64);
  return out;
};

// ------------------------------------------------------------------ the bytes

test('the key table is the vendor driver\'s: Q to O, Caps Lock to Left Ctrl, Backspace to Calculator, as in its own test vector', () => {
  const t = M.keyMapTable(
    new Map([
      [ledOf('Q'), mx.encode({ kind: 'key', usage: 0x0f })],
      [ledOf('Caps'), mx.encode({ kind: 'mods', mods: 0x01 })],
      [ledOf('Backspace'), mx.encode({ kind: 'media', usage: 0x0192 })],
    ]),
  );
  const want = new Uint8Array(576);
  want.set([0x02, 0, 0x0f, 0], 152);
  want.set([0x02, 1, 0, 0], 220);
  want.set([0x03, 0x92, 0x01, 0], 412);
  want.set([0xaa, 0x55], 574);
  assert.equal(hex(t), hex(want));
  assert.equal(t.length, 576);
});

test('Page Up to Home is 02 00 4a 00 at byte 472, the example in the protocol notes', () => {
  const t = M.keyMapTable(new Map([[ledOf('PgUp'), mx.encode({ kind: 'key', usage: 0x4a })]]));
  assert.deepEqual([...t.slice(472, 476)], [0x02, 0, 0x4a, 0]);
});

test('a write is begin, select the layer, nine packets, apply, save; the Fn layer selects 0x27', () => {
  const base = M.keyMapSteps(0, new Map());
  assert.deepEqual(base.map((s) => s.name), ['begin', 'select key layer', ...Array.from({ length: 9 }, (_, i) => `keys ${i + 1}/9`), 'apply', 'save']);
  assert.deepEqual(base.map((s) => s.kind), ['ack', 'ack', ...Array(9).fill('send'), 'ack', 'send']);
  assert.deepEqual(nz(base[1].bytes), [[0, 4], [1, 0x11], [8, 9]]);
  assert.deepEqual(nz(M.keyMapSteps(1, new Map())[1].bytes), [[0, 4], [1, 0x27], [8, 9]]);
  assert.deepEqual(nz(base[11].bytes), [[0, 4], [1, 0x02]]);
  assert.deepEqual(nz(base[12].bytes), [[0, 4], [1, 0xf0]]);
  for (const s of base) assert.equal(s.bytes.length, 64);
});

test('an empty layer is all zero records: every key stays as the keyboard made it', () => {
  const t = M.keyMapTable(new Map());
  assert.deepEqual(nz(t), [[574, 0xaa], [575, 0x55]]);
});

test('the Fn key, keys that are not on this keyboard, and records that are not keys or media keys are refused', () => {
  const key = Uint8Array.of(0x02, 0, 0x04, 0);
  assert.throws(() => M.keyMapTable(new Map([[ledOf('Fn'), key]])), /Fn key/);
  assert.throws(() => M.keyMapTable(new Map([[0, key]])), /not a key of this keyboard/);
  assert.throws(() => M.keyMapTable(new Map([[500, key]])), /not a key of this keyboard/);
  assert.throws(() => M.keyMapTable(new Map([[ledOf('Q'), Uint8Array.of(0x01, 1, 1, 0)]])), /only writes keys and media keys/, 'a mouse button');
  assert.throws(() => M.keyMapTable(new Map([[ledOf('Q'), Uint8Array.of(0x06, 0, 0, 0)]])), /only writes keys and media keys/, 'a macro');
  assert.throws(() => M.keyMapTable(new Map([[ledOf('Q'), Uint8Array.of(2, 0, 4)]])), /four bytes/);
  assert.throws(() => M.keyMapSteps(2, new Map()), /no key layer/);
});

// ------------------------------------------------------------------ the USB-C write

test('over the cable the keyboard is sent exactly the steps, in order, and the nine packets are the table', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const q = ledOf('Q');
  const r = await s.applyKeyMap(0, new Map([[q, mx.encode({ kind: 'key', usage: 0x0f })]]));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.confirmed, true);
  assert.deepEqual(cable.ops(), ['18', '11', ...Array(9).fill('data'), '02', 'f0']);
  assert.deepEqual(nz(lastTable(cable)).filter(([i]) => i < 574), [[q * 4, 2], [q * 4 + 2, 0x0f]]);
});

test('the Fn layer goes to 0x27 and leaves the normal layer\'s header out', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const r = await s.applyKeyMap(1, new Map([[ledOf('F1'), mx.encode({ kind: 'media', usage: 0xcd })]]));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(cable.ops().slice(0, 2), ['18', '27']);
  assert.ok(!cable.ops().includes('11'));
});

test('a refused key sends nothing at all', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const r = await s.applyKeyMap(0, new Map([[ledOf('Fn'), Uint8Array.of(2, 0, 4, 0)]]));
  assert.equal(r.ok, false);
  assert.match(r.error, /Fn key/);
  assert.equal(cable.sent.length, 0);
});

test('only the 2.4G dongle: the key table does not fit 32-byte reports, so nothing is sent and the person is told why', async () => {
  const dongle = new FakeDongle();
  const s = await session([dongle]);
  assert.equal(s.keyTransport(), null);
  const r = await s.applyKeyMap(0, new Map([[ledOf('Q'), Uint8Array.of(2, 0, 4, 0)]]));
  assert.equal(r.ok, false);
  assert.match(r.error, /USB-C cable/);
  assert.equal(dongle.sent.length, 0);
});

test('a keyboard that refuses the layer header stops the write before any key is sent', async () => {
  const cable = new FakeCable({ rejectOp: 0x11 });
  const s = await session([cable]);
  const r = await s.applyKeyMap(0, new Map([[ledOf('Q'), Uint8Array.of(2, 0, 4, 0)]]));
  assert.equal(r.ok, false);
  assert.match(r.error, /did not accept/);
  assert.deepEqual(cable.ops(), ['18', '11']);
});

test('a keyboard that is slow to acknowledge the apply is reported as not confirmed, not as a failure', async () => {
  const cable = new FakeCable({ rejectOp: 0x02 });
  const s = await session([cable]);
  const r = await s.applyKeyMap(0, new Map([[ledOf('Q'), Uint8Array.of(2, 0, 4, 0)]]));
  assert.equal(r.ok, true);
  assert.equal(r.confirmed, false);
});

test('the demo F75 Max takes the same steps and checks each is a whole packet', async () => {
  const s = new M.MaxSession({ hid: { getDevices: async () => [] }, storage: null, delayMs: 0 });
  await s.enterDemo();
  const r = await s.applyKeyMap(0, new Map([[ledOf('Q'), Uint8Array.of(2, 0, 4, 0)]]));
  assert.equal(r.ok, true, r.error);
  assert.ok(s.cable.lastSteps.includes('keys 9/9'));
  assert.equal(s.keyTransport(), s.keyTransport(), 'one transport for one link');
});

// ------------------------------------------------------------------ the record of changes (the keyboard cannot be read)

test('the keys are shown as the factory made them, and Fn is left alone', async () => {
  const s = await session([new FakeCable()]);
  const ka = assigner(s);
  const st = await ka.load();
  assert.equal(st.status, 'ready', st.error);
  assert.equal(ka.verifies, false, 'the keyboard cannot be read back, and the screen is told so');
  assert.equal(ka.codeOf(0, ledOf('Esc')).label, 'Esc');
  assert.equal(ka.codeOf(0, ledOf('Caps')).label, 'Caps Lock');
  assert.equal(ka.codeOf(0, ledOf('Ctrl')).label, 'Left Ctrl');
  assert.equal(ka.codeOf(0, ledOf('Space')).label, 'Space');
  for (const k of layout()) if (k.legend !== 'Fn') assert.notEqual(ka.codeOf(0, k.led).kind, 'unknown', k.legend);
  assert.equal(ka.layerAvailable(1), true);
  assert.equal(ka.codeOf(1, ledOf('Esc')).kind, 'none', 'the Fn layer\'s own keys are not known: nothing is claimed about them');
});

test('one change writes a whole layer that holds only that change, and the screen shows it', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const ka = assigner(s);
  await ka.load();
  const caps = ledOf('Caps');
  const r = await ka.apply(0, new Map([[caps, mx.encode({ kind: 'key', usage: 0x68 })]]));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.unverified, true);
  assert.deepEqual(r.kept, [caps]);
  assert.deepEqual(nz(lastTable(cable)).filter(([i]) => i < 574), [[caps * 4, 2], [caps * 4 + 2, 0x68]]);
  assert.equal(ka.codeOf(0, caps).label, 'F13');
  assert.equal(ka.originalOf(0, caps).label, 'Caps Lock');
});

test('a second change is written together with the first (a layer is always written whole from the record)', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const ka = assigner(s);
  await ka.load();
  await ka.apply(0, new Map([[ledOf('Caps'), mx.encode({ kind: 'key', usage: 0x68 })]]));
  const r = await ka.apply(0, new Map([[ledOf('Q'), mx.encode({ kind: 'key', usage: 0x1a })]]));
  assert.equal(r.ok, true, r.error);
  const t = lastTable(cable);
  assert.equal(hex(t.slice(ledOf('Caps') * 4, ledOf('Caps') * 4 + 4)), '02006800');
  assert.equal(hex(t.slice(ledOf('Q') * 4, ledOf('Q') * 4 + 4)), '02001a00');
  assert.equal(nz(t).filter(([i]) => i < 574).length, 4);
});

test('the layers are independent', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const ka = assigner(s);
  await ka.load();
  await ka.apply(0, new Map([[ledOf('Caps'), mx.encode({ kind: 'key', usage: 0x68 })]]));
  await ka.apply(1, new Map([[ledOf('F1'), mx.encode({ kind: 'media', usage: 0xe2 })]]));
  const t = lastTable(cable);
  assert.deepEqual(nz(t).filter(([i]) => i < 574), [[ledOf('F1') * 4, 3], [ledOf('F1') * 4 + 1, 0xe2]], 'the Fn layer holds its own change only');
  assert.equal(ka.codeOf(0, ledOf('Caps')).label, 'F13');
  assert.equal(ka.codeOf(1, ledOf('Caps')).kind, 'none');
});

test('putting a key back to its factory key writes a zero record for it', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const ka = assigner(s);
  await ka.load();
  const caps = ledOf('Caps');
  await ka.apply(0, new Map([[caps, mx.encode({ kind: 'key', usage: 0x68 })]]));
  const back = ka.restoreEdits(0, caps);
  assert.equal(back.size, 1);
  const r = await ka.apply(0, back);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(nz(lastTable(cable)), [[574, 0xaa], [575, 0x55]], 'an all-zero layer: the keyboard keeps every key');
  assert.equal(ka.restoreEdits(0).size, 0);
  assert.equal(ka.codeOf(0, caps).label, 'Caps Lock');
});

test('assigning a key what it already is changes nothing in the record', async () => {
  const cable = new FakeCable();
  const s = await session([cable]);
  const ka = assigner(s);
  await ka.load();
  const r = await ka.apply(0, new Map([[ledOf('Q'), mx.encode({ kind: 'key', usage: 0x14 })]])); // Q is Q
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(nz(lastTable(cable)), [[574, 0xaa], [575, 0x55]]);
});

test('the record is kept between sessions, so the next write still holds earlier changes', async () => {
  const store = memoryStorage();
  const cable = new FakeCable();
  const s = await session([cable]);
  const a = assigner(s, store);
  await a.load();
  await a.apply(0, new Map([[ledOf('Caps'), mx.encode({ kind: 'key', usage: 0x68 })]]));
  const b = assigner(await session([new FakeCable()]), store);
  await b.load();
  assert.equal(b.codeOf(0, ledOf('Caps')).label, 'F13');
  assert.deepEqual([...b.restoreEdits(0).keys()], [ledOf('Caps')]);
});

test('a saved record with anything but keys and media keys in it, or the Fn key, is dropped, never written', async () => {
  const store = memoryStorage();
  store.setItem(
    'aula.keys.profile.f75max',
    JSON.stringify({ layers: [[[ledOf('Fn'), '02000400'], [ledOf('Q'), '01010100'], [ledOf('W'), '03e20000'], [9999, '02000400'], [ledOf('E'), 'zz']], []] }),
  );
  const ka = assigner(await session([new FakeCable()]), store);
  await ka.load();
  assert.deepEqual([...ka.profile[0].keys()], [ledOf('W')]);
});

test('a failed write leaves the record and the screen as they were', async () => {
  const cable = new FakeCable({ rejectOp: 0x11 });
  const s = await session([cable]);
  const ka = assigner(s);
  await ka.load();
  const r = await ka.apply(0, new Map([[ledOf('Caps'), mx.encode({ kind: 'key', usage: 0x68 })]]));
  assert.equal(r.ok, false);
  assert.equal(ka.codeOf(0, ledOf('Caps')).label, 'Caps Lock');
  assert.equal(ka.profile[0].size, 0);
  assert.equal(ka.ready, true, 'it can be tried again');
});

test('the Fn key is never written', async () => {
  const cable = new FakeCable();
  const ka = assigner(await session([cable]));
  await ka.load();
  assert.equal(ka.isFnKey(ledOf('Fn')), true);
  const r = await ka.apply(0, new Map([[ledOf('Fn'), mx.encode({ kind: 'key', usage: 0x04 })]]));
  assert.equal(r.ok, false);
  assert.match(r.error, /Fn key/);
  assert.equal(cable.sent.length, 0);
});

test('only the dongle: key assignment is off, with the reason', async () => {
  const ka = assigner(await session([new FakeDongle()]));
  const st = await ka.load();
  assert.equal(st.status, 'error');
  assert.match(st.error, /USB-C cable/);
});

test('Reset puts every key this app changed back, on both layers, and nothing else is written', async () => {
  const cable = new FakeCable();
  const ka = assigner(await session([cable]));
  await ka.load();
  await ka.apply(0, new Map([[ledOf('Caps'), mx.encode({ kind: 'key', usage: 0x68 })]]));
  await ka.apply(1, new Map([[ledOf('F1'), mx.encode({ kind: 'media', usage: 0xe2 })]]));
  const r = await ka.resetToOriginal();
  assert.deepEqual([r.ok, r.changed, r.failed], [true, 2, 0]);
  assert.equal(ka.profile[0].size + ka.profile[1].size, 0);
  assert.deepEqual(nz(lastTable(cable)), [[574, 0xaa], [575, 0x55]]);
});
