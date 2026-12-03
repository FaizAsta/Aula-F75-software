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

test('the gate: by default a new cover goes out 5 s after the song changed, even right after an earlier upload', () => {
  const g = new S.CoverGate();
  assert.equal(g.settleMs, 5000);
  assert.equal(g.minGapMs, 5000);
  g.offer('a', 0);
  assert.equal(g.due(4999), null);
  assert.equal(g.due(5000), 'a');
  g.tried(7000, true, 'a'); // the upload itself took 2 s
  g.offer('b', 8000); // the song changed just after it
  assert.equal(g.due(12999), null);
  assert.equal(g.due(13000), 'b', 'no minute-long wait: 5 s after the change');
  assert.equal(g.waitMs(9000), 4000);
});

test('the gate: after a FAILED upload it waits the long gap, so a refusing keyboard is not retried every few seconds', () => {
  const g = new S.CoverGate({ settleMs: 5000, minGapMs: 5000, failGapMs: 60000 });
  g.offer('a', 0);
  assert.equal(g.due(5000), 'a');
  g.tried(5000, false, 'a');
  assert.equal(g.due(20000), null);
  assert.equal(g.waitMs(20000), 45000);
  assert.equal(g.due(65000), 'a', 'tried again after the long gap');
  g.tried(65000, true, 'a');
  g.offer('b', 66000);
  assert.equal(g.due(71000), 'b', 'a success brings the short gap back');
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

// ------------------------------------------------------------------ the vinyl style: a loop instead of a still

const loopOf = (n, ms = S.VINYL_MS) => Array.from({ length: n }, (_, i) => ({ px: solid(i * 10, 255 - i * 10, 7), ms }));

test('vinyl: the loop fits what the screen takes, and one turn is half the old speed (about 3.6 s, a record at about 16 2/3 rpm)', () => {
  assert.ok(S.VINYL_FRAMES >= 2 && S.VINYL_FRAMES <= S.MAX_FRAMES);
  assert.ok(S.VINYL_MS / 2 >= 1 && S.VINYL_MS / 2 <= 255, 'the delay fits the header byte (2 ms ticks)');
  assert.equal(S.VINYL_FRAMES * S.VINYL_MS, 3584, 'about 3.6 s for one turn: twice as long as the 1792 ms it was before');
});

test('vinyl: chunksFor knows the size of an upload before it is built, for a still and for a loop', () => {
  assert.equal(S.chunksFor(1), 9);
  for (const n of [1, 2, 3, S.VINYL_FRAMES]) assert.equal(S.chunksFor(n), S.chunkCount(S.buildStream(loopOf(n))), `${n} frames`);
  assert.equal(S.chunksFor(S.VINYL_FRAMES), 8 * S.VINYL_FRAMES + 1, 'every frame is 8 chunks, the header costs one more');
});

test('vinyl: the fingerprint of a loop reads every frame, differs from a still and from another loop, and is stable', () => {
  const a = loopOf(4);
  const b = loopOf(4);
  assert.equal(S.fingerprintFrames(a), S.fingerprintFrames(b));
  assert.match(S.fingerprintFrames(a), /^v4-[0-9a-f]{8}$/);
  b[3] = { px: solid(1, 2, 3), ms: 100 }; // only the LAST frame differs
  assert.notEqual(S.fingerprintFrames(a), S.fingerprintFrames(b));
  assert.notEqual(S.fingerprintFrames(loopOf(4)), S.fingerprintFrames(loopOf(5)));
  assert.notEqual(S.fingerprintFrames([{ px: a[0].px }]), S.fingerprint(a[0].px), 'a loop is never taken for the still of its first frame');
});

test('vinyl: the loop header holds the frame count and every frame\'s delay', () => {
  const st = S.buildStream(loopOf(S.VINYL_FRAMES));
  assert.equal(st[0], S.VINYL_FRAMES);
  for (let i = 0; i < S.VINYL_FRAMES; i++) assert.equal(st[1 + i], S.VINYL_MS / 2, `delay of frame ${i + 1}`);
  assert.equal(st[1 + S.VINYL_FRAMES], 0, 'no delay past the last frame');
});

// ------------------------------------------------------------------ the disc's speed slider

test('vinyl speed: the disc starts at 50% (one turn in 3.6 s) and 100% is the speed it first had (one turn in 1.8 s)', () => {
  assert.equal(S.VINYL_SPEED_DEFAULT, 50);
  assert.equal(S.vinylDelay(50), 224);
  assert.equal(S.VINYL_MS, S.vinylDelay(S.VINYL_SPEED_DEFAULT), 'the constant is the delay at the default speed');
  assert.equal(S.vinylDelay(100), 112, 'the first speed: 16 frames of 112 ms');
  assert.equal(S.VINYL_FRAMES * S.vinylDelay(100), S.VINYL_BASE_TURN_MS);
  assert.equal(S.VINYL_BASE_TURN_MS, 1792);
  assert.equal(S.VINYL_FRAMES * S.vinylDelay(50), 2 * S.VINYL_BASE_TURN_MS, 'half the speed is a turn that takes twice as long');
  assert.equal((S.VINYL_BASE_TURN_MS / 1000).toFixed(1), '1.8', 'the hint under the slider says 1.8 s');
});

test('vinyl speed: every position of the slider is a delay the screen can play, and faster never means slower', () => {
  let before = Infinity;
  for (let p = S.VINYL_SPEED_MIN; p <= S.VINYL_SPEED_MAX; p++) {
    const ms = S.vinylDelay(p);
    assert.ok(ms >= S.MIN_DELAY_MS && ms <= S.MAX_DELAY_MS, `${p}%: ${ms} ms is inside what the screen takes`);
    assert.equal(ms % 2, 0, `${p}%: a whole number of the screen's 2 ms ticks`);
    assert.ok(ms / 2 >= 1 && ms / 2 <= 255, `${p}%: the header byte holds it`);
    assert.ok(ms <= before, `${p}%: not slower than the position before it`);
    before = ms;
  }
  assert.equal(S.vinylDelay(S.VINYL_SPEED_MIN), 448, 'the slowest: 7.2 s a turn');
  assert.equal(S.vinylDelay(S.VINYL_SPEED_MAX), 56, 'the fastest: 0.9 s a turn');
  assert.ok(S.vinylDelay(S.VINYL_SPEED_MIN) < S.MAX_DELAY_MS, 'the slowest still has room under the 510 ms limit');
});

test('vinyl speed: a value from the slider or from storage is a whole percentage inside the range, the default when it is not a number', () => {
  assert.equal(S.vinylSpeed(75), 75);
  assert.equal(S.vinylSpeed('80'), 80, 'a slider reports its value as text');
  assert.equal(S.vinylSpeed(62.6), 63);
  assert.equal(S.vinylSpeed(1), S.VINYL_SPEED_MIN);
  assert.equal(S.vinylSpeed(9999), S.VINYL_SPEED_MAX);
  for (const bad of [undefined, null, '', 'fast', NaN, {}]) assert.equal(S.vinylSpeed(bad), S.VINYL_SPEED_DEFAULT, `${String(bad)} gives the default`);
  assert.equal(S.vinylDelay('x'), S.VINYL_MS, 'the delay of something that is not a speed is the default one');
});

test('vinyl speed: retimeLoop keeps the pictures, sets the delay of every frame, and gives a loop of its own fingerprint', () => {
  const loop = { key: 'song', style: 'vinyl', frames: loopOf(5, 224), print: S.fingerprintFrames(loopOf(5, 224)) };
  const faster = S.retimeLoop(loop, 112);
  assert.equal(faster.frames.length, 5);
  faster.frames.forEach((f, i) => {
    assert.equal(f.ms, 112);
    assert.strictEqual(f.px, loop.frames[i].px, 'the same pictures, not drawn again');
  });
  assert.equal(faster.key, 'song', 'what else the loop carries stays');
  assert.deepEqual(loop.frames.map((f) => f.ms), [224, 224, 224, 224, 224], 'the loop it started from is not changed');
  assert.notEqual(faster.print, loop.print, 'the same pictures at another speed are another upload');
  assert.equal(faster.print, S.fingerprintFrames(loopOf(5, 112)), 'the print is the one a loop drawn at that speed has');
  assert.equal(S.retimeLoop(faster, 224).print, loop.print, 'back to the old speed is the old upload again, so nothing is sent for it');
  const st = S.buildStream(faster.frames);
  for (let i = 0; i < 5; i++) assert.equal(st[1 + i], 112 / 2, `the header holds the new delay of frame ${i + 1}`);
});

test('vinyl speed: the card has a slider for it, shown for the vinyl style only, remembered, and a new speed is sent once it has stopped moving', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const ui = read('src/js/maxscreen-ui.js');
  const css = read('src/css/max.css');

  // the slider: a native range (so Classic and Liquid glass both style it), with the library's limits, inside the cover card's body
  assert.match(ui, /id: 'mxCoverSpeed', type: 'range', min: MS\.VINYL_SPEED_MIN, max: MS\.VINYL_SPEED_MAX, step: 1, value: state\.speed, 'aria-label': 'Disc speed'/);
  assert.match(ui, /class: 'range'/);
  assert.match(ui, /el\('span', \{ text: 'Slower' \}\), el\('span', \{ text: 'Faster' \}\)/, 'slower on the left, faster on the right');
  const bodySrc = ui.slice(ui.indexOf("const body = el('div'"), ui.indexOf('// ---- the custom GIF part'));
  assert.match(bodySrc, /styleHint,\s*speedField,\s*el\('div', \{ class: 'mx-cover-row' \}/, 'the slider sits under the style switch, above the preview');
  assert.match(ui, /speedField\.hidden = state\.style !== 'vinyl';/, 'a still square has nothing to turn');
  assert.match(css, /\.mx-cover-speed \{/);

  // remembered, and read back inside the range
  assert.match(ui, /speed: MS\.vinylSpeed\(saved\.speed\)/);
  assert.match(ui, /JSON\.stringify\(\{ on: state\.on, style: state\.style, speed: state\.speed,/);

  // the preview follows the slider at once; the keyboard gets it when the slider has been still for a moment
  assert.match(ui, /const SPEED_SETTLE_MS = 900;/);
  assert.match(ui, /speedRange\.addEventListener\('input', \(\) => setSpeed\(Number\(speedRange\.value\)\)\);/);
  assert.match(ui, /speedTimer = setTimeout\(settleSpeed, SPEED_SETTLE_MS\);/);
  // a thumb that is still held down (someone thinking with the button pressed) is not a final speed: nothing is committed until it is let go
  assert.match(ui, /speedRange\.addEventListener\('pointerdown', \(\) => \{\s*speedHeld = true;/);
  assert.match(ui, /function settleSpeed\(\) \{\s*if \(speedHeld\) \{\s*speedTimer = setTimeout\(settleSpeed, SPEED_SETTLE_MS\);\s*return;\s*\}\s*commitSpeed\(\);/, 'held: wait and count again');
  assert.match(ui, /const letGoSpeed = \(\) => \{\s*if \(!speedHeld\) return;\s*speedHeld = false;\s*if \(speedTimer\) armSpeed\(\);/, 'let go: the count starts now');
  assert.match(ui, /window\.addEventListener\('pointerup', letGoSpeed, true\);\s*window\.addEventListener\('pointercancel', letGoSpeed, true\);/);
  assert.match(ui, /window\.removeEventListener\('pointerup', letGoSpeed, true\);\s*window\.removeEventListener\('pointercancel', letGoSpeed, true\);\s*speedHeld = false;/, 'the listeners go when the card does');
  assert.match(ui, /const ms = MS\.vinylDelay\(state\.speed\);\s*if \(spinTimer && spinFor === f\.print && spinMs === ms\) return;/, 'the preview turns at the slider\'s speed');
  assert.match(ui, /if \(!sameLoop\) spinIdx = 0;/, 'a new speed does not start the turn again');
  assert.match(ui, /const re = MS\.retimeLoop\(f, ms\);[\s\S]*?gate\.offer\(re\.print, Date\.now\(\)\);\s*\}\s*tick\(\);/, 'the loop at the new speed goes through the usual gate');

  // nothing is sent while the slider is moving (it would go at the old speed): the one-second timer, "Send now" and a new song all respect that
  assert.match(ui, /function tick\(\) \{\s*if \(!state\.on \|\| state\.sending \|\| max\.busy \|\| speedTimer\) return render\(\);/);
  assert.match(ui, /async function send\(manual\) \{\s*if \(speedTimer\) commitSpeed\(\);/, 'Send now takes the new speed with it');
  assert.match(ui, /const f = await buildFrame\(style, info\.cover\);/, 'a new song is drawn at the slider\'s speed');
  assert.match(ui, /async function buildFrame\(style, cover\) \{\s*if \(style !== 'vinyl'\) return coverToFrame\(cover\);\s*const f = await coverToVinylFrames\(cover, \{ ms: MS\.vinylDelay\(state\.speed\) \}\);/);
  assert.match(ui, /return f\.frames\[0\]\.ms === ms \? f : MS\.retimeLoop\(f, ms\);/, 'a slider that moved while the cover was drawn is allowed for');

  // a timer never outlives what it was for
  const stopSrc = ui.slice(ui.indexOf('function stopReading()'), ui.indexOf('function setOn('));
  assert.match(stopSrc, /clearTimeout\(speedTimer\);[^\n]*\n\s*speedTimer = 0;/);
  const styleSrc = ui.slice(ui.indexOf('function setStyle(id)'), ui.indexOf('// ---- life'));
  assert.match(styleSrc, /clearTimeout\(speedTimer\);[^\n]*\n\s*speedTimer = 0;/);
});

test('vinyl speed: the new words are translated into Russian and Arabic', () => {
  const read = (f) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
  for (const lang of ['ru', 'ar']) {
    const src = read(`src/js/i18n-${lang}.js`);
    for (const key of ['"Disc speed"', '"Slower"', '"Faster"', '"{#n}% · one turn in {s} s"', '"A new speed is sent to the keyboard again a moment after you let go. 100% is the speed the disc first had, one turn in 1.8 s."']) {
      assert.ok(src.includes(`  ${key}:`), `${lang} has ${key}`);
    }
  }
});

test('upload: a loop goes as begin, a header with ITS chunk count, every chunk acknowledged, commit; the keyboard got exactly the stream', async () => {
  const { s, c, d } = await rig();
  const frames = loopOf(3);
  const total = S.chunksFor(3); // 25
  const seen = [];
  const r = await s.uploadScreen(frames, { onProgress: (done, t) => seen.push([done, t]) });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(c.ops(), ['18', '72', '02']);
  assert.equal(d.chunks.length, total);
  const all = new Uint8Array(total * 4096);
  d.chunks.forEach((b, i) => all.set(b, i * 4096));
  assert.deepEqual(all, S.buildStream(frames));
  assert.deepEqual(nonZero(c.sent[1]), [[0, 4], [1, 0x72], [2, 1], [8, total]]);
  assert.deepEqual(seen, Array.from({ length: total }, (_, i) => [i + 1, total]));
});

test('upload: a full vinyl loop (129 chunks) goes through, and the chunk count is split over both header bytes correctly', async () => {
  const { s, c, d } = await rig();
  const r = await s.uploadScreen(loopOf(S.VINYL_FRAMES));
  assert.equal(r.ok, true, r.error);
  assert.equal(d.chunks.length, 129);
  assert.equal(c.sent[1][8], 129 & 0xff);
  assert.equal(c.sent[1][9], 129 >> 8);
});

test('upload: a loop the screen cannot take is refused before anything is sent', async () => {
  const { s, c, d } = await rig();
  const r = await s.uploadScreen([]);
  assert.equal(r.ok, false);
  assert.equal(c.sent.length, 0);
  assert.equal(d.chunks.length, 0);
});

test('upload: the demo keyboard shows the progress of a whole loop and sends nothing', async () => {
  const s = new M.MaxSession({ delayMs: 0 });
  await s.enterDemo();
  const seen = [];
  const r = await s.uploadScreen(loopOf(2), { onProgress: (done, total) => seen.push([done, total]) });
  assert.equal(r.ok, true);
  assert.equal(seen.length, S.chunksFor(2));
  assert.deepEqual(seen[seen.length - 1], [17, 17]);
});

// ------------------------------------------------------------------ custom GIFs

test('gif: a delay is played the way browsers play it, inside what the screen can do', () => {
  assert.equal(S.gifDelay(0), 100, 'no delay is shown as 100 ms');
  assert.equal(S.gifDelay(10), 100, '10 ms or less is shown as 100 ms');
  assert.equal(S.gifDelay(NaN), 100);
  assert.equal(S.gifDelay(11), S.MIN_DELAY_MS, 'faster than worth asking for is held at the floor');
  assert.equal(S.gifDelay(40), 40);
  assert.equal(S.gifDelay(5000), S.MAX_DELAY_MS, 'slower than the screen can wait is held at its limit');
  assert.equal(S.MAX_DELAY_MS / 2, 255, 'the limit is the delay byte at its largest');
});

test('gif: a GIF within the frame limit goes whole, with every delay kept', () => {
  assert.deepEqual(S.planGifFrames([100, 100, 40]), [{ index: 0, ms: 100 }, { index: 1, ms: 100 }, { index: 2, ms: 40 }]);
  assert.deepEqual(S.planGifFrames([0, 5]), [{ index: 0, ms: 100 }, { index: 1, ms: 100 }]);
  assert.deepEqual(S.planGifFrames([]), []);
  const exactly = Array.from({ length: S.GIF_MAX_FRAMES }, () => 50);
  assert.equal(S.planGifFrames(exactly).length, S.GIF_MAX_FRAMES, 'right at the limit is not thinned');
});

test('gif: a longer GIF is thinned out over time, so the loop keeps its speed and its length', () => {
  const delays = Array.from({ length: 130 }, () => 30); // 3900 ms
  const plan = S.planGifFrames(delays);
  assert.equal(plan.length, S.GIF_MAX_FRAMES);
  assert.ok(plan.every((f, i) => i === 0 || f.index > plan[i - 1].index), 'frames stay in order and none is used twice');
  assert.ok(plan.every((f) => f.index >= 0 && f.index < 130));
  assert.equal(plan[0].index, 0, 'it starts on the first frame');
  const total = plan.reduce((a, f) => a + f.ms, 0);
  assert.ok(Math.abs(total - 3900) <= S.GIF_MAX_FRAMES / 2 + 1, `the loop is ${total} ms, was 3900`);
});

test('gif: a frame the GIF holds for a long time is not repeated, its time is merged into one frame', () => {
  const delays = [...Array.from({ length: 100 }, () => 30), 500, ...Array.from({ length: 20 }, () => 30)];
  const plan = S.planGifFrames(delays);
  assert.ok(plan.length <= S.GIF_MAX_FRAMES);
  const idx = plan.map((f) => f.index);
  assert.equal(new Set(idx).size, idx.length, 'no frame appears twice');
  const hold = plan.find((f) => f.index === 100);
  assert.ok(hold && hold.ms >= 400, `the held frame stays held (${hold && hold.ms} ms)`);
});

test('gif: whatever the delays, the plan always fits what the screen takes', () => {
  for (const [n, d] of [[1, 100], [2, 3], [49, 20], [255, 20], [300, 2], [1000, 1000], [400, 0]]) {
    const plan = S.planGifFrames(Array.from({ length: n }, () => d));
    assert.ok(plan.length >= 1 && plan.length <= S.GIF_MAX_FRAMES, `${n} frames -> ${plan.length}`);
    for (const f of plan) assert.ok(f.ms >= S.MIN_DELAY_MS && f.ms <= S.MAX_DELAY_MS && f.index < n);
  }
  const big = S.planGifFrames(Array.from({ length: 300 }, () => 20), 1000).length;
  assert.ok(big > S.GIF_MAX_FRAMES && big <= S.MAX_FRAMES, `a bigger limit is allowed, but held to what the firmware takes (${big})`);
});

test('gif: the fingerprint also tells a faster loop from a slower one', () => {
  const a = loopOf(3, 100);
  const b = loopOf(3, 200);
  assert.notEqual(S.fingerprintFrames(a), S.fingerprintFrames(b));
  assert.equal(S.fingerprintFrames(a), S.fingerprintFrames(loopOf(3, 100)));
});

test('gif: the estimate of an upload grows with the frames and starts at the still\'s 1.5 s', () => {
  assert.ok(Math.abs(S.estimateSeconds(1) - 1.5) < 1e-9);
  assert.ok(S.estimateSeconds(S.GIF_MAX_FRAMES) > S.estimateSeconds(S.VINYL_FRAMES));
  assert.ok(S.estimateSeconds(S.GIF_MAX_FRAMES) < 120, 'a full-size GIF is a minute or so, not many minutes');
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
  assert.match(NP.SCRIPT, /Start-Sleep -Milliseconds 500/);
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
  assert.match(NP.SCRIPT, /\$tries -lt 90/, 'the cover is looked for for about 45 s: players add it late');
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

// ------------------------------------------------------------------ where the cards are

test('both screen cards are on the Lighting page, each under the column it belongs to; the Keyboard page has none (the screen editor has its own page)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const ui = read('src/js/max-ui.js');
  const card = read('src/js/maxscreen-ui.js');
  const css = read('src/css/max.css');

  // the card file hands out the two cards separately
  assert.match(card, /const coverNode = el\('div', \{ class: 'group', id: 'mxCoverCard' \}/);
  assert.match(card, /const gifNode = el\('div', \{ class: 'group', id: 'mxGifCard' \}, gifBody\)/);
  const coverSrc = card.slice(card.indexOf('const coverNode ='), card.indexOf('const gifNode ='));
  assert.ok(coverSrc.length > 0 && !coverSrc.includes('gifBody'), 'the GIF part is no longer inside the cover card');

  // only the F75 Max has the cards, and they are made before the Lighting page is built
  assert.match(ui, /screenCard = FAM\.id === 'max' && window\.AulaMaxScreenUI \? window\.AulaMaxScreenUI\.create\(/, 'only the F75 Max has the cards');
  assert.ok(ui.indexOf('screenCard = FAM.id') < ui.indexOf("const lighting = el('div', { id: 'mxLighting' }"), 'the cards are made before the Lighting page is built');

  // Lighting: left column = effects, then the Custom GIF card; right column = controls, then the Screen cover card
  assert.match(ui, /el\('div', \{ class: 'mx-col' \}, effectsBlock, screenCard\.gifNode\)/);
  assert.match(ui, /el\('div', \{ class: 'mx-col' \}, controlsGroup, screenCard\.coverNode\)/);
  assert.match(ui, /: el\('div', \{ class: 'split' \}, effectsBlock, controlsGroup\)\);/, 'every other keyboard keeps the two plain columns');
  const lightingSrc = ui.slice(ui.indexOf("const lighting = el('div', { id: 'mxLighting' }"), ui.indexOf('// ---- TFT Editor'));
  assert.doesNotMatch(lightingSrc, /screenEditor/, 'the screen editor has left the Lighting page for the TFT Editor page');

  // Keyboard: no screen card any more
  const kb = ui.slice(ui.indexOf('function buildSettingsPage()'), ui.indexOf('function buildInfoPage()'));
  assert.doesNotMatch(kb, /screenCard/, 'the Keyboard page holds no screen card');
  assert.doesNotMatch(ui, /screenCard\.node/, 'nothing uses the old single card');

  // the columns stack their own cards on a wide window; on a narrow one the cards follow effects, controls, cover, GIF
  assert.match(css, /\.mx-col \{ display: flex; flex-direction: column; gap: 22px; min-width: 0; \}/);
  assert.match(css, /@media \(max-width: 880px\) \{\s*\.mx-col \{ display: contents; \}/);
  assert.match(css, /\.mx-col:nth-child\(2\) > :nth-child\(2\) \{ order: 3; \}/);
  assert.match(css, /\.mx-col:nth-child\(1\) > :nth-child\(2\) \{ order: 4; \}/);
  assert.match(css, /#mxCoverCard \.exp-badge, #mxGifCard \.exp-badge/, 'the Custom GIF card keeps its Experimental pill style');
});

// ------------------------------------------------------------------ a cover goes out as soon as it is ready

test('covers are sent at once: no wait before a cover is sent, none between uploads, a long wait only after a failure', () => {
  const ui = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'js', 'maxscreen-ui.js'), 'utf8');
  assert.match(ui, /const SETTLE_MS = 0;/);
  assert.match(ui, /const MIN_GAP_MS = 0;/);
  assert.match(ui, /const VINYL_MIN_GAP_MS = 0;/);
  assert.match(ui, /const FAIL_GAP_MS = 60000;/, 'a keyboard that refuses is still not retried every second');
  // the gate with those numbers: skipping songs, every cover is due the moment it is ready, one upload after the other
  const g = new S.CoverGate({ settleMs: 0, minGapMs: 0, failGapMs: 60000 });
  g.offer('a', 1000);
  assert.equal(g.due(1000), 'a', 'due the moment it is offered');
  g.offer('b', 1200); // skipped before it was sent
  assert.equal(g.due(1200), 'b', 'the newest cover is the one that goes');
  g.tried(3200, true, 'b'); // the upload took 2 s
  g.offer('c', 3300);
  assert.equal(g.due(3300), 'c', 'the next one goes right after the upload, no pause');
  g.tried(5300, false, 'c');
  assert.equal(g.due(6000), null, 'after a failed upload it still waits the long gap');
});

test('covers are sent at once: the page sends when a cover is ready and again when an upload ends, not on the next second', () => {
  const ui = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'js', 'maxscreen-ui.js'), 'utf8');
  assert.match(ui, /gate\.offer\(f\.print, Date\.now\(\)\);[\s\S]*?state\.converting = false;\s*render\(\);\s*tick\(\);/, 'a ready cover is sent without waiting for the one-second timer');
  assert.match(ui, /toast\(r\.error, 'bad', 8000\);\s*\}\s*render\(\);\s*tick\(\);/, 'when an upload ends the newest cover goes next');
});
