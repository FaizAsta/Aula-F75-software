'use strict';

/*
 * The window that opens AULA's own web driver and records what it sends (official-driver.js), against fake Electron objects.
 *
 * Why this is tested: the page is somebody else's code. It must only ever reach AULA keyboards (never another HID device), only stay
 * on aulacn.com, never open a window, and the only thing it may write into the capture is a clean one-line record marked as its own.
 * And the hook it needs must be real, runnable code, or the recording would silently be empty.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createOfficialDriver, isHubUrl, hookSource, HUB_URL, PARTITION } = require('../official-driver.js');

const AULA = { vendorId: 0x3554, productId: 0xfa09, name: 'AULA F75', deviceId: 'dongle-1' };
const CABLE = { vendorId: 0x258a, productId: 0x010c, name: 'AULA F75 Max', deviceId: 'cable-1' };
const MOUSE = { vendorId: 0x046d, productId: 0xc077, name: 'Some mouse', deviceId: 'mouse-1' };
const isAulaHid = (d) => !!d && [0x3554, 0x258a, 0x38a6, 0x0c45].includes(d.vendorId);

function rig({ dialogAnswer = 0 } = {}) {
  const records = [];
  const states = [];
  const wins = [];
  const handlers = {};
  const sessionEvents = {};
  const dialogs = [];
  let nextId = 40;

  class FakeWebContents {
    constructor() {
      this.id = nextId++;
      this.listeners = {};
      this.loaded = [];
      this.openHandler = null;
    }
    getUserAgent() {
      return 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130 aula-control/1.5.8 Electron/33.0.0 Safari/537.36';
    }
    setUserAgent(ua) {
      this.ua = ua;
    }
    setWindowOpenHandler(fn) {
      this.openHandler = fn;
    }
    on(ev, fn) {
      (this.listeners[ev] = this.listeners[ev] || []).push(fn);
    }
    emit(ev, ...a) {
      for (const f of this.listeners[ev] || []) f(...a);
    }
    loadURL(u) {
      this.loaded.push(u);
      return Promise.resolve();
    }
  }
  class FakeWindow {
    constructor(opts) {
      this.opts = opts;
      this.webContents = new FakeWebContents();
      this.destroyed = false;
      this.shown = 0;
      this.focused = 0;
      this.closeHandlers = [];
      wins.push(this);
    }
    setMenuBarVisibility() {}
    show() {
      this.shown++;
    }
    focus() {
      this.focused++;
    }
    isDestroyed() {
      return this.destroyed;
    }
    on(ev, fn) {
      if (ev === 'closed') this.closeHandlers.push(fn);
    }
    close() {
      this.destroyed = true;
      for (const f of this.closeHandlers) f();
    }
  }
  const ses = {
    setPermissionCheckHandler: (fn) => (handlers.check = fn),
    setPermissionRequestHandler: (fn) => (handlers.request = fn),
    setDevicePermissionHandler: (fn) => (handlers.device = fn),
    on: (ev, fn) => (sessionEvents[ev] = fn),
  };
  const calls = { fromPartition: [] };
  const electron = {
    BrowserWindow: FakeWindow,
    session: {
      fromPartition: (p) => {
        calls.fromPartition.push(p);
        return ses;
      },
    },
    dialog: {
      showMessageBox: async (parent, o) => {
        dialogs.push(o);
        return { response: dialogAnswer };
      },
    },
  };
  const d = createOfficialDriver({ electron, isAulaHid, write: (r) => records.push(r), onState: (s) => states.push(s), preload: '/app/official-preload.js', icon: 'icon.png' });
  return { d, records, states, wins, handlers, sessionEvents, dialogs, calls };
}

test('only https pages of aulacn.com (and its subdomains) count as the driver', () => {
  for (const u of ['https://hub.aulacn.com/home', 'https://aulacn.com/', 'https://a.b.aulacn.com/x?y=1']) assert.equal(isHubUrl(u), true, u);
  for (const u of [
    'http://hub.aulacn.com/home',
    'https://aulacn.com.evil.example/',
    'https://evilaulacn.com/',
    'https://hub.aulacn.com.cn/',
    'https://example.com/?u=https://hub.aulacn.com/',
    'file:///etc/passwd',
    'data:text/html,hi',
    'javascript:alert(1)',
    'not a url',
    '',
    undefined,
    null,
  ])
    assert.equal(isHubUrl(u), false, String(u));
  assert.equal(isHubUrl(HUB_URL), true, 'the address it opens is its own idea of a driver address');
});

test('open() makes a locked-down window of its own and loads the driver', () => {
  const { d, wins, states, records, calls } = rig();
  assert.deepEqual(d.open(), { ok: true });
  assert.equal(wins.length, 1);
  const wp = wins[0].opts.webPreferences;
  assert.equal(wp.sandbox, true);
  assert.equal(wp.contextIsolation, true);
  assert.equal(wp.nodeIntegration, false);
  assert.equal(wp.backgroundThrottling, false, 'keeps recording while another window is in front');
  assert.equal(wp.preload, '/app/official-preload.js');
  assert.deepEqual(calls.fromPartition, [PARTITION], 'its own cookies and storage, apart from the app\'s');
  assert.match(PARTITION, /^persist:/);
  assert.deepEqual(wins[0].webContents.loaded, [HUB_URL]);
  assert.deepEqual(states, [{ open: true }]);
  assert.ok(records.some((r) => r.k === 'note' && r.src === 'host' && /opened/.test(r.x)), 'the capture says when it was opened');
  assert.doesNotMatch(wins[0].webContents.ua, /Electron|aula-control/, 'it presents itself as the Chromium it is');
  assert.ok(d.isOpen());
});

test('opening it twice shows the same window instead of making another', () => {
  const { d, wins } = rig();
  d.open();
  assert.deepEqual(d.open(), { ok: true, already: true });
  assert.equal(wins.length, 1);
  assert.equal(wins[0].shown, 1);
  assert.equal(wins[0].focused, 1);
});

test('closing it tells the page of the app and the capture, and it can be opened again', () => {
  const { d, wins, states, records } = rig();
  d.open();
  d.close();
  assert.equal(d.isOpen(), false);
  assert.deepEqual(states, [{ open: true }, { open: false }]);
  assert.ok(records.some((r) => r.k === 'note' && /closed/.test(r.x)));
  assert.equal(d.isSender({ id: wins[0].webContents.id }), false, 'a closed window is nobody\'s sender');
  d.close(); // nothing to close: no throw
  d.open();
  assert.equal(wins.length, 2);
});

test('the window cannot open another window or leave aulacn.com', () => {
  const { d, wins } = rig();
  d.open();
  const wc = wins[0].webContents;
  assert.deepEqual(wc.openHandler({ url: 'https://evil.example/' }), { action: 'deny' });
  let blocked = 0;
  const nav = (url) => wc.emit('will-navigate', { preventDefault: () => blocked++ }, url);
  nav('https://evil.example/');
  nav('file:///C:/Windows/win.ini');
  nav('http://hub.aulacn.com/downgrade');
  assert.equal(blocked, 3);
  nav('https://hub.aulacn.com/other');
  nav('data:text/html,error page');
  assert.equal(blocked, 3, 'the driver\'s own pages and the app\'s error page are allowed');
});

test('a failed load shows a plain explanation page; a cancelled load (-3) does not', () => {
  const { d, wins } = rig();
  d.open();
  const wc = wins[0].webContents;
  wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED <b>', 'https://hub.aulacn.com/home', true);
  wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://hub.aulacn.com/home', true);
  wc.emit('did-fail-load', {}, -105, 'a sub resource', 'https://x/y.png', false);
  assert.equal(wc.loaded.length, 2, 'the driver, then one error page');
  const page = decodeURIComponent(wc.loaded[1].split(',')[1]);
  assert.match(page, /Could not open the AULA web driver/);
  assert.match(page, /ERR_NAME_NOT_RESOLVED/);
  assert.doesNotMatch(page, /<b>/, 'the reason cannot add markup');
});

test('the window may use WebHID on the driver site and nothing else', () => {
  const { d, handlers } = rig();
  d.open();
  assert.equal(handlers.check(null, 'hid', 'https://hub.aulacn.com'), true);
  assert.equal(handlers.check(null, 'hid', 'https://evil.example'), false);
  assert.equal(handlers.check(null, 'media', 'https://hub.aulacn.com'), false);
  assert.equal(handlers.check(null, 'geolocation', 'https://hub.aulacn.com'), false);
  const asked = (perm, url) => {
    let got;
    handlers.request(null, perm, (v) => (got = v), { requestingUrl: url });
    return got;
  };
  assert.equal(asked('hid', 'https://hub.aulacn.com/home'), true);
  assert.equal(asked('hid', 'https://evil.example/'), false);
  assert.equal(asked('notifications', 'https://hub.aulacn.com/home'), false);
  assert.equal(asked('hid', undefined), false);
  const dev = (device, origin = 'https://hub.aulacn.com', deviceType = 'hid') => handlers.device({ deviceType, origin, device });
  assert.equal(dev(AULA), true);
  assert.equal(dev(CABLE), true);
  assert.equal(dev(MOUSE), false, 'a mouse is never offered to the page');
  assert.equal(dev(AULA, 'https://evil.example'), false);
  assert.equal(dev(AULA, 'https://hub.aulacn.com', 'usb'), false);
});

test('the keyboard picker chooses the only AULA device without asking, and never lists other devices', () => {
  const { d, sessionEvents, dialogs } = rig();
  d.open();
  const pick = (deviceList) => {
    let prevented = false;
    let got = 'unset';
    sessionEvents['select-hid-device']({ preventDefault: () => (prevented = true) }, { deviceList }, (id) => (got = id));
    assert.equal(prevented, true);
    return got;
  };
  assert.equal(pick([MOUSE, AULA]), 'dongle-1');
  assert.equal(pick([AULA, { ...AULA, deviceId: 'dongle-1b' }]), 'dongle-1', 'two interfaces of the same keyboard: the first, no question');
  assert.equal(pick([MOUSE]), undefined, 'no AULA device: nothing is chosen');
  assert.equal(pick([]), undefined);
  assert.equal(dialogs.length, 0);
});

test('with the cable and the dongle both plugged in the person is asked which link the driver should use', async () => {
  const { d, sessionEvents, dialogs } = rig({ dialogAnswer: 1 });
  d.open();
  const answer = await new Promise((resolve) => sessionEvents['select-hid-device']({ preventDefault() {} }, { deviceList: [AULA, CABLE, MOUSE] }, resolve));
  assert.equal(answer, 'cable-1');
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].buttons.length, 3, 'the two links and Cancel');
  assert.match(dialogs[0].buttons[0], /AULA F75 \(3554:fa09\)/);
  assert.match(dialogs[0].buttons[1], /\(258a:010c\)/);
  assert.equal(dialogs[0].buttons.some((b) => /mouse/i.test(b)), false);
  assert.equal(dialogs[0].cancelId, 2);
});

test('cancelling the question, or a dialog that fails, chooses nothing', async () => {
  const cancel = rig({ dialogAnswer: 2 });
  cancel.d.open();
  assert.equal(await new Promise((r) => cancel.sessionEvents['select-hid-device']({ preventDefault() {} }, { deviceList: [AULA, CABLE] }, r)), undefined);

  const broken = rig();
  broken.d.open();
  const electronDialog = broken.dialogs; // the fake records; make the next call fail
  void electronDialog;
  // a fresh rig whose dialog throws
  const records = [];
  const ses = { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {}, on: (ev, fn) => (ses[ev] = fn) };
  class W {
    constructor() {
      this.webContents = { id: 7, getUserAgent: () => '', setUserAgent() {}, setWindowOpenHandler() {}, on() {}, loadURL: () => Promise.resolve() };
    }
    setMenuBarVisibility() {}
    isDestroyed() {
      return false;
    }
    on() {}
  }
  const d = createOfficialDriver({
    electron: { BrowserWindow: W, session: { fromPartition: () => ses }, dialog: { showMessageBox: async () => { throw new Error('no dialog'); } } },
    isAulaHid,
    write: (r) => records.push(r),
    onState() {},
  });
  d.open();
  assert.equal(await new Promise((r) => ses['select-hid-device']({ preventDefault() {} }, { deviceList: [AULA, CABLE] }, r)), undefined);
});

test('a record is taken only from the driver\'s own page, cleaned, and marked as the official driver whatever it says', () => {
  const { d, wins, records } = rig();
  assert.equal(d.accept({ id: 40 }, { k: 'tx', h: '13 01' }), false, 'nothing is accepted before the window exists');
  d.open();
  const me = { id: wins[0].webContents.id };
  const other = { id: wins[0].webContents.id + 1 };
  records.length = 0;
  assert.equal(d.accept(other, { k: 'tx', h: '13 01 02 03' }), false, 'another page of the app is not the driver');
  assert.equal(d.accept(null, { k: 'tx', h: '13 01 02 03' }), false);
  assert.equal(d.accept(me, { k: 'tx', src: 'app', n: 1, rid: 0x13, len: 3, h: '13 01 02', x: 'a\nforged line' }), true);
  assert.equal(records.length, 1);
  assert.equal(records[0].src, 'official', 'it cannot pass itself off as the app\'s own traffic');
  assert.equal(records[0].x, 'a forged line', 'no line break gets into the file');
  assert.equal(d.accept(me, { k: 'bogus' }), false);
  assert.equal(d.accept(me, 'tx'), false);
  assert.equal(d.accept(me, { k: 'tx', h: 'not hex' }) && records.at(-1).h, undefined, 'bad hex is dropped from the record');
  assert.equal(d.isSender(me), true);
  assert.equal(d.isSender(other), false);
});

test('a page that floods the recorder is cut off, and the capture says how many records were dropped', () => {
  const { d, wins, records } = rig();
  d.open();
  const me = { id: wins[0].webContents.id };
  records.length = 0;
  let accepted = 0;
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  try {
    for (let i = 0; i < 4500; i++) if (d.accept(me, { k: 'rx', rid: 1, len: 1, h: '01' })) accepted++;
    assert.equal(accepted, 4000);
    assert.equal(records.filter((r) => r.k === 'rx').length, 4000);
    now += 1500; // the next second: records are taken again, and the loss is written down
    assert.equal(d.accept(me, { k: 'rx', rid: 1, len: 1, h: '02' }), true);
  } finally {
    Date.now = real;
  }
  assert.ok(records.some((r) => r.k === 'note' && /500 records .* were dropped/.test(r.x)), records.filter((r) => r.k === 'note').map((r) => r.x).join(' | '));
});

test('the hook is the real tap, as text that runs on its own inside the page', () => {
  const src = hookSource();
  assert.equal(typeof src, 'string');
  assert.ok(src.length > 500);
  assert.doesNotMatch(src, /require\(/, 'nothing in it needs a module system, the page has none');
  // run it as the page would see it: a window with a HIDDevice class
  const records = [];
  class HIDDevice {
    constructor() {
      this.opened = false;
      this.vendorId = 0x3554;
      this.productId = 0xfa09;
      this.productName = 'AULA F75';
      this.collections = [{ usagePage: 0xff02, usage: 2 }];
    }
    async open() {
      this.opened = true;
    }
    async close() {
      this.opened = false;
    }
    async sendReport() {}
    async sendFeatureReport() {}
    async receiveFeatureReport() {
      return new DataView(new ArrayBuffer(4));
    }
    addEventListener() {}
  }
  const sandbox = { HIDDevice, navigator: { hid: { addEventListener() {}, getDevices: async () => [] } }, document: { addEventListener() {} }, console, Date, Uint8Array, DataView, ArrayBuffer, Map, Set, Promise, Math, String, Number, Array, Object, JSON, Error };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const install = vm.runInContext(`(${src})`, sandbox);
  assert.equal(typeof install, 'function');
  const ctl = install((r) => records.push(r), { src: 'official', clicks: true, requests: true, plain: true, root: sandbox });
  assert.deepEqual(JSON.parse(JSON.stringify(ctl)), { ok: true }, 'with plain: true the page gets nothing back it could use to switch the recorder off');
  const dev = new HIDDevice();
  return dev.open().then(async () => {
    await dev.sendReport(0x13, Uint8Array.from([1, 2, 3]));
    assert.ok(records.some((r) => r.k === 'open' && r.src === 'official'));
    const tx = records.find((r) => r.k === 'tx');
    assert.ok(tx, 'a report the page sends is seen');
    assert.equal(tx.src, 'official');
    assert.equal(tx.rid, 0x13);
    assert.equal(tx.h, '01 02 03');
    // a second install in the same page (a reload of a script, a frame) does not tap twice
    const again = install((r) => records.push(r), { src: 'official', plain: true, root: sandbox });
    assert.equal(again.already, true);
    const before = records.filter((r) => r.k === 'tx').length;
    await dev.sendReport(0x13, Uint8Array.from([4]));
    assert.equal(records.filter((r) => r.k === 'tx').length, before + 1, 'one report, one record');
  });
});

// ------------------------------------------------------------------ the preload that puts the hook into the page

const Module = require('node:module');
const path = require('node:path');

function runPreload(sendSyncResult) {
  const sent = [];
  const executed = [];
  const fake = {
    contextBridge: { executeInMainWorld: (o) => executed.push(o) },
    ipcRenderer: {
      sendSync: (ch) => (ch === 'capture:hook-source' ? sendSyncResult : ''),
      send: (...a) => sent.push(a),
    },
  };
  const real = Module._load;
  const file = path.join(__dirname, '..', 'official-preload.js');
  delete require.cache[file];
  Module._load = function (request, parent, isMain) {
    return request === 'electron' ? fake : real.call(this, request, parent, isMain);
  };
  try {
    require(file);
  } finally {
    Module._load = real;
    delete require.cache[file];
  }
  return { sent, executed };
}

test('the preload hands the main process\'s hook to the page world and sends what it sees back, nothing more', () => {
  const { sent, executed } = runPreload(hookSource());
  assert.equal(executed.length, 1);
  assert.equal(typeof executed[0].func, 'function');
  assert.equal(executed[0].args.length, 2);
  assert.deepEqual(executed[0].args[1], { src: 'official', clicks: true, requests: true, plain: true });
  executed[0].args[0]({ k: 'tx', h: '01' });
  assert.deepEqual(sent, [['capture:official-record', { k: 'tx', h: '01' }]], 'the sink passes a record to the main process on the one channel');
});

test('without a hook from the main process (a window that is not the driver) the preload does nothing at all', () => {
  const { sent, executed } = runPreload('');
  assert.equal(executed.length, 0);
  assert.equal(sent.length, 0);
});

test('a hook that cannot be built is reported as a note in the capture instead of failing silently', () => {
  const { sent, executed } = runPreload('this is not ( javascript');
  assert.equal(executed.length, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'capture:official-record');
  assert.equal(sent[0][1].k, 'note');
  assert.match(sent[0][1].x, /could not be put into the page/);
});
