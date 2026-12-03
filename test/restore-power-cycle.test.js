'use strict';

/*
 * "Restore my settings after a reset" must also work when the keyboard is switched off and on.
 *
 * Reported on an F75 Pro: with the feature on, the keyboard sometimes still came back with the default lighting after being
 * powered off and on. Three ways that could happen, each covered below on every model and link that can have the feature:
 *  - the keyboard came back while the app still showed it as awake (it was off for less than a check, or the app was not in
 *    focus), so nothing noticed it had been reset: the app only restored on a change from "asleep" to "awake";
 *  - the restore itself failed once (a keyboard that has only just switched on can ignore writes for a moment) and nothing
 *    tried again, so the keyboard stayed on the defaults until the next time it was switched off and on;
 *  - over the USB-C cable some blocks cannot be read back, and a remembered copy was only kept when all three blocks could
 *    be read, so on such a cable nothing was ever remembered.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../src/js/protocol.js');
const L = require('../src/js/layout.js');
const W = require('../src/js/webhid.js');
const { MockKeyboard } = require('../src/js/mock.js');
const { Session, memoryStorage } = require('../src/js/engine.js');
const { installFakeHid, CABLE } = require('./fake-hid.js');
const { CableKeyboard } = require('./fake-cable.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await wait(20);
  }
  return fn();
};

function keepStorage() {
  const storage = memoryStorage();
  storage.setItem('aula.keep.optin', '1'); // the remembered-settings feature is opt-in
  return storage;
}

/** What the keyboard holds when it switches on after losing its settings. */
function factoryReset(kb) {
  const f = new MockKeyboard({ ledCount: kb.ledCount });
  kb.led = f.led;
  kb.rgb = f.rgb;
  kb.colors = f.colors;
}

for (const model of L.MODELS.filter((m) => m.id !== 'max' && m.id !== 'f75max' && m.id !== 'f75he')) {
  test(`${model.id} on the dongle: a keyboard that comes back reset while the app still shows it awake gets its settings back`, async () => {
    const kb = new MockKeyboard({ ledCount: 126, layoutKeys: model.keys });
    const s = new Session({ storage: keepStorage(), transportTimeout: 120, discover: async () => [{ io: kb, meta: { mode: 'dongle', label: '2.4G dongle' } }] });
    try {
      await s.connectAuto();
      s.setEffect(5);
      s.setBrightness(2);
      const r = await s.apply();
      assert.ok(r.ok && r.modeOk);
      assert.equal(P.getMode(kb.led), 5);

      // Switched off and on again between two checks: the app never saw "asleep". The dongle only says "online".
      factoryReset(kb);
      assert.equal(P.getMode(kb.led), 3, 'the keyboard is back on its default effect');
      kb.pushOnlineEvent(true);
      assert.ok(await until(() => P.getMode(kb.led) === 5), 'the remembered effect was written back');
      assert.equal(P.getBrightness(kb.led, P.effectOf(5)), 2);
      assert.ok(await until(() => !s.restoring && !s.dirty && s.status === 'ready'), 'the screen matches the keyboard afterwards');
    } finally {
      s.disconnect();
    }
  });
}

test('a restore that fails because the keyboard has only just switched on is tried again', async () => {
  const storage = keepStorage();
  const a = new MockKeyboard();
  const first = new Session({ storage, transportTimeout: 120, discover: async () => [{ io: a, meta: { mode: 'dongle', label: '2.4G dongle' } }] });
  await first.connectAuto();
  first.setEffect(8);
  assert.ok((await first.apply()).ok);
  first.disconnect();

  // Next power-on: the keyboard ignores writes for the first moments, then takes them.
  const b = new MockKeyboard({ dropWrites: true });
  const s = new Session({ storage, transportTimeout: 120, restoreRetryMs: [150, 150, 150], verifyDelays: [0, 20], discover: async () => [{ io: b, meta: { mode: 'dongle', label: '2.4G dongle' } }] });
  const results = [];
  s.on('restored', (x) => results.push(x));
  try {
    await s.connectAuto();
    assert.ok(results.length >= 1 && !results[0].ok, 'the first try was not kept by the keyboard');
    assert.equal(P.getMode(b.led), 3);
    b.dropWrites = false;
    assert.ok(await until(() => P.getMode(b.led) === 8), 'a later try put the settings back');
    assert.ok(await until(() => results.some((x) => x.ok && x.modeOk !== false)));
  } finally {
    s.disconnect();
  }
});

test('a restore that cannot be completed gives up after a few tries instead of writing for ever', async () => {
  const storage = keepStorage();
  const a = new MockKeyboard();
  const first = new Session({ storage, transportTimeout: 100, discover: async () => [{ io: a, meta: { mode: 'dongle', label: '2.4G dongle' } }] });
  await first.connectAuto();
  first.setEffect(8);
  await first.apply();
  first.disconnect();

  const b = new MockKeyboard({ dropWrites: true });
  const s = new Session({ storage, transportTimeout: 100, restoreRetryMs: [60, 60], verifyDelays: [0, 20], discover: async () => [{ io: b, meta: { mode: 'dongle', label: '2.4G dongle' } }] });
  let n = 0;
  s.on('restored', () => n++);
  try {
    await s.connectAuto();
    await wait(2500);
    assert.equal(n, 3, 'the first try and the two retries, no more');
  } finally {
    s.disconnect();
  }
});

for (const model of L.MODELS.filter((m) => m.id !== 'max' && m.id !== 'f75max' && m.id !== 'f75he')) {
  test(`${model.id} over a cable that only hands over the lighting block: the settings are still remembered and put back`, async () => {
    const [hid, restore] = installFakeHid();
    const storage = keepStorage();
    const sessions = [];
    const open = (kb) => {
      hid.devices.length = 0;
      hid.add(CABLE, kb);
      const s = new Session({ storage, transportTimeout: 100, tickMs: 60, discover: () => W.discover() });
      sessions.push(s);
      return s;
    };
    try {
      const kb1 = new CableKeyboard({ serves: ['led'], layoutKeys: model.keys });
      const a = open(kb1);
      await a.connectAuto();
      a.setEffect(5);
      const r = await a.apply();
      assert.ok(r.ok && r.modeOk);
      assert.ok(a.keepSnapshot(), 'something was remembered even though the colour blocks cannot be read');
      a.disconnect();

      const kb2 = new CableKeyboard({ serves: ['led'], layoutKeys: model.keys }); // switched off and on: factory lighting again
      assert.notEqual(P.getMode(kb2.led), 5);
      const b = open(kb2);
      await b.connectAuto();
      assert.ok(await until(() => P.getMode(kb2.led) === 5), 'the remembered effect was written back');
    } finally {
      for (const s of sessions) {
        s.unwatch();
        s.disconnect();
      }
      await wait(60);
      restore();
    }
  });
}
