'use strict';

/*
 * Key assignment on the AULA F75 HE (src/js/keyassign.js over he.js's key transport).
 *
 * What is real here: the 126 records a real F75 HE (firmware V1.55) sent to AULA's own driver when it read its key table
 * (test/fixtures/aula-f75he-hub-effects-capture-2026-11-17.txt). The simulated keyboard holds exactly those bytes, and the first test
 * checks that, so it cannot drift. What is not real: a key write. Nobody has captured one on this keyboard, so these tests show what
 * the app sends and refuses (a whole table, read first, only the edited keys changed, special keys and Fn never touched), not that a real
 * F75 HE accepts it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../src/js/he.js');
const K = require('../src/js/keys.js');
const KA = require('../src/js/keyassign.js');
const { memoryStorage } = require('../src/js/engine.js');

const he = K.family('he');
const keys = () => H.keyLayout().map((k) => ({ n: k.legend, led: k.led }));
const ledOf = (name) => keys().find((k) => k.n === name).led;
const hid = (...devs) => ({ getDevices: async () => devs });
const session = (devs) => new H.HeSession({ hid: hid(...devs), storage: memoryStorage(), waitMs: 120 });
const assigner = (s, storage = memoryStorage()) =>
  new KA.KeyAssign({ transport: () => s.keyTransport(), keys, model: () => 'f75he', storage, codec: he, verifyDelays: [0] });

/** The key table the real keyboard answered in the capture: the pages of every 0x12 reply, put back together. */
function capturedTable() {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'aula-f75he-hub-effects-capture-2026-11-17.txt'), 'utf8');
  const out = new Uint8Array(512);
  for (const line of text.split('\n')) {
    const m = /RX\s+dev #1\s+id 0x00\s+64 bytes\s+((?:[0-9a-f]{2} )+)/.exec(line);
    if (!m) continue;
    const b = Uint8Array.from(m[1].trim().split(' '), (h) => parseInt(h, 16));
    if (b[0] !== 0x55 || b[1] !== 0x12) continue;
    const off = b[3] | (b[4] << 8);
    out.set(b.subarray(8, 8 + b[2]), off); // the log leaves out trailing zero bytes; the table starts as zeros
  }
  return out;
}
const TABLE = capturedTable();

const hex = (b) => Buffer.from(b).toString('hex');
const writes = (sim, cmd) => sim.log.filter((l) => l[0] === cmd);
const diff = (a, b) => {
  const out = [];
  for (let i = 0; i < Math.min(a.length, b.length) >> 2; i++) if (hex(a.slice(i * 4, i * 4 + 4)) !== hex(b.slice(i * 4, i * 4 + 4))) out.push(i);
  return out;
};

async function ready(size = 64) {
  const sim = new H.SimKeyboard({ frame: size });
  const s = session([sim]);
  await s.scan();
  const ka = assigner(s);
  const st = await ka.load();
  return { sim, s, ka, st };
}

test('the simulated keyboard holds the key table a real F75 HE sent, byte for byte', () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  assert.equal(hex(sim.keymap), hex(TABLE));
  assert.equal(TABLE[0], 0x02, 'record 0 is a keyboard key');
  assert.deepEqual([...TABLE.slice(0, 4)], [0x02, 0x00, 0x29, 0x00], 'and it is Esc');
});

test('the real table is read as keys: Esc is Esc, the factory F-row is "factory default", the keyboard\'s own special records are left alone', async () => {
  const { st, ka } = await ready();
  assert.equal(st.status, 'ready', st.error);
  assert.equal(hex(ka.state.layers[0]), hex(TABLE.slice(0, 504)), 'the 126 records, exactly as the keyboard sent them');
  assert.equal(ka.codeOf(0, ledOf('Esc')).label, 'Esc');
  assert.equal(ka.codeOf(0, ledOf('Caps')).label, 'Caps Lock');
  assert.equal(ka.codeOf(0, ledOf('Space')).label, 'Space');
  assert.equal(ka.codeOf(0, ledOf('F1')).label, 'Factory default', 'the keyboard keeps F1 as a zero record');
  assert.equal(ka.codeOf(0, 15).label, 'Mute', 'record 15 is a media key');
  const ctrl = ka.codeOf(0, 85);
  assert.equal(ctrl.kind, 'unknown', 'record 85 (02 00 af 00) is a code this app does not know');
  assert.equal(ctrl.protected, true);
});

test('every record the real keyboard sent that this app knows is written back as the same four bytes (so an edit never changes the keys beside it)', () => {
  let known = 0;
  for (let led = 0; led < 126; led++) {
    const rec = TABLE.slice(led * 4, led * 4 + 4);
    const d = he.decode(rec);
    if (!['key', 'combo', 'mods', 'media'].includes(d.kind)) continue;
    known++;
    assert.equal(hex(he.encode(d)), hex(rec), `record ${led}`);
  }
  assert.ok(known > 90);
});

test('one changed key is the only change: the table is read first, the other 125 records go back as they were, and it is checked afterwards', async () => {
  const { sim, ka } = await ready();
  const caps = ledOf('Caps');
  const before = sim.keymap.slice();
  const r = await ka.apply(0, new Map([[caps, he.encode({ kind: 'key', usage: 0x68 })]]));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.kept, [caps]);
  assert.deepEqual(diff(before, sim.keymap), [caps], 'one record changed on the keyboard');
  assert.equal(hex(sim.keymap.slice(caps * 4, caps * 4 + 4)), '02006800', 'Caps Lock is now F13');
  assert.equal(hex(sim.keymap.slice(504)), hex(before.slice(504)), 'the two records after the keys were not touched');
  assert.equal(ka.codeOf(0, caps).label, 'F13', 'what the screen shows is what was read back');
  assert.equal(sim.fnmap.length, 512);
  assert.deepEqual(sim.unsafe, []);
});

test('the key table goes out the way the vendor driver sends it: 504 bytes, 56 to a frame on the cable, the last one marked', async () => {
  const { sim, ka } = await ready(64);
  await ka.apply(0, new Map([[ledOf('Caps'), he.encode({ kind: 'key', usage: 0x68 })]]));
  const frames = writes(sim, H.CMD.SET_KEYMAP);
  assert.deepEqual(frames.map((f) => f[1]), [0, 56, 112, 168, 224, 280, 336, 392, 448], 'nine pages');
  assert.equal(writes(sim, H.CMD.GET_KEYMAP).length >= 9, true, 'and it was read first');
});

test('over the 2.4G dongle the same table goes in 24 bytes at a time', async () => {
  const { sim, ka, st } = await ready(32);
  assert.equal(st.status, 'ready', st.error);
  const r = await ka.apply(0, new Map([[ledOf('Caps'), he.encode({ kind: 'media', usage: 0xe2 })]]));
  assert.equal(r.ok, true, r.error);
  assert.equal(writes(sim, H.CMD.SET_KEYMAP).length, 21, '504 / 24');
  assert.equal(hex(sim.keymap.slice(ledOf('Caps') * 4, ledOf('Caps') * 4 + 4)), '03e20000', 'Caps Lock is now Mute');
  assert.deepEqual(sim.unsafe, []);
});

test('the bytes written for each kind of key: a key, a key with modifiers, one modifier on its own, a media key', async () => {
  const { sim, ka } = await ready();
  const caps = ledOf('Caps');
  const go = async (spec) => {
    const r = await ka.apply(0, new Map([[caps, he.encode(spec)]]));
    assert.equal(r.ok, true, r.error);
    return hex(sim.keymap.slice(caps * 4, caps * 4 + 4));
  };
  assert.equal(await go({ kind: 'key', usage: 0x04 }), '02000400');
  assert.equal(await go({ kind: 'combo', mods: 0x01, usage: 0x06 }), '02010600', 'Ctrl + C');
  assert.equal(await go({ kind: 'mods', mods: 0x01 }), '0200e000', 'Left Ctrl, the way the keyboard keeps its own Ctrl');
  assert.equal(await go({ kind: 'mods', mods: 0x03 }), '02030000', 'two modifiers at once');
  assert.equal(await go({ kind: 'media', usage: 0xcd }), '03cd0000', 'Play / Pause');
});

test('the Fn key, and any record this app does not know, are never written', async () => {
  const { sim, ka } = await ready();
  const before = sim.keymap.slice();
  const fn = ledOf('Fn');
  let r = await ka.apply(0, new Map([[fn, he.encode({ kind: 'key', usage: 0x04 })]]));
  assert.equal(r.ok, false);
  assert.match(r.error, /Fn key/);
  r = await ka.apply(0, new Map([[85, he.encode({ kind: 'key', usage: 0x04 })]])); // 02 00 af 00
  assert.equal(r.ok, false);
  assert.match(r.error, /special key/);
  assert.equal(hex(sim.keymap), hex(before), 'nothing changed on the keyboard');
  assert.equal(writes(sim, H.CMD.SET_KEYMAP).length, 0, 'and no write was even sent');
});

test('a table that does not look like this keyboard\'s (Esc is not Esc) is never written to', async () => {
  const bad = TABLE.slice();
  bad.set([0x02, 0, 0x04, 0], 0); // record 0 says A
  const sim = new H.SimKeyboard({ frame: 64, keymapBlock: bad });
  const s = session([sim]);
  await s.scan();
  const ka = assigner(s);
  const st = await ka.load();
  assert.equal(st.status, 'error');
  assert.match(st.error, /does not look like this layout/);
  const r = await ka.apply(0, new Map([[ledOf('Caps'), he.encode({ kind: 'key', usage: 0x04 })]]));
  assert.equal(r.ok, false);
  assert.equal(writes(sim, H.CMD.SET_KEYMAP).length, 0);
});

test('Restore puts a key back to what it was when the keyboard was first opened here, including a factory default', async () => {
  const { sim, ka } = await ready();
  const f1 = ledOf('F1');
  const before = sim.keymap.slice();
  await ka.apply(0, new Map([[f1, he.encode({ kind: 'key', usage: 0x3a })]]));
  assert.deepEqual(diff(before, sim.keymap), [f1]);
  assert.equal(ka.codeOf(0, f1).label, 'F1');
  const back = ka.restoreEdits(0);
  assert.deepEqual([...back.keys()], [f1]);
  const r = await ka.apply(0, back);
  assert.equal(r.ok, true, r.error);
  assert.equal(hex(sim.keymap), hex(before), 'the table is as the keyboard made it');
});

test('the Fn layer is read from 0x16 and written to 0x26, and the normal layer is left alone', async () => {
  const { sim, ka } = await ready();
  assert.equal(ka.layerAvailable(1), true);
  assert.equal(ka.codeOf(1, 1).label, 'Mute', 'the simulated keyboard keeps Mute on F1 + Fn');
  const normal = sim.keymap.slice();
  const fnBefore = sim.fnmap.slice();
  const r = await ka.apply(1, new Map([[ledOf('F1'), he.encode({ kind: 'media', usage: 0xcd })]]));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(diff(fnBefore, sim.fnmap), [ledOf('F1')]);
  assert.equal(hex(sim.keymap), hex(normal), 'the normal layer did not change');
  assert.equal(writes(sim, H.CMD.SET_FNMAP).length > 0, true);
  assert.equal(writes(sim, H.CMD.SET_KEYMAP).length, 0);
});

test('a keyboard that tells the two layers apart badly (the same table for both) offers only the normal layer', async () => {
  const sim = new H.SimKeyboard({ frame: 64, fnmapBlock: TABLE });
  const s = session([sim]);
  await s.scan();
  const ka = assigner(s);
  const st = await ka.load();
  assert.equal(st.status, 'ready', st.error);
  assert.equal(ka.layerAvailable(1), false);
});

test('key reads and writes wait their turn behind a lighting write, and nothing outside the allow-list is ever sent', async () => {
  const { sim, s, ka } = await ready();
  s.setLighting({ mode: 1, rgb: [1, 2, 3] });
  const light = s.applyLighting();
  const key = ka.apply(0, new Map([[ledOf('Caps'), he.encode({ kind: 'key', usage: 0x68 })]]));
  const [a, b] = await Promise.all([light, key]);
  assert.equal(a.ok, true, a.error);
  assert.equal(b.ok, true, b.error);
  assert.deepEqual(sim.unsafe, []);
  const cmds = new Set(sim.log.map((l) => l[0]));
  for (const c of cmds) assert.ok(H.SAFE.has(c), `0x${c.toString(16)}`);
  for (const bad of [0x0f, 0x4f, 0x64, 0x65, 0x11, 0x21, 0x17, 0x27, 0x28]) assert.ok(!cmds.has(bad), `0x${bad.toString(16)} was never sent`);
});

test('a keyboard that is another Hall-effect model gets no key read and no key write', async () => {
  const sim = new H.SimKeyboard({ frame: 64, identity: { vid: 0x0c45, pid: 0x80a2 } }); // a MINI 60 HE Pro
  const s = session([sim]);
  await s.scan();
  const ka = assigner(s);
  const st = await ka.load();
  assert.equal(st.status, 'error');
  assert.equal(writes(sim, H.CMD.GET_KEYMAP).length, 0);
  assert.equal(writes(sim, H.CMD.SET_KEYMAP).length, 0);
});

test('the demo F75 HE answers key reads and writes the way a real one does', async () => {
  const s = new H.HeSession({ hid: hid(), storage: null, waitMs: 400 });
  await s.enterDemo();
  const ka = assigner(s);
  const st = await ka.load();
  assert.equal(st.status, 'ready', st.error);
  const r = await ka.apply(0, new Map([[ledOf('Caps'), he.encode({ kind: 'key', usage: 0x68 })]]));
  assert.equal(r.ok, true, r.error);
  assert.equal(ka.codeOf(0, ledOf('Caps')).label, 'F13');
  await s.leaveDemo();
});
