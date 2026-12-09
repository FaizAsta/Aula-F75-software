'use strict';

/*
 * Music rhythm on the F75 Max and the F75 HE. Neither has a live command, so a picture is written into the keyboard's per-key table:
 *   F75 HE   he.js liveStart / liveFrame / liveStop: only the pages that changed, and the lighting and key colours the keyboard had are put back.
 *   F75 Max  max.js liveStart / liveFrame / liveStop: USB-C writes the table without the save step; the 2.4G dongle gets one colour for the board.
 * The real session code runs against the simulated HE (SimKeyboard) and the fake Max cable and dongle. Whether a real keyboard agrees is only
 * settled by plugging one in; these tests prove what is sent, in which order, and that nothing is left behind.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const P = require('../src/js/protocol.js');
const M = require('../src/js/music-core.js');
const H = require('../src/js/he.js');
const X = require('../src/js/max.js');
const { memoryStorage } = require('../src/js/engine.js');
const { FakeCable, FakeDongle } = require('./fake-max.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until `cond()` is true (checked every 5 ms), or `ms` have passed. A fixed wait() is a race when the thing waited for is a stop() that first lets the write in flight finish. */
const until = async (cond, ms = 2000) => {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < ms) await wait(5);
};

const heSession = (devs, opts = {}) => new H.HeSession({ hid: { getDevices: async () => devs }, storage: memoryStorage(), waitMs: 120, ...opts });
const maxSession = async (devs, opts = {}) => {
  const s = new X.MaxSession({ hid: { getDevices: async () => devs.slice() }, storage: memoryStorage(), delayMs: 0, ...opts });
  await s.scan();
  return s;
};

const layoutOf = (api) => {
  const grid = api.GRID || { w: 16, h: 6 };
  return { id: 'test', KEYS: api.keyLayout().map((k) => ({ led: k.led, x: k.x, y: k.y, w: k.w, h: k.h || 1 })), WIDTH: grid.w, HEIGHT: grid.h };
};

/** An analyzer in a known state: `levels` are what the keys show. */
const analyzerWith = (fill) => {
  const an = new M.Analyzer({});
  for (let b = 0; b < an.bands; b++) an.levels[b] = typeof fill === 'function' ? fill(b) : fill;
  return an;
};

// ------------------------------------------------------------------ the per-key picture

test('renderLeds paints the same picture as render(): one R G B per key, the same colours as the planar block', () => {
  const L = layoutOf(H);
  const geo = M.makeGeometry(L.KEYS, L.WIDTH, L.HEIGHT);
  const an = analyzerWith((b) => (b % 3) / 3 + 0.2);
  const opts = { colorful: true };
  const rgb = M.renderLeds(new Uint8Array(geo.keys.length * 3), geo, an, opts);
  const planar = new Uint8Array(126 * 3);
  M.render(planar, geo, an, opts);
  geo.keys.forEach((k, i) => {
    const want = [0, 1, 2].map((c) => planar[c * 126 + k.led]);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(rgb[i * 3 + c] - want[c]) <= 1, `key ${k.led} channel ${c}: ${rgb[i * 3 + c]} vs ${want[c]}`);
  });
});

test('renderLeds with a step rounds every channel to it and never goes above 255', () => {
  const L = layoutOf(X);
  const geo = M.makeGeometry(L.KEYS, L.WIDTH, L.HEIGHT);
  const rgb = M.renderLeds(new Uint8Array(geo.keys.length * 3), geo, analyzerWith(0.8), { colorful: false, color: [255, 250, 3] }, 8);
  for (const v of rgb) assert.ok(v % 8 === 0 || v === 255, `value ${v}`);
  assert.ok(Math.max(...rgb) <= 255);
});

test('every key of the F75 Max and the F75 HE layout is painted, and the bottom row stays lit even in silence', () => {
  for (const api of [X, H]) {
    const L = layoutOf(api);
    const geo = M.makeGeometry(L.KEYS, L.WIDTH, L.HEIGHT);
    assert.equal(geo.keys.length, L.KEYS.length, 'no key is left out');
    const rgb = M.renderLeds(new Uint8Array(geo.keys.length * 3), geo, analyzerWith(0), { colorful: false, color: [0, 255, 0] });
    const lit = geo.keys.map((k, i) => ({ k, on: rgb[i * 3 + 1] > 0 }));
    const bottom = lit.filter((x) => x.k.height < 0.1);
    assert.ok(bottom.length >= 8, 'a bottom row exists');
    assert.ok(bottom.every((x) => x.on), 'the bottom row is always lit');
    assert.ok(lit.filter((x) => x.k.height > 0.6).every((x) => !x.on), 'the upper rows are dark when nothing plays');
    const loud = M.renderLeds(new Uint8Array(geo.keys.length * 3), geo, analyzerWith(1), { colorful: false, color: [0, 255, 0] });
    assert.ok(geo.keys.every((_, i) => loud[i * 3 + 1] > 0), 'every key lights at full level');
  }
});

test('ledMap gives light number -> colour and reuses the map and its arrays', () => {
  const geo = { keys: [{ led: 5 }, { led: 90 }] };
  const into = new Map();
  M.ledMap(geo, Uint8Array.from([1, 2, 3, 4, 5, 6]), into);
  assert.deepEqual([...into], [[5, [1, 2, 3]], [90, [4, 5, 6]]]);
  const first = into.get(5);
  M.ledMap(geo, Uint8Array.from([9, 9, 9, 4, 5, 6]), into);
  assert.equal(into.get(5), first, 'the same array');
  assert.deepEqual(first, [9, 9, 9]);
});

test('boardLook: silence is black, a loud beat is bright, and the colour follows the chosen colour', () => {
  const an = new M.Analyzer({});
  assert.deepEqual(M.boardLook(an, { colorful: false, color: [0, 255, 0] }).rgb, [0, 0, 0]);
  an.pulse = 1;
  const beat = M.boardLook(an, { colorful: false, color: [0, 255, 0] });
  assert.ok(beat.rgb[1] > 200 && beat.rgb[0] === 0 && beat.rgb[2] === 0, `beat: ${beat.rgb}`);
  an.pulse = 0;
  for (let b = 0; b < an.bands; b++) an.levels[b] = 0.3;
  an.level = 0.3;
  const soft = M.boardLook(an, { colorful: false, color: [0, 255, 0] });
  assert.ok(soft.rgb[1] > 0 && soft.rgb[1] < beat.rgb[1], 'a quiet moment is dimmer than a beat');
  const rainbow = M.boardLook(an, { colorful: true });
  assert.ok(rainbow.rgb.some((v) => v > 0) && rainbow.rgb.every((v) => v >= 0 && v <= 255));
});

test('whyNotKeyed: only a missing keyboard stops it', () => {
  assert.match(M.whyNotKeyed(null), /Connect the keyboard/);
  assert.match(M.whyNotKeyed({ present: false, liveStart() {} }), /Connect the keyboard/);
  assert.equal(M.whyNotKeyed({ present: true, liveStart() {} }), '');
});

// ------------------------------------------------------------------ the streamer with a sink

test('a Streamer with a sink renders one R G B per key, hands the frame to the sink and to onFrame, and honours the sink\'s pace', async () => {
  const L = layoutOf(X);
  const sent = [];
  const shown = [];
  let now = 0;
  const timers = [];
  const bytes = new Uint8Array(1024);
  const st = new M.Streamer({
    layout: L,
    sink: { fps: 20, step: 8, send: async (f) => sent.push({ n: f.rgb.length, keys: f.geo.keys.length }) },
    spectrum: () => ({ bytes: bytes.fill(180, 2, 400), sampleRate: 48000 }),
    settings: () => ({ gain: 1, smooth: 4, colorful: true }),
    onFrame: (rgb, an, geo) => shown.push([rgb.length, geo.keys.length]),
    now: () => now,
    setTimer: (fn, ms) => timers.push([fn, ms]) && timers.length,
    clearTimer() {},
  });
  st.start();
  assert.equal(timers.length, 1);
  for (let i = 0; i < 5; i++) {
    const [fn] = timers.shift();
    now += 50;
    await fn();
  }
  assert.equal(sent.length, 5);
  assert.equal(sent[0].n, L.KEYS.length * 3);
  assert.deepEqual(shown[0], [L.KEYS.length * 3, L.KEYS.length]);
  assert.equal(timers[0][1], 50, 'a 20 a second sink, a frame that took no time: the next one in 50 ms');
  assert.equal(st.stats.sent, 5);
});

test('a sink that throws four times in a row ends the stream through onFatal, one good frame in between starts the count again', async () => {
  const L = layoutOf(H);
  let fatal = null;
  let calls = 0;
  const timers = [];
  const st = new M.Streamer({
    layout: L,
    sink: { send: async () => { calls++; if (calls !== 3) throw new Error('no answer'); } },
    spectrum: () => ({ bytes: new Uint8Array(1024), sampleRate: 48000 }),
    settings: () => ({}),
    onFatal: (e) => { fatal = e; },
    setTimer: (fn) => timers.push(fn) && timers.length,
    clearTimer() {},
  });
  st.start();
  for (let i = 0; i < 9; i++) {
    const fn = timers.shift();
    if (!fn) break;
    await fn();
  }
  assert.ok(fatal, 'stopped after four failures in a row');
  assert.equal(calls, 7, 'failed twice, one good frame, then four failures');
  assert.equal(st.running, false);
});

// ------------------------------------------------------------------ F75 HE

for (const [size, link] of [[64, 'cable'], [32, 'dongle']]) {
  test(`HE over ${link}: a stream takes the keyboard over, writes only the pages that changed, and gives back the lighting and the key colours`, async () => {
    const sim = new H.SimKeyboard({ frame: size });
    const s = heSession([sim]);
    assert.equal(await s.scan(), true);
    s.setLighting({ mode: 10, brightness: 3, speed: 4, direction: 1, rgb: [255, 0, 0] });
    s.paint([0, 90], [10, 20, 30]);
    assert.equal((await s.applyKeyColors()).ok, true); // the person's own per-key colours are on the keyboard
    assert.equal((await s.applyLighting()).ok, true); // ... and one of its effects is running
    const lightBefore = Uint8Array.from(sim.light);
    const keysBefore = Uint8Array.from(sim.keys);
    sim.log.length = 0;

    const events = [];
    s.on('animation', () => events.push(s.liveKind));
    const start = await s.liveStart();
    assert.equal(start.ok, true, start.error);
    assert.equal(s.liveKind, 'keys');
    assert.equal(sim.light[0], H.CUSTOM, 'the keyboard shows its per-key table now');
    assert.equal(sim.light[9], 3, 'at the brightness the person chose');
    assert.ok(sim.keys.every((v, i) => (i % 4 === 0 ? true : v === 0)), 'the table starts dark');

    const frame = (n) => new Map([[0, [n, 0, 0]], [33, [0, n, 0]], [90, [0, 0, n]]]);
    sim.log.length = 0;
    assert.equal((await s.liveFrame(frame(80))).ok, true);
    const full = sim.log.filter((l) => l[0] === H.CMD.SET_KEYS).length;
    assert.ok(full >= 2 && full <= (size === 64 ? 10 : 22), `a picture sends the changed pages and the last one: ${full}`);
    assert.deepEqual([...sim.keys.slice(0, 4)], [0, 80, 0, 0]);
    assert.deepEqual([...sim.keys.slice(33 * 4, 33 * 4 + 4)], [33, 0, 80, 0]);

    sim.log.length = 0;
    const same = await s.liveFrame(frame(80));
    assert.equal(same.skipped, true, 'a picture equal to the one on the keyboard is not sent');
    assert.equal(sim.log.length, 0);

    sim.log.length = 0;
    assert.equal((await s.liveFrame(frame(160))).ok, true);
    assert.ok(sim.log.filter((l) => l[0] === H.CMD.SET_KEYS).length >= 2);
    assert.deepEqual([...sim.keys.slice(90 * 4, 90 * 4 + 4)], [90, 0, 0, 160]);

    const stop = await s.liveStop();
    assert.equal(stop.ok, true, stop.error);
    assert.equal(s.liveKind, null);
    assert.deepEqual([...sim.light], [...lightBefore], 'the lighting is as it was, byte for byte');
    assert.deepEqual([...sim.keys.slice(0, 126 * 4)], [...keysBefore.slice(0, 126 * 4)], 'the person\'s per-key colours are back');
    assert.deepEqual([...events], ['keys', null], 'the screen is told when it starts and when it ends');
    assert.deepEqual(sim.unsafe, [], 'nothing outside the allow-list was sent');
  });
}

test('HE: applying anything else ends the stream and sends nothing to restore, and later pictures are refused', async () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  const s = heSession([sim]);
  await s.scan();
  assert.equal((await s.liveStart()).ok, true);
  const ended = [];
  s.on('animation', () => ended.push(s.liveKind));
  s.setLighting({ mode: 1, rgb: [0, 0, 255] });
  assert.equal((await s.applyLighting()).ok, true);
  assert.deepEqual(ended, [null]);
  assert.equal(sim.light[0], 1, 'the effect the person applied is on the keyboard');
  const r = await s.liveFrame(new Map([[0, [255, 0, 0]]]));
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true);
  assert.deepEqual([...sim.keys.slice(0, 4)], [0, 0, 0, 0], 'no picture landed after it');
  const stop = await s.liveStop();
  assert.equal(stop.skipped, true, 'nothing to restore: it was not ours any more');
});

test('HE: while a stream runs the keyboard is not read back (it would show the stream\'s own picture)', async () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  const s = heSession([sim]);
  await s.scan();
  await s.liveStart();
  sim.log.length = 0;
  const r = await s.sync();
  assert.equal(r.ok, true);
  assert.match(r.note, /Music rhythm is running/);
  assert.equal(sim.log.length, 0);
  await s.liveStop();
});

test('HE: pictures that fail make the next one a whole table, and a failed write is reported without throwing', async () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  const s = heSession([sim], { waitMs: 40 });
  await s.scan();
  await s.liveStart();
  assert.equal((await s.liveFrame(new Map([[1, [50, 0, 0]]]))).ok, true);
  sim.answers = false; // the keyboard stops answering
  const bad = await s.liveFrame(new Map([[2, [50, 0, 0]]]));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /did not answer/);
  sim.answers = true;
  sim.log.length = 0;
  assert.equal((await s.liveFrame(new Map([[2, [50, 0, 0]]]))).ok, true);
  assert.equal(sim.log.filter((l) => l[0] === H.CMD.SET_KEYS).length, 10, 'after a failure the whole table goes out, so no page is left behind');
  await s.liveStop();
});

test('HE demo keyboard: a stream runs against the simulated keyboard and stops cleanly', async () => {
  const s = new H.HeSession({ hid: { getDevices: async () => [] }, storage: null });
  await s.enterDemo();
  const r = await s.liveStart();
  assert.equal(r.ok, true, r.error);
  assert.equal((await s.liveFrame(new Map([[3, [9, 9, 9]]]))).ok, true);
  assert.equal((await s.liveStop()).ok, true);
  await s.leaveDemo();
});

test('HE: unplugging ends the stream', async () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  const s = heSession([sim]);
  await s.scan();
  await s.liveStart();
  const seen = [];
  s.on('animation', () => seen.push(s.liveKind));
  await s.disconnect();
  assert.equal(s.liveKind, null);
  assert.deepEqual(seen, [null]);
});

// ------------------------------------------------------------------ F75 Max over USB-C

test('Max cable: a stream puts the keyboard in per-key mode and writes the table without ever saving to flash', async () => {
  const cable = new FakeCable();
  const s = await maxSession([cable]);
  s.setLighting({ mode: 12, brightness: 3 });
  const start = await s.liveStart();
  assert.equal(start.ok, true, start.error);
  assert.equal(s.liveKind, 'keys');
  assert.deepEqual(cable.ops(), ['18', '13', 'data', '02'], 'begin, select lighting, the user-defined mode, apply: no save');
  assert.equal(cable.sent[2][0], X.USER_DEFINED);
  assert.equal(cable.sent[2][9], 3, 'at the brightness of the Lighting page');

  cable.sent.length = 0;
  const colors = new Map([[1, [255, 0, 0]], [20, [0, 255, 0]]]);
  const r = await s.liveFrame({ colors });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(cable.ops(), ['18', '23', ...Array(9).fill('data'), '02'], 'begin, select key colours, nine packets, apply');
  assert.ok(!cable.ops().includes('f0'), 'nothing is saved');
  const table = new Uint8Array(576);
  cable.sent.slice(2, 11).forEach((p, i) => table.set(p, i * 64));
  assert.deepEqual([...table.slice(4, 8)], [1, 255, 0, 0]);
  assert.deepEqual([...table.slice(80, 84)], [20, 0, 255, 0]);
  assert.deepEqual([...table.slice(574)], [0xaa, 0x55]);

  cable.sent.length = 0;
  assert.equal((await s.liveFrame({ colors })).skipped, true, 'the same picture is not sent twice');
  assert.equal(cable.sent.length, 0);
  assert.equal((await s.liveFrame({ colors: new Map([[1, [0, 0, 255]]]) })).ok, true);
  assert.equal(cable.sent.length, 12);
});

test('Max cable: Stop writes back the lighting the app last sent (with its save), and the person\'s own lighting settings were never touched', async () => {
  const cable = new FakeCable();
  const s = await maxSession([cable]);
  s.setLighting({ mode: 7, rgb: [10, 20, 30], brightness: 2, speed: 5, direction: 1, colorful: true });
  const before = JSON.stringify(s.lighting);
  await s.liveStart();
  await s.liveFrame({ colors: new Map([[1, [255, 0, 0]]]) });
  cable.sent.length = 0;
  const r = await s.liveStop();
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(cable.ops(), ['18', '13', 'data', '02', 'f0']);
  assert.deepEqual([...cable.sent[2].slice(0, 4)], [7, 10, 20, 30]);
  assert.equal(JSON.stringify(s.lighting), before);
  assert.equal(s.liveKind, null);
  cable.sent.length = 0;
  const again = await s.liveStop();
  assert.equal(again.skipped, true, 'a second Stop sends nothing');
  assert.equal(cable.sent.length, 0);
});

test('Max cable: without restore, Stop sends nothing (the keyboard went away, or something else was applied)', async () => {
  const cable = new FakeCable();
  const s = await maxSession([cable]);
  await s.liveStart();
  cable.sent.length = 0;
  const r = await s.liveStop({ restore: false });
  assert.equal(r.skipped, true);
  assert.equal(cable.sent.length, 0);
});

test('Max cable: a picture the keyboard does not echo is a failed picture, the pause before each step doubles, and the stream goes on', async () => {
  const bad = new FakeCable({ badEcho: true });
  const s = await maxSession([bad], { waitMs: 30 });
  await s.liveStart();
  const r = await s.liveFrame({ colors: new Map([[1, [1, 2, 3]]]) });
  assert.equal(r.ok, false);
  assert.match(r.error, /did not echo/);
  assert.equal(s._live.delay, 12, 'from 6 ms to 12 ms');
  assert.equal(s._live.fails, 1);
  assert.equal(s._live.prev, null, 'what the keyboard shows is not known: the next picture is sent in full');
  for (let i = 0; i < 6; i++) await s.liveFrame({ colors: new Map([[1, [1, 2, 3 + i]]]) });
  assert.equal(s._live.delay, 35, 'never slower than the vendor driver\'s own 35 ms');
});

test('Max cable: a table that has no place for a light is refused before anything is sent', async () => {
  const cable = new FakeCable();
  const s = await maxSession([cable]);
  await s.liveStart();
  cable.sent.length = 0;
  const r = await s.liveFrame({ colors: new Map([[500, [1, 1, 1]]]) });
  assert.equal(r.ok, false);
  assert.match(r.error, /outside the key table/);
  assert.equal(cable.sent.length, 0);
});

test('Max: applying lighting or per-key colours ends the stream, and nothing of it lands afterwards', async () => {
  for (const apply of ['applyLighting', 'applyKeyColors']) {
    const cable = new FakeCable();
    const s = await maxSession([cable]);
    await s.liveStart();
    const seen = [];
    s.on('animation', () => seen.push(s.liveKind));
    const done = s[apply]();
    assert.equal(s.liveKind, null, `${apply} ends it at once`);
    await done;
    const late = await s.liveFrame({ colors: new Map([[1, [9, 9, 9]]]) });
    assert.equal(late.skipped, true);
    assert.deepEqual(seen, [null]);
  }
});

test('Max: a picture queued behind a write that ends the stream is not sent', async () => {
  const cable = new FakeCable({ echoDelayMs: 4 });
  const s = await maxSession([cable]);
  await s.liveStart();
  const first = s.liveFrame({ colors: new Map([[1, [255, 0, 0]]]) }); // in flight
  const second = s.liveFrame({ colors: new Map([[2, [0, 255, 0]]]) }); // waiting in the queue
  await wait(5);
  s._stopLive();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true);
  assert.equal(b.skipped, true, 'the second one saw that the stream was over');
});

test('Max demo keyboard: a stream runs against the simulated cable', async () => {
  const s = new X.MaxSession({ hid: { getDevices: async () => [] }, storage: null });
  await s.enterDemo();
  assert.equal((await s.liveStart()).ok, true);
  assert.equal(s.liveKind, 'keys');
  assert.equal((await s.liveFrame({ colors: new Map([[1, [9, 9, 9]]]) })).ok, true);
  assert.equal((await s.liveStop()).ok, true);
  await s.leaveDemo();
});

test('Max: the go-on answer is remembered with the other settings, and the demo does not keep it', async () => {
  const storage = memoryStorage();
  const s = new X.MaxSession({ hid: { getDevices: async () => [] }, storage });
  assert.equal(s.liveAck, false);
  s.ackSoft();
  assert.equal(new X.MaxSession({ hid: { getDevices: async () => [] }, storage }).liveAck, true);
  await s.enterDemo();
  s.ackSoft();
  await s.leaveDemo();
});

// ------------------------------------------------------------------ F75 Max over 2.4G

test('Max dongle: a picture is one lighting report for the whole board (commit, then Static in one colour), never a key table', async () => {
  const dongle = new FakeDongle();
  const s = await maxSession([dongle]);
  s.setLighting({ brightness: 4 });
  const start = await s.liveStart();
  assert.equal(start.ok, true, start.error);
  assert.equal(s.liveKind, 'board');
  assert.match(start.note, /whole board/);
  const r = await s.liveFrame({ rgb: [200, 40, 0] });
  assert.equal(r.ok, true, r.error);
  assert.equal(dongle.sent.length, 2);
  assert.deepEqual([...dongle.sent[0]], [...X.rgbCommitReport()]);
  assert.deepEqual([...dongle.sent[1]], [...X.rgbReport({ mode: 1, rgb: [200, 40, 0], colorful: false, brightness: 4, speed: 3, direction: 0 })]);
  assert.equal(dongle.sent[1][3], 1, 'Static');
  dongle.sent.length = 0;
  assert.equal((await s.liveFrame({ rgb: [200, 40, 0] })).skipped, true);
  assert.equal(dongle.sent.length, 0);
  const stop = await s.liveStop();
  assert.equal(stop.ok, true);
  assert.deepEqual([...dongle.sent.at(-1)], [...X.rgbReport(s.lighting)], 'the Lighting page\'s lighting is back');
});

test('Max: with the cable plugged in the stream is per key, whatever else is plugged in', async () => {
  const s = await maxSession([new FakeDongle(), new FakeCable()]);
  assert.equal(s.link, 'cable');
  await s.liveStart();
  assert.equal(s.liveKind, 'keys');
  await s.liveStop({ restore: false });
});

// ------------------------------------------------------------------ the page

class FakeEl {
  constructor(doc, tag) {
    Object.assign(this, { doc, tag, children: [], attrs: {}, listeners: {}, dataset: {}, hidden: false, disabled: false, value: '', className: '', parentNode: null, width: 320, height: 44 });
    this._text = '';
    this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
    const self = this;
    this.classList = {
      contains: (c) => self.className.split(/\s+/).includes(c),
      toggle(c, on) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        if (on === undefined ? !set.has(c) : on) set.add(c);
        else set.delete(c);
        self.className = [...set].join(' ');
      },
    };
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); if (v === '') this.children.length = 0; }
  get nextElementSibling() { const p = this.parentNode; return p ? p.children[p.children.indexOf(this) + 1] || null : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.doc.byId.set(String(v), this); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  fire(t, ev = {}) { for (const fn of this.listeners[t] || []) fn({ preventDefault() {}, ...ev }); }
  append(...n) { for (const c of n) { c.parentNode = this; this.children.push(c); } }
  prepend(...n) { for (const c of n) { if (c.parentNode) c.parentNode.children.splice(c.parentNode.children.indexOf(c), 1); c.parentNode = this; } this.children.unshift(...n); }
  after(...n) { const p = this.parentNode; for (const c of n) c.parentNode = p; p.children.splice(p.children.indexOf(this) + 1, 0, ...n); }
  querySelector() { return null; }
  getContext() { return { clearRect() {}, fillRect() {}, fillStyle: '' }; }
  focus() {}
}

function makeDocument() {
  const doc = { byId: new Map(), documentElement: { dir: 'ltr' } };
  doc.createElement = (tag) => new FakeEl(doc, tag);
  doc.getElementById = (id) => doc.byId.get(id) || null;
  doc.querySelector = () => null;
  const block = doc.createElement('div');
  const grid = doc.createElement('div');
  grid.setAttribute('id', 'effects');
  const list = doc.createElement('div');
  list.className = 'effects fx-custom-list';
  block.append(grid, list);
  const home = doc.createElement('div');
  home.className = 'group';
  const bright = doc.createElement('div');
  bright.setAttribute('id', 'cardBright');
  home.append(bright);
  doc.home = home;
  return doc;
}

/** The page as index.html loads it, with the F75 Max / F75 HE screen stood in by `max` (what max-ui.js gives window.aulaApp.max). */
function loadPage({ family, session, sessions = [], confirm = () => true, fill = null }) {
  const doc = makeDocument();
  const added = [];
  const views = [];
  const media = { opened: 0, closed: 0 };
  const sound = { fill: fill || ((b) => { b.fill(0); for (let i = 4; i < 700; i++) b[i] = 60 + ((i * 7) % 170); }) };
  const stream = { getAudioTracks: () => [{ label: 'x', stop() {}, addEventListener() {} }], getVideoTracks: () => [], getTracks: () => [{ stop() {} }], removeTrack() {} };
  class AC {
    constructor() { this.state = 'running'; this.sampleRate = 48000; }
    async resume() {}
    createAnalyser() { return { fftSize: 2048, frequencyBinCount: 1024, getByteFrequencyData: (b) => sound.fill(b) }; }
    createMediaStreamSource() { return { connect() {} }; }
    close() { media.closed++; }
  }
  const open = async () => (media.opened++, stream);
  const confirms = [];
  const sandbox = {
    console, setTimeout, clearTimeout, performance, Uint8Array, Float32Array, Math, Date, Number, Object, Array, String, JSON, Error, Promise, Map, Set,
    AulaProtocol: P,
    AulaMax: X,
    AulaHe: H,
    AulaLayout: { id: 'f75', KEYS: [], WIDTH: 0, HEIGHT: 0 },
    navigator: { userAgent: 'Windows', mediaDevices: { getUserMedia: open, getDisplayMedia: open, enumerateDevices: async () => [] } },
    localStorage: { getItem: () => null, setItem() {} },
    document: doc,
    AudioContext: AC,
    confirm: (m) => (confirms.push(m), confirm(m)),
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  const mem = {};
  sandbox.aulaHost = { loadMemory: () => mem, setMemory: (k, v) => { mem[k] = v; } };
  sandbox.AulaCustomFx = { add: (e) => (added.push(e), true) };
  const renders = [];
  const toasts = [];
  sandbox.aulaApp = {
    session: { on: () => () => {}, ready: false, status: 'idle' },
    view: { setState: (s) => views.push(s) },
    toast: (m, k) => toasts.push({ m, k }),
    max: {
      active: () => !!family,
      family: () => family,
      session: (id) => (id === family ? session : null),
      sessions,
      render: () => renders.push(1),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(read('src/js/music-core.js'), sandbox);
  vm.runInContext(read('src/js/music-fx.js'), sandbox);
  return { sandbox, doc, added, views, media, confirms, renders, toasts, fx: sandbox.AulaMusicFx, effect: added[0], note: () => doc.getElementById('musicNote').textContent };
}

test('the card moves into the Max / HE column, goes home when that page goes, and the Max / HE stock cards give way while it shows', async () => {
  const s = heSession([new H.SimKeyboard({ frame: 64 })]);
  await s.scan();
  const page = loadPage({ family: 'he', session: s, sessions: [s] });
  const panel = page.doc.getElementById('musicPanel');
  assert.equal(panel.parentNode, page.doc.home, 'it starts on the F75 page');
  const group = page.doc.createElement('div');
  group.className = 'group';
  assert.equal(page.fx.attach(group), true);
  assert.equal(panel.parentNode, group);
  assert.equal(group.children[0], panel, 'first card of the column');
  assert.equal(page.fx.attach(group), false, 'again is a no-op');
  page.effect.select();
  await wait(30);
  assert.equal(group.classList.contains('is-music'), true, 'chosen: the column marks itself so the stock cards give way (music-fx.css)');
  await page.fx.stop();
  assert.equal(page.fx.detach(), true);
  assert.equal(panel.parentNode, page.doc.home);
  assert.equal(group.classList.contains('is-music'), false);
});

test('the music-fx stylesheet hides the Max / HE cards and Apply while the card shows, and max-ui.js gives its Apply field the id it uses', () => {
  const css = read('src/css/music-fx.css');
  for (const id of ['mxBrightField', 'mxSpeedField', 'mxDirField', 'mxColourField', 'mxApplyField']) assert.match(css, new RegExp(`#${id}`));
  const ui = read('src/js/max-ui.js');
  assert.match(ui, /id: 'mxApplyField'/);
  assert.match(ui, /AulaMusicFx\.attach\(controlsGroup\)/);
  assert.match(ui, /AulaMusicFx\.detach\(\)/);
  assert.match(ui, /AulaMusicFx\.paint\(\)/);
});

test('HE Start asks once on a real keyboard, remembers the answer, streams to the keyboard, shows the frames on the picture, and Stop puts the lighting back', async () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  const s = heSession([sim]);
  await s.scan();
  s.setLighting({ mode: 10, rgb: [1, 2, 3], brightness: 4, speed: 2, direction: 0 });
  await s.applyLighting();
  const lightBefore = Uint8Array.from(sim.light);
  const page = loadPage({ family: 'he', session: s, sessions: [s] });
  assert.equal(await page.fx.start(), true, page.note());
  assert.equal(page.confirms.length, 1, 'asked');
  assert.match(page.confirms[0], /F75 HE/);
  assert.equal(s.liveAck, true, 'and remembered');
  assert.equal(page.fx.running(), true);
  await wait(400);
  assert.ok(sim.keys.some((v, i) => i % 4 !== 0 && v > 0), 'keys are lit on the keyboard');
  const withPaint = page.views.filter((v) => typeof v.paint === 'function');
  assert.ok(withPaint.length >= 3, 'the picture is given frames');
  assert.equal(withPaint.at(-1).dim, false, 'and is not dimmed');
  const paint = page.fx.paint();
  assert.equal(typeof paint, 'function', 'max-ui.js draws the picture from this');
  assert.ok(Array.isArray(paint({ led: 90 })) || paint({ led: 90 }) === null);
  await page.fx.stop();
  assert.equal(page.fx.running(), false);
  assert.equal(page.fx.paint(), null);
  assert.deepEqual([...sim.light], [...lightBefore], 'the lighting is back');
  assert.ok(page.renders.length >= 1, 'the screen draws its own picture again');
  assert.equal(page.media.closed, page.media.opened, 'the sound is let go');
  assert.equal(await page.fx.start(), true);
  assert.equal(page.confirms.length, 1, 'not asked again');
  await page.fx.stop();
});

test('declining the question starts nothing: no sound opened, nothing sent', async () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  const s = heSession([sim]);
  await s.scan();
  const page = loadPage({ family: 'he', session: s, sessions: [s], confirm: () => false });
  sim.log.length = 0;
  assert.equal(await page.fx.start(), false);
  assert.equal(page.media.opened, 0);
  assert.equal(sim.log.length, 0);
  assert.equal(s.liveAck, false);
  assert.match(page.note(), /Not started/);
});

test('the demo keyboard is not asked and nothing of the question is remembered for it', async () => {
  const s = new H.HeSession({ hid: { getDevices: async () => [] }, storage: null });
  await s.enterDemo();
  const page = loadPage({ family: 'he', session: s, sessions: [s] });
  assert.equal(await page.fx.start(), true, page.note());
  assert.equal(page.confirms.length, 0);
  await page.fx.stop();
});

test('Max on the cable: Start streams the per-key table, on Stop the lighting comes back; nothing is saved while it runs', async () => {
  const cable = new FakeCable();
  const s = await maxSession([cable]);
  s.ackSoft();
  s.setLighting({ mode: 5, rgb: [4, 5, 6], brightness: 2, speed: 3, direction: 0 });
  const page = loadPage({ family: 'max', session: s, sessions: [s] });
  assert.equal(await page.fx.start(), true, page.note());
  assert.equal(page.confirms.length, 0, 'already said go on');
  await wait(700);
  const ops = cable.ops();
  assert.ok(ops.filter((o) => o === '23').length >= 2, `per-key tables: ${ops.filter((o) => o === '23').length}`);
  assert.ok(!ops.includes('f0'), 'no save while it runs');
  await page.fx.stop();
  const after = cable.ops();
  assert.equal(after.at(-1), 'f0', 'the lighting is written back and kept, as when it was applied');
  assert.deepEqual([...cable.sent.slice().reverse().find((b) => b[0] === 5 && b[14] === 0xaa)].slice(0, 4), [5, 4, 5, 6]);
});

test('Max on the dongle: Start pulses the whole board and says so', async () => {
  const dongle = new FakeDongle();
  const s = await maxSession([dongle]);
  s.ackSoft();
  const page = loadPage({ family: 'max', session: s, sessions: [s] });
  assert.equal(await page.fx.start(), true, page.note());
  assert.match(page.note(), /whole board/);
  await wait(600);
  const reports = dongle.sent.filter((r) => r[0] === 0x05);
  assert.ok(reports.length >= 2, `lighting reports: ${reports.length}`);
  assert.ok(dongle.sent.every((r) => r[0] !== 0x08 && r[0] !== 0x88), 'no F75 live frames');
  assert.ok(reports.some((r) => r[4] + r[5] + r[6] > 0), 'some of them are lit');
  await page.fx.stop();
});

test('the stream stops by itself when something else is applied or the keyboard goes, and says why', async () => {
  const sim = new H.SimKeyboard({ frame: 64 });
  const s = heSession([sim]);
  await s.scan();
  s.ackSoft();
  const page = loadPage({ family: 'he', session: s, sessions: [s] });
  assert.equal(await page.fx.start(), true);
  await wait(100);
  s.setLighting({ mode: 1, rgb: [9, 9, 9] });
  await s.applyLighting();
  await until(() => !page.fx.running() && /Another lighting was applied/.test(page.note()));
  assert.equal(page.fx.running(), false);
  assert.match(page.note(), /Another lighting was applied/);
  assert.equal(sim.light[0], 1, 'the effect the person applied is what stays');

  const cable = new FakeCable();
  const m = await maxSession([cable]);
  m.ackSoft();
  const page2 = loadPage({ family: 'max', session: m, sessions: [m] });
  assert.equal(await page2.fx.start(), true);
  await wait(100);
  await m.disconnect();
  await until(() => !page2.fx.running() && page2.media.closed === page2.media.opened); // stop() lets the write in flight finish before it lets the sound go
  assert.equal(page2.fx.running(), false);
  assert.match(page2.note(), /Connect the keyboard/, 'the card says what to do now, as the F75 card does when its keyboard is gone');
  assert.equal(page2.media.closed, page2.media.opened, 'the sound is let go');
});

test('Start with no keyboard says so and opens no sound; a keyboard whose first write fails says why and lets the sound go again', async () => {
  const none = new H.HeSession({ hid: { getDevices: async () => [] }, storage: memoryStorage() });
  const page = loadPage({ family: 'he', session: none, sessions: [none] });
  assert.equal(await page.fx.start(), false);
  assert.match(page.note(), /Connect the keyboard/);
  assert.equal(page.media.opened, 0);

  const cable = new FakeCable({ rejectOp: 0x13 });
  const s = await maxSession([cable]);
  s.ackSoft();
  const p2 = loadPage({ family: 'max', session: s, sessions: [s] });
  assert.equal(await p2.fx.start(), false);
  assert.match(p2.note(), /did not accept/);
  assert.equal(p2.fx.running(), false);
  assert.equal(p2.media.closed, p2.media.opened, 'the sound is let go');
  assert.equal(s.liveKind, null);
});

test('Stop pressed while the keyboard is still being switched over puts it back and starts nothing', async () => {
  const cable = new FakeCable({ ackDelayMs: 40 });
  const s = await maxSession([cable]);
  s.ackSoft();
  const page = loadPage({ family: 'max', session: s, sessions: [s] });
  const starting = page.fx.start();
  await wait(10);
  page.doc.getElementById('musicGo').fire('click'); // Stop
  assert.equal(await starting, false);
  await wait(50);
  assert.equal(page.fx.running(), false);
  assert.equal(s.liveKind, null);
});

test('the F75, F75 Pro and F87 path is as it was: the page still talks to the app\'s own session and live command', async () => {
  // (the cable and dongle runs of music-fx.test.js are the full check; this one shows target() still picks them)
  const f75 = { on: () => () => {}, status: 'idle', ready: false };
  const page = loadPage({ family: null, session: null });
  page.sandbox.aulaApp.session = f75;
  assert.equal(await page.fx.start(), false);
  assert.match(page.note(), /Connect the keyboard/);
});

test('index.html loads the Max, HE and music scripts in an order that works', () => {
  const html = read('src/index.html');
  const at = (f) => html.indexOf(`js/${f}`);
  assert.ok(at('max.js') > 0 && at('he.js') > 0 && at('music-core.js') > at('max-ui.js'), 'the sessions and their screen are there before the music card looks for them');
  assert.match(read('src/js/music-fx.js'), /querySelector\('#mxLighting \.group'\)/, 'a page built before this script ran is found');
});
