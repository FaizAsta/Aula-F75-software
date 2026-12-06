'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const W = require('../src/js/webhid.js');
const Max = require('../src/js/max.js');

const src = path.join(__dirname, '..', 'src');
const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');

const rep = (n) => [{ reportId: 0, items: [{ reportSize: 8, reportCount: n }] }];
const CABLE = { vendorId: 0x0c45, productId: 0x800a, productName: 'AULA F75 Max' };
const DONGLE = { vendorId: 0x05ac, productId: 0x024f, productName: 'AULA F75 Max' };
const describe = (base, collections) => W.describe({ ...base, collections });

const cableCommand = { usagePage: 0xff13, usage: 1, featureReports: rep(64) };
const cableScreen = { usagePage: 0xff68, usage: 1, outputReports: rep(4096), inputReports: rep(64) };
const dongleCommand = { usagePage: 0xff60, usage: 0x61, inputReports: rep(32), outputReports: rep(32) };

test('describe() gives the report sizes as numbers and keeps the text it always had', () => {
  const d = describe(DONGLE, [dongleCommand]);
  assert.equal(d.collections[0].reports, 'in 0x00:32B  out 0x00:32B');
  assert.equal(d.collections[0].page, 0xff60);
  assert.deepEqual(d.collections[0].io, { in: [{ id: 0, bytes: 32 }], out: [{ id: 0, bytes: 32 }], feature: [] });
});

test('nothing plugged in: both are "not visible" and there are no interface lines', () => {
  const r = Max.screenReach([]);
  assert.equal(r.cable, 'missing');
  assert.equal(r.dongle, 'missing');
  assert.deepEqual(r.lines, []);
  assert.deepEqual(r.verdict, [Max.REACH_TEXT.cable.missing, Max.REACH_TEXT.dongle.missing]);
  assert.equal(Max.screenReach(undefined).cable, 'missing'); // not a list: still an answer
});

test('the cable shows the screen interface when usage page 0xff68 is there, and says so when it is not', () => {
  const withScreen = Max.screenReach([describe(CABLE, [cableCommand]), describe(CABLE, [cableScreen])]);
  assert.equal(withScreen.cable, 'screen');
  assert.ok(withScreen.lines.some((l) => /0xff68/.test(l) && /out 4096 B/.test(l)), withScreen.lines.join('\n'));
  assert.equal(Max.screenReach([describe(CABLE, [cableCommand])]).cable, 'no-screen');
});

test('a dongle that only has its 32-byte interface is "small": nothing for a picture to go through', () => {
  const r = Max.screenReach([describe(DONGLE, [dongleCommand])]);
  assert.equal(r.dongle, 'small');
  assert.deepEqual(r.verdict[1], Max.REACH_TEXT.dongle.small);
  assert.match(r.lines[0], /2\.4G dongle 05ac:024f {2}usage page 0xff60/);
});

test('standard keyboard interfaces on the dongle (small reports, not vendor pages) do not count as a lead', () => {
  const keyboard = { usagePage: 0x0001, usage: 6, inputReports: rep(8), outputReports: rep(1) };
  const consumer = { usagePage: 0x000c, usage: 1, inputReports: rep(2) };
  assert.equal(Max.screenReach([describe(DONGLE, [keyboard]), describe(DONGLE, [consumer]), describe(DONGLE, [dongleCommand])]).dongle, 'small');
  // a big report on a standard page is not a vendor interface either
  assert.equal(Max.screenReach([describe(DONGLE, [{ usagePage: 0x0001, usage: 2, inputReports: rep(200) }])]).dongle, 'small');
});

test('a dongle with a vendor interface of larger reports, or the screen page itself, is a "larger" lead', () => {
  assert.equal(Max.screenReach([describe(DONGLE, [dongleCommand]), describe(DONGLE, [cableScreen])]).dongle, 'larger');
  assert.equal(Max.screenReach([describe(DONGLE, [{ usagePage: 0xff70, usage: 1, outputReports: rep(1024) }])]).dongle, 'larger');
  assert.equal(Max.screenReach([describe(DONGLE, [{ usagePage: 0xff70, usage: 1, featureReports: rep(520) }])]).dongle, 'larger');
});

test('another AULA model on the same USB ids is not read as this keyboard', () => {
  // the same ids belong to other AULA models; describe() marks them unsupported by name
  const other = describe({ ...CABLE, productName: 'AULA-S98Pro' }, [cableScreen]);
  assert.equal(other.supported, false);
  assert.equal(Max.screenReach([other]).cable, 'missing');
});

test('the check only reads: describing a device and checking it never opens it or sends it anything', () => {
  const boom = (what) => () => {
    throw new Error(`${what} must not be called`);
  };
  const device = {
    ...CABLE,
    collections: [cableCommand, cableScreen],
    open: boom('open'),
    close: boom('close'),
    sendReport: boom('sendReport'),
    sendFeatureReport: boom('sendFeatureReport'),
    receiveFeatureReport: boom('receiveFeatureReport'),
  };
  const r = Max.screenReach([W.describe(device), W.describe({ ...DONGLE, collections: [dongleCommand], open: boom('open'), sendReport: boom('sendReport') })]);
  assert.equal(r.cable, 'screen');
  assert.equal(r.dongle, 'small');
  // and the code of the check itself has no way to write
  const body = Max.screenReach.toString();
  assert.doesNotMatch(body, /sendReport|sendFeatureReport|\.open\(|receiveFeatureReport/);
});

test('every sentence the check can show is translated into Russian and Arabic', () => {
  const ctx = { window: { addEventListener() {} }, document: { readyState: 'complete', body: null, documentElement: { setAttribute() {}, classList: { toggle() {} }, dataset: {} } }, localStorage: { getItem: () => null, setItem() {} } };
  ctx.window.window = ctx.window;
  const sentences = [...Object.values(Max.REACH_TEXT.cable), ...Object.values(Max.REACH_TEXT.dongle), 'Found'];
  for (const code of ['ru', 'ar']) {
    const c = { ...ctx, window: { ...ctx.window, aulaHost: { loadMemory: () => ({ 'aula.lang': code }) } } };
    c.window.window = c.window;
    vm.createContext(c);
    for (const f of ['js/i18n.js', 'js/i18n-ru.js', 'js/i18n-ar.js']) vm.runInContext(read(f), c, { filename: f });
    for (const s of sentences) assert.notEqual(c.window.AulaI18n.t(s), s, `${code}: ${s}`);
  }
});

test('Diagnostics has the section, the button is wired, and the compatibility report carries the same lines', () => {
  const html = read('index.html');
  assert.match(html, /<h2>F75 Max screen<\/h2>/);
  assert.match(html, /id="maxReachBtn"/);
  assert.match(html, /id="maxReach"/);
  assert.ok(html.indexOf('id="maxReachBtn"') > html.indexOf('id="setpage-debug"'), 'it is on the Diagnostics page');
  const app = read('js/app.js');
  assert.match(app, /\$\('#maxReachBtn'\)\.addEventListener\('click', checkMaxScreen\)/);
  assert.match(app, /'F75 Max screen:'/);
  assert.match(app, /AulaMax\.screenReach/);
  // max.js is loaded before the page script that uses it, and webhid.js is too
  const order = (name) => html.indexOf(`js/${name}`);
  assert.ok(order('max.js"') < order('app.js"') && order('webhid.js"') < order('app.js"'));
});
