// The real window (index.html + every script) in jsdom with a simulated F75 HE, then a fake F75 Max, plugged in: the Keyboard page's
// Key assignment card appears, a key picked on the picture shows what it does, an assignment is applied, and the keyboard (simulated)
// holds exactly the documented bytes. The F75's own Keys tab is left as it was.
// Run: npm install --no-save jsdom && node scripts/ui-keys-hfd.js
const path = require('path');
const { boot, until, wait } = require('./ui-smoke.js');
const He = require(path.join(__dirname, '..', 'src', 'js', 'he.js'));
const { FakeCable, fakeHid } = require(path.join(__dirname, '..', 'test', 'fake-max.js'));

let failed = 0;
const check = (c, m) => {
  if (!c) {
    failed++;
    console.log('  FAIL:', m);
  } else console.log('  ok:', m);
};
const hex = (b) => Buffer.from(b).toString('hex');

async function page(devices) {
  const list = devices.slice();
  const hid = fakeHid(list);
  hid.getDevices = async () => list.slice();
  const ctx = await boot('f75', { demo: false, hid });
  ctx.w.confirm = () => true;
  return ctx;
}

/** Picks the key named `legend` on the picture, as a click on it does. */
function pickKey(w, legend) {
  const k = w.AulaLayout.KEYS.find((x) => x.n === legend);
  w.aulaApp.max.pick(k, null, 'down');
  return k;
}

async function drive(doc, w, A, errors, { legend, group, index, label, bytes, read }) {
  check(doc.getElementById('tab-keys').getAttribute('aria-label') === 'Keyboard', 'the Keys tab is the Keyboard page');
  doc.getElementById('tab-keys').click();
  await wait(60);
  const card = doc.getElementById('mxKeyAssign');
  check(!!card && !card.closest('[hidden]'), 'the Key assignment card is on the Keyboard page');
  check(!!doc.getElementById('kaApply') && doc.getElementById('kaApply') !== doc.getElementById('mx_kaApply'), 'the F75 Keys tab keeps its own, separate controls');
  check(card.querySelectorAll('#mx_kaGrid .ka-key').length > 0, 'the palette is filled');
  check(doc.getElementById('mx_kaNone').hidden === true, 'there is no "Disable this key" (its bytes are not known for this keyboard)');
  check(A.max.picking() === true, 'keys can be picked on the picture');
  check(await until(() => !/Reading|Connect/.test(doc.getElementById('mx_kaState').textContent), 4000), `the keys are ready: "${doc.getElementById('mx_kaState').textContent.slice(0, 60)}"`);

  pickKey(w, legend);
  await wait(30);
  check(doc.getElementById('mx_kaKey').textContent.startsWith(legend), `the picked key is named: ${doc.getElementById('mx_kaKey').textContent}`);
  check(new RegExp(`Now:\\s*${read}`).test(doc.getElementById('mx_kaNow').textContent), `it says what the key does now: ${doc.getElementById('mx_kaNow').textContent}`);

  card.querySelector(`#mx_kaGroups [data-group="${group}"]`).click();
  await wait(20);
  const keys = [...card.querySelectorAll('#mx_kaGrid .ka-key')];
  check(keys[index] && !keys[index].disabled, 'the palette is on for a key that can be changed');
  keys[index].click();
  await wait(20);
  check(/1 change/.test(doc.getElementById('mx_kaCount').textContent), `one change waits: ${doc.getElementById('mx_kaCount').textContent}`);
  check(doc.getElementById('mx_kaWill').textContent === label, `it says what it will be: ${doc.getElementById('mx_kaWill').textContent}`);
  check(!doc.getElementById('mx_kaApply').disabled, 'Apply is on');
  doc.getElementById('mx_kaApply').click();
  check(await until(() => bytes() !== null, 6000), `the keyboard holds the new key: ${bytes()}`);
  check(await until(() => /None/.test(doc.getElementById('mx_kaCount').textContent), 6000), `the change is no longer waiting: ${doc.getElementById('mx_kaCount').textContent}`);
  await wait(40);
  check(new RegExp(`Now:\\s*${label}`).test(doc.getElementById('mx_kaNow').textContent), `the key now reads ${label}: ${doc.getElementById('mx_kaNow').textContent}`);

  // the Fn key is protected
  pickKey(w, 'Fn');
  await wait(30);
  check(keys.every(() => true) && [...card.querySelectorAll('#mx_kaGrid .ka-key')].every((b) => b.disabled), 'the Fn key cannot be edited: the palette is off');
  check(errors.length === 0, `no script errors${errors.length ? ': ' + errors[0].slice(0, 200) : ''}`);
}

(async () => {
  // ---------------------------------------------------------------- F75 HE
  {
    console.log('== F75 HE (simulated, holding the key table a real one sent)');
    const sim = new He.SimKeyboard({ frame: 64 });
    const { w, errors } = await page([sim]);
    const A = w.aulaApp;
    const doc = w.document;
    check(await until(() => A.max && A.max.active() && A.max.family() === 'he', 8000), 'the F75 HE screen opens by itself');
    const caps = He.keyLayout().find((k) => k.legend === 'Caps').led;
    const before = sim.keymap.slice();
    await drive(doc, w, A, errors, {
      legend: 'Caps',
      group: 'fkeys',
      index: 12,
      label: 'F13',
      read: 'Caps Lock',
      bytes: () => (hex(sim.keymap.slice(caps * 4, caps * 4 + 4)) === '02006800' ? '02 00 68 00' : null),
    });
    let changed = 0;
    for (let i = 0; i < 126; i++) if (hex(before.slice(i * 4, i * 4 + 4)) !== hex(sim.keymap.slice(i * 4, i * 4 + 4))) changed++;
    check(changed === 1, `exactly one of the 126 records changed on the keyboard: ${changed}`);
    check(sim.unsafe.length === 0, 'nothing outside the allow-list was sent');
    pickKey(w, 'F1');
    await wait(30);
    check(/Factory default/.test(doc.getElementById('mx_kaNow').textContent), `F1 reads as a factory default: ${doc.getElementById('mx_kaNow').textContent}`);
    w.close();
  }

  // ---------------------------------------------------------------- F75 Max
  {
    console.log('== F75 Max (fake USB-C cable)');
    const cable = new FakeCable();
    const { w, errors } = await page([cable]);
    const A = w.aulaApp;
    const doc = w.document;
    check(await until(() => A.max && A.max.active() && A.max.family() === 'max', 8000), 'the F75 Max screen opens by itself');
    let table = null;
    await drive(doc, w, A, errors, {
      legend: 'Caps',
      group: 'fkeys',
      index: 12,
      label: 'F13',
      read: 'Caps Lock',
      bytes: () => {
        const at = cable.sent.map((b) => b[0] === 0x04 && b[1] === 0x11).lastIndexOf(true);
        if (at < 0 || cable.sent.length < at + 10) return null;
        table = new Uint8Array(576);
        for (let i = 0; i < 9; i++) table.set(cable.sent[at + 1 + i], i * 64);
        return hex(table.slice(220, 224)) === '02006800' ? '02 00 68 00' : null;
      },
    });
    check(cable.ops().join() === '18,11,data,data,data,data,data,data,data,data,data,02,f0', `the steps: ${cable.ops().join()}`);
    check([...table].filter((v, i) => v && i < 574).length === 2, 'the layer holds only the one change');
    check(/not checked|cannot be read back/i.test(doc.getElementById('mx_kaState').textContent), `the screen says it cannot check: ${doc.getElementById('mx_kaState').textContent.slice(0, 80)}`);
    w.close();
  }

  console.log(failed ? `\n${failed} problem(s)` : '\nall good');
  process.exit(failed ? 1 : 0);
})();
