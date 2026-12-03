'use strict';

/*
 * The keyboard's own sleep timer ("Lights turn off after") counts from the last thing that happens to the keyboard. The
 * app used to ask it something every few seconds (battery, lighting block), which can keep it awake. While the computer
 * has been left alone the app now stays quiet, and it picks up again as soon as someone touches the computer.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../src/js/protocol.js');
const { MockKeyboard } = require('../src/js/mock.js');
const { Session, memoryStorage } = require('../src/js/engine.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(idle) {
  const mock = new MockKeyboard();
  let asked = 0;
  const send = mock.send.bind(mock);
  mock.send = (p) => {
    if (p[1] === P.CMD.GET_LED || p[1] === P.CMD.GET_STATUS) asked++;
    return send(p);
  };
  const state = { idle };
  const s = new Session({
    storage: memoryStorage(),
    transportTimeout: 120,
    tickMs: 15,
    syncMs: 20,
    pollMs: 20,
    quietAfterSec: 5,
    quietPollMs: 60000,
    idleSeconds: async () => state.idle,
    discover: async () => [{ io: mock, meta: { mode: 'dongle', label: '2.4G dongle', id: 'dongle' } }],
  });
  return { mock, s, state, asked: () => asked };
}

test('the app keeps asking the keyboard while someone is at the computer', async () => {
  const { s, asked } = setup(0);
  await s.connectAuto({ quiet: true });
  assert.equal(s.status, 'ready');
  const before = asked();
  await wait(300);
  assert.ok(asked() > before, 'it still reads the battery and the lighting block');
  s.close && s.close();
});

test('it stops asking once the computer has been idle, and picks up again when someone returns', async () => {
  const { s, state, asked } = setup(0);
  await s.connectAuto({ quiet: true });
  state.idle = 30;
  await wait(120); // let a tick that was already running finish
  const quietFrom = asked();
  await wait(400);
  assert.equal(asked(), quietFrom, 'nothing was sent to the keyboard while the computer sat idle');
  state.idle = 0;
  await wait(300);
  assert.ok(asked() > quietFrom, 'it asks again after someone touches the computer');
  s.close && s.close();
});

test('with edits waiting to be applied it never goes quiet', async () => {
  const { s, state, asked } = setup(30);
  await s.connectAuto({ quiet: true });
  s.setSleepValue(2);
  assert.ok(s.dirtyKeys().includes('led'));
  assert.equal(await s._quiet(), false);
  state.idle = 0;
  s.close && s.close();
});

test('without a way to read the idle time, nothing changes', async () => {
  const mock = new MockKeyboard();
  const s = new Session({ storage: memoryStorage(), transportTimeout: 120, discover: async () => [{ io: mock, meta: { mode: 'dongle', id: 'dongle' } }] });
  await s.connectAuto({ quiet: true });
  assert.equal(await s._quiet(), false);
  s.close && s.close();
});

test('choosing 1 minute and pressing Apply writes 60 seconds into the keyboard (raw 2) and reads it back', async () => {
  const { s, mock } = setup(0);
  await s.connectAuto({ quiet: true });
  s.setSleepValue(60 / 30);
  const r = await s.apply();
  assert.equal(r.ok, true);
  assert.equal(P.getSleepValue(s.dev0.led), 2);
  assert.equal(mock.led[P.OFF.SLEEP], 2);
  s.close && s.close();
});

function setupAway(away, awayPollMs) {
  const mock = new MockKeyboard();
  let asked = 0;
  const send = mock.send.bind(mock);
  mock.send = (p) => {
    if (p[1] === P.CMD.GET_LED || p[1] === P.CMD.GET_STATUS) asked++;
    return send(p);
  };
  const state = { away };
  const s = new Session({
    storage: memoryStorage(),
    transportTimeout: 120,
    tickMs: 15,
    syncMs: 20,
    pollMs: 20,
    awayPollMs,
    isAway: () => state.away,
    discover: async () => [{ io: mock, meta: { mode: 'dongle', label: '2.4G dongle', id: 'dongle' } }],
  });
  return { s, state, asked: () => asked };
}

test('out of focus: nothing is sent to the keyboard; back in focus it asks again at once', async () => {
  const { s, state, asked } = setupAway(false, 60000);
  await s.connectAuto({ quiet: true });
  state.away = true;
  await wait(120); // let a tick that was already running finish
  const from = asked();
  await wait(400);
  assert.equal(asked(), from, 'no battery or lighting reads while the app is out of focus');
  state.away = false;
  await wait(300);
  assert.ok(asked() > from, 'it reads the keyboard again as soon as the app is focused');
  s.close && s.close();
});

test('out of focus: only the battery is read, every awayPollMs, never the lighting block', async () => {
  const mock = new MockKeyboard();
  const count = { led: 0, status: 0 };
  const send = mock.send.bind(mock);
  mock.send = (p) => {
    if (p[1] === P.CMD.GET_LED) count.led++;
    if (p[1] === P.CMD.GET_STATUS) count.status++;
    return send(p);
  };
  let away = false;
  const s = new Session({
    storage: memoryStorage(),
    transportTimeout: 120,
    tickMs: 15,
    syncMs: 20,
    pollMs: 20,
    awayPollMs: 250,
    isAway: () => away,
    discover: async () => [{ io: mock, meta: { mode: 'dongle', label: '2.4G dongle', id: 'dongle' } }],
  });
  await s.connectAuto({ quiet: true });
  away = true;
  await wait(120);
  const led0 = count.led;
  const st0 = count.status;
  await wait(700);
  assert.equal(count.led, led0, 'the lighting block is not read while the app is out of focus');
  const n = count.status - st0;
  assert.ok(n >= 2 && n <= 6, `a few battery reads, not a steady stream (got ${n})`);
  s.close && s.close();
});

/*
 * The F75 Max and F75 HE screen (max-ui.js) reads the battery by itself every 15 s. It follows the same idle rule as the F75
 * window above: a computer that has been left alone is not asked anything, apart from one slow look every five minutes.
 * max-ui.js is browser code, so the part under test is cut out of the source and run against stand-ins.
 */
const fs = require('node:fs');
const path = require('node:path');

function maxBatteryGate({ idle, demo = false, withIdle = true }) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'max-ui.js'), 'utf8');
  const from = src.indexOf('const QUIET_AFTER_S');
  const to = src.indexOf('async function tick()');
  assert.ok(from > -1 && to > from, 'the idle rule is in max-ui.js');
  const reads = { n: 0 };
  const state = { idle, now: 1_000_000 };
  const ctx = { idleSeconds: withIdle ? async () => state.idle : null, isAway: () => false };
  const max = { demo, dongle: {}, pollBattery: async () => { reads.n++; } };
  const real = Date.now;
  const factory = new Function('ctx', 'max', 'active', 'offFocus', 'render', 'Date', `${src.slice(from, to)}\nreturn { batteryTick, quiet };`);
  const fakeDate = { now: () => state.now };
  const api = factory(ctx, max, true, () => false, () => {}, fakeDate);
  assert.equal(Date.now, real);
  return { api, reads, state };
}

test('F75 Max / F75 HE: the 15 s battery read goes through while someone is at the computer', async () => {
  const { api, reads } = maxBatteryGate({ idle: 0 });
  await api.batteryTick();
  await api.batteryTick();
  assert.equal(reads.n, 2);
});

test('F75 Max / F75 HE: no battery read while the computer is idle, one every five minutes, and back to normal when someone returns', async () => {
  const { api, reads, state } = maxBatteryGate({ idle: 30 });
  for (let i = 0; i < 6; i++) {
    await api.batteryTick();
    state.now += 15_000;
  }
  assert.equal(reads.n, 0, 'six rounds (90 s) of an idle computer: nothing was sent');
  state.now += 5 * 60 * 1000;
  await api.batteryTick();
  assert.equal(reads.n, 1, 'one slow look once five minutes have passed');
  await api.batteryTick();
  assert.equal(reads.n, 1, 'and then quiet again');
  state.idle = 0;
  await api.batteryTick();
  assert.equal(reads.n, 2, 'someone touches the computer: reads at once');
});

test('F75 Max / F75 HE: the demo keyboard, and a page that cannot tell the idle time, are never quiet', async () => {
  const demo = maxBatteryGate({ idle: 999, demo: true });
  await demo.api.batteryTick();
  assert.equal(demo.reads.n, 1);
  const blind = maxBatteryGate({ idle: 999, withIdle: false });
  await blind.api.batteryTick();
  assert.equal(blind.reads.n, 1);
});

test('the app hands the idle time to the F75 Max / F75 HE screen', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'app.js'), 'utf8');
  assert.match(app, /AulaMaxUI\s*\n?\s*\? window\.AulaMaxUI\.create\(\{[\s\S]*?idleSeconds: host && host\.idleSeconds/, 'create({ ... idleSeconds }) gets the host idle time');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'max-ui.js'), 'utf8');
  assert.match(ui, /setInterval\(\(\) => batteryTick\(\)/, 'the battery timer goes through the idle rule');
});
