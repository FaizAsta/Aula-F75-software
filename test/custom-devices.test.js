'use strict';

/*
 * Keyboards added by hand (custom-devices.json), and the hint the app gives about a device it does not know.
 *
 * Rules these tests keep: only the F75 family can be added (the Max and HE drivers work with their own ids); an entry never replaces a
 * built-in one; a bad entry is refused with a sentence and the good ones next to it still work; and the app never writes to an unknown
 * device on the strength of a hint.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/js/protocol.js');
const W = require('../src/js/webhid.js');

test.afterEach(() => P.clearCustomDevices());

test('ids are read as hex text ("0x258a", "258a") or as a JSON number', () => {
  assert.equal(P.parseUsbId('0x258a'), 0x258a);
  assert.equal(P.parseUsbId('258A'), 0x258a);
  assert.equal(P.parseUsbId(9610), 9610);
  assert.equal(P.parseUsbId('0x12345'), null);
  assert.equal(P.parseUsbId('zz'), null);
  assert.equal(P.parseUsbId(undefined), null);
  assert.equal(P.parseUsbId(70000), null);
});

test('a list of devices: good entries are kept, each bad one is refused with a reason', () => {
  const r = P.parseCustomDevices(
    JSON.stringify([
      { vid: '0x1234', pid: '0xabcd', link: 'wired', label: 'My keyboard' },
      { vid: '0x258a', pid: '0x010c' }, // built in
      { vid: 'nope', pid: '1' },
      { vid: '0x0c45', pid: '0x0001', family: 'he' }, // only f75 by hand
      { vid: '0x1111', pid: '0x2222', link: 'bluetooth' },
      { vid: '0x1234', pid: '0xabcd' }, // twice
      'not an object',
    ]),
  );
  assert.equal(r.devices.length, 1);
  assert.deepEqual(r.devices[0], { vid: 0x1234, pid: 0xabcd, family: 'f75', link: 'wired', label: 'My keyboard' });
  assert.equal(r.problems.length, 6);
  assert.match(r.problems.join('\n'), /already known/);
  assert.match(r.problems.join('\n'), /only the F75 family/);
  assert.match(r.problems.join('\n'), /"link" must be/);
  assert.match(r.problems.join('\n'), /listed twice/);
});

test('an empty file, the wrong shape and broken JSON never throw', () => {
  assert.deepEqual(P.parseCustomDevices(''), { devices: [], problems: [] });
  assert.deepEqual(P.parseCustomDevices('[\n]\n'), { devices: [], problems: [] });
  assert.match(P.parseCustomDevices('{ not json').problems[0], /not valid JSON/);
  assert.match(P.parseCustomDevices('{"a":1}').problems[0], /must hold a list/);
  assert.equal(P.parseCustomDevices('{"devices":[{"vid":"0x1234","pid":"0x5678"}]}').devices.length, 1, 'a { devices: [...] } object works too');
});

test('a device added by hand is known to the app, listed in the device chooser, and removed again', () => {
  const r = P.parseCustomDevices('[{"vid":"0x1234","pid":"0x5678","link":"dongle","label":"Test"}]');
  assert.equal(P.addDevices(r.devices), 1);
  const d = P.deviceFor(0x1234, 0x5678);
  assert.equal(d.family, 'f75');
  assert.equal(d.custom, true);
  assert.equal(d.supported, true);
  assert.equal(P.addDevices(r.devices), 0, 'adding the same device twice does nothing');
  assert.ok(P.DEVICES.some((x) => x.vid === 0x1234), 'the chooser filters are built from P.DEVICES');
  P.clearCustomDevices();
  assert.equal(P.deviceFor(0x1234, 0x5678), null);
  assert.ok(P.deviceFor(0x258a, 0x010c), 'the built-in ones stay');
});

const fakeDevice = (over = {}) => ({
  vendorId: 0x1234,
  productId: 0x5678,
  productName: 'Some Keyboard',
  opened: false,
  collections: [
    {
      usagePage: 0xff02,
      usage: 0x02,
      inputReports: [{ reportId: 0x13, items: [{ reportSize: 8, reportCount: 19 }] }],
      outputReports: [{ reportId: 0x13, items: [{ reportSize: 8, reportCount: 19 }] }],
      featureReports: [],
    },
  ],
  ...over,
});

test('describe: a device added by hand is supported without a name check, and says it was added by hand', () => {
  P.addDevices(P.parseCustomDevices('[{"vid":"0x1234","pid":"0x5678","link":"dongle"}]').devices);
  const m = W.describe(fakeDevice({ productName: 'Totally Unrelated Name' }));
  assert.equal(m.known, 'custom-1234-5678');
  assert.equal(m.supported, true);
  assert.equal(m.custom, true);
  assert.equal(m.confirm, false);
});

test('describe: an unknown device with the F75 dongle descriptor gets a hint and a line to paste, and is not touched', () => {
  const m = W.describe(fakeDevice({ productName: 'Some Keyboard', collections: fakeDevice().collections }));
  assert.equal(m.known, null);
  assert.deepEqual(m.looksLike && { family: m.looksLike.family, link: m.looksLike.link }, { family: 'f75', link: 'dongle' });
  assert.deepEqual(m.suggest, { vid: '0x1234', pid: '0x5678', link: 'dongle', label: 'Some Keyboard' });
  assert.equal(m.custom, false);
});

test('describe: an unknown device with the cable descriptor (feature report 0x06) is recognised as the cable protocol', () => {
  const d = fakeDevice({
    productName: 'Cable Keyboard',
    collections: [{ usagePage: 0xff02, usage: 0x02, inputReports: [], outputReports: [], featureReports: [{ reportId: 6, items: [{ reportSize: 8, reportCount: 519 }] }] }],
  });
  const m = W.describe(d);
  assert.equal(m.looksLike.family, 'f75');
  assert.equal(m.looksLike.link, 'wired');
  assert.equal(m.suggest.link, 'wired');
  assert.equal(m.supported, false, 'a hint is not permission: the unknown device is still not driven');
  assert.match(m.why, /Its descriptor says/);
});

test('describe: Max and HE look-alikes are named but never offered as something to add by hand', () => {
  const he = W.describe({ vendorId: 0x9999, productId: 0x1, productName: 'x', collections: [{ usagePage: 0xff68, usage: 0x61, inputReports: [{ reportId: 0, items: [{ reportSize: 8, reportCount: 64 }] }], outputReports: [{ reportId: 0, items: [{ reportSize: 8, reportCount: 64 }] }], featureReports: [] }] });
  assert.equal(he.looksLike.family, 'he');
  assert.equal(he.suggest, null);
  const max = W.describe({ vendorId: 0x9999, productId: 0x2, productName: 'y', collections: [{ usagePage: 0xff13, usage: 1, inputReports: [], outputReports: [], featureReports: [{ reportId: 0, items: [{ reportSize: 8, reportCount: 64 }] }] }] });
  assert.equal(max.looksLike.family, 'max');
  assert.equal(max.suggest, null);
});

test('classify: nothing for an ordinary keyboard interface', () => {
  assert.equal(P.classify([{ page: 1, usage: 6, io: { in: [{ id: 0, bytes: 8 }], out: [{ id: 0, bytes: 1 }], feature: [] } }]), null);
  assert.equal(P.classify([]), null);
  assert.equal(P.classify(null), null);
});

test('a custom cable device is scanned through the feature report like the built-in cable', async () => {
  P.addDevices(P.parseCustomDevices('[{"vid":"0x1234","pid":"0x5678","link":"wired"}]').devices);
  const dev = fakeDevice({
    productName: 'Whatever',
    collections: [{ usagePage: 0xff02, usage: 0x02, inputReports: [], outputReports: [], featureReports: [{ reportId: 6, items: [{ reportSize: 8, reportCount: 519 }] }] }],
  });
  // navigator is a read-only getter in recent Node versions, so it is replaced with defineProperty and put back afterwards
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { hid: { getDevices: async () => [dev], addEventListener() {}, removeEventListener() {} } }, configurable: true, writable: true });
  try {
    const list = await W.discover();
    assert.equal(list.length, 1);
    assert.equal(list[0].meta.link, 'feature');
    assert.equal(list[0].meta.custom, true);
  } finally {
    if (had) Object.defineProperty(globalThis, 'navigator', had);
    else delete globalThis.navigator;
  }
});
