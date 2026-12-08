'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, ipcMain, session, Notification, dialog, powerMonitor, net, shell, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { loginItemOptions } = require('./login-item');
const updater = require('./updater');
const pkg = require('./package.json');
const bgLib = require('./src/js/background.js');
const bgVideo = require('./bgvideo.js');
const { usageLine } = require('./usage');
const { createNowPlaying } = require('./nowplaying');
const whatsNew = require('./src/js/whatsnew.js');
const supportLinks = require('./src/js/support-links.js');
const captureFmt = require('./src/js/capture-format.js');
const { createStore } = require('./capture-store');
const { createOfficialDriver } = require('./official-driver');

// The keyboards the app is allowed to open through WebHID are the ones in the table of src/js/protocol.js (the same table the page uses, so
// the two can never disagree), plus the ones the person added in custom-devices.json (see below), plus any HID device whose name says
// AULA, F75 (which includes the F75 Pro) or F87.
const Protocol = require('./src/js/protocol.js');
const NAME_RE = /aula|f75|f87/i;
const isAulaHid = (d) => {
  if (!d) return false;
  syncCustomDevices();
  return !!Protocol.deviceFor(d.vendorId, d.productId) || NAME_RE.test(d.name || d.productName || '');
};

const ICON = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const TRAY_ICON = path.join(__dirname, 'assets', 'tray.png');

// An AppImage cannot carry Chromium's setuid sandbox helper, and newer Ubuntu releases block the other way Chromium has of
// making a sandbox, so the AppImage would not open at all. The installed .deb keeps the sandbox. The app only ever loads
// its own bundled pages.
if (process.platform === 'linux' && process.env.APPIMAGE) app.commandLine.appendSwitch('no-sandbox');

// A video background (Settings > Theme) is just decoration. Without this, Chromium could show it in the Windows media overlay and
// take the play / pause media keys away from the player the person is really using.
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let win = null;
let tray = null;
let quitting = false;

// Frosted glass: Windows 11 22H2 (build 22621) and later can draw the window's own background as blurred acrylic, so the
// desktop shows through. Older Windows and other systems keep the solid look. The page only turns it on while the
// "Frosted window" switch is on and no background picture is chosen (see js/frost.js); otherwise it is switched off again.
const FROST_OK = process.platform === 'win32' && (Number(String(os.release()).split('.')[2]) || 0) >= 22621;
const FROST_PICTURE_KEYS = ['aula.bg', 'aula.bgPreset', 'aula.bgVideo']; // the page's saved picture, preset and video, in the remembered data

// What the page will want when it starts, read from the remembered data: the "Frosted window" switch (Settings > Theme) and no
// background picture. Classic: on unless turned off (prefs.frost). Liquid glass: off unless turned on (prefs.glassFrost), a look of
// its own. The page confirms or corrects it once it has loaded.
function frostWanted() {
  const mem = loadMemory();
  let prefs = {};
  try {
    prefs = JSON.parse(mem['aula.prefs'] || '{}') || {};
  } catch (_) {
    prefs = {};
  }
  const allowed = prefs.style === 'glass' ? prefs.glassFrost === true : prefs.frost !== false;
  return FROST_OK && allowed && !FROST_PICTURE_KEYS.some((k) => !!mem[k]);
}

// ------------------------------------------------------------------ settings

// captureOn / capturePassive: the traffic recorder (see "traffic recorder" below). On unless the person turns it off.
// betaUpdates: "Get beta updates" in Settings. Off unless the person switches it on: then pre-releases are offered like any update.
const DEFAULTS = { closeToTray: true, openAtLogin: false, startMinimized: false, autoUpdate: true, betaUpdates: false, captureOn: true, capturePassive: true };
let settings = { ...DEFAULTS };
const settingsFile = () => path.join(app.getPath('userData'), 'host-settings.json');

// Keyboards added by hand: custom-devices.json in the app's data folder (see parseCustomDevices in src/js/protocol.js for the format).
// Read again whenever the file changes, so adding a keyboard needs no restart.
const customDevicesFile = () => path.join(app.getPath('userData'), 'custom-devices.json');
let customState = { stamp: null, devices: [], problems: [] };
function syncCustomDevices() {
  let stamp = 'none';
  try {
    const st = fs.statSync(customDevicesFile());
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch (_) {
    /* no file: nothing was added */
  }
  if (stamp === customState.stamp) return customState;
  Protocol.clearCustomDevices();
  let parsed = { devices: [], problems: [] };
  if (stamp !== 'none') {
    try {
      parsed = Protocol.parseCustomDevices(fs.readFileSync(customDevicesFile(), 'utf8'));
    } catch (err) {
      parsed = { devices: [], problems: [`Could not read the file: ${err.message}`] };
    }
  }
  Protocol.addDevices(parsed.devices);
  customState = { stamp, devices: parsed.devices, problems: parsed.problems };
  if (parsed.devices.length || parsed.problems.length) hostNote(`custom devices: ${parsed.devices.length} added${parsed.problems.length ? `, ${parsed.problems.length} refused` : ''}`);
  return customState;
}

function loadSettings() {
  try {
    settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch (_) {
    settings = { ...DEFAULTS };
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (err) {
    console.error('Could not save settings', err);
  }
}

// ------------------------------------------------------- remembered data
// What the page wants to keep between runs (the remembered keyboard settings, backups, battery history, preferences).
// Kept in a plain file in the user's data folder and written straight away, so a restart or a Windows shutdown
// cannot lose it the way delayed browser storage can.

const memoryFile = () => path.join(app.getPath('userData'), 'aula-memory.json');
// Where the copies of the person's background videos live (see bgvideo.js). Never inside the app package, so it survives updates.
const bgVideoDir = () => path.join(app.getPath('userData'), bgLib.VIDEO_DIR);
let bgVideoBusy = false; // one copy at a time
let memory = null;

// ---------------------------------------------------------------- what's new

// After an update the page shows what is new: the text written on the GitHub release page of the version that is running
// (release v<version>), read when the window opens, so nothing about a release is stored inside the app. `whatsNewState` is
// set while that is owed for this run; the version is recorded once the person has seen it (or at once when the release has
// no text to show), so a window that was closed before it could be read, or a GitHub that could not be reached, shows it
// again next time.
let whatsNewState = null; // { blocks } or null

function recordRunVersion() {
  loadMemory()['aula.lastRunVersion'] = app.getVersion();
  saveMemory();
}

function prepareWhatsNew() {
  try {
    const mem = loadMemory();
    const d = whatsNew.decide(mem['aula.lastRunVersion'] || null, app.getVersion(), Object.keys(mem).length > 0);
    whatsNewState = d.show ? {} : null;
    if (d.record) recordRunVersion();
  } catch (_) {
    whatsNewState = null;
  }
}

// The kept background files the page still wants: the recently used list (pictures, videos, GIFs) and the video in use now.
function keptBgNames() {
  const mem = loadMemory();
  const names = bgLib.parseRecent(mem['aula.bgRecent'], Infinity);
  if (bgLib.isVideoName(mem['aula.bgVideo'])) names.push(mem['aula.bgVideo']);
  return names;
}

// At every start: forget the copies the person no longer uses (a copy that could not be deleted while it was playing).
function tidyBgVideos() {
  try {
    bgVideo.tidy(bgVideoDir(), keptBgNames()).catch(() => {});
  } catch (_) {
    /* nothing to tidy */
  }
}

function loadMemory() {
  if (memory) return memory;
  memory = {};
  for (const f of [memoryFile(), memoryFile() + '.bak']) {
    try {
      const o = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        memory = o;
        break;
      }
    } catch (_) {
      /* missing or damaged: try the previous copy */
    }
  }
  return memory;
}

function saveMemory() {
  try {
    const file = memoryFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(memory));
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
    } catch (_) {
      /* the backup copy is best effort */
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    console.error('Could not save remembered data', err);
  }
}

const memoryKeyOk = (k) => typeof k === 'string' && /^aula\.[\w.-]{1,60}$/.test(k);

const loginOpts = () =>
  loginItemOptions({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    execPath: process.execPath,
    portableFile: process.env.PORTABLE_EXECUTABLE_FILE,
  });

function applyLoginItem() {
  try {
    app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, ...loginOpts() });
  } catch (err) {
    console.error('Could not update the Windows startup entry', err);
  }
}

// What Windows really has, not just what we saved. Only Windows and macOS can report it.
function loginState() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return { openAtLogin: !!settings.openAtLogin, blocked: false };
  try {
    const s = app.getLoginItemSettings(loginOpts());
    return { openAtLogin: !!s.openAtLogin, blocked: !!s.openAtLogin && s.executableWillLaunchAtLogin === false };
  } catch (_) {
    return { openAtLogin: !!settings.openAtLogin, blocked: false };
  }
}

// Settings as the page should see them: the saved values, with the real startup state filled in.
function publicSettings() {
  const login = loginState();
  return { ...settings, openAtLogin: login.openAtLogin, loginBlocked: login.blocked };
}

// ------------------------------------------------------------ traffic recorder
// Every report between the app (or the official AULA driver, in its own window) and the keyboard, written to a text file in the app's
// data folder (captures/) as it happens: the page sends batches of records (src/js/capture.js), this side turns them into lines
// (src/js/capture-format.js) and appends them to disk straight away (capture-store.js). It runs whether or not the window is in focus
// or hidden in the tray, because it lives here and not in the window. The window's own focus, tray and power changes are written
// from here too, so a gap in the traffic can be told from a link that stopped working.

let capStore = null;
let capFmt = null;
let official = null;

const captureDir = () => path.join(app.getPath('userData'), 'captures');

function captureStart() {
  const startedAt = Date.now();
  capFmt = captureFmt.createFormatter({ startedAt });
  capStore = createStore({
    dir: captureDir(),
    header: (part, t) =>
      captureFmt.header({
        app: 'Aula Control',
        version: app.getVersion(),
        system: `${os.type()} ${os.release()} ${os.arch()}, Electron ${process.versions.electron}, Chromium ${process.versions.chrome}`,
        part,
        startedAt: t,
      }),
  });
  official = createOfficialDriver({
    electron: { BrowserWindow, session, dialog },
    isAulaHid,
    write: (rec) => captureWrite([rec], true),
    onState: (state) => {
      if (win && !win.isDestroyed()) win.webContents.send('capture:official-state', state);
    },
    preload: path.join(__dirname, 'official-preload.js'),
    icon: ICON,
  });
  if (settings.captureOn) {
    capStore.begin();
    hostNote(`Aula Control ${app.getVersion()} started${process.argv.includes('--hidden') ? ' (hidden in the tray)' : ''}`);
  }
}

/** Turns records into lines and appends them. `force` writes even while recording is switched off (the official driver window). */
function captureWrite(records, force) {
  if (!capStore || !capFmt || (!settings.captureOn && !force)) return;
  let text = '';
  for (const r of records) text += capFmt.line(r);
  text += capFmt.flush();
  if (text) capStore.write(text);
}

/** A remark from this side of the app (window focus, tray, power) as a line in the capture. */
function hostNote(x) {
  captureWrite([{ k: 'note', src: 'host', t: Date.now(), x }]);
}

function captureStatus() {
  return {
    on: !!settings.captureOn,
    passive: !!settings.capturePassive,
    file: capStore && capStore.file ? path.basename(capStore.file) : '',
    folder: captureDir(),
    bytes: capStore ? capStore.bytes : 0,
    total: capStore ? capStore.totalBytes() : 0,
    files: capStore ? capStore.list().length : 0,
    error: capStore ? capStore.error : '',
    official: !!official && official.isOpen(),
  };
}

// -------------------------------------------------------------------- window

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const windowShown = () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
function sendShown() {
  if (win && !win.isDestroyed()) win.webContents.send('host:shown', windowShown());
}
const winState = () => ({ maximized: !!win && !win.isDestroyed() && (win.isMaximized() || win.isFullScreen()) });

function sendWinState() {
  if (win && !win.isDestroyed()) win.webContents.send('host:win-state', winState());
}

let frostOn = false; // what the window's background material was last set to (kept so it can be re-applied)

/** Turns the frosted (acrylic) window background on or off. Does nothing where it is not supported. */
function setFrost(on) {
  if (!FROST_OK || !win || win.isDestroyed() || typeof win.setBackgroundMaterial !== 'function') return;
  frostOn = !!on;
  try {
    win.setBackgroundMaterial(on ? 'acrylic' : 'none');
  } catch (err) {
    console.error('Could not change the window background material', err);
  }
}

// Frosted glass and rounded corners after a maximize (Windows 11). Electron 33 did a real Windows maximize on a window with a
// background material. That drops the acrylic and squares the corners, and Windows did not bring either back on restore, so
// only closing the app fixed it. Electron 34.2 and later maximize such a window themselves (resize to the work area, corners
// off, then corners on again on restore), and later releases fixed more of changing the material on a window that is already
// open. package.json asks for a release with those fixes, and test/frost.test.js fails if it is lowered again.
// What follows is only a backstop for a restore that Electron's own handling does not cover. Writing the frame styles again
// (setMaximizable does that inside Electron) makes Windows rebuild the frame, and the background material is applied again so
// the acrylic follows the rounded shape. It only runs when the window is back at its normal size and does nothing off Windows.
let frameFixTimers = [];
function refreshFrame() {
  if (process.platform !== 'win32') return;
  for (const t of frameFixTimers) clearTimeout(t);
  // The window event fires before Windows has finished its restore animation, so redo it once the animation is over.
  frameFixTimers = [0, 150, 400].map((ms) =>
    setTimeout(() => {
      if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen() || win.isMinimized()) return;
      try {
        win.setMaximizable(false);
        win.setMaximizable(true);
        if (FROST_OK && typeof win.setBackgroundMaterial === 'function') win.setBackgroundMaterial(frostOn ? 'acrylic' : 'none');
      } catch (err) {
        console.error('Could not refresh the window frame', err);
      }
    }, ms),
  );
}

function createWindow() {
  const frostAtStart = frostWanted();
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 980,
    minHeight: 660,
    show: false,
    // No native title bar, logo or caption buttons: the page draws its own minimize / maximize / close buttons and a drag
    // area in its header. The window is not transparent, so Windows still gives it its own default corners, border and shadow.
    frame: false,
    // The acrylic material is always requested at creation (it also makes the page's own background transparent);
    // it is switched off just below when a picture was chosen.
    ...(FROST_OK ? { backgroundMaterial: 'acrylic', backgroundColor: '#00000000' } : {}),
    title: 'Aula Control',
    icon: ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep polling the keyboard while hidden in the tray
      spellcheck: false,
    },
  });

  win.setMenuBarVisibility(false);
  frostOn = FROST_OK && frostAtStart; // created with acrylic on; setFrost(false) just below switches it off again
  if (FROST_OK && !frostAtStart) setFrost(false);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));

  win.once('ready-to-show', () => {
    // Only stay hidden when Windows started us and there is a tray icon to bring the window back from.
    const hidden = process.argv.includes('--hidden') && settings.startMinimized && !!tray;
    if (!hidden) win.show();
  });

  win.on('close', (e) => {
    if (!quitting && settings.closeToTray && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    for (const t of frameFixTimers) clearTimeout(t);
    frameFixTimers = [];
    win = null;
  });
  // Signing out or shutting down must not be held up by "keep running in the tray".
  win.on('session-end', () => {
    quitting = true;
  });

  // The page stops drawing the keyboard picture while nobody can see it (hidden in the tray, or minimized), and starts again
  // when the window comes back. The window keeps running either way: the battery is still read and the red light still works.
  // The events fire before Windows has finished hiding / restoring (see refreshFrame), so isMinimized() can still say the old
  // thing when they do. Say it again once the animation is over, so the page never keeps a stale "hidden".
  let shownTimer = null;
  const sendShownSoon = () => {
    sendShown();
    clearTimeout(shownTimer);
    shownTimer = setTimeout(sendShown, 600);
  };
  for (const ev of ['hide', 'minimize', 'show', 'restore']) win.on(ev, sendShownSoon);
  // The recorder notes these from here, so the file says when the window lost focus or went to the tray whatever the page was doing.
  for (const [ev, text] of [['focus', 'window in focus'], ['blur', 'window out of focus'], ['hide', 'window hidden (tray)'], ['show', 'window shown'], ['minimize', 'window minimized'], ['restore', 'window restored']]) win.on(ev, () => hostNote(text));

  // The page swaps its maximize / restore icon, so tell it whenever that changes.
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, sendWinState);
  // Coming back from maximized / full screen / minimized: make sure the rounded corners come back too (see refreshFrame).
  for (const ev of ['unmaximize', 'leave-full-screen', 'restore']) win.on(ev, refreshFrame);

  // Anything that tries to navigate away or open a window is not ours.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function createTray() {
  try {
    let img = nativeImage.createFromPath(TRAY_ICON);
    if (img.isEmpty()) img = nativeImage.createFromPath(ICON).resize({ width: 32, height: 32 });
    tray = new Tray(img);
  } catch (_) {
    tray = null;
    return;
  }
  tray.setToolTip('Aula Control');
  tray.on('click', showWindow);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Aula Control', click: showWindow },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

// ------------------------------------------------------------ now playing
// What the system media session says is playing, with its cover (nowplaying.js; Windows only). It is only read while the page asks
// for it (the F75 Max's "Screen cover" setting), and the page is told only when the song, play / pause or the cover changes.
const nowPlaying = createNowPlaying({
  onChange: (info) => {
    if (win && !win.isDestroyed()) win.webContents.send('np:track', info);
  },
});

// ---------------------------------------------------------------- HID access

// Music rhythm (src/js/music-fx.js) listens to sound. That is allowed for this app's own window only, and only for sound: a request
// that also asks for the camera is refused. Nothing else is granted besides the keyboard (HID).
const isOwnPage = (wc) => !!win && !win.isDestroyed() && !!wc && wc === win.webContents;
const soundOnlyCheck = (details) => !!details && details.mediaType === 'audio';
const soundOnlyRequest = (details) => !!details && Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === 'audio');

// Electron 45 asks for screen capture (how "System sound" is read) as its own permission, `display-capture`. Windows only.
const loopbackOk = (wc, permission) => permission === 'display-capture' && process.platform === 'win32' && isOwnPage(wc);

function setupHidPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((wc, permission, _origin, details) => permission === 'hid' || loopbackOk(wc, permission) || (permission === 'media' && isOwnPage(wc) && soundOnlyCheck(details)));
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(permission === 'hid' || loopbackOk(wc, permission) || (permission === 'media' && isOwnPage(wc) && soundOnlyRequest(details))));
  // "System sound" for Music rhythm: the page asks for screen sharing with sound; it gets the loopback of what the computer plays
  // (Windows only) and throws the picture track away at once. Any other window, or any other system, is refused.
  if (typeof ses.setDisplayMediaRequestHandler === 'function') {
    ses.setDisplayMediaRequestHandler(
      (request, callback) => {
        const refuse = () => {
          try {
            callback({});
          } catch (_) {
            /* the request is already gone */
          }
        };
        const frame = request && request.frame;
        if (process.platform !== 'win32' || !frame || !win || win.isDestroyed() || frame !== win.webContents.mainFrame) return refuse();
        if (!desktopCapturer || typeof desktopCapturer.getSources !== 'function') return refuse();
        desktopCapturer
          .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
          .then((sources) => (sources && sources.length ? callback({ video: sources[0], audio: 'loopback' }) : refuse()))
          .catch(refuse);
      },
      { useSystemPicker: false }
    );
  }
  ses.setDevicePermissionHandler((details) => details.deviceType === 'hid' && isAulaHid(details.device));
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    const pick = (details.deviceList || []).find(isAulaHid);
    callback(pick ? pick.deviceId : undefined);
  });
}

// ------------------------------------------------------------------- power

// After Windows sleep or a screen unlock a USB keyboard link can come back dead without any plug event, and the
// dongle comes back before the keyboard does. The page cannot see power events, so tell it: it looks again at once
// and checks that the link still answers.
function watchPower() {
  for (const kind of ['resume', 'unlock-screen']) {
    powerMonitor.on(kind, () => {
      hostNote(`power: ${kind}`);
      if (win && !win.isDestroyed()) win.webContents.send('host:power', kind);
    });
  }
  for (const kind of ['suspend', 'lock-screen', 'on-ac', 'on-battery']) powerMonitor.on(kind, () => hostNote(`power: ${kind}`));
}

// ------------------------------------------------------------------- updates
// Asks GitHub for the latest release of the repository named in package.json ("aulaControl.updateRepo"). When it is newer
// than this version the page shows the update dialog. Only stable releases are offered unless the person switched on "Get beta
// updates" (settings.betaUpdates, off by default): without it a pre-release (beta) never shows an update icon or popup, not even
// to someone who runs a beta, who is still offered the final release (see updater.js). The installed Windows build downloads the installer and runs it;
// the portable file and other systems open the release page instead, because a running file cannot replace itself.

const UPDATE_REPO = updater.parseRepo(pkg.aulaControl && pkg.aulaControl.updateRepo);
const IS_PORTABLE = !!process.env.PORTABLE_EXECUTABLE_FILE;
const CAN_INSTALL = process.platform === 'win32' && !IS_PORTABLE;
const update = { info: null, dismissed: '', controller: null, ready: null }; // ready: the downloaded installer, { version, file }

const sendUpdate = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};
// What the page may see (never the download address).
const publicInfo = (i) => ({ version: i.version, current: i.current, notes: i.notes, mode: i.mode, size: i.asset ? i.asset.size : 0 });

async function checkUpdates(manual) {
  if (!UPDATE_REPO) return { status: 'off' };
  const r = await updater.checkForUpdate({ repo: UPDATE_REPO, current: app.getVersion(), installable: CAN_INSTALL, beta: !!settings.betaUpdates, fetch: net.fetch.bind(net) });
  if (r.status === 'error') return r;
  if (r.status === 'current') {
    update.info = null;
    sendUpdate('update:badge', null); // the header icon goes away
    return { status: 'current', current: app.getVersion() };
  }
  const first = !update.info || update.info.version !== r.info.version;
  update.info = r.info;
  sendUpdate('update:badge', publicInfo(r.info)); // the header icon stays until the app is updated, even after "Later"
  if (!manual && update.dismissed !== r.info.version) {
    sendUpdate('update:available', publicInfo(r.info));
    if (first && Notification.isSupported() && (!win || !win.isVisible())) {
      const n = new Notification({ title: 'Aula Control update', body: `Version ${r.info.version} is available.`, icon: ICON });
      n.on('click', showWindow);
      n.show();
    }
  }
  return { status: 'available', info: publicInfo(r.info) };
}

function autoCheckUpdates() {
  if (settings.autoUpdate) checkUpdates(false).catch(() => {});
}

/**
 * "Get beta updates" was switched on or off in Settings: look again at once, so the person does not wait for the next
 * check. A beta that was on offer goes away when betas are switched off, even if GitHub cannot be reached just now.
 * The popup comes only when automatic checks are on; otherwise just the header icon is updated.
 */
function betaChoiceChanged() {
  if (!settings.betaUpdates && update.info && update.info.prerelease) {
    update.info = null;
    sendUpdate('update:badge', null);
  }
  checkUpdates(!settings.autoUpdate).catch(() => {});
}

async function startUpdate() {
  const info = update.info;
  if (!info) return { ok: false, message: 'There is no update to install.' };
  if (info.mode === 'page') {
    shell.openExternal(info.page);
    return { ok: true, opened: true };
  }
  if (update.controller) return { ok: true };
  if (update.ready && update.ready.version === info.version && fs.existsSync(update.ready.file)) return { ok: true, ready: true }; // already downloaded
  const controller = new AbortController();
  update.controller = controller;
  const dir = path.join(app.getPath('temp'), 'aula-control-update');
  try {
    fs.rmSync(dir, { recursive: true, force: true }); // an older download that was never used
  } catch (_) {
    /* in use or missing: fine */
  }
  const dest = path.join(dir, `Aula-Control-Setup-${info.version}.exe`);
  (async () => {
    try {
      await updater.download({ asset: info.asset, dest, fetch: net.fetch.bind(net), signal: controller.signal, onProgress: (p) => sendUpdate('update:progress', p) });
      update.ready = { version: info.version, file: dest };
      sendUpdate('update:state', { state: 'ready' }); // the page asks "Install now?"; nothing is started until the person says yes
    } catch (err) {
      if (err && err.name === 'AbortError') sendUpdate('update:state', { state: 'cancelled' });
      else sendUpdate('update:state', { state: 'error', message: String((err && err.message) || err).slice(0, 200) });
    } finally {
      update.controller = null;
    }
  })();
  return { ok: true };
}

/** Runs the downloaded installer and closes the app so the installer can replace it. Only called after the person chose Install now. */
async function installUpdate() {
  const got = update.ready;
  if (!got || !fs.existsSync(got.file)) {
    update.ready = null;
    return { ok: false, message: 'The downloaded installer is no longer there. Download the update again.' };
  }
  sendUpdate('update:state', { state: 'installing' });
  await new Promise((r) => setTimeout(r, 900)); // long enough to read the message
  if (await shell.openPath(got.file)) return { ok: false, message: 'Windows could not start the installer.' };
  quitting = true; // the installer replaces the running app, so it must not hide in the tray instead
  setTimeout(() => app.quit(), 600);
  return { ok: true };
}

// ----------------------------------------------------------------------- IPC

function bluetoothBattery(pattern) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    const pat = String(pattern || 'AULA|F75|F87').slice(0, 64);
    try {
      new RegExp(pat);
    } catch (_) {
      return resolve(null);
    }
    // Windows publishes the Bluetooth battery level as a device property for devices that expose the standard service.
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      '$pat = $env:AULA_PATTERN',
      '$out = @()',
      'Get-PnpDevice -PresentOnly | Where-Object { $_.FriendlyName -match $pat } | ForEach-Object {',
      "  $p = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'",
      '  if ($p -and $null -ne $p.Data -and $p.Type -ne "Empty") {',
      '    $out += [pscustomobject]@{ name = $_.FriendlyName; level = [int]$p.Data }',
      '  }',
      '}',
      'if ($out.Count -gt 0) { $out | ConvertTo-Json -Compress }',
    ].join('\n');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 20000, env: { ...process.env, AULA_PATTERN: pat } },
      (err, stdout) => {
        if (err || !stdout || !stdout.trim()) return resolve(null);
        try {
          const parsed = JSON.parse(stdout.trim());
          const list = Array.isArray(parsed) ? parsed : [parsed];
          const hit = list.find((x) => Number.isFinite(x.level) && x.level >= 0 && x.level <= 100);
          resolve(hit ? { name: String(hit.name), level: hit.level } : null);
        } catch (_) {
          resolve(null);
        }
      },
    );
  });
}

function registerIpc() {
  ipcMain.handle('host:get-settings', () => publicSettings());
  ipcMain.handle('host:set-settings', (_e, patch) => {
    const allowed = ['closeToTray', 'openAtLogin', 'startMinimized', 'autoUpdate', 'betaUpdates'];
    const betaBefore = !!settings.betaUpdates;
    for (const k of allowed) if (typeof patch?.[k] === 'boolean') settings[k] = patch[k];
    saveSettings();
    applyLoginItem();
    if (!!settings.betaUpdates !== betaBefore) betaChoiceChanged();
    return publicSettings();
  });
  ipcMain.handle('host:version', () => app.getVersion());
  // The keyboards added by hand (the page registers them in its own table) and the file they are read from.
  ipcMain.handle('host:custom-devices', () => {
    const c = syncCustomDevices();
    return { devices: c.devices, problems: c.problems, file: customDevicesFile() };
  });
  // Opens custom-devices.json in the person's editor, creating an empty list first when there is none.
  ipcMain.handle('host:open-custom-devices', async () => {
    const file = customDevicesFile();
    try {
      if (!fs.existsSync(file)) fs.writeFileSync(file, '[\n]\n');
      const err = await shell.openPath(file);
      return { ok: !err, file, message: err || '' };
    } catch (err) {
      return { ok: false, file, message: err.message };
    }
  });
  // null: nothing to show. { retry: true }: GitHub could not be reached just now (the page asks again a little later).
  // Otherwise { version, blocks }: the release text of this version, as blocks the page draws.
  ipcMain.handle('host:whats-new', async () => {
    const state = whatsNewState;
    if (!state) return null;
    const version = app.getVersion();
    if (!state.blocks) {
      const r = UPDATE_REPO ? await updater.fetchReleaseNotes({ repo: UPDATE_REPO, version, fetch: net.fetch.bind(net) }) : { status: 'none' };
      if (whatsNewState !== state) return null; // seen or dismissed while the text was being fetched
      if (r.status === 'error') return { retry: true };
      state.blocks = r.status === 'ok' ? whatsNew.blocks(whatsNew.stripTitle(r.notes, version)) : [];
    }
    if (!state.blocks.length) {
      whatsNewState = null;
      recordRunVersion(); // nothing is written on the release page: nothing to announce
      return null;
    }
    return { version, blocks: state.blocks };
  });
  ipcMain.on('host:whats-new-seen', () => {
    if (!whatsNewState) return;
    whatsNewState = null;
    recordRunVersion();
  });
  // The Support menu sends only the id of a link; the address comes from the list in src/js/support-links.js, so the page
  // cannot make the app open anything else. https: opens the browser and mailto: the mail app.
  ipcMain.handle('host:open-support', async (_e, id) => {
    const link = supportLinks.find(id);
    if (!link) return false;
    try {
      await shell.openExternal(link.url);
      return true;
    } catch (_) {
      return false;
    }
  });

  // Preset backgrounds: the pictures in src/img/backgrounds (inside the app package once it is built). Only file names go
  // to the page; it builds the address itself, and only for names that pass the same check.
  ipcMain.handle('host:list-backgrounds', () => {
    try {
      return bgLib.presetNames(fs.readdirSync(path.join(__dirname, 'src', 'img', 'backgrounds')));
    } catch (_) {
      return [];
    }
  });

  // A preset picture as a data: address. The GPU glass (src/js/glass-gpu.js) reads the picture into WebGL, which refuses a file: picture
  // (another origin); a data: address it accepts. Only a name from the presets folder is read, never a path from the page.
  ipcMain.handle('host:bg-image-data', (e, name) => {
    try {
      const dir = path.join(__dirname, 'src', 'img', 'backgrounds');
      const ok = bgLib.presetNames(fs.readdirSync(dir));
      if (typeof name !== 'string' || !ok.includes(name)) return '';
      const ext = path.extname(name).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return `data:${mime};base64,${fs.readFileSync(path.join(dir, name)).toString('base64')}`;
    } catch (_) {
      return '';
    }
  });

  // Picture and video backgrounds (live wallpapers). The page never sends a path: the person picks the file in a dialog opened here, it is
  // copied into the app's own folder (bgvideo.js) and only its new name goes back. The page asks for the folder's address once,
  // before it draws (preload.js), and builds the address of the video from it, only for names that pass the same check.
  ipcMain.on('host:bg-video-base', (e) => {
    try {
      e.returnValue = pathToFileURL(bgVideoDir()).href.replace(/\/?$/, '/');
    } catch (_) {
      e.returnValue = '';
    }
  });
  // One dialog for both kinds: a still picture comes back as its bytes (the page shrinks and keeps it like before), a video or an
  // animated GIF is copied into the app's folder and only its new name comes back. Either way the page gets no path.
  ipcMain.handle('host:pick-bg', async () => {
    if (!win || bgVideoBusy) return { ok: false, canceled: true };
    bgVideoBusy = true;
    try {
      const res = await dialog.showOpenDialog(win, {
        title: 'Choose a background picture or video',
        properties: ['openFile'],
        filters: [
          { name: 'Pictures, videos and animated GIFs', extensions: [...bgLib.IMAGE_EXTENSIONS, ...bgLib.VIDEO_EXTENSIONS] },
          { name: 'Pictures', extensions: bgLib.IMAGE_EXTENSIONS },
          { name: 'Videos and animated GIFs', extensions: bgLib.VIDEO_EXTENSIONS },
        ],
      });
      if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
      const file = res.filePaths[0];
      if (bgLib.isImageFileName(path.basename(file))) {
        const img = await bgVideo.readImage(file);
        return img.ok ? { ok: true, kind: 'image', type: img.type, data: img.data } : img;
      }
      const vid = await bgVideo.importVideo(file, bgVideoDir());
      return vid.ok ? { ok: true, kind: 'video', name: vid.name } : vid;
    } catch (_) {
      return { ok: false, error: 'Could not use that file.' };
    } finally {
      bgVideoBusy = false;
    }
  });
  // A picture the page already shrunk (WebP bytes) is kept as a file, so it can be offered again among the recently used backgrounds.
  // Only the new name goes back. The page can later ask for the picture by that name; no path is ever sent either way.
  ipcMain.handle('host:save-bg-picture', async (_e, bytes) => {
    try {
      return await bgVideo.savePicture(bytes, bgVideoDir());
    } catch (_) {
      return { ok: false, error: 'Could not keep that picture.' };
    }
  });
  ipcMain.handle('host:read-bg-picture', async (_e, name) => {
    try {
      return await bgVideo.readPicture(name, bgVideoDir());
    } catch (_) {
      return { ok: false, error: 'Could not open that picture.' };
    }
  });
  // Deletes the kept files (videos, GIFs, pictures) except the ones the page still wants: a name or a list of names ('' = none). Best
  // effort; the next start does it again.
  ipcMain.handle('host:tidy-bg-video', async (_e, keep) => {
    const list = (Array.isArray(keep) ? keep : [keep]).filter((n) => bgLib.isRecentName(n));
    await bgVideo.tidy(bgVideoDir(), list);
    return true;
  });

  // Updates. The page only ever sees the version, the release notes and what kind of update it is.
  ipcMain.handle('update:info', () => ({ enabled: !!UPDATE_REPO, current: app.getVersion(), portable: IS_PORTABLE }));
  ipcMain.handle('update:latest', () => (update.info ? publicInfo(update.info) : null)); // for the header icon: not hidden by "Later"
  ipcMain.handle('update:pending', () => (update.info && update.dismissed !== update.info.version ? publicInfo(update.info) : null));
  ipcMain.handle('update:check', () => checkUpdates(true));
  ipcMain.handle('update:start', () => startUpdate());
  ipcMain.handle('update:install', () => installUpdate());
  ipcMain.on('update:cancel', () => {
    if (update.controller) update.controller.abort();
  });
  ipcMain.on('update:dismiss', () => {
    if (update.info) update.dismissed = update.info.version;
  });

  // Remembered data. The page reads it once, synchronously, before it draws, then sends each change here.
  ipcMain.on('host:mem-load', (e) => {
    e.returnValue = loadMemory();
  });
  ipcMain.on('host:mem-set', (_e, key, value) => {
    if (!memoryKeyOk(key) || typeof value !== 'string' || value.length > 2 * 1024 * 1024) return;
    loadMemory()[key] = value;
    saveMemory();
  });
  ipcMain.on('host:mem-remove', (_e, key) => {
    if (!memoryKeyOk(key)) return;
    delete loadMemory()[key];
    saveMemory();
  });

  // Traffic recorder. Only the app's own window may use these; the official driver's page has two channels of its own (below).
  const fromApp = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;
  ipcMain.on('capture:append', (e, records) => {
    if (!fromApp(e) || !Array.isArray(records)) return;
    const clean = [];
    for (const r of records.slice(0, 2000)) {
      const c = captureFmt.sanitize(r, 'app');
      if (c) clean.push(c);
    }
    captureWrite(clean);
  });
  ipcMain.handle('capture:status', (e) => (fromApp(e) ? captureStatus() : null));
  ipcMain.handle('capture:set', (e, patch) => {
    if (!fromApp(e)) return null;
    if (typeof patch?.passive === 'boolean' && patch.passive !== settings.capturePassive) {
      settings.capturePassive = patch.passive;
      hostNote(`listening on every AULA interface switched ${patch.passive ? 'on' : 'off'}`);
    }
    if (typeof patch?.on === 'boolean' && patch.on !== settings.captureOn) {
      if (!patch.on) hostNote('recording switched off');
      settings.captureOn = patch.on;
      if (patch.on && capStore) {
        capStore.begin();
        hostNote('recording switched on');
      }
    }
    saveSettings();
    return captureStatus();
  });
  ipcMain.handle('capture:tail', (e, n) => (fromApp(e) && capStore ? capStore.tail(Math.max(10, Math.min(2000, Number(n) || 300))) : ''));
  ipcMain.handle('capture:open-folder', async (e) => {
    if (!fromApp(e)) return false;
    try {
      fs.mkdirSync(captureDir(), { recursive: true });
      return !(await shell.openPath(captureDir()));
    } catch (_) {
      return false;
    }
  });
  // One file of this run (every part joined, the end of it when it is very big), for sending to a developer.
  ipcMain.handle('capture:save-copy', async (e) => {
    if (!fromApp(e) || !capStore) return false;
    const res = await dialog.showSaveDialog(win, { defaultPath: `aula-traffic-capture-${new Date().toISOString().slice(0, 10)}.txt` });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, capStore.readSession());
    return true;
  });
  ipcMain.handle('capture:clear-old', (e) => (fromApp(e) && capStore ? capStore.clearOld() : 0));
  ipcMain.handle('capture:official-open', (e) => {
    if (!fromApp(e) || !official) return { ok: false };
    return official.open();
  });
  ipcMain.on('capture:official-close', (e) => {
    if (fromApp(e) && official) official.close();
  });
  ipcMain.on('capture:official-record', (e, rec) => {
    if (official) official.accept(e.sender, rec);
  });
  ipcMain.on('capture:hook-source', (e) => {
    e.returnValue = official && official.isSender(e.sender) ? official.hookSource() : '';
  });

  // Caption buttons are drawn by the page, so the page asks us to act on the window.
  ipcMain.handle('host:win-state', () => winState());
  ipcMain.handle('host:shown', () => windowShown());
  ipcMain.on('host:win-control', (_e, action) => {
    if (!win || win.isDestroyed()) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'toggle-maximize') (win.isMaximized() ? win.unmaximize() : win.maximize());
    else if (action === 'close') win.close(); // still honours "close to tray"
  });
  // The page draws its own theme; this only makes the parts Windows draws (file dialogs, the tray menu) match it, and
  // keeps the page's prefers-color-scheme in step when the choice is 'system'. The page sends it on every start.
  ipcMain.on('host:theme', (_e, pref) => {
    if (pref === 'dark' || pref === 'light' || pref === 'system') nativeTheme.themeSource = pref;
  });
  // Frosted window background. The page asks once, before it draws, whether it is available, then says when to switch.
  ipcMain.on('host:frost-info', (e) => {
    e.returnValue = { supported: FROST_OK };
  });
  ipcMain.on('host:frost', (_e, on) => {
    if (typeof on === 'boolean') setFrost(on);
  });
  ipcMain.handle('host:bt-battery', (_e, pattern) => bluetoothBattery(pattern));
  // Seconds since anyone last touched the keyboard or mouse. The page stops asking the keyboard questions while this is high,
  // so the keyboard's own sleep timer is not restarted by the app's regular battery and lighting reads.
  ipcMain.handle('host:idle', () => {
    try {
      return powerMonitor.getSystemIdleTime();
    } catch (_) {
      return 0;
    }
  });
  ipcMain.handle('np:start', () => ({ supported: nowPlaying.start(), current: nowPlaying.current() }));
  ipcMain.handle('np:stop', () => {
    nowPlaying.stop();
    return true;
  });
  ipcMain.handle('np:current', () => ({ supported: nowPlaying.supported, current: nowPlaying.current() }));

  ipcMain.on('host:tray', (_e, text) => {
    if (!tray) return;
    // The second line is what the app costs right now, measured by Electron (all of its processes, averaged since the last
    // time the tooltip was set). Hover the tray icon to read it.
    let line = '';
    try {
      line = usageLine(app.getAppMetrics(), os.cpus().length, os.totalmem());
    } catch (_) {
      line = '';
    }
    const head = String(text || 'Aula Control').slice(0, 60);
    tray.setToolTip(line ? `${head}\n${line}` : head);
  });
  ipcMain.on('host:notify', (_e, { title, body }) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: String(title || '').slice(0, 80), body: String(body || '').slice(0, 200), icon: ICON });
    n.on('click', showWindow);
    n.show();
  });

  // Text (a log, a backup) or, with `base64`, a file that is not text (the screen editor's GIF).
  ipcMain.handle('host:save-file', async (_e, { name, text, base64 }) => {
    if (!win) return false;
    const binary = typeof base64 === 'string';
    if (binary && base64.length > 32 * 1024 * 1024) return false; // a GIF of the keyboard's screen is about a megabyte at the most
    const res = await dialog.showSaveDialog(win, { defaultPath: String(name || 'aula-export.txt') });
    if (res.canceled || !res.filePath) return false;
    if (binary) fs.writeFileSync(res.filePath, Buffer.from(base64, 'base64'));
    else fs.writeFileSync(res.filePath, String(text ?? ''), 'utf8');
    return true;
  });
  ipcMain.handle('host:open-file', async () => {
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (res.canceled || !res.filePaths[0]) return null;
    const stat = fs.statSync(res.filePaths[0]);
    if (stat.size > 1024 * 1024) return null;
    return fs.readFileSync(res.filePaths[0], 'utf8');
  });
}

// ----------------------------------------------------------------- lifecycle

app.on('second-instance', () => {
  hostNote('a second copy of the app was started; its window was brought forward instead');
  showWindow();
});
app.on('before-quit', () => {
  quitting = true;
  nowPlaying.stop();
  if (capStore) {
    hostNote('Aula Control is quitting');
    capStore.close();
  }
});

if (gotLock) app.whenReady().then(() => {
  app.setAppUserModelId('com.aulacontrol.app');
  Menu.setApplicationMenu(null); // no default menu, so Ctrl+R / F5 reach the app's own Refresh instead of reloading the window
  loadSettings();
  captureStart();
  prepareWhatsNew();
  tidyBgVideos();
  applyLoginItem();
  setupHidPermissions();
  watchPower();
  registerIpc();
  createTray();
  createWindow();
  setTimeout(autoCheckUpdates, 4 * 1000); // every start of the app, a few seconds in so the window and the keyboard connection come up first
  setInterval(autoCheckUpdates, 6 * 60 * 60 * 1000);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// With "keep running in the tray" on, closing only hides the window, so this fires only when the window
// really closed: the setting is off (or there is no tray). Either way the app should end, not linger.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
