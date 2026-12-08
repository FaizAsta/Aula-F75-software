'use strict';

/*
 * main.js with a pretend Electron: the recorder's side of the desktop app, from the page's message to the line in the file.
 *
 * Why this is tested: Electron cannot run in the test machine, and a slip in main.js (a missing name, a wrong channel) would only show
 * up on a person's computer as an empty capture. So main.js is loaded for real, started the way Electron starts it, and spoken to
 * the way the page and the official driver's window speak to it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const MAIN = path.join(__dirname, '..', 'main.js');

// main.js starts timers of its own (the update check, the usage line, the media reader). None of them may keep this test alive.
const waitMs = ((st) => (ms) => new Promise((r) => st(r, ms)))(global.setTimeout);
for (const name of ['setTimeout', 'setInterval']) {
  const real = global[name];
  global[name] = (...a) => {
    const t = real(...a);
    if (t && t.unref) t.unref();
    return t;
  };
}

/** Something that accepts any call and any property (a part of Electron the recorder does not touch). */
function anything() {
  const f = function () {};
  return new Proxy(f, {
    get: (_t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : anything()),
    apply: () => anything(),
    construct: () => anything(),
  });
}

function boot() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aula-main-test-'));
  const ipc = { on: {}, handle: {} };
  const wins = [];
  const appHandlers = {};
  const sessionCalls = [];
  let ready;
  const readyP = new Promise((r) => (ready = r));
  let nextId = 1;

  class FakeContents {
    constructor() {
      this.id = nextId++;
      this.sent = [];
      this.listeners = {};
      this.loaded = [];
    }
    send(ch, ...a) {
      this.sent.push([ch, ...a]);
    }
    on(ev, fn) {
      (this.listeners[ev] = this.listeners[ev] || []).push(fn);
    }
    once(ev, fn) {
      this.on(ev, fn);
    }
    getUserAgent() {
      return 'Mozilla/5.0 Electron/33';
    }
    setUserAgent() {}
    setWindowOpenHandler() {}
    loadURL(u) {
      this.loaded.push(u);
      return Promise.resolve();
    }
    setZoomFactor() {}
    isDestroyed() {
      return false;
    }
  }
  class FakeWindow {
    constructor(opts) {
      this.opts = opts;
      this.webContents = new FakeContents();
      this.handlers = {};
      this.dead = false;
      wins.push(this);
    }
    on(ev, fn) {
      (this.handlers[ev] = this.handlers[ev] || []).push(fn);
    }
    once(ev, fn) {
      this.on(ev, fn);
    }
    emit(ev, ...a) {
      for (const f of this.handlers[ev] || []) f(...a);
    }
    loadFile() {}
    setMenuBarVisibility() {}
    setBackgroundMaterial() {}
    show() {
      this.emit('show');
    }
    hide() {
      this.emit('hide');
    }
    focus() {}
    close() {
      this.dead = true;
      this.emit('closed');
    }
    isDestroyed() {
      return this.dead;
    }
    isVisible() {
      return true;
    }
    isMinimized() {
      return false;
    }
    isMaximized() {
      return false;
    }
    isFullScreen() {
      return false;
    }
    static getAllWindows() {
      return wins.filter((w) => !w.dead);
    }
  }
  const sessionObj = () => ({
    setPermissionCheckHandler: () => {},
    setPermissionRequestHandler: () => {},
    setDevicePermissionHandler: () => {},
    on: () => {},
    setUserAgent: () => {},
    webRequest: anything(),
  });
  const electron = {
    app: {
      requestSingleInstanceLock: () => true,
      commandLine: { appendSwitch() {} },
      getPath: () => userData,
      getVersion: () => '9.9.9-test',
      getAppPath: () => path.dirname(MAIN),
      isPackaged: false,
      whenReady: () => readyP,
      on: (ev, fn) => (appHandlers[ev] = fn),
      quit() {
        if (appHandlers['before-quit']) appHandlers['before-quit']();
      },
      setAppUserModelId() {},
      setLoginItemSettings() {},
      getLoginItemSettings: () => ({ openAtLogin: false }),
      getName: () => 'Aula Control',
      name: 'Aula Control',
    },
    BrowserWindow: FakeWindow,
    ipcMain: {
      on: (ch, fn) => (ipc.on[ch] = fn),
      handle: (ch, fn) => (ipc.handle[ch] = fn),
    },
    session: {
      defaultSession: sessionObj(),
      fromPartition: (p) => {
        sessionCalls.push(p);
        return sessionObj();
      },
    },
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(userData, 'copy.txt') }),
      showMessageBox: async () => ({ response: 0 }),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    },
    shell: { openPath: async () => '', openExternal: async () => {} },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => anything() },
    Tray: class {
      setToolTip() {}
      setContextMenu() {}
      on() {}
      destroy() {}
      isDestroyed() {
        return false;
      }
    },
    nativeImage: { createFromPath: () => anything(), createEmpty: () => anything() },
    nativeTheme: { themeSource: 'system', shouldUseDarkColors: true, on() {} },
    Notification: class {
      static isSupported() {
        return false;
      }
    },
    powerMonitor: { on() {}, getSystemIdleTime: () => 0 },
    net: anything(),
  };

  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    return realLoad.call(this, request, parent, isMain);
  };
  delete require.cache[MAIN];
  const timers = [];
  try {
    require(MAIN);
  } finally {
    Module._load = realLoad;
  }
  return {
    userData,
    ipc,
    wins,
    appHandlers,
    sessionCalls,
    async start() {
      ready();
      await new Promise((r) => setImmediate(r));
      await waitMs(30);
      return this;
    },
    stop() {
      timers.forEach(clearInterval);
      if (appHandlers['before-quit']) appHandlers['before-quit']();
    },
  };
}

const capDir = (b) => path.join(b.userData, 'captures');
const files = (b) => (fs.existsSync(capDir(b)) ? fs.readdirSync(capDir(b)).filter((f) => f.endsWith('.txt')) : []);
const read = (b) => files(b).map((f) => fs.readFileSync(path.join(capDir(b), f), 'utf8')).join('');

test('the app starts recording by itself: a file with its header and the first remark exist before anybody does anything', async () => {
  const b = await boot().start();
  try {
    assert.equal(b.wins.length, 1, 'the app window was made');
    assert.equal(files(b).length, 1);
    const text = read(b);
    assert.match(text, /^AULA CONTROL TRAFFIC CAPTURE/);
    assert.match(text, /Aula Control 9\.9\.9-test/);
    assert.match(text, /NOTE +host +Aula Control 9\.9\.9-test started/);
  } finally {
    b.stop();
  }
});

test('records from the app window become lines; records from anything else are ignored', async () => {
  const b = await boot().start();
  try {
    const me = { sender: b.wins[0].webContents };
    const stranger = { sender: { id: 999 } };
    const t = Date.now();
    b.ipc.on['capture:append'](me, [
      { k: 'dev', n: 1, t, vid: 0x3554, pid: 0xfa09, name: 'AULA F75', x: 'ff02/0002 out[0x13:19B]' },
      { k: 'tx', n: 1, t: t + 1, rid: 0x13, len: 19, h: '04 01 00 00' },
      { k: 'rx', n: 1, t: t + 3, rid: 0x13, len: 19, h: '55 12 01 02' },
      { k: 'bogus' },
      'nonsense',
    ]);
    b.ipc.on['capture:append'](stranger, [{ k: 'tx', n: 1, t: t + 5, rid: 0x13, len: 2, h: 'de ad' }]);
    b.ipc.on['capture:append'](me, 'not a list');
    const text = read(b);
    assert.match(text, /DEVICE +app#1\/dongle +3554:fa09 "AULA F75"/);
    assert.match(text, /TX +app#1\/dongle +id 0x13 +19 B +04 01 00 00(?:  ; [^\n]+)?\n/);
    assert.match(text, /RX +app#1\/dongle +id 0x13 +19 B +55 12 01 02\n/);
    assert.doesNotMatch(text, /de ad/, 'a sender that is not the app window writes nothing');
    assert.doesNotMatch(text, /bogus/);
  } finally {
    b.stop();
  }
});

test('the switches: off stops the lines (and says so), on starts them again; the choice is saved for the next start', async () => {
  const b = await boot().start();
  try {
    const me = { sender: b.wins[0].webContents };
    const rec = (h) => [{ k: 'tx', n: 1, t: Date.now(), rid: 0x13, len: 2, h }];
    assert.equal((await b.ipc.handle['capture:status'](me)).on, true);
    assert.equal(await b.ipc.handle['capture:status']({ sender: { id: 5 } }), null, 'only the app window may ask');
    b.ipc.on['capture:append'](me, rec('aa 01'));
    const off = await b.ipc.handle['capture:set'](me, { on: false });
    assert.equal(off.on, false);
    b.ipc.on['capture:append'](me, rec('bb 02'));
    const on = await b.ipc.handle['capture:set'](me, { on: true, passive: false });
    assert.equal(on.on, true);
    assert.equal(on.passive, false);
    b.ipc.on['capture:append'](me, rec('cc 03'));
    const text = read(b);
    assert.match(text, /aa 01/);
    assert.doesNotMatch(text, /bb 02/, 'nothing is written while it is off');
    assert.match(text, /cc 03/);
    assert.match(text, /recording switched off/);
    assert.match(text, /recording switched on/);
    assert.equal(await b.ipc.handle['capture:set']({ sender: { id: 5 } }, { on: false }), null);
    const saved = JSON.parse(fs.readFileSync(path.join(b.userData, 'host-settings.json'), 'utf8'));
    assert.equal(saved.captureOn, true);
    assert.equal(saved.capturePassive, false);
  } finally {
    b.stop();
  }
});

test('the last lines, the file facts and the clean-up reach the page', async () => {
  const b = await boot().start();
  try {
    const me = { sender: b.wins[0].webContents };
    for (let i = 0; i < 30; i++) b.ipc.on['capture:append'](me, [{ k: 'rx', n: 1, t: Date.now() + i, rid: 0x13, len: 2, h: `55 ${(i + 16).toString(16)}` }]);
    const tail = await b.ipc.handle['capture:tail'](me, 12);
    assert.ok(tail.split('\n').length <= 12 + 1);
    assert.match(tail, /55 2d/, 'the newest line is there');
    assert.equal(await b.ipc.handle['capture:tail']({ sender: { id: 5 } }, 12), '');
    const st = await b.ipc.handle['capture:status'](me);
    assert.match(st.file, /^aula-capture-.*\.txt$/);
    assert.ok(st.bytes > 100 && st.files === 1 && st.total >= st.bytes);
    assert.equal(st.folder, capDir(b));
    assert.equal(await b.ipc.handle['capture:clear-old'](me), 0);
    assert.equal(await b.ipc.handle['capture:open-folder'](me), true);
    assert.equal(await b.ipc.handle['capture:save-copy'](me), true);
    assert.match(fs.readFileSync(path.join(b.userData, 'copy.txt'), 'utf8'), /55 2d/, 'a copy for the developer has the lines');
  } finally {
    b.stop();
  }
});

test('the window going out of focus or into the tray is written down by the main program, whatever the page does', async () => {
  const b = await boot().start();
  try {
    b.wins[0].emit('blur');
    b.wins[0].emit('hide');
    b.wins[0].emit('show');
    b.wins[0].emit('focus');
    const text = read(b);
    assert.match(text, /NOTE +host +window out of focus/);
    assert.match(text, /window hidden \(tray\)/);
    assert.match(text, /window in focus/);
  } finally {
    b.stop();
  }
});

test('the official driver window: opened from the app, its records are written as "official", and it can be closed from the app', async () => {
  const b = await boot().start();
  try {
    const me = { sender: b.wins[0].webContents };
    assert.deepEqual(await b.ipc.handle['capture:official-open']({ sender: { id: 5 } }), { ok: false }, 'only the app window can open it');
    const r = await b.ipc.handle['capture:official-open'](me);
    assert.equal(r.ok, true);
    assert.equal(b.wins.length, 2);
    const off = b.wins[1];
    assert.equal(off.opts.webPreferences.sandbox, true);
    assert.equal(off.opts.webPreferences.contextIsolation, true);
    assert.equal(path.basename(off.opts.webPreferences.preload), 'official-preload.js');
    assert.ok(fs.existsSync(off.opts.webPreferences.preload), 'the preload file really exists');
    assert.ok(off.webContents.loaded.some((u) => /aulacn\.com/.test(u)));
    assert.ok(b.wins[0].webContents.sent.some(([ch, s]) => ch === 'capture:official-state' && s.open === true), 'the app window is told');
    assert.equal((await b.ipc.handle['capture:status'](me)).official, true);

    // the hook text goes only to the driver's own window
    const hook = { sender: off.webContents, returnValue: null };
    b.ipc.on['capture:hook-source'](hook);
    assert.match(hook.returnValue, /^function|^\(?function|=>/);
    const other = { sender: { id: 77 }, returnValue: null };
    b.ipc.on['capture:hook-source'](other);
    assert.equal(other.returnValue, '');

    // its records land in the file even though they are not the app's, and cannot claim to be the app
    b.ipc.on['capture:official-record']({ sender: off.webContents }, { k: 'tx', src: 'app', n: 2, t: Date.now(), rid: 0x06, len: 4, h: '06 aa bb cc' });
    b.ipc.on['capture:official-record']({ sender: { id: 77 } }, { k: 'tx', n: 2, t: Date.now(), rid: 0x06, len: 2, h: 'ee ee' });
    const text = read(b);
    assert.match(text, /TX +official#2\/\? +id 0x06 +4 B +06 aa bb cc/);
    assert.doesNotMatch(text, /ee ee/);
    assert.match(text, /official driver window opened/i);

    // it keeps recording even if the recorder was switched off for the app's own traffic
    await b.ipc.handle['capture:set'](me, { on: false });
    b.ipc.on['capture:official-record']({ sender: off.webContents }, { k: 'rx', n: 2, t: Date.now(), rid: 0x06, len: 2, h: '77 88' });
    assert.match(read(b), /77 88/);

    b.ipc.on['capture:official-close'](me);
    assert.equal(off.dead, true);
    assert.ok(b.wins[0].webContents.sent.some(([ch, s]) => ch === 'capture:official-state' && s.open === false));
    assert.equal((await b.ipc.handle['capture:status'](me)).official, false);
  } finally {
    b.stop();
  }
});

test('quitting closes the file with a last remark', async () => {
  const b = await boot().start();
  b.stop();
  assert.match(read(b), /Aula Control is quitting/);
});
