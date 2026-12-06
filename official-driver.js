'use strict';

/*
 * A window that opens AULA's own web driver (hub.aulacn.com) and records everything it sends to the keyboard and everything the
 * keyboard answers, byte for byte, into the same capture file as the app's own traffic (main process only).
 *
 * Why a window of its own: the web driver talks to the keyboard with WebHID, like this app. A web page inside this app can be
 * watched from the inside (src/js/hid-tap.js is put into the page before any of its scripts run), which is the only way to see what
 * ANOTHER program sends: Windows gives no program a view of what a different program writes to a keyboard. What a native
 * AULA program sends cannot be seen this way; the passive listener in the app's own window still sees what the keyboard answers it.
 *
 * What the page may do: only talk to AULA keyboards (never another HID device), only be navigated within aulacn.com, never open
 * another window. It keeps its own cookies and storage (a session of its own), apart from the app's. The preload gives the page
 * nothing to call: the tap's sink is handed into the page's world as a closure that nothing in the page can reach.
 */

const path = require('node:path');
const { install } = require('./src/js/hid-tap.js');
const fmt = require('./src/js/capture-format.js');

const HUB_URL = 'https://hub.aulacn.com/home';
const PARTITION = 'persist:aula-official';
const BURST_LIMIT = 4000; // records the page may add per second; more are dropped (and counted)

const hostOk = (h) => h === 'aulacn.com' || h.endsWith('.aulacn.com');
/** Only https pages of aulacn.com. */
function isHubUrl(u) {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' && hostOk(x.hostname);
  } catch (_) {
    return false;
  }
}

/** The text of the tap's install function: what the preload runs in the page's own world. */
const hookSource = () => install.toString();

const FAIL_PAGE = (why) =>
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><title>AULA official driver</title><body style="font:15px system-ui;background:#14161f;color:#e8eaf2;padding:40px;line-height:1.5"><h2>Could not open the AULA web driver</h2><p>${String(why).replace(/[<>&]/g, '')}</p><p>Check the internet connection, then close this window and open it again from Settings, Debugging, Traffic recorder.</p>`,
  );

/**
 * @param o.electron     { BrowserWindow, session, dialog }
 * @param o.isAulaHid    (device) => bool, the same test the app's own window uses
 * @param o.write        (record) => void, gets every clean record (the page's, and the host's own notes)
 * @param o.onState      ({ open }) => void
 * @param o.preload      absolute path of official-preload.js
 * @param o.icon         window icon
 */
function createOfficialDriver(o) {
  const { BrowserWindow, session, dialog } = o.electron;
  let win = null;
  let wcId = null;
  let prepared = false;
  let windowStart = 0;
  let count = 0;
  let dropped = 0;

  function note(x) {
    o.write({ k: 'note', src: 'host', t: Date.now(), x });
  }

  function prepareSession() {
    const ses = session.fromPartition(PARTITION);
    if (prepared) return ses;
    prepared = true;
    ses.setPermissionCheckHandler((_wc, permission, origin) => permission === 'hid' && isHubUrl(origin));
    ses.setPermissionRequestHandler((_wc, permission, cb, details) => cb(permission === 'hid' && isHubUrl(details && details.requestingUrl)));
    ses.setDevicePermissionHandler((d) => d.deviceType === 'hid' && isHubUrl(d.origin) && !!o.isAulaHid(d.device));
    ses.on('select-hid-device', (event, details, callback) => {
      event.preventDefault();
      const list = (details.deviceList || []).filter(o.isAulaHid);
      const ids = new Map();
      for (const d of list) {
        const k = `${d.vendorId}:${d.productId}`;
        if (!ids.has(k)) ids.set(k, d);
      }
      if (ids.size <= 1) return callback(list[0] ? list[0].deviceId : undefined);
      // Two links of the keyboard are plugged in at once (the cable and the dongle): ask which one the driver should use.
      const options = [...ids.values()].slice(0, 6);
      const hex = (n) => n.toString(16).padStart(4, '0');
      Promise.resolve(
        dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
          type: 'question',
          message: 'Which keyboard link should the AULA driver use?',
          detail: 'The recording follows whichever one you pick.',
          buttons: [...options.map((d) => `${d.name || 'AULA keyboard'} (${hex(d.vendorId)}:${hex(d.productId)})`), 'Cancel'],
          cancelId: options.length,
        }),
      )
        .then((r) => callback(r.response < options.length ? options[r.response].deviceId : undefined))
        .catch(() => callback(undefined));
    });
    return ses;
  }

  function isOpen() {
    return !!win && !win.isDestroyed();
  }

  function open() {
    if (isOpen()) {
      win.show();
      win.focus();
      return { ok: true, already: true };
    }
    const ses = prepareSession();
    win = new BrowserWindow({
      width: 1180,
      height: 820,
      minWidth: 900,
      minHeight: 600,
      title: 'AULA official driver - Aula Control is recording what it sends',
      icon: o.icon,
      autoHideMenuBar: true,
      backgroundColor: '#14161f',
      webPreferences: {
        session: ses,
        preload: o.preload || path.join(__dirname, 'official-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false, // keep recording while another window is in front
        spellcheck: false,
      },
    });
    const wc = win.webContents;
    wcId = wc.id;
    try {
      // Some sites refuse a browser that says "Electron". This one is Chromium all the same.
      wc.setUserAgent(wc.getUserAgent().replace(/\s*Electron\/\S+/i, '').replace(/\s*aula-control\/\S+/i, ''));
    } catch (_) {
      /* the default user agent is fine */
    }
    win.setMenuBarVisibility(false);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e, url) => {
      if (!isHubUrl(url) && !String(url).startsWith('data:')) e.preventDefault();
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
      if (isMain && code !== -3) wc.loadURL(FAIL_PAGE(`${desc} (${code})`)).catch(() => {});
    });
    win.on('closed', () => {
      win = null;
      wcId = null;
      note('official driver window closed');
      o.onState({ open: false });
    });
    note(`official driver window opened: ${HUB_URL}`);
    o.onState({ open: true });
    wc.loadURL(HUB_URL).catch(() => {});
    return { ok: true };
  }

  function close() {
    if (isOpen()) win.close();
  }

  /** Is this webContents the official driver's page? Only it may read the hook or send records. */
  const isSender = (sender) => !!sender && wcId !== null && sender.id === wcId;

  /** A record from the page: checked, rate limited, marked as coming from the official driver. */
  function accept(sender, rec) {
    if (!isSender(sender)) return false;
    const now = Date.now();
    if (now - windowStart >= 1000) {
      if (dropped) note(`${dropped} records from the official driver page were dropped (too many at once)`);
      windowStart = now;
      count = 0;
      dropped = 0;
    }
    if (++count > BURST_LIMIT) {
      dropped++;
      return false;
    }
    const clean = fmt.sanitize(rec, 'official');
    if (!clean) return false;
    clean.src = 'official'; // whatever the page claims
    o.write(clean);
    return true;
  }

  return { open, close, isOpen, isSender, accept, hookSource, note };
}

module.exports = { createOfficialDriver, isHubUrl, hookSource, HUB_URL, PARTITION };
