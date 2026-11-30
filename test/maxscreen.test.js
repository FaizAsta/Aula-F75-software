'use strict';

/*
 * The F75 Max screen: picture conversion, the upload stream and packets (against the layout in rexdotsh/aula-f75-max-screen's
 * PROTOCOL.md, confirmed on a real keyboard there), the rules for when a cover may be sent, the upload through a MaxSession against
 * fake devices, and the reader of what is playing. Whether a real keyboard agrees is only settled by plugging one in.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/js/maxscreen.js');
const M = require('../src/js/max.js');
const NP = require('../nowplaying.js');
const { FakeCable, FakeDongle, FakeDisplay } = require('./fake-max.js');

const nonZero = (u) => Array.from(u).map((v, i) => (v ? [i, v] : null)).filter(Boolean);
const rgba = (r, g, b) => {
  const a = new Uint8Array(S.WIDTH * S.HEIGHT * 4);
  for (let i = 0; i < S.WIDTH * S.HEIGHT; i++) a.set([r, g, b, 255], i * 4);
  return a;
};
const solid = (r, g, b) => S.rgbaToRgb565(rgba(r, g, b));

// ------------------------------------------------------------------ pictures

test('RGB565: red, green, blue, white and black, low byte first', () => {
  assert.deepEqual(Array.from(solid(255, 0, 0).slice(0, 2)), [0x00, 0xf8]); // 0xF800
  assert.deepEqual(Array.from(solid(0, 255, 0).slice(0, 2)), [0xe0, 0x07]); // 0x07E0
  assert.deepEqual(Array.from(solid(0, 0, 255).slice(0, 2)), [0x1f, 0x00]); // 0x001F
  assert.deepEqual(Array.from(solid(255, 255, 255).slice(0, 2)), [0xff, 0xff]);
  assert.deepEqual(Array.from(solid(0, 0, 0).slice(0, 2)), [0x00, 0x00]);
  assert.equal(solid(1, 2, 3).length, 32768, '128 x 128 x 2 bytes');
});

test('RGB565: alpha is ignored and the wrong size is refused', () => {
  const a = rgba(255, 0, 0);
  a.fill(0, 0, 0); // untouched, just to be explicit that alpha does not matter below
  for (let i = 3; i < a.length; i += 4) a[i] = 0;
  assert.deepEqual(Array.from(S.rgbaToRgb565(a).slice(0, 2)), [0x00, 0xf8]);
  assert.throws(() => S.rgbaToRgb565(new Uint8Array(64 * 64 * 4), 64, 64), /128 x 128/);
  assert.throws(() => S.rgbaToRgb565(new Uint8Array(10)), /fewer pixels/);
});

test('RGB565 back to RGBA: white stays white, black stays black, full alpha', () => {
  const w = S.rgb565ToRgba(solid(255, 255, 255));
  assert.deepEqual(Array.from(w.slice(0, 4)), [255, 255, 255, 255]);
  const k = S.rgb565ToRgba(solid(0, 0, 0));
  assert.deepEqual(Array.from(k.slice(0, 4)), [0, 0, 0, 255]);
  const r = S.rgb565ToRgba(solid(255, 0, 0));
  assert.deepEqual(Array.from(r.slice(0, 4)), [255, 0, 0, 255]);
});

// ------------------------------------------------------------------ the stream

test('a still picture is a 256-byte header, one frame and padding: 9 chunks of 4096', () => {
  const px = solid(255, 0, 0);
  const s = S.buildStill(px);
  assert.equal(s.length, 9 * 4096);
  assert.equal(S.chunkCount(s), 9);
  assert.equal(s[0], 1, 'one frame');
  assert.equal(s[1], 50, '100 ms in 2 ms ticks');
  assert.deepEqual(nonZero(s.slice(0, 256)), [[0, 1], [1, 50]]);
  assert.deepEqual(Array.from(s.slice(256, 258)), [0x00, 0xf8]);
  assert.deepEqual(s.slice(256, 256 + 32768), px);
  assert.ok(s.slice(256 + 32768).every((b) => b === 0), 'zero padding up to a whole chunk');
});

test('the stream: delays are in 2 ms ticks clamped to 1..255, and nothing the screen cannot take is built', () => {
  const px = solid(0, 0, 0);
  const s = S.buildStream([{ px, ms: 1 }, { px, ms: 10000 }, { px, ms: 40 }, { px }]);
  assert.deepEqual(Array.from(s.slice(0, 5)), [4, 1, 255, 20, 50]);
  assert.equal(s.length % 4096, 0);
  assert.throws(() => S.buildStream([]), /1 to 255/);
  assert.throws(() => S.buildStream(Array.from({ length: 256 }, () => ({ px }))), /1 to 255/, 'past 255 frames the firmware can overwrite its own graphics');
  assert.throws(() => S.buildStream([{ px: new Uint8Array(100) }]), /32768/);
  assert.equal(S.buildStream(Array.from({ length: 255 }, () => ({ px }))).length, Math.ceil((256 + 255 * 32768) / 4096) * 4096);
});

test('a chunk is answered with 01 5a 02, with or without the report id in front', () => {
  assert.equal(S.isChunkAck(Uint8Array.of(0x01, 0x5a, 0x02, 0, 0)), true);
  assert.equal(S.isChunkAck(Uint8Array.of(0x00, 0x01, 0x5a, 0x02)), true);
  assert.equal(S.isChunkAck(Uint8Array.of(0x04, 0x72, 0x00, 0x01)), false);
  assert.equal(S.isChunkAck(Uint8Array.of(0x01, 0x5a)), false);
  assert.equal(S.isChunkAck(null), false);
});

test('the fingerprint tells one picture from another and the same from itself', () => {
  assert.equal(S.fingerprint(solid(1, 2, 3)), S.fingerprint(solid(1, 2, 3)));
  assert.notEqual(S.fingerprint(solid(255, 0, 0)), S.fingerprint(solid(0, 255, 0)));
  assert.match(S.fingerprint(solid(9, 9, 9)), /^[0-9a-f]{8}$/);
});

// ------------------------------------------------------------------ the command packets

test('screen steps: begin, the header (slot 1, 9 chunks as u16 at 8..9) and a hard commit', () => {
  const { before, after } = M.screenSteps(9);
  assert.deepEqual(before.map((s) => s.name), ['begin', 'screen header']);
  assert.deepEqual(before.map((s) => s.kind), ['ack', 'ack']);
  assert.deepEqual(nonZero(before[0].bytes), [[0, 4], [1, 0x18]]);
  assert.deepEqual(nonZero(before[1].bytes), [[0, 4], [1, 0x72], [2, 1], [8, 9]]);
  assert.equal(before[1].bytes.length, 64);
  assert.deepEqual(after.map((s) => s.name), ['screen commit']);
  assert.deepEqual(nonZero(after[0].bytes), [[0, 4], [1, 0x02]]);
  assert.equal(after[0].kind, 'ack');
  assert.ok(!after[0].soft, 'a refused commit is a failure, not "not confirmed"');
  assert.deepEqual(nonZero(M.screenSteps(0x0123).before[1].bytes), [[0, 4], [1, 0x72], [2, 1], [8, 0x23], [9, 0x01]]);
  assert.throws(() => M.screenSteps(0), /not possible/);
  assert.throws(() => M.screenSteps(0x10000), /not possible/);
});

// ------------------------------------------------------------------ when a cover may be sent

test('the gate: a cover waits until it has stayed, and the first one is not held back by the gap', () => {
  const g = new S.CoverGate({ settleMs: 6000, minGapMs: 60000 });
  g.offer('aaaa', 1000);
  assert.equal(g.due(1000), null);
  assert.equal(g.due(6999), null);
  assert.equal(g.due(7000), 'aaaa');
  assert.equal(g.waitMs(2000), 5000);
});

test('the gate: skipping through songs restarts nothing until one stays; the same cover offered again does not restart the wait', () => {
  const g = new S.CoverGate({ settleMs: 6000, minGapMs: 0 });
  g.offer('a', 0);
  g.offer('a', 4000);
  assert.equal(g.due(6000), 'a', 'offering the same cover again did not restart the wait');
  g.offer('b', 6500);
  assert.equal(g.due(7000), null);
  assert.equal(g.due(12500), 'b');
});

test('the gate: at most one upload a minute, and the newest cover is the one that waits its turn', () => {
  const g = new S.CoverGate({ settleMs: 1000, minGapMs: 60000 });
  g.offer('a', 0);
  assert.equal(g.due(1000), 'a');
  g.tried(1000, true, 'a');
  g.offer('b', 2000);
  assert.equal(g.due(3000), null, 'settled, but the minute has not passed');
  assert.equal(g.waitMs(3000), 58000);
  g.offer('c', 30000);
  assert.equal(g.due(61000), 'c', 'after the minute the newest one goes, b is never sent');
});

test('the gate: a cover that is already on the screen is not sent again, also after a restart', () => {
  const g = new S.CoverGate({ settleMs: 0, minGapMs: 0, lastPrint: 'same' });
  g.offer('same', 0);
  assert.equal(g.due(10), null);
  assert.equal(g.waitMs(10), null);
  g.offer('other', 20);
  assert.equal(g.due(30), 'other');
  g.tried(30, true, 'other');
  assert.equal(g.lastPrint, 'other');
  assert.equal(g.due(40), null, 'sent, so nothing is pending');
});

test('the gate: a failed upload counts toward the gap (a refusing keyboard is not hammered) and is not remembered as sent', () => {
  const g = new S.CoverGate({ settleMs: 0, minGapMs: 60000 });
  g.offer('a', 0);
  assert.equal(g.due(1), 'a');
  g.tried(1, false, 'a');
  assert.equal(g.lastPrint, '');
  assert.equal(g.due(30000), null);
  assert.equal(g.due(61001), 'a', 'tried again after the gap');
});

test('the gate: no cover, nothing to send', () => {
  const g = new S.CoverGate({ settleMs: 0, minGapMs: 0 });
  g.offer('a', 0);
  g.clear();
  assert.equal(g.due(1000), null);
  g.offer('', 0);
  assert.equal(g.due(1000), null);
});

// ------------------------------------------------------------------ the upload through a session

async function rig({ cable = {}, display = {}, dongle = false, noDisplay = false, noCable = false, session = {} } = {}) {
  const c = new FakeCable(cable);
  const d = new FakeDisplay(display);
  const list = [];
  if (!noCable) list.push(c);
  if (!noDisplay) list.push(d);
  if (dongle) list.push(new FakeDongle());
  const s = new M.MaxSession({ hid: { getDevices: async () => list.slice() }, delayMs: 0, screenAckMs: 200, ...session });
  await s.scan();
  return { s, c, d };
}

test('upload: begin, header, nine acknowledged chunks, commit; the keyboard got exactly the stream', async () => {
  const { s, c, d } = await rig();
  assert.ok(s.cable && s.display, 'both the command and the screen interface are found');
  const px = solid(10, 200, 90);
  const seen = [];
  const r = await s.uploadScreen(px, { onProgress: (done, total) => seen.push([done, total]) });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.confirmed, true);
  assert.deepEqual(c.ops(), ['18', '72', '02']);
  assert.equal(d.chunks.length, 9);
  const all = new Uint8Array(9 * 4096);
  d.chunks.forEach((b, i) => all.set(b, i * 4096));
  assert.deepEqual(all, S.buildStill(px));
  assert.deepEqual(seen, Array.from({ length: 9 }, (_, i) => [i + 1, 9]));
  assert.deepEqual(nonZero(c.sent[1]), [[0, 4], [1, 0x72], [2, 1], [8, 9]]);
});

test('upload: an answer that arrives before the wait starts is not lost', async () => {
  const { s, d } = await rig({ display: { ackFirst: true } });
  const r = await s.uploadScreen(solid(1, 1, 1));
  assert.equal(r.ok, true, r.error);
  assert.equal(d.chunks.length, 9);
});

test('upload: two in a row go one after the other, never interleaved, and the second starts from a clean count', async () => {
  const { s, c, d } = await rig({ display: { ackDelayMs: 5 } });
  const [a, b] = await Promise.all([s.uploadScreen(solid(255, 0, 0)), s.uploadScreen(solid(0, 0, 255))]);
  assert.ok(a.ok && b.ok, `${a.error} ${b.error}`);
  assert.deepEqual(c.ops(), ['18', '72', '02', '18', '72', '02']);
  assert.equal(d.chunks.length, 18);
  assert.deepEqual(Array.from(d.chunks[0].slice(256, 258)), [0x00, 0xf8]);
  assert.deepEqual(Array.from(d.chunks[9].slice(256, 258)), [0x1f, 0x00]);
});

test('upload: a lighting write queued behind a screen upload waits for it', async () => {
  const { s, c } = await rig({ display: { ackDelayMs: 5 } });
  const up = s.uploadScreen(solid(5, 5, 5));
  const lit = s.applyLighting();
  const [a, b] = await Promise.all([up, lit]);
  assert.ok(a.ok && b.ok, `${a.error} ${b.error}`);
  const ops = c.ops();
  assert.deepEqual(ops.slice(0, 3), ['18', '72', '02'], 'the whole upload first');
  assert.equal(ops[3], '18');
});

test('upload: the keyboard stops answering mid-picture: a failure that says so, the screen interface is let go', async () => {
  const { s, d } = await rig({ display: { noAckAfter: 3 } });
  const r = await s.uploadScreen(solid(1, 2, 3));
  assert.equal(r.ok, false);
  assert.match(r.error, /stopped answering/);
  assert.match(r.error, /3 of 4/);
  assert.match(r.error, /progress bar/);
  assert.equal(d.opened, false, 'closed after a failure, so a late answer cannot be taken for the next upload');
  assert.equal(d.listeners, 0);
});

test('upload: after a failure the next upload opens afresh and goes through', async () => {
  const { s, d } = await rig({ display: { failAt: 4 } });
  const bad = await s.uploadScreen(solid(1, 2, 3));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /screen interface failed/);
  d.opts.failAt = 0;
  d.chunks.length = 0;
  const good = await s.uploadScreen(solid(1, 2, 3));
  assert.equal(good.ok, true, good.error);
  assert.equal(d.chunks.length, 9);
  assert.equal(d.opened, true);
});

test('upload: a commit the keyboard refuses is a failure, not a success', async () => {
  const { s } = await rig({ cable: { rejectOp: 0x02 } });
  const r = await s.uploadScreen(solid(1, 2, 3));
  assert.equal(r.ok, false);
  assert.match(r.error, /screen commit/);
});

test('upload: a header the keyboard refuses stops before any picture data is sent', async () => {
  const { s, d } = await rig({ cable: { rejectOp: 0x72 } });
  const r = await s.uploadScreen(solid(1, 2, 3));
  assert.equal(r.ok, false);
  assert.equal(d.chunks.length, 0, 'nothing was written to the screen');
});

test('upload: only the 2.4G dongle, only the cable without the screen interface, or nothing: each says what is missing', async () => {
  const a = await rig({ noCable: true, noDisplay: true, dongle: true });
  const ra = await a.s.uploadScreen(solid(1, 1, 1));
  assert.equal(ra.ok, false);
  assert.match(ra.error, /USB-C cable/);
  const b = await rig({ noDisplay: true });
  const rb = await b.s.uploadScreen(solid(1, 1, 1));
  assert.equal(rb.ok, false);
  assert.match(rb.error, /screen interface was not found/);
  assert.deepEqual(b.c.sent, [], 'nothing was sent to the keyboard');
  const c = await rig({ noCable: true, noDisplay: true });
  const rc = await c.s.uploadScreen(solid(1, 1, 1));
  assert.equal(rc.ok, false);
  assert.match(rc.error, /No F75 Max/);
});

test('upload: the demo keyboard sends nothing, says so, and shows the progress a real upload would', async () => {
  const s = new M.MaxSession({ delayMs: 0 });
  await s.enterDemo();
  const seen = [];
  const r = await s.uploadScreen(solid(1, 1, 1), { onProgress: (d, t) => seen.push([d, t]) });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'demo');
  assert.match(r.note, /nothing was sent/);
  assert.deepEqual(seen, Array.from({ length: 9 }, (_, i) => [i + 1, 9]));
});

test('the screen interface is not offered as a keyboard to confirm: an unnamed one is not counted twice', async () => {
  const c = new FakeCable({ name: 'Some Keyboard' });
  const d = new FakeDisplay({ name: 'Some Keyboard' });
  const s = new M.MaxSession({ hid: { getDevices: async () => [c, d] }, delayMs: 0 });
  await s.scan();
  assert.equal(s.present, false);
  assert.equal(s.pending.length, 1, 'the unknown keyboard is asked about once, through its command interface');
});

test('disconnecting lets the screen interface go', async () => {
  const { s, d } = await rig();
  await s.uploadScreen(solid(1, 1, 1));
  assert.equal(d.opened, true);
  await s.disconnect();
  assert.equal(d.opened, false);
  assert.equal(s.display, null);
});

// ------------------------------------------------------------------ what is playing

test('now playing: a line of the reader is parsed, anything else is not', () => {
  const p = NP.parseLine('\uFEFF{"key":"a|b|c|app","title":"Song","artist":"Band","album":"Rec","app":"Spotify.exe","state":"Playing"}\r');
  assert.deepEqual(p, { key: 'a|b|c|app', title: 'Song', artist: 'Band', album: 'Rec', app: 'Spotify.exe', state: 'Playing', cover: undefined, why: undefined });
  assert.equal(NP.parseLine(''), null);
  assert.equal(NP.parseLine('WARNING: something'), null);
  assert.equal(NP.parseLine('{broken'), null);
  assert.equal(NP.parseLine('{"title":"no key"}'), null);
  assert.deepEqual(NP.parseLine('{"key":""}').key, '');
});

test('now playing: the script is one PowerShell program that only writes on a change and keeps its backticks', () => {
  assert.match(NP.SCRIPT, /GlobalSystemMediaTransportControlsSessionManager/);
  assert.match(NP.SCRIPT, /IAsyncOperation`1/);
  assert.match(NP.SCRIPT, /Start-Sleep -Milliseconds 1500/);
  assert.match(NP.SCRIPT, /ConvertTo-Json -Compress/);
  assert.ok(!/\r/.test(NP.SCRIPT));
});

function fakeSpawn() {
  const listeners = {};
  const out = { setEncoding() {}, on: (ev, fn) => (listeners[ev] = fn) };
  const child = { stdout: out, killed: false, kill() { this.killed = true; }, on: (ev, fn) => (listeners['child:' + ev] = fn) };
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return child;
  };
  return { spawn, child, calls, emit: (text) => listeners.data(text), exit: () => listeners['child:exit']() };
}

test('now playing: a song, its cover arriving later, a pause and the end are told to the page in order', () => {
  const f = fakeSpawn();
  const seen = [];
  const np = NP.createNowPlaying({ spawn: f.spawn, platform: 'win32', onChange: (i) => seen.push(i) });
  assert.equal(np.start(), true);
  assert.equal(f.calls[0].cmd, 'powershell.exe');
  assert.ok(f.calls[0].args.includes('-EncodedCommand'));
  assert.equal(f.calls[0].opts.windowsHide, true);
  const encoded = f.calls[0].args[f.calls[0].args.indexOf('-EncodedCommand') + 1];
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), NP.SCRIPT);
  // lines arrive in pieces
  f.emit('{"key":"k1","title":"Song","artist":"Band","album":"Rec","app":"Spotify.exe","state":"Playing"}\n{"key":"k1","cov');
  f.emit('er":"QUJD"}\n{"key":"k1","state":"Paused"}\n{"key":"zzz","state":"Playing"}\n{"key":""}\n');
  assert.deepEqual(seen, [
    { key: 'k1', title: 'Song', artist: 'Band', album: 'Rec', app: 'Spotify.exe', playing: true, cover: null, coverWhy: '' },
    { key: 'k1', title: 'Song', artist: 'Band', album: 'Rec', app: 'Spotify.exe', playing: true, cover: 'QUJD', coverWhy: '' },
    { key: 'k1', title: 'Song', artist: 'Band', album: 'Rec', app: 'Spotify.exe', playing: false, cover: 'QUJD', coverWhy: '' },
    null, // an update for a song never heard of was ignored, then the session ended
  ]);
  assert.equal(np.current(), null);
});

test('now playing: when a cover cannot be read, the page is told why, and told again when it finally arrives', () => {
  const f = fakeSpawn();
  const seen = [];
  const np = NP.createNowPlaying({ spawn: f.spawn, platform: 'win32', onChange: (i) => seen.push(i) });
  np.start();
  f.emit('{"key":"k","title":"T","artist":"A","album":"","app":"Chrome","state":"Playing","why":"none"}\n');
  f.emit('{"key":"k","why":"stream: boom | reader: bang"}\n');
  f.emit('{"key":"k","cover":"QUJD","why":""}\n');
  assert.deepEqual(seen.map((i) => [i.cover, i.coverWhy]), [[null, 'none'], [null, 'stream: boom | reader: bang'], ['QUJD', '']]);
  assert.match(NP.SCRIPT, /DataReader/, 'a second way of reading the bytes when the first fails');
  assert.match(NP.SCRIPT, /\$tries -lt 30/, 'the cover is looked for for about 45 s: players add it late');
});

test('now playing: stop ends the reader, a reader that dies is restarted a few times, other systems get nothing', () => {
  const f = fakeSpawn();
  const timers = [];
  const np = NP.createNowPlaying({ spawn: f.spawn, platform: 'win32', setTimer: (fn) => timers.push(fn) });
  np.start();
  f.exit();
  assert.equal(timers.length, 1, 'restart scheduled');
  timers.shift()();
  assert.equal(f.calls.length, 2);
  np.stop();
  assert.equal(f.child.killed, true);
  f.exit();
  assert.equal(timers.length, 0, 'stopped on purpose: not restarted');

  const g = fakeSpawn();
  const other = NP.createNowPlaying({ spawn: g.spawn, platform: 'linux' });
  assert.equal(other.start(), false);
  assert.equal(g.calls.length, 0, 'nothing is spawned off Windows');
  assert.equal(other.supported, false);
});
