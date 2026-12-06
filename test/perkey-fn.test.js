'use strict';

/*
 * The F75's own brightness keys (Fn + up / down) while Per-key is the effect.
 *
 * Reported on 1.5.7: holding Fn and pressing the brightness keys sometimes raised and lowered the Per-key light and sometimes turned it
 * off. Before that build the keys never changed it. The connection log of that session showed three things:
 *
 *  - The app wrote the brightness byte the keyboard's Fn keys change and ALSO dimmed the colours it sent by the same level, so the
 *    keyboard (which scales what it shows by that byte) dimmed them a second time. One Fn step then moved the keys by a different amount
 *    depending on the level, down to nearly dark. By default the keyboard now does all of the dimming and the colours go out whole.
 *  - Right after a commit the dongle dropped one report on each of three reads of the lighting block in a row, each time a different
 *    one; a try missing a report was thrown away whole, so the read failed, apply() threw, and the edit was kept as "not yet sent".
 *  - With an edit marked as unsent the app never read the keyboard again, so six Fn presses ("the keyboard saved something" notices) went
 *    unseen. A notice is now followed, once the keyboard has finished saving.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../src/js/protocol.js');
const L = require('../src/js/layout.js');
const { MockKeyboard } = require('../src/js/mock.js');
const { Session, memoryStorage } = require('../src/js/engine.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const RED = [255, 0, 0];
const model = L.MODELS[0];
const leds = model.keys.slice(0, 3).map((k) => k.led);
const EFF = P.effectOf(P.MODE_CUSTOM);
const lit = (a) => Array.from(a).filter((v) => v).length;

async function setup({ dim, mockOpts = {}, sessOpts = {} } = {}) {
  const kb = new MockKeyboard({ ledCount: 126, layoutKeys: model.keys, ...mockOpts });
  const storage = memoryStorage();
  if (dim) storage.setItem('aula.perkey.dim', dim);
  const s = new Session({
    storage,
    transportTimeout: 120,
    tickMs: 1000000, // the notice path is what is under test, not the slow poll
    noticeSettleMs: 30,
    discover: async () => [{ io: kb, meta: { mode: 'dongle', label: '2.4G dongle', id: 'dongle' } }],
    ...sessOpts,
  });
  assert.equal(await s.connectAuto({ quiet: true }), true);
  s.paintKeys(leds, RED);
  assert.equal((await s.apply()).ok, true); // painting switches the keyboard to Per-key
  s.setBrightness(5);
  assert.equal((await s.apply()).ok, true);
  await wait(40); // the echo of that commit has come and gone
  return { kb, s };
}

const noted = (s, re) => s.logLines.some((l) => l.dir === 'note' && re.test(l.hex));

test('by default the colours go out at full strength and the keyboard gets the level in its brightness byte', async () => {
  const { kb, s } = await setup();
  try {
    assert.equal(s.perKeyDim, 'keyboard');
    assert.equal(P.getBrightness(kb.led, EFF), 5);
    for (const led of leds) assert.deepEqual([kb.colors[led], kb.colors[led + 126], kb.colors[led + 252]], RED, 'not dimmed by the app as well');
    s.setBrightness(2);
    assert.equal((await s.apply()).ok, true);
    assert.equal(P.getBrightness(kb.led, EFF), 2);
    for (const led of leds) assert.deepEqual([kb.colors[led], kb.colors[led + 126], kb.colors[led + 252]], RED, 'still whole at a low level');
  } finally {
    s.disconnect();
  }
});

test('choosing "App" dims the colours at once, and choosing "Keyboard" puts them back whole', async () => {
  const { kb, s } = await setup();
  try {
    const whole = kb.colors.slice();
    await s.setPerKeyDim('app');
    assert.equal(s.storage.getItem('aula.perkey.dim'), 'app');
    assert.deepEqual(Array.from(kb.colors), Array.from(P.dimColors(whole, P.levelShare(5, s.brightMax))));
    await s.setPerKeyDim('keyboard');
    assert.deepEqual(Array.from(kb.colors), Array.from(whole));
  } finally {
    s.disconnect();
  }
});

test('an Fn brightness press is followed: the level shows in the app within a moment, with nothing sent to the keyboard', async () => {
  const { kb, s } = await setup();
  try {
    kb.sent.length = 0;
    kb.pressBrightnessKey(-1);
    assert.equal(P.getBrightness(s.dev0.led, EFF), 5, 'not known yet');
    await wait(150);
    assert.equal(P.getBrightness(s.dev0.led, EFF), 4, 'the app now shows what the keyboard holds');
    assert.equal(P.getBrightness(s.cur.led, EFF), 4);
    assert.equal(s.dirty, false);
    assert.ok(!kb.sent.some((p) => p[1] === P.CMD.SET_COLORS || p[1] === P.CMD.SET_LED), 'the app only looked');
    assert.ok(noted(s, /keyboard changed its own lighting settings \(0x62: 05 -> 04\)/), 'and said exactly which byte moved in the log');
  } finally {
    s.disconnect();
  }
});

test('a burst of Fn presses counts as one look, and many presses in two minutes never switch the following off', async () => {
  const { kb, s } = await setup();
  try {
    let looks = 0;
    const send = kb.send.bind(kb);
    kb.send = (p) => {
      if (p[1] === P.CMD.GET_LED) looks++;
      return send(p);
    };
    for (let i = 0; i < 3; i++) kb.pressBrightnessKey(1);
    await wait(150);
    assert.equal(looks, 1, 'three presses close together, one read of the lighting block');
    for (let i = 0; i < 10; i++) {
      kb.pressBrightnessKey(i % 2 ? 1 : -1);
      await wait(70);
    }
    assert.equal(s._syncOff, false);
    assert.equal(P.getBrightness(s.dev0.led, EFF), P.getBrightness(kb.led, EFF), 'still following after ten presses');
  } finally {
    s.disconnect();
  }
});

test('the echo of the app\'s own commit is not mistaken for an Fn press', async () => {
  const { kb, s } = await setup();
  try {
    let looks = 0;
    const send = kb.send.bind(kb);
    kb.send = (p) => {
      if (p[1] === P.CMD.GET_LED) looks++;
      return send(p);
    };
    s.setBrightness(3);
    await s.apply();
    const afterApply = looks;
    await wait(150);
    assert.equal(looks, afterApply, 'no extra look for the echo');
  } finally {
    s.disconnect();
  }
});

test('an Fn press that arrives while edits are waiting is looked at as soon as they are gone', async () => {
  const { kb, s } = await setup({ sessOpts: { tickMs: 20, syncMs: 30 } });
  try {
    s.setBrightness(2); // an edit the person has not applied yet
    kb.pressBrightnessKey(-1);
    await wait(120);
    assert.equal(P.getBrightness(s.cur.led, EFF), 2, 'the person\'s edit is not overwritten');
    s.revert();
    await wait(200);
    assert.equal(P.getBrightness(s.dev0.led, EFF), 4, 'picked up once nothing is waiting');
  } finally {
    s.disconnect();
  }
});

test('colours the keyboard blanked on an Fn press are put back', async () => {
  const { kb, s } = await setup();
  try {
    const before = kb.colors.slice();
    assert.ok(lit(before) > 0);
    kb.pressBrightnessKey(-1, { blank: true });
    assert.equal(lit(kb.colors), 0, 'the keyboard went dark');
    await wait(250);
    assert.deepEqual(Array.from(kb.colors), Array.from(before), 'the app put them back');
    assert.equal(P.getBrightness(kb.led, EFF), 4, 'at the level the Fn key chose');
  } finally {
    s.disconnect();
  }
});

test('colours the keyboard blanks every time are put back a few times, then left alone', async () => {
  const { kb, s } = await setup();
  try {
    for (let i = 0; i < 8; i++) {
      kb.pressBrightnessKey(i % 2 ? 1 : -1, { blank: true });
      await wait(120);
    }
    assert.ok(s._heals.length <= 4, `put back ${s._heals.length} times`);
  } finally {
    s.disconnect();
  }
});

test('colours that are only different on the keyboard are not overwritten', async () => {
  const { kb, s } = await setup();
  try {
    kb.colors = kb.colors.map((v) => (v ? Math.round(v / 2) : 0)); // rescaled by the keyboard, not blank
    const changed = kb.colors.slice();
    kb.pressBrightnessKey(-1);
    await wait(200);
    assert.deepEqual(Array.from(kb.colors), Array.from(changed));
  } finally {
    s.disconnect();
  }
});

test('with the app dimming, a blank table is put back dimmed, and one that is dark on purpose is left', async () => {
  const { kb, s } = await setup({ dim: 'app', sessOpts: {} });
  try {
    const want = P.dimColors(s._masterColours(), P.levelShare(5, s.brightMax));
    assert.deepEqual(Array.from(kb.colors), Array.from(want));
    kb.pressBrightnessKey(0, { blank: true });
    await wait(250);
    assert.deepEqual(Array.from(kb.colors), Array.from(P.dimColors(s._masterColours(), P.levelShare(5, s.brightMax))));
    // level 0 with the app dimming: the table is all zeros by design, and nothing is sent to "repair" it
    s.setBrightness(0);
    await s.apply();
    await wait(40);
    kb.sent.length = 0;
    kb.pressBrightnessKey(0);
    await wait(200);
    assert.equal(lit(kb.colors), 0);
    assert.ok(!kb.sent.some((p) => p[1] === P.CMD.SET_COLORS), 'no colours were sent');
  } finally {
    s.disconnect();
  }
});

test('a notice is not followed while the window is out of focus, but is as soon as it is back', async () => {
  let away = true;
  const { kb, s } = await setup({ sessOpts: { isAway: () => away, tickMs: 20, syncMs: 30 } });
  try {
    away = true;
    kb.sent.length = 0;
    kb.pressBrightnessKey(-1);
    await wait(120);
    assert.ok(!kb.sent.some((p) => p[1] === P.CMD.GET_LED), 'nothing was asked of the keyboard');
    away = false;
    await wait(200);
    assert.equal(P.getBrightness(s.dev0.led, EFF), 4);
  } finally {
    s.disconnect();
  }
});

test('a read of a block survives a dropped report on each try, because the tries are put together', async () => {
  const { kb, s } = await setup();
  try {
    let asked = 0;
    const send = kb.send.bind(kb);
    kb.send = (p) => {
      if (p[1] === P.CMD.GET_LED) asked++;
      return send(p);
    };
    // The log: try 1 lost report 4, try 2 lost report 3, try 3 lost 2, 5 and 9.
    kb.dropReply = (cmd, idx) => cmd === P.CMD.GET_LED && ((asked === 1 && idx === 4) || (asked === 2 && idx === 3) || (asked === 3 && (idx === 2 || idx === 5 || idx === 9)));
    const got = await s.transport.readBlock(P.CMD.GET_LED, 0, 4);
    assert.deepEqual(Array.from(got), Array.from(kb.led));
    assert.ok(asked <= 4);
  } finally {
    s.disconnect();
  }
});

test('reports from before and after a change are not put together', async () => {
  const { kb, s } = await setup();
  try {
    let asked = 0;
    const send = kb.send.bind(kb);
    kb.send = (p) => {
      if (p[1] === P.CMD.GET_LED) asked++;
      return send(p);
    };
    kb.dropReply = (cmd, idx) => cmd === P.CMD.GET_LED && asked === 1 && idx === 9;
    const before = kb.led.slice();
    // between the tries the lighting block changes in a byte of the first report
    const reply = kb._reply.bind(kb);
    kb._reply = (cmd, total, idx, data, sub) => {
      if (cmd === P.CMD.GET_LED && asked === 2 && idx === 0) kb.led[P.OFF.SLEEP] = before[P.OFF.SLEEP] === 7 ? 8 : 7;
      return reply(cmd, total, idx, kb.led.slice(idx * 14, idx * 14 + data.length), sub);
    };
    const got = await s.transport.readBlock(P.CMD.GET_LED, 0, 3);
    assert.deepEqual(Array.from(got), Array.from(kb.led), 'one whole snapshot, the later one');
  } finally {
    s.disconnect();
  }
});
