'use strict';

/*
 * Music rhythm, the page side (js/music-fx.js). The real engine runs against the fake USB-C cable keyboard (fake-cable.js); the page
 * and the sound card are small stand-ins. What is checked is the order of things: the sound is opened first, the keyboard is switched
 * to Per-key once, frames stream, and on stop the effect that was running is put back.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const P = require('../src/js/protocol.js');
const L = require('../src/js/layout.js');
const W = require('../src/js/webhid.js');
const { MockKeyboard } = require('../src/js/mock.js');
const { Session, memoryStorage: plainStorage } = require('../src/js/engine.js');
const { installFakeHid, DONGLE, CABLE, wait } = require('./fake-hid.js');
const { CableKeyboard } = require('./fake-cable.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const coreCode = read('src/js/music-core.js');
const fxCode = read('src/js/music-fx.js');

L.use('f75');

// ---- a tiny page: just enough for music-fx.js
class FakeEl {
  constructor(doc, tag) {
    this.doc = doc;
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.dataset = {};
    this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.className = '';
    this.parentNode = null;
    this._text = '';
    this.width = 320;
    this.height = 44;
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
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'id') this.doc.byId.set(String(v), this);
    if (k === 'value') this.value = String(v);
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  fire(t, ev = {}) { for (const fn of this.listeners[t] || []) fn({ preventDefault() {}, ...ev }); }
  append(...n) { for (const c of n) { c.parentNode = this; this.children.push(c); } }
  prepend(...n) { for (const c of n) c.parentNode = this; this.children.unshift(...n); }
  after(...n) { const p = this.parentNode; for (const c of n) c.parentNode = p; p.children.splice(p.children.indexOf(this) + 1, 0, ...n); }
  querySelector(sel) {
    const m = /^\[aria-checked="true"\]$/.test(sel);
    for (const c of this.children) if (m && c.attrs['aria-checked'] === 'true') return c;
    return null;
  }
  getContext() { return { clearRect() {}, fillRect() {}, fillStyle: '' }; }
  focus() {}
}

function makeDocument() {
  const doc = { byId: new Map(), documentElement: { dir: 'ltr' } };
  doc.createElement = (tag) => new FakeEl(doc, tag);
  doc.getElementById = (id) => doc.byId.get(id) || null;
  // the Effect block as custom-fx.js leaves it: the stock grid, then the custom list
  const block = doc.createElement('div');
  const grid = doc.createElement('div');
  grid.setAttribute('id', 'effects');
  const list = doc.createElement('div');
  list.className = 'effects fx-custom-list';
  block.append(grid, list);
  doc.block = block;
  // the right-hand column of the Lighting tab: Brightness is its first card (index.html)
  const group = doc.createElement('div');
  group.className = 'group';
  const bright = doc.createElement('div');
  bright.setAttribute('id', 'cardBright');
  group.append(bright);
  doc.group = group;
  return doc;
}

/** The page, loaded as it is in index.html: core, then glue, with a real Session behind window.aulaApp. */
function loadPage({ session, memory = {}, platform = 'Windows', max = false, audio = {}, cf = null }) {
  const doc = makeDocument();
  const toasts = [];
  const views = [];
  const added = [];
  const mem = { ...memory };
  const media = { opened: 0, closed: 0, stopped: 0, fail: null, ended: [] };
  const sound = { fill: (bytes) => bytes.fill(0), ...audio };

  class FakeAudioContext {
    constructor() { this.state = 'running'; this.sampleRate = 48000; }
    async resume() {}
    createAnalyser() {
      return {
        fftSize: 2048,
        frequencyBinCount: 1024,
        getByteFrequencyData: (b) => sound.fill(b),
      };
    }
    createMediaStreamSource() { return { connect() {} }; }
    close() { media.closed++; }
  }
  const makeStream = () => {
    const track = { label: 'Test input', stop() { media.stopped++; }, addEventListener(ev, fn) { if (ev === 'ended') media.ended.push(fn); } };
    return { getAudioTracks: () => [track], getVideoTracks: () => [], getTracks: () => [track], removeTrack() {} };
  };
  const open = async () => {
    if (media.fail) throw media.fail;
    media.opened++;
    return makeStream();
  };

  const sandbox = {
    console,
    setTimeout, clearTimeout, performance, Uint8Array, Float32Array, Math, Date, Number, Object, Array, String, JSON, Error, Promise,
    AulaProtocol: P,
    AulaLayout: L,
    navigator: { userAgent: platform, mediaDevices: { getUserMedia: open, getDisplayMedia: open, enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'mic-1', label: 'Line In' }] } },
    localStorage: { getItem: () => null, setItem() {} },
    document: doc,
    AudioContext: FakeAudioContext,
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.aulaHost = { loadMemory: () => mem, setMemory: (k, v) => { mem[k] = v; } };
  sandbox.AulaCustomFx = cf || { add: (e) => (added.push(e), true) };
  if (cf) cf.add = (e) => (added.push(e), true);
  sandbox.aulaApp = {
    session,
    view: { setState: (s) => views.push(s) },
    toast: (msg, kind) => toasts.push({ msg, kind }),
    max: { active: () => max },
  };
  vm.createContext(sandbox);
  vm.runInContext(coreCode, sandbox);
  vm.runInContext(fxCode, sandbox);
  return { sandbox, doc, toasts, views, added, mem, media, sound, fx: sandbox.AulaMusicFx, effect: added[0], note: () => doc.getElementById('musicNote') };
}

async function withCable(body, prepare = null) {
  const [hid, restore] = installFakeHid();
  const storage = plainStorage();
  storage.setItem('aula.bright.max', '4');
  const s = new Session({ storage, transportTimeout: 100, tickMs: 60, discover: () => W.discover() });
  try {
    const kb = new CableKeyboard();
    if (prepare) prepare(kb);
    hid.add(CABLE, kb);
    assert.equal(await s.connectAuto(), true);
    assert.equal(s.mode, 'wired');
    await body({ s, kb, storage });
  } finally {
    s.unwatch();
    s.disconnect();
    await wait(60);
    restore();
  }
}

/** A loud, changing spectrum so every frame differs. */
function music() {
  let n = 0;
  return (bytes) => {
    n++;
    bytes.fill(0);
    for (let i = 4; i < 700; i++) bytes[i] = 60 + ((i * 7 + n * 31) % 170);
  };
}

const mode = (kb) => P.getMode(kb.led);

// ------------------------------------------------------------------ registration


test('index.html loads the stylesheet and the two scripts after app.js, and nothing needs more than the page itself', () => {
  const html = read('src/index.html');
  assert.match(html, /href="css\/music-fx\.css"/);
  const core = html.indexOf('js/music-core.js');
  const fx = html.indexOf('js/music-fx.js');
  assert.ok(core > html.indexOf('js/app.js') && fx > core, 'core, then glue, after app.js (the glue reads window.aulaApp)');
  assert.ok(html.indexOf('js/protocol.js') < core, 'the protocol is loaded first');
  assert.ok(html.indexOf('js/custom-fx.js') < fx, 'the custom effects registry exists first');
  assert.ok(fs.existsSync(path.join(root, 'src/css/music-fx.css')));
  assert.doesNotMatch(read('src/js/music-fx.js'), /innerHTML|localStorage\.setItem\(['"]aula\.(keep|backup)/, 'no markup from strings, no writes into the app\'s own settings');
});

// ------------------------------------------------------------------ where the controls live

test('the controls are a card in the right-hand column, not under the effect pictures on the left', async () => {
  await withCable(async ({ s }) => {
    const page = loadPage({ session: s });
    const panel = page.doc.getElementById('musicPanel');
    assert.ok(panel, 'the card exists');
    assert.equal(panel.parentNode, page.doc.group, 'it is in the .group column that holds Brightness, Speed and Colour');
    assert.equal(page.doc.group.children[0], panel, 'first card of that column');
    assert.ok(panel.classList.contains('field'), 'dressed like the other cards of the column');
    assert.equal(page.doc.block.children.filter((c) => c === panel).length, 0, 'nothing is added to the left block');
    for (const id of ['musicGain', 'musicSmooth', 'musicSwatches', 'musicColor', 'musicHex', 'musicColorful', 'musicGo', 'musicNote']) assert.ok(page.doc.getElementById(id), id);
  });
});

test('the card shows with the Custom switch and the stock cards give way; Stock brings them back', async () => {
  await withCable(async ({ s }) => {
    let source = 'custom';
    const watchers = [];
    const cf = { source: () => source, onSource: (f) => watchers.push(f) };
    const page = loadPage({ session: s, cf });
    const panel = page.doc.getElementById('musicPanel');
    const group = page.doc.group;
    assert.equal(panel.hidden, true, 'nothing until the picture is chosen');
    assert.equal(group.classList.contains('is-music'), false);
    page.effect.select(); // the picture was picked (this also starts it, which needs a sound card; the card shows either way)
    await wait(30);
    assert.equal(panel.hidden, false, 'chosen, so the card shows');
    assert.equal(group.classList.contains('is-music'), true, 'the stock cards are tucked away');
    await page.fx.stop();
    source = 'stock';
    watchers.forEach((f) => f(source));
    assert.equal(panel.hidden, true, 'Stock: the card goes (it is not running)');
    assert.equal(group.classList.contains('is-music'), false, 'Stock: Brightness, Speed and Colour are back');
    source = 'custom';
    watchers.forEach((f) => f(source));
    assert.equal(panel.hidden, false, 'Custom again: the card is back');
    assert.equal(group.classList.contains('is-music'), true);
  });
});

test('while it runs the card stays on Stock too, so Stop is always in reach, but the stock cards come back', async () => {
  await withCable(async ({ s }) => {
    let source = 'custom';
    const watchers = [];
    const page = loadPage({ session: s, audio: { fill: music() }, cf: { source: () => source, onSource: (f) => watchers.push(f) } });
    assert.equal(await page.fx.start(), true);
    source = 'stock';
    watchers.forEach((f) => f(source));
    assert.equal(page.doc.getElementById('musicPanel').hidden, false, 'running: Stop stays');
    assert.equal(page.doc.group.classList.contains('is-music'), false, 'the stock controls are usable again');
    assert.equal(page.doc.getElementById('musicGo').textContent, 'Stop');
    await page.fx.stop();
  });
});

test('the colour picker is the one of the other effects: seven swatches and the rainbow (ColorFull)', async () => {
  await withCable(async ({ s }) => {
    const page = loadPage({ session: s });
    const box = page.doc.getElementById('musicSwatches');
    assert.ok(box.classList.contains('swatches'), 'the app.css swatch row');
    assert.equal(box.children.length, 8, 'seven swatches and the rainbow');
    assert.ok(box.children.every((b, j) => b.classList.contains('swatch') && b.getAttribute('role') === 'radio' && (j < 7 || b.classList.contains('rainbow'))));
    const rainbow = page.doc.getElementById('musicColorful');
    const edit = page.doc.getElementById('musicColorEdit');
    assert.equal(rainbow, box.children[7]);
    assert.equal(rainbow.getAttribute('aria-checked'), 'true', 'ColorFull is the default');
    assert.equal(edit.hidden, true, 'nothing to edit on the rainbow');
    assert.deepEqual(box.children.slice(0, 7).map((b) => b.style.props.background), ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#e5c75d']);

    // a swatch: ColorFull goes off, that colour is used, the chip and the hex field show it
    box.children[2].fire('click');
    assert.equal(page.fx.settings().colorful, false);
    assert.equal(page.fx.settings().color, '#0000ff');
    assert.equal(box.children[2].getAttribute('aria-checked'), 'true');
    assert.equal(rainbow.getAttribute('aria-checked'), 'false');
    assert.equal(edit.hidden, false);
    assert.equal(page.doc.getElementById('musicHex').value, '#0000ff');
    assert.equal(page.mem['aula.music'].slot, 2, 'remembered');

    // editing the selected swatch changes that swatch only
    const hex = page.doc.getElementById('musicHex');
    hex.value = 'ff8800';
    hex.fire('input');
    assert.equal(page.fx.settings().color, '#ff8800', 'the # may be left out');
    assert.equal(box.children[2].style.props.background, '#ff8800');
    assert.equal(box.children[1].style.props.background, '#00ff00', 'the others stay');
    assert.equal(hex.getAttribute('aria-invalid'), 'false');
    hex.value = '#12';
    hex.fire('input');
    assert.equal(hex.getAttribute('aria-invalid'), 'true');
    assert.equal(page.fx.settings().color, '#ff8800', 'half a colour changes nothing');
    hex.fire('blur');
    assert.equal(hex.value, '#ff8800', 'and the field goes back to the real colour');
    const chip = page.doc.getElementById('musicColor');
    chip.value = '#102030';
    chip.fire('input');
    assert.equal(page.fx.settings().color, '#102030');
    assert.deepEqual(page.mem['aula.music'].palette[2], '#102030');

    // the rainbow again
    rainbow.fire('click');
    assert.equal(page.fx.settings().colorful, true);
    assert.equal(edit.hidden, true);
    assert.equal(page.mem['aula.music'].colorful, true);
  });
});

test('an older saved single colour is kept: found among the swatches, or put in the last one', async () => {
  await withCable(async ({ s }) => {
    const known = loadPage({ session: s, memory: { 'aula.music': { color: '#0000FF', colorful: false } } });
    assert.equal(known.fx.settings().color, '#0000ff', 'the old upper-case save');
    assert.equal(known.doc.getElementById('musicSwatches').children[2].getAttribute('aria-checked'), 'true');
    const own = loadPage({ session: s, memory: { 'aula.music': { color: '#123456', colorful: false } } });
    assert.equal(own.fx.settings().color, '#123456');
    const sw = own.doc.getElementById('musicSwatches').children;
    assert.equal(sw[6].style.props.background, '#123456', 'it lives in the editable last swatch');
    assert.equal(sw[6].getAttribute('aria-checked'), 'true');
    const junk = loadPage({ session: s, memory: { 'aula.music': { palette: ['x'], slot: 99, color: 'red' } } });
    assert.equal(junk.fx.settings().color, '#00ff00', 'rubbish falls back to the defaults');
  });
});

test('the stylesheet puts the stock cards away only while the card is showing, and index.html has not changed for it', () => {
  const css = read('src/css/music-fx.css');
  assert.match(css, /\.group\.is-music\s*>\s*:is\(#cardBright, #cardSpeed, #cardColor\)\s*\{\s*display:\s*none/);
  assert.doesNotMatch(read('src/js/app.js'), /musicPanel|is-music|AulaMusicFx/, 'app.js has no hook');
  assert.match(read('src/js/custom-fx.js'), /onSource/);
});

// ------------------------------------------------------------------ the whole round trip




// ------------------------------------------------------------------ refusals leave the keyboard alone





// ------------------------------------------------------------------ stopping on its own





// ------------------------------------------------------------------ saved choices



// ------------------------------------------------------------------ the app side

test('main.js lets only the app\'s own window listen, only to sound, and only Windows hands out system sound', () => {
  const main = read('main.js');
  assert.match(main, /permission === 'media' && isOwnPage\(wc\) && soundOnlyCheck\(details\)/);
  assert.match(main, /every\(\(t\) => t === 'audio'\)/);
  assert.match(main, /process\.platform !== 'win32'/);
  assert.match(main, /audio: 'loopback'/);
  assert.match(main, /frame !== win\.webContents\.mainFrame/);
  assert.match(main, /typeof ses\.setDisplayMediaRequestHandler === 'function'/);
});

test('Start on Windows listens to system sound only, sends live frames to the cable keyboard, and Stop ends them', async () => {
  await withCable(async ({ s, kb }) => {
    const page = loadPage({ session: s, memory: { 'aula.music': { source: 'mic-1' } }, audio: { fill: music() } });
    let mic = 0;
    let system = 0;
    const md = page.sandbox.navigator.mediaDevices;
    const display = md.getDisplayMedia;
    md.getDisplayMedia = (c) => (system++, display(c));
    md.getUserMedia = async () => {
      mic++;
      throw new Error('microphone must not be opened');
    };
    const from = kb.sets.length;
    const writes = kb.writes.length;
    assert.equal(await page.fx.start(), true, page.note() && page.note().textContent);
    await wait(500);
    const frames = kb.sets.slice(from).filter((b) => b[0] === 0x08);
    assert.ok(frames.length >= 5, `live frames: ${frames.length}`);
    assert.deepEqual([...frames[0].slice(0, 7)], [0x08, 0, 0, 1, 0, 0x7a, 0x01]);
    assert.ok(frames.at(-1).slice(7, 7 + 378).some((v) => v > 0), 'keys are lit');
    assert.equal(kb.writes.length, writes, 'nothing stored on the keyboard');
    assert.deepEqual([system, mic], [1, 0]);
    await page.fx.stop();
    const after = kb.sets.length;
    await wait(200);
    assert.equal(kb.sets.slice(after).filter((b) => b[0] === 0x08).length, 0);
  });
});

test('on the 2.4G dongle Start sends 0x88 live frames of at most 9 packets and stores nothing', async () => {
  const [hid, restore] = installFakeHid();
  const s = new Session({ storage: plainStorage(), transportTimeout: 100, tickMs: 60, discover: () => W.discover() });
  try {
    hid.add(DONGLE, new MockKeyboard());
    assert.equal(await s.connectAuto(), true);
    assert.equal(s.mode, 'dongle');
    const sent = [];
    const send = s.transport.io.send.bind(s.transport.io);
    s.transport.io.send = (p) => (sent.push(Uint8Array.from(p)), send(p));
    const page = loadPage({ session: s, audio: { fill: music() } });
    assert.equal(await page.fx.start(), true, page.note() && page.note().textContent);
    await wait(500);
    await page.fx.stop();
    const live = sent.filter((p) => p[1] === 0x88);
    assert.ok(live.length >= 6, `packets: ${live.length}`);
    for (const p of live) assert.ok(p[2] <= 9 && p[3] < p[2] && p[4] >> 4 === 1 && P.sumOk(p));
    assert.equal(sent.filter((p) => [0x01, 0x02, 0x04, 0x09, 0x0a].includes(p[1])).length, 0, 'no stored writes');
  } finally {
    s.unwatch();
    s.disconnect();
    await wait(60);
    restore();
  }
});
