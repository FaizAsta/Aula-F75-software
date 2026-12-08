/*
 * Keyboard session: finds the keyboard, reads its settings into an editable copy,
 * tracks what changed, writes it back (and reads it again to prove it stuck),
 * and polls the battery. Knows nothing about the DOM.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./protocol.js'), require('./transport.js'), require('./codes.js'));
  else root.AulaEngine = factory(root.AulaProtocol, root.AulaTransport, root.AulaCodes);
})(typeof self !== 'undefined' ? self : globalThis, function (P, T, CODES) {
  'use strict';

  const { Emitter, Transport, FeatureTransport, CommError, sleep, hex, withTimeout } = T;

  const BLOCKS = {
    led: { get: P.CMD.GET_LED, set: P.CMD.SET_LED },
    rgb: { get: P.CMD.GET_RGBTAB, set: P.CMD.SET_RGBTAB },
    colors: { get: P.CMD.GET_COLORS, set: P.CMD.SET_COLORS },
  };
  const ORDER = ['led', 'rgb', 'colors'];
  const KEY = { backup: 'aula.backup.first', history: 'aula.battery.history', keep: 'aula.keep.settings', keepOn: 'aula.keep.optin', brightMax: 'aula.bright.max', lowLight: 'aula.lowlight.saved', lastColors: 'aula.perkey.last', lastSent: 'aula.perkey.sent', perKeyDim: 'aula.perkey.dim' };
  // The low-battery light: the Breathing effect, first palette colour set to red, at half of the keyboard's brightness levels.
  const LOW_LIGHT = { mode: 2, colour: [255, 0, 0], brightness: 0.5, speed: 2 };
  const WAKE_HINT = 'Waking the keyboard. Press any key on it if it stays asleep.';
  const wakeDetail = (n, of) => `Waking the keyboard (attempt ${n} of ${of}). Press any key on it if it stays asleep.`;
  const LOG_LIMIT = 400;
  const HISTORY_LIMIT = 2000;

  const clone = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.slice()]));

  /** `fresh` with every byte the user changed (cur differs from last-read) laid over it. */
  function mergeEdits(fresh, last, cur) {
    const out = fresh.slice();
    if (!last || last.length !== cur.length) return cur.slice();
    for (let i = 0; i < cur.length; i++) if (cur[i] !== last[i]) out[i] = cur[i];
    return out;
  }

  /**
   * The offsets a write means to change: where `out` (what is sent) differs from `pre` (what the keyboard held just
   * before). `skip` is an offset that is never compared (the apply flag, which the firmware sets itself). When `pre` is
   * unusable every offset counts, so the check is never weaker than "the whole block".
   */
  function changedOffsets(pre, out, skip = -1) {
    const idx = [];
    const all = !pre || pre.length !== out.length;
    for (let i = 0; i < out.length; i++) if (i !== skip && (all || pre[i] !== out[i])) idx.push(i);
    return idx;
  }

  /** Does `got` hold, at every offset in `idx`, what `out` has? A block of another length never does. */
  function holdsChanges(got, out, idx) {
    if (!got || got.length !== out.length) return false;
    for (const i of idx) if (got[i] !== out[i]) return false;
    return true;
  }

  /**
   * Over the 2.4G dongle GET_ONLINE says whether the keyboard is awake and linked. Over the USB-C cable the
   * keyboard is always attached and that query only describes the wireless link, so it answers 0 even while the
   * keyboard is working normally. Trusting it there made a perfectly good cable connection look "asleep".
   */
  const usesOnlineFlag = (mode) => mode === 'dongle' || mode === 'demo';

  /** The blocks of `src` that were really read from the keyboard on this link (`readable[k]` is true), as a new object. */
  function readableOnly(src, readable) {
    const out = {};
    for (const k of ORDER) if (src[k] && readable[k]) out[k] = src[k];
    return out;
  }

  function memoryStorage() {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => void m.set(k, String(v)),
      removeItem: (k) => void m.delete(k),
    };
  }

  function defaultStorage() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.getItem('aula.probe');
        return localStorage;
      }
    } catch (_) {
      /* storage can be unavailable; fall through */
    }
    return memoryStorage();
  }

  class Session extends Emitter {
    /**
     * @param opts.discover  async () => [{ io, meta: { mode, label, supported? } }]
     * @param opts.storage   localStorage-like (defaults to localStorage or memory)
     * @param opts.pollMs    battery poll interval while running on the battery
     * @param opts.chargePollMs  battery poll interval while the keyboard is charging (the level is moving, so ask more often)
     */
    constructor(opts = {}) {
      super();
      this.storage = opts.storage || defaultStorage();
      this.discover = opts.discover || null;
      this.pollMs = opts.pollMs ?? 15000;
      this.chargePollMs = opts.chargePollMs ?? 5000;
      this.transportTimeout = opts.transportTimeout ?? 1000;
      this.ioTimeoutMs = opts.ioTimeoutMs ?? 4000; // longest the app waits for Windows to open, close or write to a HID device
      this.connectRounds = opts.connectRounds ?? 3; // how many times a connect closes, reopens and asks again before it reports an error
      this.retryGapMs = opts.retryGapMs ?? 350; // pause before a retry round (grows with each round)
      this.tickMs = opts.tickMs ?? 2000; // health-check interval while a link is up
      this.syncMs = opts.syncMs ?? 8000; // how often the lighting block is re-read to notice changes made on the keyboard itself
      // The keyboard's own sleep timer ("Lights turn off after") counts from the last thing that happened to it, and the app's
      // regular questions (battery, lighting block) are things that happen to it. So while nobody has touched the computer for
      // quietAfterSec seconds the app stops asking, apart from one slow look every quietPollMs so the battery stays current.
      // idleSeconds is an optional function (sync or async) that returns the seconds since the last keyboard or mouse input.
      this.idleSeconds = opts.idleSeconds ?? null;
      this.quietAfterSec = opts.quietAfterSec ?? 20;
      this.quietPollMs = opts.quietPollMs ?? 5 * 60 * 1000;
      // While the app is not the window being used (a game is in front, or the window is hidden in the tray) it sends the
      // keyboard nothing, so its questions can never delay a key press. One look every awayPollMs keeps the battery roughly
      // current; the first tick after the window is focused again reads everything at once.
      // isAway is an optional function (sync) that returns true while the app does not have focus.
      this.isAway = opts.isAway ?? null;
      this.awayPollMs = opts.awayPollMs ?? 10 * 60 * 1000;
      this._awaySince = 0;
      this._lastAwayPoll = 0;
      this._quietSince = 0;
      this._lastQuietPoll = 0;
      // After a write the block is read back to check it stuck. A keyboard (the 2.4G dongle especially) can take a moment to
      // show a new config, so a read that still shows the old one is asked again after each of these pauses (ms) before the
      // write is called a failure. A read that already matches ends the wait at once.
      this.verifyDelays = opts.verifyDelays ?? [0, 150, 250, 400, 600, 800];
      // A keyboard that has only just switched on can ignore writes for a moment, so a restore that was not kept is tried again
      // after each of these pauses (ms), then given up. Each entry is one more try.
      this.restoreRetryMs = opts.restoreRetryMs ?? [4000, 10000, 25000];

      this.brightMax = this._loadBrightMax(); // how many brightness levels the app offers; starts at the full 9 (0..9) unless the person chose fewer, and grows when the keyboard reports more
      // Who dims the per-key colours: 'keyboard' (the default) sends them at full strength and lets the keyboard apply its own brightness
      // byte, which is what its Fn keys change too, so the keys and the app always agree; 'app' dims the colours it sends and leaves the
      // byte as a label (see _perKeyShare).
      this.perKeyDim = this._loadPerKeyDim();

      this.productName = ''; // USB product name of the connected interface; a hint at the model
      this.status = 'idle'; // idle | searching | connecting | reading | ready | asleep | unsupported | error
      this.statusDetail = '';
      this.mode = null; // dongle | wired | demo | unknown
      this.iface = null;
      this.candidates = [];

      this.transport = null;
      this.io = null;
      this.cur = null;
      this.dev0 = null;
      // Which blocks were really read from the keyboard on this link. The USB-C cable may not hand over the palette or the
      // per-key colours; those are then stand-ins (never written unless the user edits them, never remembered, never verified).
      this.readable = { led: true, rgb: true, colors: true };
      // The per-key colours as the person painted them (full strength) and the dimmed copy that went to the keyboard with them. The
      // keyboard ignores the per-key brightness byte, so the app dims the colours it sends (see _perKeyShare). The cable may also not
      // let the app read the colours back; then these are all it has. A read that equals `_lastSent` is the app's own write, so the
      // full-strength colours behind it are known.
      this._lastColors = null;
      this._lastSent = null;
      this.link = null; // 'feature' for the USB-C cable's feature reports, 'output' for the 20-byte reports, 'demo'

      this.battery = { percent: null, at: 0, source: null };
      this._rose = 0; // when a reading last went up against the one before it (0 = it has not, or it has gone down since)
      this.cablePlugged = false; // the keyboard's USB-C cable is plugged in (its interface is on the bus), whatever link is in use
      this._lastCableLook = 0; // when the device list was last checked for the cable by the watchdog
      this._lastStatusHex = ''; // the last raw GET_STATUS bytes, kept in the log so a charging flag can be found
      this._fullArmed = true; // the "fully charged" event fires once per charge, and re-arms when the level falls back
      this.history = this._loadHistory();
      this._lowLight = this._loadLowLight(); // { saved, at } while the red low-battery light is on the keyboard; saved = the lighting to put back
      this._lowBusy = false;
      this.logLines = [];

      this.ifaceId = null;
      this._fails = 0;
      this._batFails = 0;
      this._connecting = false;
      this._connectRun = null; // promise of the connect that is running, so a user's click can join it instead of being dropped
      this._quietRun = true; // true while the running connect should not touch the status (background looks)
      this._checking = false;
      this._closing = Promise.resolve(); // resolves when the last link has really released its HID device
      this._errTicks = 0;
      this.giveUpMs = opts.giveUpMs ?? 15000; // how long the app keeps showing "connecting" before it shows an error
      this._tryingSince = 0; // when this stretch of trying to reach the keyboard began (0 = not trying)
      this._graceTimer = null;
      this._errGap = 1; // ticks to wait between quiet restarts while the link is up but silent (grows, resets on any sign of life)
      this._probes = new Set(); // transports being probed right now, so poke() can reach them
      this._lastCross = 0;
      this._lastRescan = 0;
      this._rescanGap = 8000; // how long to wait between looks at what is plugged in while the keyboard is asleep (grows while nothing changes)
      this._recheck = false; // a wake event arrived while a check was already running
      this._again = false; // a USB change arrived while a connect was running
      this._watchTimer = null;
      this._watchKick = null;
      this._flagLink = true; // true when GET_ONLINE is the awake/asleep signal on the current link
      this._applying = false;
      this._timer = null;
      this._wakeTimer = null;
      this._wakeSeen = false; // the keyboard said it came online while this app still showed it as awake (see checkOnline)
      this._restoreTimer = null;
      this._restoreTry = 0;
      this._lastSync = 0;
      this._syncHits = [];
      this._syncOff = false;
      this._restoring = false;
      // The keyboard tells the host when it has saved something (its own keys changed the lighting, or our commit was kept): the same
      // 13 0a ... 07 packet as the echo of a commit. These settle the look at it, wait out the keyboard's flash write, and tell an
      // echo of our own commit from a real change (see _onEvent).
      this.noticeSettleMs = opts.noticeSettleMs ?? 900;
      this.echoWindowMs = opts.echoWindowMs ?? 2500;
      this._noticeTimer = null;
      this._echoUntil = 0; // until when a notice may be the echo of our own commit
      this._echoSeen = true;
      this._heals = []; // when the per-key colours were last put back after the keyboard blanked them (a cap against a ping-pong)
      this._healRun = null;
    }

    // ------------------------------------------------------------ status

    _setStatus(status, detail = '') {
      if (status === 'ready') {
        this._rescanGap = 8000;
        this._tryingSince = 0;
      }
      if (status === 'idle' || status === 'asleep') this._tryingSince = 0;
      this.status = status;
      this.statusDetail = detail;
      clearTimeout(this._graceTimer);
      this._graceTimer = null;
      // While the app is still within its first stretch of trying, an error is not shown (see `settling`); say so
      // again the moment that time is up, so the screen can switch to the error.
      if (status === 'error' && this.settling) {
        const left = this._tryingSince + this.giveUpMs - Date.now();
        this._graceTimer = setTimeout(() => {
          this._graceTimer = null;
          if (this.status === 'error') this.emit('status', { status: 'error', detail: this.statusDetail });
        }, Math.max(0, left) + 20);
        if (this._graceTimer.unref) this._graceTimer.unref();
      }
      this.emit('status', { status, detail });
    }

    /**
     * True while the status is 'error' but the app has not been trying for long yet (`giveUpMs`) and is still retrying
     * in the background. The screen shows "connecting" for that time and only then the error. A failure that has
     * nothing to do with connecting (a refresh that failed on a working link) has no trying stretch and shows at once.
     */
    get settling() {
      return this.status === 'error' && this._tryingSince > 0 && Date.now() - this._tryingSince < this.giveUpMs;
    }

    /** Starts the clock again: something changed (a device was plugged in, the PC woke up), so give it a fresh chance. */
    restartGrace() {
      if (this.ready) return;
      this._tryingSince = Date.now();
      if (this.status === 'error') this._setStatus('error', this.statusDetail);
    }

    get connected() {
      return !!this.transport;
    }

    /** True while the keyboard is talking over the USB-C cable (which has no battery report). */
    get onCable() {
      return !!this.transport && this.mode === 'wired';
    }

    /**
     * True while the keyboard is charging. On the cable that follows from the link alone: it charges from the cable whether
     * or not the cable can say how full it is. On any other link it follows from the readings: the level went up within the
     * last 15 minutes and has not gone down since (a keyboard on the dongle that is charging through its cable).
     */
    get charging() {
      if (this.onCable) return true;
      if (!this.transport) return false;
      if (this.mode === 'demo') return false;
      // Wireless link (2.4G dongle) with the cable plugged in: the keyboard is charging right now. This is the live signal;
      // the rising level below is only the fallback for when the cable's interface is not on the bus.
      if (this.cablePlugged) return true;
      return this._rose > 0 && Date.now() - this._rose < 15 * 60 * 1000;
    }

    /**
     * Notes whether the keyboard's USB-C cable is on the bus, from a device list that was just read (nothing is opened or
     * sent). The cable shows up as its own USB interface the moment it is plugged in, even while the keyboard is
     * working through the 2.4G dongle, so this is what makes the charging bolt appear at once instead of after the
     * battery level has been seen to rise. Tells the screen when it changes.
     */
    _noteCable(list) {
      const plugged = (list || []).some((c) => c.meta && c.meta.mode === 'wired' && c.meta.supported !== false);
      if (plugged === this.cablePlugged) return false;
      this.cablePlugged = plugged;
      this._note(plugged ? 'USB-C cable plugged in: the keyboard is charging' : 'USB-C cable unplugged');
      this.emit('change');
      this.emit('battery', this.battery);
      return true;
    }

    /** Checks the device list for the cable, at most every 4 s. Used by the watchdog as a safety net for a missed plug event. */
    async _lookForCable() {
      if (!this.discover || this.onCable || this.mode === 'demo') return;
      if (Date.now() - this._lastCableLook < 4000) return;
      this._lastCableLook = Date.now();
      const list = await this.discover().catch(() => null);
      if (list) this._noteCable(list);
    }

    /** True while a connect pass is running (also the quiet ones the watchdog starts). */
    get connecting() {
      return this._connecting;
    }

    get ready() {
      return this.status === 'ready' && !!this.cur;
    }

    /** The blocks the keyboard did not hand over on this link (see `readable`). Empty on the dongle and on the demo keyboard. */
    get unread() {
      return ORDER.filter((k) => !this.readable[k]);
    }

    /**
     * What a packet in the log does, from the code book ('' when it is not a code the book knows). `p` is the report as the transport
     * logs it: with its report id in front (0x13 on the dongle, 0x06 for a cable feature report).
     */
    _what(dir, p) {
      if (!CODES || !CODES.explain || !p || p.length < 2) return '';
      try {
        const feature = p[0] === P.FEATURE_ID && p.length > P.PACKET_LEN;
        return CODES.explain({ kind: feature ? (dir === 'tx' ? 'ftx' : 'frx') : dir, rid: p[0], bytes: Array.from(p.slice(1)) }, null, { brief: true });
      } catch (_) {
        return '';
      }
    }

    _log(dir, p) {
      const line = { t: Date.now(), dir, hex: hex(p) };
      const what = this._what(dir, p);
      if (what) line.what = what;
      this.logLines.push(line);
      if (this.logLines.length > LOG_LIMIT) this.logLines.splice(0, this.logLines.length - LOG_LIMIT);
      this.emit('log', line);
    }

    /** A human-readable line in the packet log (not a packet). */
    _note(text) {
      const line = { t: Date.now(), dir: 'note', hex: text };
      this.logLines.push(line);
      if (this.logLines.length > LOG_LIMIT) this.logLines.splice(0, this.logLines.length - LOG_LIMIT);
      this.emit('log', line);
    }

    exportLog() {
      return this.logLines.map((l) => `${new Date(l.t).toISOString()} ${l.dir} ${l.hex}${l.what ? `   ; ${l.what}` : ''}`).join('\n');
    }

    /** How the link to the keyboard is doing (counts, answer times, checksum state), or the last link's when nothing is connected (null if there never was one). See Transport.snapshot. */
    get linkStats() {
      const t = this.transport;
      return t && typeof t.snapshot === 'function' ? t.snapshot() : this._lastLinkStats || null;
    }

    // -------------------------------------------------------- connecting

    /**
     * Looks for the keyboard and attaches to the best interface that speaks the protocol: one that hands over the
     * settings wins, and only when none does is an interface that merely answered kept (a sleeping keyboard behind
     * the dongle, or a link that is up but silent) so wake events and retries can bring it up.
     */
    connectAuto(opts = {}) {
      if (this._connecting) {
        // Background looks never pile up. A click from the user is different: a connect pass on a silent keyboard
        // takes 15 to 20 seconds, and answering "Try again" with an instant, invisible `false` made the button look
        // broken (it took ten or more clicks to get one through). The click joins the pass that is running and makes
        // it visible.
        if (opts.quiet) return Promise.resolve(false);
        if (this._quietRun) {
          this._quietRun = false;
          if (!this.ready) this._setStatus('connecting', WAKE_HINT);
        }
        return this._connectRun;
      }
      this._connectRun = this._connectAuto(opts);
      return this._connectRun;
    }

    async _connectAuto(opts = {}) {
      this._connecting = true;
      if (!this.ready && !this._tryingSince) this._tryingSince = Date.now();
      // A quiet retry (background watchdog) must not make the UI flicker through "searching".
      this._quietRun = !!opts.quiet && (!this.connected || this.status !== 'ready');
      const rounds = Math.max(1, opts.rounds ?? this.connectRounds);
      const held = [];
      try {
        if (this._quietRun) this.emit('busy', true);
        else this._setStatus('searching');
        // Let go of the current link completely before anything is opened. The new link can be on the very same
        // HID device, and closing the old one afterwards would shut the device under the new one.
        this._detach();
        await this._closing;
        // The first contact with an idle wireless keyboard is the unreliable one: the handle can be deaf until it is
        // closed and opened again, or the radio is still waking up. That is what pressing "Try again" a few times
        // cured, so it is done here, quietly, and an error is only reported when every round has failed.
        for (let round = 1; round <= rounds; round++) {
          const detail = round > 1 ? wakeDetail(round, rounds) : '';
          const out = await this._connectRound(held, { last: round === rounds, detail });
          if (out.done) return out.ok;
          this._note(`connect round ${round} of ${rounds} did not get settings: closing everything and trying again`);
          if (!this._quietRun) this._setStatus('connecting', wakeDetail(round + 1, rounds));
          await sleep(this.retryGapMs * round);
          this._detach();
          await this._closing;
        }
        return false;
      } finally {
        await Promise.all(held.splice(0).map((x) => this._release(x))).catch(() => {});
        this._connecting = false;
        this._connectRun = null;
        this._quietRun = true;
        this._probes.clear();
        this.emit('busy', false);
        // Something was plugged in or out while this ran, so what it saw may already be out of date. Even a link that
        // came up "ready" can be on an interface that has just gone, so check it rather than trust it.
        if (this._again) {
          this._again = false;
          setTimeout(() => this.deviceListChanged().catch(() => {}), 0);
        }
      }
    }

    /**
     * One pass over every interface. Resolves { done: true, ok } when the outcome is final, or { done: false } when
     * nothing usable came of it yet and the caller should close everything and try the whole pass again.
     */
    async _connectRound(held, { last, detail = '' }) {
      const list = this.discover ? await this.discover() : [];
      this.candidates = list.map((c) => c.meta);
      this._noteCable(list);
      if (!list.length) {
        this._setStatus('idle');
        return { done: true, ok: false };
      }
      const usable = list.filter((c) => c.meta.supported !== false);
      if (!usable.length) {
        this._setStatus('unsupported', list.map((c) => c.meta.label).join(', '));
        return { done: true, ok: false };
      }
      for (const c of usable) {
        if (!this._quietRun) this._setStatus('connecting', detail);
        const h = await this._tryOpen(c);
        if (!h) continue;
        if (h.probe.served) {
          await Promise.all(held.splice(0).map((x) => this._release(x)));
          return this._finishRound(h, last);
        }
        held.push(h);
      }
      if (held.length) {
        const [first, ...rest] = held.splice(0);
        await Promise.all(rest.map((x) => this._release(x)));
        // Awake according to the dongle but not handing over settings: the keyboard is not ready yet. Reporting that
        // as an error is what made the first attempts fail, so look again from a clean handle instead.
        if (first.probe.online && !last) {
          await this._release(first);
          return { done: false };
        }
        return this._finishRound(first, last);
      }
      if (!last && !usable.every((c) => c.openError)) return { done: false };
      // Every interface refused to open: another program has them, which is a different problem from silence.
      this.error = usable.every((c) => c.openError)
        ? 'Windows would not let the app open the keyboard. Another program, such as the official AULA driver, is probably using it.'
        : usable.some((c) => c.meta.mode === 'wired')
        ? 'The keyboard did not answer over the USB-C cable. Unplug the cable, wait five seconds and plug it in again, and close any other AULA software. If it still fails, use Settings, Connection help, Save compatibility report: the cable uses its own protocol and the report shows what it said.'
        : 'The keyboard did not answer on any interface.';
      this._setStatus('error', this.error);
      return { done: true, ok: false };
    }

    /** Commits an interface. When reading its settings fails and rounds remain, the link is dropped so the caller can retry. */
    async _finishRound(h, last) {
      const ok = await this._commit(h, { final: last });
      if (ok === 'retry') {
        this._detach();
        await this._closing;
        return { done: false };
      }
      return { done: true, ok };
    }

    /**
     * Something was plugged in or unplugged. Drops a link whose interface is gone, and whenever the keyboard is not
     * up and running looks again straight away: a cable that was just plugged in can now beat a sleeping dongle, and
     * a dongle that came back is found without waiting for the next background look.
     */
    async deviceListChanged() {
      if (this._connecting) {
        this._again = true;
        return false;
      }
      if (this.connected && this.ifaceId && this.discover) {
        const list = await this.discover().catch(() => []);
        // The cable can be plugged in or out while the keyboard keeps talking through the dongle: that is what decides
        // whether the charging bolt shows, so it is read here every time, not only when the link has to change.
        this._noteCable(list);
        if (!list.some((c) => c.meta.id === this.ifaceId)) this.disconnect('Keyboard disconnected.');
      }
      if (this.connected && this.status !== 'asleep' && this.status !== 'error') return false;
      if (this._applying) return false;
      this.restartGrace();
      return this.connectAuto({ quiet: true });
    }

    /**
     * The computer woke from sleep or the screen was unlocked. USB devices can come back with a dead handle and no
     * plug event, and waiting for three failed health checks leaves the app dead for the better part of a minute.
     * Asks the link a question; any answer means the handle works (awake or asleep is checkOnline's business), and
     * silence means starting over from a clean open.
     */
    async revive() {
      if (this._connecting || this._applying) return false;
      if (this.transport && this.status !== 'error') {
        const t = this.transport;
        try {
          await this._isOnline(t);
          if (this.transport === t) {
            this._fails = 0;
            await this.checkOnline();
            return true;
          }
        } catch (_) {
          /* a dead handle: fall through and start over */
        }
        if (this.transport !== t) return this.connected; // replaced while asking
        this._note('woke up and the link did not answer: closing it and starting over');
        // Starting over is a stretch of trying: a failed first read is not shown as an error at once.
        this._tryingSince = Date.now();
      }
      return this.connectAuto({ quiet: true });
    }

    /** Attaches to one candidate if it answers the protocol. Resolves true when attached. */
    async attach(candidate) {
      this._detach();
      await this._closing;
      this._setStatus('connecting');
      const h = await this._tryOpen(candidate);
      return h ? this._commit(h) : false;
    }

    /** Opens a candidate and asks what it is. Resolves { c, t, probe } when it speaks the protocol, else closes it and resolves null. */
    async _tryOpen(c) {
      const { io, meta } = c;
      let t = null;
      try {
        if (io.open) await withTimeout(Promise.resolve(io.open()), this.ioTimeoutMs, 'Windows did not answer when the app opened the keyboard.');
        const Link = io.sendFeature ? FeatureTransport : Transport;
        t = new Link(io, { timeout: this.transportTimeout, sendTimeout: this.ioTimeoutMs, log: (d, p) => this._log(d, p) });
        this._probes.add(t);
        // The dongle announcing that the keyboard is online while it is being probed: ask again now.
        t.on('event', (e) => {
          if (e.kind === 2) t.poke();
        });
        this._probeWhy = '';
        const probe = await this._probe(t, meta.mode);
        const how = `${meta.mode || 'unknown'}${t.kind === 'feature' ? ', feature report' : ''}`;
        this._note(`${meta.id || meta.label || 'interface'} (${how}): ${probe.ok ? `answers, online=${probe.online}, settings=${probe.served ? 'served' : 'not served'}` : `no answer${this._probeWhy ? ` (${this._probeWhy})` : ''}`}`);
        if (probe.ok) return { c, t, probe };
      } catch (err) {
        const why = err && err.message ? err.message : String(err);
        if (!t) c.openError = why; // never got as far as talking: the device itself refused to open
        this._note(`${meta.id || meta.label || 'interface'}: could not be opened (${why})`);
      }
      if (t) t.close();
      await this._closeIo(io);
      return null;
    }

    /** Closes a HID device without ever waiting longer than ioTimeoutMs (close() can hang on Windows). Never throws. */
    _closeIo(io) {
      if (!io || !io.close) return Promise.resolve();
      return withTimeout(Promise.resolve().then(() => io.close()), this.ioTimeoutMs, 'close timed out').catch(() => {});
    }

    async _release(h) {
      h.t.close();
      await this._closeIo(h.c.io);
    }

    /** Makes an opened, probed interface the session's link and reads the settings from it. */
    async _commit(h, { final = true } = {}) {
      const { c, t, probe } = h;
      const { io, meta } = c;
      this._detach();
      await this._closing;
      this.transport = t;
      this.io = io;
      this.mode = meta.mode || 'unknown';
      this.iface = meta.label || 'Keyboard';
      this.ifaceId = meta.id || null;
      this.productName = meta.name || '';
      this.link = t.kind || 'output';
      this._flagLink = probe.flag;
      this._fails = 0;
      this._batFails = 0;
      this._errTicks = 0;
      this._errGap = 1;
      t.on('event', (e) => this._onEvent(e));
      this._startPolling();
      if (!probe.online) {
        this._setStatus('asleep');
        return true;
      }
      // Unsaved edits survive a change of interface (a cable plugged in while the dongle was asleep, say).
      if (this.cur && this.dev0 && this.dirtyKeys().length) {
        this._setStatus('ready');
        return true;
      }
      try {
        // Until the last round a failed read is not shown as an error: the caller reopens the device and asks again.
        await this.refresh({ restore: true, patient: true, quietError: !final });
      } catch (_) {
        if (!final) return 'retry';
        /* refresh() already set the error status; keep the link so polling can retry */
      }
      return true;
    }

    /**
     * How to keep asking a link that may be asleep: many short tries across the same window instead of two long ones.
     * A reply that comes late is still taken (the transport keeps its queue between tries), so nothing is lost, but a
     * request dropped right after the device was opened is repeated after 0.4 s, not after 2 s, and a keyboard that
     * wakes up meets a request that is at most 0.5 s old.
     */
    _burst(windowFactor = 3) {
      const timeout = Math.max(30, Math.round(this.transportTimeout * 0.4));
      return { timeout, tries: Math.max(2, Math.round((this.transportTimeout * windowFactor) / (timeout + 100))) };
    }

    /**
     * The keyboard has just been touched (a key pressed, the window used, the PC woke up, the dongle reported it is
     * online): stop waiting and look right now, wherever the connection currently is.
     */
    poke() {
      if (this.ready || this.status === 'unsupported') return;
      this._errGap = 1;
      this._errTicks = 0;
      for (const t of this._probes) t.poke();
      if (this.transport) this.transport.poke();
      if (this._connecting) return;
      if (this.transport && this.status === 'asleep' && !this._checking) this.checkOnline().catch(() => {});
      else if (this.transport && this.status === 'error') this.connectAuto({ quiet: true }).catch(() => {});
      else if (!this.transport) this.nudge();
    }

    /** Reads the lighting block. Resolves it when valid, otherwise null (never throws). */
    async _ledBlock(t, tries = 2, timeout) {
      try {
        const led = await t.readBlock(P.CMD.GET_LED, 0, tries, timeout);
        if (!P.isValidLed(led)) {
          this._probeWhy = 'the lighting block did not pass its integrity check';
          return null;
        }
        return led;
      } catch (err) {
        // Not shown on its own (a sleeping keyboard is silent by design), but it goes into the log line for the probe.
        this._probeWhy = err && err.message ? err.message : String(err);
        return null;
      }
    }

    /**
     * Decides whether an interface speaks the protocol and whether the keyboard behind it is awake.
     *  ok      the interface answered something
     *  online  the keyboard is awake
     *  served  the interface really hands over the lighting block (the only proof that settings can be read)
     *  flag    whether GET_ONLINE is the awake/asleep signal on this link (dongle) or not (cable)
     * The 2.4G dongle answers GET_ONLINE by itself, so an answer there proves little: the flag can read 0 for a keyboard
     * that is awake (it lags, or the dongle was power cycled), and it can read 1 on an interface that never serves
     * settings. Both are settled by asking for the lighting block.
     */
    async _probe(t, mode) {
      const wait = this._burst();
      let ledTried = false;
      if (!usesOnlineFlag(mode)) {
        ledTried = true;
        const patient = t.kind === 'feature'; // a request the cable has not seen before can take a moment to be answered
        if (await this._ledBlock(t, patient ? wait.tries : 2, patient ? wait.timeout : undefined)) return { ok: true, online: true, served: true, flag: false };
        if (mode === 'wired') return { ok: false, online: false, served: false, flag: false };
      }
      let flag = null;
      try {
        // The dongle answers this one by itself, so a short timeout is right: a request lost right after the device
        // was opened is sent again after 0.3 s, not after a full second.
        const d = await t.readBlock(P.CMD.GET_ONLINE, 0, 4, Math.max(30, Math.round(this.transportTimeout * 0.3)));
        flag = d[0] === 1;
      } catch (_) {
        /* not answering GET_ONLINE; try the config block instead */
      }
      if (flag === true) {
        const served = !!(await this._ledBlock(t, wait.tries, wait.timeout));
        return { ok: true, online: true, served, flag: true };
      }
      if (flag === false) {
        // Reads as asleep. A keyboard that is really awake still serves its settings, so ask before believing it.
        const brief = this._burst(2);
        if (!ledTried && (await this._ledBlock(t, brief.tries, brief.timeout))) return { ok: true, online: true, served: true, flag: true };
        return { ok: true, online: false, served: false, flag: true };
      }
      if (!ledTried && (await this._ledBlock(t, wait.tries, wait.timeout))) return { ok: true, online: true, served: true, flag: false };
      return { ok: false, online: false, served: false, flag: true };
    }

    /** Drops the link at once. The HID device is closed in the background; `_closing` resolves when it has been. */
    _detach() {
      this._stopPolling();
      if (this._wakeTimer) clearTimeout(this._wakeTimer);
      this._wakeTimer = null;
      if (this._restoreTimer) clearTimeout(this._restoreTimer);
      this._restoreTimer = null;
      const io = this.io;
      if (this.transport && typeof this.transport.snapshot === 'function') this._lastLinkStats = this.transport.snapshot(); // kept for the compatibility report
      if (this.transport) this.transport.close();
      this.transport = null;
      this.io = null;
      if (io && io.close) {
        const closing = this._closeIo(io);
        this._closing = Promise.all([this._closing, closing]).then(() => undefined);
      }
    }

    disconnect(detail = '') {
      this._rose = 0;
      this._detach();
      this.cur = null;
      this.dev0 = null;
      this.mode = null;
      this.link = null;
      this.readable = { led: true, rgb: true, colors: true };
      this.iface = null;
      this.ifaceId = null;
      this.productName = '';
      this._setStatus('idle', detail);
      this.emit('change');
    }

    /** Called when a health check fails. Three in a row means the link is gone. */
    _noteFail() {
      this._fails++;
      if (this._fails >= 3) {
        this.disconnect('The keyboard stopped responding.');
        this.emit('lost');
      }
    }

    _onEvent(e) {
      if (e.kind === 7) return this._onNotice();
      if (e.kind !== 2) return;
      this._wakeSeen = true;
      if (this._wakeTimer) clearTimeout(this._wakeTimer);
      this._wakeTimer = setTimeout(() => this.checkOnline(), 250);
    }

    /**
     * The keyboard saved something. Right after a commit of ours that is its echo (one per commit, about 0.6 s later, while it writes its
     * flash); at any other time it is the keyboard's own keys (Fn + brightness, speed or an effect key) having changed the lighting.
     * Before this, the notice was dropped and the app only found out at its next slow look, which it skipped altogether while it held
     * unsaved edits or after a failed write, so Fn presses were never followed. Now the lighting block is read once the keyboard has
     * finished saving, a burst of presses counting as one look.
     */
    _onNotice() {
      const now = Date.now();
      if (!this._echoSeen && now < this._echoUntil) {
        this._echoSeen = true; // the echo of our own commit: nothing happened on the keyboard
        return;
      }
      if (!this.transport || this.mode === 'demo') return;
      this._note('the keyboard says it saved something (its own keys changed the lighting)');
      let away = false;
      try {
        away = !!this.isAway && !!this.isAway();
      } catch (_) {
        away = false;
      }
      if (away) {
        // Out of focus (a game in front): nothing is asked of the keyboard. The first look after the window is back is due at once.
        this._lastSync = 0;
        return;
      }
      if (this._noticeTimer) clearTimeout(this._noticeTimer);
      this._noticeTimer = setTimeout(() => {
        this._noticeTimer = null;
        this._syncFromKeyboard({ announced: true }).catch(() => {});
      }, this.noticeSettleMs);
      if (this._noticeTimer.unref) this._noticeTimer.unref();
    }

    /** A commit is about to go out: its echo is the next notice, and is not a change made on the keyboard. */
    _expectEcho() {
      this._echoSeen = false;
      this._echoUntil = Date.now() + this.echoWindowMs;
    }

    /**
     * Is the keyboard awake? Uses GET_ONLINE on the dongle and a settings read on the cable. When the dongle says
     * "asleep" a settings read double-checks it, because the flag can lag behind a keyboard that is awake. While the
     * keyboard really is asleep that check is silent and costs a timeout, so it is only repeated every few seconds.
     */
    async _isOnline(t = this.transport) {
      if (this._flagLink) {
        const d = await t.readBlock(P.CMD.GET_ONLINE, 0, 2);
        if (d[0] === 1) return true;
        const gap = this.status === 'asleep' ? 8000 : 0;
        if (Date.now() - this._lastCross < gap) return false;
        this._lastCross = Date.now();
        return !!(await this._ledBlock(t, 1));
      }
      return P.isValidLed(await t.readBlock(P.CMD.GET_LED, 0, 2));
    }

    async checkOnline() {
      if (!this.transport || this._applying) return;
      if (this._checking) {
        this._recheck = true; // e.g. the keyboard woke while an "is it asleep?" check was still waiting for silence
        return;
      }
      this._checking = true;
      const t = this.transport;
      try {
        const online = await this._isOnline(t);
        // The link may have been replaced while this was waiting. What an old link answered says nothing about the new one.
        if (this.transport !== t) return;
        this._fails = 0;
        if (online && this.status !== 'ready' && this.status !== 'reading') {
          if (this.cur && this.dirtyKeys().length) this._setStatus('ready');
          else {
            // It woke up: from here on this is a stretch of trying, so a failed read is not shown as an error at once.
            if (!this._tryingSince) this._tryingSince = Date.now();
            this._wakeSeen = false;
            await this.refresh({ restore: true });
          }
        } else if (online && this.status === 'ready' && this._wakeSeen) {
          // The keyboard reported coming online, but this app never saw it asleep: it was switched off and on again between two
          // checks (or the window was not in focus, and an out-of-focus app asks nothing). It may have come back on its default
          // lighting, so it is read and restored like any other wake-up. Before, only a change from "asleep" to "awake" did that,
          // and the next look at the lighting block took the defaults for something the person had chosen on the keyboard and
          // remembered them in place of their settings. Unsaved edits are never read over.
          this._wakeSeen = false;
          if (!(this.cur && this.dirtyKeys().length)) await this.refresh({ restore: true });
        } else if (!online && this.status === 'ready') {
          this._setStatus('asleep');
        }
      } catch (_) {
        if (this.transport === t) this._noteFail(); // a failure on a link that has since been replaced is not the new link's
      } finally {
        this._checking = false;
        if (this._recheck) {
          this._recheck = false;
          if (this.transport) setTimeout(() => this.checkOnline(), 50);
        }
      }
    }

    // ----------------------------------------------------------- reading

    /**
     * Reads every block from the keyboard. With `restore: true` (used when connecting and when the keyboard wakes up,
     * never for the manual Refresh button) it then writes the remembered settings back if the keyboard no longer has them.
     */
    async refresh(opts = {}) {
      const t = this.transport;
      if (!t) throw new CommError('not connected');
      this._setStatus('reading');
      const wait = opts.patient ? this._burst() : { tries: 3, timeout: undefined };
      try {
        const got = {};
        const readable = { led: true, rgb: true, colors: true };
        for (const k of ORDER) {
          // The cable may not hand over the palette or the per-key colours. The lighting block is what the app cannot do
          // without; for the others a stand-in is used, and the screen says so.
          const optional = t.optionalBlocks && k !== 'led';
          if (optional && t.unreadable && t.unreadable.has(k)) {
            readable[k] = false;
            continue;
          }
          try {
            got[k] = await t.readBlock(BLOCKS[k].get, 0, optional ? 2 : wait.tries, optional ? undefined : wait.timeout);
          } catch (err) {
            if (!optional) throw err;
            readable[k] = false;
            (t.unreadable = t.unreadable || new Set()).add(k);
            this._note(`the keyboard did not hand over its ${k === 'rgb' ? 'palette' : 'per-key colours'} over the USB-C cable (${err.message}); carrying on without it`);
          }
        }
        if (!P.isValidLed(got.led)) throw new CommError('The lighting block did not pass its integrity check.');
        if (readable.rgb && (!got.rgb || !got.rgb.length)) readable.rgb = false;
        if (!readable.rgb) got.rgb = P.defaultRgb();
        if (readable.colors && (!got.colors.length || got.colors.length % 3)) throw new CommError('The per-key colour block has an unexpected size.');
        if (!readable.colors) got.colors = P.defaultColors();
        else got.colors = this._toMaster(got.colors); // what is on the keys may be a dimmed copy of the person's colours
        this.readable = readable;
        this.dev0 = clone(got);
        this.cur = clone(got);
        this._learnBrightness(got.led);
        this._backupOnce();
        this._lastSync = Date.now();
        this._setStatus('ready');
        this.emit('change');
      } catch (err) {
        this.error = err.message;
        if (!opts.quietError) this._setStatus('error', err.message);
        throw err;
      }
      if (opts.restore) {
        if (!opts.retry) this._restoreTry = 0;
        this._planRestoreRetry(await this._restoreKept().catch(() => null));
      }
      await this.pollBattery().catch(() => {});
    }

    /**
     * A restore that was written but not kept (a keyboard that has only just switched on can ignore writes for a moment) is tried
     * again after each pause in restoreRetryMs, and then given up: nothing retried it before, so the keyboard stayed on its defaults
     * until the next time it was switched off and on. A retry reads the keyboard again first, so it never writes over a keyboard that
     * has the remembered settings by now, nor over unsaved edits.
     */
    _planRestoreRetry(r) {
      if (this._restoreTimer) clearTimeout(this._restoreTimer);
      this._restoreTimer = null;
      if (!r || !r.restored || r.ok) {
        this._restoreTry = 0;
        return;
      }
      if (this._restoreTry >= this.restoreRetryMs.length) {
        this._restoreTry = 0;
        return;
      }
      const t = this.transport;
      const gap = this.restoreRetryMs[this._restoreTry++];
      this._note(`the remembered settings were not kept: trying again in ${Math.round(gap / 100) / 10} s`);
      this._restoreTimer = setTimeout(() => {
        this._restoreTimer = null;
        if (!t || this.transport !== t || this.status !== 'ready' || this._applying || this._restoring || this._lowLight) return;
        if (this.cur && this.dirtyKeys().length) return;
        this.refresh({ restore: true, retry: true }).catch(() => {});
      }, gap);
      if (this._restoreTimer.unref) this._restoreTimer.unref();
    }

    // ------------------------------------------------------ brightness range

    _loadBrightMax() {
      let raw = null;
      try {
        raw = this.storage.getItem(KEY.brightMax);
      } catch (_) {
        /* unreadable: use the default */
      }
      // Nothing saved (or something that is not a number): the full range, 0..BRIGHT_CAP. A level the person picked is kept.
      const n = raw === null || raw === '' ? NaN : Number(raw);
      return Number.isInteger(n) ? Math.min(P.BRIGHT_CAP, Math.max(P.LEVEL_MAX, n)) : P.BRIGHT_CAP;
    }

    /** Sets how many brightness levels the app offers (4..BRIGHT_CAP) and remembers it. */
    setBrightMax(n) {
      const v = Math.min(P.BRIGHT_CAP, Math.max(P.LEVEL_MAX, Math.round(Number(n) || P.LEVEL_MAX)));
      if (v === this.brightMax) return v;
      this.brightMax = v;
      try {
        this.storage.setItem(KEY.brightMax, String(v));
      } catch (_) {
        /* the choice just is not remembered */
      }
      this.emit('change');
      return v;
    }

    _loadPerKeyDim() {
      let raw = null;
      try {
        raw = this.storage.getItem(KEY.perKeyDim);
      } catch (_) {
        /* unreadable: use the default */
      }
      return raw === 'app' ? 'app' : 'keyboard';
    }

    /**
     * Chooses who dims the per-key colours ('keyboard' or 'app') and remembers it. While Per-key is the effect the colours on the
     * keyboard are sent again at once in the new way, so what is lit matches the choice without pressing Apply.
     */
    async setPerKeyDim(mode) {
      const v = mode === 'app' ? 'app' : 'keyboard';
      if (v === this.perKeyDim) return v;
      this.perKeyDim = v;
      try {
        this.storage.setItem(KEY.perKeyDim, v);
      } catch (_) {
        /* the choice just is not remembered */
      }
      this.emit('change');
      if (this.ready && this.mode !== 'demo' && !this.dirtyKeys().length && P.getMode(this.dev0.led) === P.MODE_CUSTOM) {
        await this._putPerKeyColours('the per-key brightness setting changed').catch(() => {});
      }
      return v;
    }

    /** A keyboard that reports a brightness above what the app offers has more levels: offer them, and keep them. */
    _learnBrightness(led) {
      const e = P.effectOf(P.getMode(led));
      if (e && e.slot >= 0 && P.getBrightness(led, e) > this.brightMax) this.setBrightMax(P.getBrightness(led, e));
    }

    // ------------------------------------------------- remembered settings

    /**
     * The app keeps its own copy of the last settings that were written and verified, on this computer. Some keyboards and
     * dongles come back from a restart, a power cycle or sleep with factory lighting; the copy lets the app put things back.
     * Not used with the demo keyboard, so playing with it can never overwrite what belongs to the real one.
     */
    get keepEnabled() {
      try {
        return this.storage.getItem(KEY.keepOn) === '1'; // off unless the person switched it on
      } catch (_) {
        return false;
      }
    }

    /** True while remembered settings are being written back (the editable copy temporarily differs from the keyboard). */
    get restoring() {
      return this._restoring;
    }

    get keepActive() {
      return this.keepEnabled && this.mode !== 'demo';
    }

    setKeep(on) {
      try {
        this.storage.setItem(KEY.keepOn, on ? '1' : '0');
      } catch (_) {
        /* ignore */
      }
      this.emit('keep');
    }

    keepSnapshot() {
      try {
        const raw = this.storage.getItem(KEY.keep);
        if (!raw) return null;
        const o = JSON.parse(raw);
        if (!o || !Array.isArray(o.led) || !Array.isArray(o.rgb) || !Array.isArray(o.colors)) return null;
        const snap = { at: Number(o.at) || 0, led: Uint8Array.from(o.led), rgb: Uint8Array.from(o.rgb), colors: Uint8Array.from(o.colors) };
        return P.isValidLed(snap.led) ? snap : null;
      } catch (_) {
        return null;
      }
    }

    /** Stores the given blocks as the remembered settings. Blocks left out keep their remembered value. */
    _saveKeep(blocks) {
      if (!this.keepActive) return;
      const prev = this.keepSnapshot();
      const next = {
        at: Date.now(),
        led: Array.from(blocks.led || (prev && prev.led) || []),
        rgb: Array.from(blocks.rgb || (prev && prev.rgb) || []),
        colors: Array.from(blocks.colors || (prev && prev.colors) || []),
      };
      // A block may be missing only when this link cannot read it (the USB-C cable may not hand over the palette or the per-key
      // colours). Requiring all three meant nothing was ever remembered on such a cable. A block that is missing is never
      // compared or written: keepDiffers() and _restoreKept() leave it alone.
      if (!next.led.length || (this.readable.rgb && !next.rgb.length) || (this.readable.colors && !next.colors.length)) return;
      try {
        this.storage.setItem(KEY.keep, JSON.stringify(next));
      } catch (_) {
        /* storage full or unavailable: the keyboard keeps its own copy as before */
      }
      this.emit('keep');
    }

    /** Remembers what the keyboard has now (only what was really read from it on this link). */
    rememberNow() {
      if (this.dev0) this._saveKeep(readableOnly(this.dev0, this.readable));
    }

    forgetKeep() {
      try {
        this.storage.removeItem(KEY.keep);
      } catch (_) {
        /* ignore */
      }
      this.emit('keep');
    }

    /** True when the keyboard's current settings differ from the remembered ones (the apply flag is ignored). */
    keepDiffers() {
      const snap = this.keepSnapshot();
      if (!snap || !this.dev0) return false;
      const r = this.readable;
      const rgb = r.rgb && snap.rgb.length > 0; // a block the remembered copy does not hold is not compared
      const colors = r.colors && snap.colors.length > 0;
      if ((rgb && snap.rgb.length !== this.dev0.rgb.length) || (colors && snap.colors.length !== this.dev0.colors.length)) return false;
      return !P.sameLed(P.keepLedFor(snap.led, this.dev0.led), this.dev0.led) || (rgb && !P.same(snap.rgb, this.dev0.rgb)) || (colors && !P.same(snap.colors, this.dev0.colors));
    }

    /**
     * Writes the remembered settings to the keyboard when it does not have them. Returns
     * { restored, ok, reason }. It never runs over unsaved edits and tries once per call (no retry loop).
     */
    async _restoreKept(opts = {}) {
      if (!this.keepActive && !opts.force) return { restored: false, reason: 'off' };
      if (this._lowLight) return { restored: false, reason: 'low-battery light' }; // the low-battery light puts the lighting back itself
      if (!this.transport || !this.cur || this._applying || this._restoring) return { restored: false, reason: 'busy' };
      if (this.dirtyKeys().length) return { restored: false, reason: 'edits' };
      const snap = this.keepSnapshot();
      if (!snap) {
        // First run: remember what the keyboard has now, so later changes made on the keyboard are followed too.
        this._saveKeep(readableOnly(this.dev0, this.readable));
        return { restored: false, reason: 'first' };
      }
      if ((this.readable.rgb && snap.rgb.length && snap.rgb.length !== this.dev0.rgb.length) || (this.readable.colors && snap.colors.length && snap.colors.length !== this.dev0.colors.length)) {
        return { restored: false, reason: 'layout' };
      }
      if (!this.keepDiffers()) return { restored: false, reason: 'same' };

      this._restoring = true;
      try {
        this._note('keyboard settings differ from the remembered ones: writing the remembered settings back');
        if (snap.led[P.OFF.KNOB] !== this.dev0.led[P.OFF.KNOB]) {
          this._note('the knob function is left as the keyboard has it (hold the knob on the keyboard to change it)');
        }
        // Only what was really read on this link is put back; a stand-in block stays as it is.
        this.cur = {
          led: P.keepLedFor(snap.led, this.dev0.led), // the knob function stays as the keyboard has it
          rgb: this.readable.rgb && snap.rgb.length ? snap.rgb.slice() : this.dev0.rgb.slice(),
          colors: this.readable.colors && snap.colors.length ? snap.colors.slice() : this.dev0.colors.slice(),
        };
        this.emit('change');
        const r = await this.apply(null, { restore: true });
        const ok = r.ok && r.modeOk;
        this.emit('restored', { ...r, retrying: !ok && this._restoreTry < this.restoreRetryMs.length });
        return { restored: true, ok, reason: 'written' };
      } catch (err) {
        // The write failed part way. Show the keyboard's real state again and leave the remembered copy untouched.
        this.cur = clone(this.dev0);
        this.emit('change');
        this.emit('restored', { ok: false, error: err.message, written: [], retrying: this._restoreTry < this.restoreRetryMs.length });
        return { restored: true, ok: false, reason: 'error' };
      } finally {
        this._restoring = false;
      }
    }

    /** Restore on demand (the "Restore now" button), even when nothing seems to differ. */
    async restoreNow() {
      if (!this.ready) throw new CommError('not connected');
      if (this.mode === 'demo') return { restored: false, reason: 'demo' };
      if (this.dirtyKeys().length) return { restored: false, reason: 'edits' };
      const snap = this.keepSnapshot();
      if (!snap) return { restored: false, reason: 'none' };
      if (!this.keepDiffers()) return { restored: false, reason: 'same' };
      return this._restoreKept({ force: true });
    }

    /**
     * Reset keyboard: puts the lighting block (effect, brightness, speed, colour choice, sleep time), the palette and the
     * per-key colours back to the defaults in P.FACTORY, and drops any unsaved edit. No factory-reset command of this
     * keyboard family is known, so this is an ordinary write: the same read-and-merge, commit and read-back as Apply, on
     * every model and on both links. Bytes the app does not know about (the knob function, Fn changes) stay as they are.
     * A block this link cannot read (the cable may not hand over the palette or the per-key colours) is not written with a
     * stand-in and is listed in `skipped`. The key layers are not part of this session (see KeyAssign.resetToOriginal).
     * Resolves { ok, modeOk, written, skipped, error }; it does not throw.
     */
    async factoryReset(onProgress) {
      if (!this.ready) return { ok: false, error: 'The keyboard is not connected.', written: [], skipped: [] };
      if (this._applying || this._restoring || this._lowBusy) return { ok: false, busy: true, error: 'The keyboard is busy. Try again in a moment.', written: [], skipped: [] };
      const skipped = ORDER.filter((k) => k !== 'led' && !this.readable[k]).map((k) => (k === 'rgb' ? 'palette' : 'per-key colours'));
      this._restoring = true;
      try {
        // Start from what the keyboard holds now; edits that were not applied are dropped (the person asked for a reset).
        this.cur = {
          led: P.factoryLed(this.dev0.led),
          rgb: this.readable.rgb ? P.factoryRgb(this.dev0.rgb) : this.dev0.rgb.slice(),
          colors: this.readable.colors ? new Uint8Array(this.dev0.colors.length) : this.dev0.colors.slice(),
        };
        this.emit('change');
        this._note('reset keyboard: writing the default lighting, palette and per-key colours');
        // restore: the per-key colours are cleared on purpose, so Apply must not switch the effect to per-key.
        const r = await this.apply(onProgress, { restore: true });
        return { ok: r.ok, modeOk: r.modeOk, written: r.written, unverified: r.unverified, mode: r.mode, skipped };
      } catch (err) {
        // The write failed part way: show what the keyboard really holds again.
        this.cur = clone(this.dev0);
        this.emit('change');
        return { ok: false, error: err && err.message ? err.message : 'The reset did not work.', written: [], skipped };
      } finally {
        this._restoring = false;
        this.emit('change');
      }
    }

    // ------------------------------------------------- low-battery light

    /** True while the red low-battery light is on the keyboard. */
    get lowLight() {
      return !!this._lowLight;
    }

    _loadLowLight() {
      try {
        const raw = this.storage.getItem(KEY.lowLight);
        if (!raw) return null;
        const o = JSON.parse(raw);
        if (!o || !Array.isArray(o.led) || !Array.isArray(o.rgb) || !Array.isArray(o.colors)) return null;
        const saved = { led: Uint8Array.from(o.led), rgb: Uint8Array.from(o.rgb), colors: Uint8Array.from(o.colors) };
        return P.isValidLed(saved.led) ? { saved, at: Number(o.at) || 0 } : null;
      } catch (_) {
        return null;
      }
    }

    _clearLowLight() {
      this._lowLight = null;
      try {
        this.storage.removeItem(KEY.lowLight);
      } catch (_) {
        /* ignore */
      }
      this.emit('lowlight', false);
    }

    /** Writes the lighting that was on the keyboard before the red light back to it. */
    async _putBackLighting(saved) {
      this.cur = {
        led: P.keepLedFor(saved.led, this.dev0.led), // the knob function stays as the keyboard has it
        rgb: this.readable.rgb ? saved.rgb.slice() : this.dev0.rgb.slice(),
        colors: this.readable.colors ? saved.colors.slice() : this.dev0.colors.slice(),
      };
      this.emit('change');
      return this.apply(null, { restore: true, lowLight: true, exactLed: true });
    }

    /**
     * Turns the red low-battery light on or off.
     *
     * On: the lighting the keyboard has now is kept (in memory and on disk, so a restart of the app does not lose it), then
     * the Breathing effect is written in red at half of the keyboard's brightness levels. Off: the kept lighting is written
     * back. The red light is never remembered as the person's own settings, and if the person applies lighting of their own
     * while it is on, that ends it without anything being put back.
     *
     * Returns { state: 'on' | 'off', changed, reason? }. `reason` says why nothing was written: 'not-connected', 'busy', 'edits'
     * (unsent edits would be lost), 'no-palette' (the cable did not hand over the colour table, so red cannot be set without
     * overwriting it with a stand-in) or 'error' / 'write-failed'.
     */
    async setLowLight(on) {
      const state = () => (this._lowLight ? 'on' : 'off');
      const skip = (reason) => ({ state: state(), changed: false, reason });
      if (!!on === !!this._lowLight) return { state: state(), changed: false };
      if (!this.ready || !this.transport || !this.cur || !this.dev0) return skip('not-connected');
      if (this._applying || this._restoring || this._lowBusy) return skip('busy');
      if (this.dirtyKeys().length) return skip('edits');

      if (on) {
        if (!this.readable.rgb) return skip('no-palette');
        const eff = P.effectOf(LOW_LIGHT.mode);
        const saved = clone(this.dev0);
        this._lowBusy = true;
        try {
          // Kept on disk before anything is written: if the app closes while the light is red, the next start can put it back.
          try {
            this.storage.setItem(KEY.lowLight, JSON.stringify({ at: Date.now(), led: Array.from(saved.led), rgb: Array.from(saved.rgb), colors: Array.from(saved.colors) }));
          } catch (_) {
            /* storage full or unavailable: the light still works, it just cannot be put back after a restart */
          }
          const next = clone(this.dev0);
          P.setMode(next.led, eff.mode);
          P.setBrightness(next.led, eff, Math.max(1, Math.round(this.brightMax * LOW_LIGHT.brightness)));
          P.setSpeed(next.led, eff, LOW_LIGHT.speed);
          P.setColorIndex(next.led, eff, 0);
          P.setPaletteColor(next.rgb, eff, 0, LOW_LIGHT.colour);
          this.cur = next;
          this.emit('change');
          this._note('battery is low: writing the red breathing light');
          const r = await this.apply(null, { noKeep: true, lowLight: true });
          if (r.ok && r.modeOk) {
            this._lowLight = { saved, at: Date.now() };
            this.emit('lowlight', true);
            return { state: 'on', changed: true };
          }
          // The keyboard did not keep it: put the lighting back and say so.
          try {
            await this._putBackLighting(saved);
          } catch (_) {
            /* the keyboard may be gone; the read-back on the next connection shows what it holds */
          }
          this.cur = clone(this.dev0);
          this.emit('change');
          try {
            this.storage.removeItem(KEY.lowLight);
          } catch (_) {
            /* ignore */
          }
          return skip('write-failed');
        } catch (err) {
          this._note(`the red low-battery light could not be written: ${err.message}`);
          this.cur = this.dev0 ? clone(this.dev0) : this.cur;
          this.emit('change');
          return skip('error'); // the saved copy stays, so a later "off" still puts the lighting back
        } finally {
          this._lowBusy = false;
        }
      }

      const { saved } = this._lowLight;
      const r = this.readable;
      if (saved.rgb.length !== this.dev0.rgb.length || (r.colors && saved.colors.length !== this.dev0.colors.length)) {
        // Another keyboard than the one the lighting was kept from: there is nothing that can be put back on it.
        this._clearLowLight();
        return { state: 'off', changed: true, reason: 'layout' };
      }
      this._lowBusy = true;
      try {
        this._note('battery is no longer low: putting the lighting back');
        const back = await this._putBackLighting(saved);
        if (back.ok && back.modeOk) {
          this._clearLowLight();
          return { state: 'off', changed: true };
        }
        this.cur = clone(this.dev0);
        this.emit('change');
        return skip('write-failed');
      } catch (err) {
        this._note(`the lighting could not be put back after the low-battery light: ${err.message}`);
        this.cur = clone(this.dev0);
        this.emit('change');
        return skip('error');
      } finally {
        this._lowBusy = false;
      }
    }

    /**
     * Notices a change made on the keyboard itself (Fn shortcuts, the knob) while the app is connected and idle,
     * shows it, and remembers it, so a later reset puts back what you chose last rather than something older.
     * It only reads, apart from one thing: while Per-key is the effect and the keyboard has blanked its per-key colours (see
     * _checkPerKeyTable) they are put back.
     *
     * `announced` is a look the keyboard asked for (it said it had saved something). That look is never skipped as "churn"
     * (a person pressing Fn six times in two minutes is not a byte that flips by itself), and one that cannot be made now (a write
     * is running, edits are waiting, the keyboard is still busy saving) is made again at the next tick instead of being lost.
     */
    async _syncFromKeyboard(opts = {}) {
      const announced = !!opts.announced;
      const t = this.transport;
      if (!t) return;
      if (announced && (this._applying || this._restoring || this._connecting || this.status !== 'ready' || !this.cur || !this.dev0 || this.dirtyKeys().length)) {
        this._lastSync = 0;
        return;
      }
      this._lastSync = Date.now();
      let led;
      try {
        led = await t.readBlock(P.CMD.GET_LED, 0, announced ? 3 : 2);
      } catch (_) {
        if (announced) {
          this._lastSync = 0; // a keyboard that has only just saved can be slow to answer: look again at the next tick
          return;
        }
        return this.checkOnline();
      }
      if (!this.cur || !this.dev0 || this._applying || this._restoring || this.dirtyKeys().length) {
        if (announced) this._lastSync = 0;
        return;
      }
      if (!P.isValidLed(led)) return;
      const changed = !P.sameLed(led, this.dev0.led);
      if (changed) {
        if (!announced) {
          const now = Date.now();
          this._syncHits = this._syncHits.filter((x) => now - x < 120000);
          this._syncHits.push(now);
          if (this._syncHits.length > 6) {
            // Some byte changes constantly on this unit. Stop following the keyboard instead of churning the screen.
            this._syncOff = true;
            this._note('the lighting block keeps changing by itself; no longer following changes made on the keyboard');
            return;
          }
        }
        const changes = [];
        for (let i = 0; i < led.length && changes.length < 12; i++) {
          if (i !== P.OFF.APPLY && led[i] !== this.dev0.led[i]) {
            changes.push(`0x${i.toString(16).padStart(2, '0')}: ${this.dev0.led[i].toString(16).padStart(2, '0')} -> ${led[i].toString(16).padStart(2, '0')}`);
          }
        }
        this._note(`keyboard changed its own lighting settings (${changes.join(', ') || 'apply flag only'})`);
        this.dev0.led = led;
        this.cur.led = led.slice();
        this._learnBrightness(led);
        if (!this._lowLight) this._saveKeep({ led }); // while the red light is on, what the keyboard shows is not the person's choice
        this.emit('change');
      } else if (announced) {
        this._note('the keyboard said it saved something, but its lighting block is the same as before');
      }
      // The keyboard's own keys (or the change itself) can leave the per-key colours blank: look, and put them back if so.
      if (announced || changed) await this._checkPerKeyTable(announced ? "the keyboard's own change" : 'a change on the keyboard');
    }

    /** Per-key is the effect running on the keyboard now. */
    _perKeyOn() {
      return !!this.dev0 && P.getMode(this.dev0.led) === P.MODE_CUSTOM;
    }

    /** The per-key colours as the person has them, at full strength. What the keyboard holds may be blank or dimmed, so the app's own copy comes first. */
    _masterColours() {
      const want = this.dev0 && this.dev0.colors ? this.dev0.colors.length : 0;
      if (!want || this.mode === 'demo') return null;
      if (!this._lastColors) this._lastColors = this._readStored(KEY.lastColors);
      if (this._lastColors && this._lastColors.length === want) return this._lastColors.slice();
      return this._perKeyColours();
    }

    /**
     * After the keyboard changed its own lighting while Per-key was the effect: what does it hold for the keys now? The answer goes
     * in the connection log, so a report shows what the keyboard did with the colours on an Fn press, and one case is repaired:
     * every colour blanked while the app has colours it sent (the keys went dark and stayed dark). A table that is merely different
     * is left alone: it may be what the person set on the keyboard or in other software.
     */
    async _checkPerKeyTable(why) {
      const t = this.transport;
      if (!t || this.mode === 'demo' || !this.readable.colors || !this._perKeyOn()) return;
      if (this._applying || this._restoring || this._healRun || this.dirtyKeys().length) return;
      let held;
      try {
        held = await t.readBlock(BLOCKS.colors.get, 0, 2);
      } catch (_) {
        return;
      }
      if (!this.dev0 || this._applying || this._healRun || this.dirtyKeys().length || held.length !== this.dev0.colors.length) return;
      const lit = (a) => {
        let n = 0;
        for (let i = 0; i < a.length; i++) if (a[i]) n++;
        return n;
      };
      const level = P.getBrightness(this.dev0.led, P.effectOf(P.MODE_CUSTOM));
      const sent = this._lastSent && this._lastSent.length === held.length ? this._lastSent : null;
      this._note(`per-key colours after ${why}: ${lit(held)} lit values on the keyboard, level byte ${level}, ${sent ? (P.same(sent, held) ? 'exactly what the app sent' : `not what the app sent (${lit(sent)} lit values)`) : 'nothing of the app to compare with'}`);
      if (lit(held) > 0) return;
      const master = this._masterColours();
      if (!master || !lit(master)) return;
      const want = P.dimColors(master, this._perKeyShare(this.dev0.led));
      if (!lit(want)) return; // dark on purpose (level 0 with the app dimming)
      const now = Date.now();
      this._heals = this._heals.filter((x) => now - x < 60000);
      if (this._heals.length >= 4) {
        this._note('the keyboard keeps blanking the per-key colours: not putting them back again');
        return;
      }
      this._heals.push(now);
      await this._putPerKeyColours('the keyboard had blanked them');
    }

    /**
     * Sends the per-key colours again (at full strength or dimmed, as the brightness setting says) and commits them. Never runs beside
     * a write of the person's: apply() waits for it.
     */
    _putPerKeyColours(why) {
      if (this._healRun) return this._healRun;
      const run = (async () => {
        const t = this.transport;
        const master = this._masterColours();
        if (!t || !master || this._applying || !this.dev0) return false;
        const want = P.dimColors(master, this._perKeyShare(this.dev0.led));
        this._note(`sending the per-key colours again: ${why}`);
        await t.writeBlock(BLOCKS.colors.set, want, 0);
        this._rememberColours(master, want);
        this._expectEcho();
        await t.commit().catch(() => {});
        await sleep(60);
        return true;
      })().finally(() => {
        this._healRun = null;
      });
      this._healRun = run;
      return run;
    }

    // ----------------------------------------------------------- battery

    async pollBattery() {
      if (!this.transport) return null;
      if (this.transport.noBattery) return null; // the USB-C cable has no battery report; asking would only wait for silence
      let p = null;
      let d = null;
      try {
        d = await this.transport.readBlock(P.CMD.GET_STATUS, 0, 2);
        p = P.parseBattery(d);
      } catch (err) {
        this._batFails++;
        throw err;
      }
      this._batFails = 0;
      // Keep the raw status bytes in the connection log whenever they change, so that if the keyboard reports a charging
      // flag next to the percentage it can be found by plugging the cable in and out and reading the log.
      const hex = Array.from((d || []).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join(' ');
      if (hex !== this._lastStatusHex) {
        this._lastStatusHex = hex;
        this._note(`battery status bytes: ${hex}`);
      }
      if (p !== null) this.setBattery(p, this.mode === 'wired' ? 'usb' : this.mode === 'demo' ? 'demo' : 'dongle');
      return p;
    }

    setBattery(percent, source) {
      const prev = this.battery;
      const now = Date.now();
      // Only a reading from the same source, a little while ago, says which way the level is going.
      const comparable = prev.percent !== null && prev.source === source && now - prev.at < 20 * 60 * 1000;
      if (comparable && percent > prev.percent) this._rose = now;
      else if (comparable && percent < prev.percent) this._rose = 0;
      this.battery = { percent, at: now, source };
      this._record(percent, source);
      if (percent <= 90) this._fullArmed = true;
      this.emit('battery', this.battery);
      // Full: a reading of 100 that came after a lower one, so the keyboard got there by charging. A first reading of 100
      // (the app was just opened) says nothing about charging and is not announced.
      if (comparable && percent >= 100 && prev.percent < 100 && this._fullArmed) {
        this._fullArmed = false;
        this.emit('full', this.battery);
      }
    }

    _loadHistory() {
      try {
        const a = JSON.parse(this.storage.getItem(KEY.history) || '[]');
        return Array.isArray(a) ? a.filter((x) => x && Number.isFinite(x.t) && Number.isFinite(x.p)) : [];
      } catch (_) {
        return [];
      }
    }

    _record(p, source) {
      const last = this.history[this.history.length - 1];
      const now = Date.now();
      const c = this.charging ? 1 : 0; // lets the Battery tab colour charging hours and tell charging from using
      if (last && last.p === p && !!last.c === !!c && now - last.t < 10 * 60 * 1000) return;
      this.history.push({ t: now, p, s: source, c });
      if (this.history.length > HISTORY_LIMIT) this.history.splice(0, this.history.length - HISTORY_LIMIT);
      try {
        this.storage.setItem(KEY.history, JSON.stringify(this.history));
      } catch (_) {
        /* storage full or unavailable: history just won't persist */
      }
    }

    clearHistory() {
      this.history = [];
      try {
        this.storage.removeItem(KEY.history);
      } catch (_) {
        /* ignore */
      }
    }

    // ---------------------------------------------------------- watching

    /**
     * Keeps looking for the keyboard whenever there is no working link, without flicker, and backs off while nothing
     * turns up (3 s, then slower, up to 15 s). `nudge()` runs a look straight away and resets the back-off: the app calls
     * it when the window is shown or focused and when anything is plugged or unplugged.
     */
    watch(opts = {}) {
      this.unwatch();
      const base = opts.intervalMs ?? 3000;
      const max = opts.maxMs ?? 15000;
      let misses = 0;
      let kicked = false;
      let stopped = false;
      const schedule = (ms) => {
        if (stopped) return;
        clearTimeout(this._watchTimer);
        this._watchTimer = setTimeout(loop, ms);
        if (this._watchTimer.unref) this._watchTimer.unref();
      };
      const loop = async () => {
        if (stopped) return;
        const asked = kicked;
        kicked = false;
        const searching = !this.connected && !this._connecting && ['idle', 'error', 'unsupported'].includes(this.status);
        if (searching) {
          const ok = await this.connectAuto({ quiet: true, rounds: 1 }).catch(() => false);
          misses = ok ? 0 : misses + 1;
        } else {
          misses = 0;
          // The window was shown or something was plugged in while a link is up but not working: look again now
          // instead of waiting for the next 4 second health check.
          if (asked && this.transport && !this._connecting && !this._checking && !this._applying) {
            if (this.status === 'error') await this.connectAuto({ quiet: true }).catch(() => false);
            else if (this.status === 'asleep') await this.checkOnline().catch(() => {});
          }
        }
        schedule(Math.min(max, base * 1.6 ** misses));
      };
      this._watchKick = () => {
        misses = 0;
        kicked = true;
        schedule(0);
      };
      this._unwatch = () => {
        stopped = true;
        clearTimeout(this._watchTimer);
        this._watchTimer = null;
        this._watchKick = null;
      };
      schedule(opts.firstMs ?? base);
    }

    unwatch() {
      if (this._unwatch) this._unwatch();
      this._unwatch = null;
    }

    nudge() {
      if (this._watchKick) this._watchKick();
    }

    _startPolling() {
      this._stopPolling();
      this._timer = setInterval(() => this._tick(), this.tickMs);
      if (this._timer.unref) this._timer.unref();
    }

    _stopPolling() {
      if (this._timer) clearInterval(this._timer);
      this._timer = null;
    }

    /**
     * While the app is out of focus (and nothing is waiting to be written): 0 = not away, 1 = away, ask nothing, 2 = away
     * and the slow look is due, which asks the battery and nothing else (see isAway).
     */
    _away() {
      let away = false;
      try {
        away = !!this.isAway && this.mode !== 'demo' && !!this.isAway() && !this.dirtyKeys().length;
      } catch (_) {
        away = false;
      }
      if (!away) {
        this._awaySince = 0;
        return 0;
      }
      const now = Date.now();
      if (!this._awaySince) {
        this._awaySince = now;
        this._lastAwayPoll = now;
        this._note('app is not in focus: not asking the keyboard anything until it is, apart from the battery every few minutes');
        return 1;
      }
      if (now - this._lastAwayPoll >= this.awayPollMs) {
        this._lastAwayPoll = now;
        return 2;
      }
      return 1;
    }

    async _tick() {
      if (!this.transport || this._applying || this._connecting) return;
      const away = this._away();
      if (away) {
        // Out of focus: no questions to the keyboard. The slow look reads the battery only, and a failed read is left alone.
        if (away === 2 && this.status === 'ready' && !this.transport.noBattery) await this.pollBattery().catch(() => {});
        return;
      }
      if (this.status === 'error') {
        // The link is up but will not hand over settings. A second look at the same handle rarely helps, so every
        // other round closes it and starts over, which is what unplugging and replugging would do.
        if (this._checking) return;
        this._errTicks++;
        if (this._errTicks >= this._errGap) {
          this._errTicks = 0;
          this._errGap = Math.min(this._errGap * 2, 8);
          this._note('link is up but silent: closing it and starting over');
          return void (await this.connectAuto({ quiet: true }).catch(() => false));
        }
        return this.checkOnline();
      }
      if (this.status === 'asleep') {
        if (this._checking) return;
        await this.checkOnline();
        // While asleep, check whether something else has come up that can serve settings (a cable plugged in while the
        // keyboard was switched over). Listing devices is cheap; only another interface is worth closing the link for.
        if (this.status === 'asleep' && this.transport && this.discover && Date.now() - this._lastRescan >= this._rescanGap) {
          this._lastRescan = Date.now();
          const list = await this.discover().catch(() => []);
          this._noteCable(list);
          if (list.some((c) => c.meta.supported !== false && c.meta.id !== this.ifaceId)) {
            this._rescanGap = Math.min(this._rescanGap * 2, 120000);
            await this.connectAuto({ quiet: true }).catch(() => false);
          }
        }
        return;
      }
      if (this.status !== 'ready') return;
      if (this._wakeSeen && !this._checking) {
        await this.checkOnline(); // an online event that came while a write was running (checkOnline waits for writes)
        if (this.status !== 'ready') return;
      }
      await this._lookForCable(); // a plug event that was missed must not leave the charging bolt out
      if (this.status !== 'ready') return;
      if (await this._quiet()) return; // nobody is at the computer: let the keyboard's sleep timer run
      if (this.status !== 'ready') return;
      if (this.mode !== 'demo' && !this._syncOff && Date.now() - this._lastSync >= this.syncMs && !this.dirtyKeys().length) {
        await this._syncFromKeyboard();
        if (this.status !== 'ready') return;
      }
      if (this.transport.noBattery) {
        // No battery to ask about on the cable, so a read of the lighting block is what shows the link is still alive.
        if (Date.now() - this._lastSync >= this.syncMs) {
          this._lastSync = Date.now();
          await this.checkOnline();
        }
        return;
      }
      // The level moves while the keyboard charges, so it is read more often then. A keyboard that never answers the
      // battery query (some wired modes) is asked rarely instead.
      const base = this.charging ? Math.min(this.chargePollMs, this.pollMs) : this.pollMs;
      const every = this._batFails >= 3 ? this.pollMs * 10 : base;
      if (Date.now() - this.battery.at < every) return;
      try {
        await this.pollBattery();
      } catch (_) {
        await this.checkOnline();
      }
    }

    /**
     * True while the computer has been left alone, so the keyboard can reach its own sleep timeout instead of being
     * kept awake by the app's regular reads. Never true for the demo keyboard, with unsaved edits, or when the page
     * cannot tell how long the computer has been idle. One look every quietPollMs still goes through.
     */
    async _quiet() {
      if (!this.idleSeconds || this.mode === 'demo' || this.dirtyKeys().length) return false;
      let idle = 0;
      try {
        idle = Number(await this.idleSeconds());
      } catch (_) {
        return false;
      }
      if (!(idle >= this.quietAfterSec)) {
        this._quietSince = 0;
        return false;
      }
      const now = Date.now();
      if (!this._quietSince) {
        this._quietSince = now;
        this._lastQuietPoll = now;
        this._note(`computer idle for ${Math.round(idle)} s: not asking the keyboard anything so its own sleep timer can run`);
      }
      if (now - this._lastQuietPoll >= this.quietPollMs) {
        this._lastQuietPoll = now;
        return false;
      }
      return true;
    }

    // ----------------------------------------------------------- editing

    effect() {
      if (!this.cur) return null;
      const mode = P.getMode(this.cur.led);
      return P.effectOf(mode) || { mode, name: `Mode ${mode}`, slot: -1, speed: false, color: false, multi: false, unknown: true };
    }

    _edit(fn) {
      if (!this.cur) return false;
      fn(this.cur);
      this.emit('change');
      return true;
    }

    setEffect(mode) {
      const e = P.effectOf(mode);
      if (!e) return false;
      return this._edit((c) => {
        P.setMode(c.led, mode);
        // Colourful-only effects must run multicolour and Static cannot, so fix the slot now and the
        // preview, the Colour card and what gets written all agree.
        P.settleColor(c.led, e);
      });
    }

    setBrightness(v) {
      return this._edit((c) => P.setBrightness(c.led, this.effect(), Math.min(v, this.brightMax)));
    }

    setSpeed(v) {
      return this._edit((c) => P.setSpeed(c.led, this.effect(), v));
    }

    setColorIndex(i) {
      return this._edit((c) => P.setColorIndex(c.led, this.effect(), i));
    }

    setPaletteColor(j, rgb) {
      const e = this.effect();
      if (!e || e.slot < 0) return false;
      // Editing one colour writes the whole table back. Without the keyboard's own table that would overwrite every other
      // colour with a stand-in, so it is not offered.
      if (!this.readable.rgb) return false;
      return this._edit((c) => P.setPaletteColor(c.rgb, e, j, rgb));
    }

    setSleepValue(v) {
      return this._edit((c) => P.setSleepValue(c.led, v));
    }

    /** Paints the given LED indices; switching to per-key mode happens on apply. */
    paintKeys(leds, rgb) {
      return this._edit((c) => {
        for (const l of leds) P.setKeyColor(c.colors, l, rgb);
      });
    }

    /** fn(led) -> [r,g,b] for each of the given LED indices. */
    paintKeysWith(leds, fn) {
      return this._edit((c) => {
        for (const l of leds) P.setKeyColor(c.colors, l, fn(l));
      });
    }

    /**
     * The per-key colours that must go out again with a config sent while Per-key is the effect. The keyboard lights the
     * colours that arrived with a config, so a config on its own (a brightness or sleep change made on another page) leaves
     * the keys dark. The colours the app read from the keyboard are used; where the cable does not hand them over, the ones
     * this app last wrote are (kept on this computer too). Null when neither exists.
     */
    _perKeyColours() {
      const want = this.cur && this.cur.colors ? this.cur.colors.length : 0;
      if (!want) return null;
      if (this.readable.colors) return this.cur.colors.slice();
      if (this._lastColors && this._lastColors.length === want) return this._lastColors.slice();
      if (this.mode === 'demo') return null;
      const arr = this._readStored(KEY.lastColors);
      if (arr && arr.length === want) return (this._lastColors = arr).slice();
      return null;
    }

    _readStored(key) {
      try {
        const raw = this.storage.getItem(key);
        const arr = raw ? JSON.parse(raw) : null;
        return Array.isArray(arr) ? Uint8Array.from(arr) : null;
      } catch (_) {
        return null; // unreadable: nothing remembered
      }
    }

    /**
     * Remembers a per-key write: `master` is the colours as the person has them (full strength), `sent` what went to the keyboard
     * (the same colours at the brightness level in force). Never kept for the demo keyboard.
     */
    _rememberColours(master, sent) {
      this._lastColors = Uint8Array.from(master);
      this._lastSent = Uint8Array.from(sent || master);
      if (this.mode === 'demo') return; // playing with the demo keyboard never touches what belongs to the real one
      try {
        this.storage.setItem(KEY.lastColors, JSON.stringify(Array.from(this._lastColors)));
        this.storage.setItem(KEY.lastSent, JSON.stringify(Array.from(this._lastSent)));
      } catch (_) {
        /* storage full or unavailable: the copy in memory still serves this session */
      }
    }

    /**
     * How much of full strength the per-key colours go out at. With the keyboard dimming (the default) that is always all of it: the
     * keyboard scales what it shows by the brightness byte of the effect (the byte its Fn keys change as well), so colours that were
     * dimmed here too were dimmed twice, and one Fn step then moved the keys by a different amount depending on where the level was,
     * down to nearly dark. With the app dimming it is the effect's own level as a share of the levels.
     */
    _perKeyShare(led) {
      if (this.perKeyDim !== 'app') return 1;
      return P.levelShare(P.getBrightness(led, P.effectOf(P.MODE_CUSTOM)), this.brightMax);
    }

    /**
     * What the keyboard holds for the keys, turned back into the colours the person painted. When it is exactly what this app
     * last sent (dimmed), the full-strength colours kept with it are returned; anything else (another program, the keyboard
     * itself, another keyboard) is taken as it is, because then nothing is known about a stronger version of it.
     */
    _toMaster(held) {
      if (this.mode !== 'demo') {
        if (!this._lastColors) this._lastColors = this._readStored(KEY.lastColors);
        if (!this._lastSent) this._lastSent = this._readStored(KEY.lastSent);
      }
      const m = this._lastColors;
      const sent = this._lastSent;
      if (m && sent && m.length === held.length && sent.length === held.length && P.same(sent, held)) return m.slice();
      return held.slice();
    }

    dirtyKeys() {
      if (!this.cur || !this.dev0) return [];
      return ORDER.filter((k) => !P.same(this.cur[k], this.dev0[k]));
    }

    get dirty() {
      return this.dirtyKeys().length > 0;
    }

    revert() {
      if (!this.dev0) return;
      this.cur = clone(this.dev0);
      this.emit('change');
    }

    // ------------------------------------------------------------ writing

    /**
     * Writes every changed block in the order the OEM driver uses (config, palette, per-key colours),
     * commits, then reads each block back. `ok: false` means the keyboard answered but did not keep what
     * we sent. `modeOk` says whether the effect the keyboard now reports is the one we asked for.
     */
    async apply(onProgress, opts = {}) {
      if (!this.transport || !this.cur) throw new CommError('not connected');
      if (this._healRun) await this._healRun.catch(() => {}); // the colours being put back after the keyboard blanked them go first
      if (this._applying) throw new CommError('already applying');
      this._applying = true;
      try {
        // Painting keys means "use per-key mode". A restore writes back exactly what was remembered, mode included.
        if (!opts.restore && this.dirtyKeys().includes('colors') && P.getMode(this.cur.led) !== P.MODE_CUSTOM) {
          P.setMode(this.cur.led, P.MODE_CUSTOM);
        }
        const dirty = this.dirtyKeys();
        if (!dirty.length) return { ok: true, written: [], modeOk: true, committed: false };

        // The OEM driver sends the palette with every config change, even for effects that ignore it. That is done over the
        // dongle only: over the USB-C cable the palette is its own command, and a block that is not being changed is not
        // sent (least written, least that can go wrong on a link no real keyboard has confirmed yet). Never a stand-in.
        const wired = this.transport.kind === 'feature';
        const withLed = !wired && this.readable.rgb;
        // A config written while Per-key is the effect takes its colours with it: sent alone (brightness, speed or sleep changed on
        // another page) it leaves the keys dark and the colours gone until they are painted again.
        const perKeyOn = dirty.includes('led') && !dirty.includes('colors') && P.getMode(this.cur.led) === P.MODE_CUSTOM;
        const resend = perKeyOn ? this._perKeyColours() : null;
        let keys = ORDER.filter((k) => dirty.includes(k) || (k === 'rgb' && dirty.includes('led') && withLed) || (k === 'colors' && !!resend));
        // Over the USB-C cable the official driver sends the colour blocks first and the lighting block last (colours, a read of
        // the config, then the config write that switches the effect on). The keyboard shows the per-key colours it holds when
        // that config arrives, so a config sent before the colours leaves the per-key effect with nothing to show.
        if (wired) keys = [...keys.filter((k) => k !== 'led'), ...keys.filter((k) => k === 'led')];
        if (keys.includes('led') && !P.isValidLed(this.cur.led)) {
          throw new CommError('Refusing to write a lighting block that fails its integrity check.');
        }

        const t = this.transport;

        // Write only what was edited. Each block is read fresh from the keyboard and just the bytes that differ from
        // what this session last read are replaced. Bytes the app does not know about (the knob function, Fn-key
        // changes made on the keyboard since the last read) therefore are not overwritten by an out-of-date copy.
        const base = {};
        const pre = {}; // what the keyboard held for each block just before this write
        let preReadFailed = false; // one block that got no answer: the link is slow right now, so the rest are not asked (each would wait out its own timeout before the change is even sent)
        for (const k of keys) {
          if (k === 'colors' && resend && !dirty.includes('colors')) {
            // Sent again as the app holds them: what the keyboard answers now may already be blank.
            base[k] = resend;
            pre[k] = this._lastSent && this._lastSent.length === resend.length ? this._lastSent : this.dev0[k];
            continue;
          }
          let fresh = null;
          try {
            // The lighting block gets the full number of tries; the palette and per-key colours two (as in refresh()), so a slow
            // wireless link does not hold the change back for seconds before it is sent.
            if (this.readable[k] && !preReadFailed) fresh = await (k === 'led' ? t.readBlock(BLOCKS[k].get) : t.readBlock(BLOCKS[k].get, 0, 2));
          } catch (_) {
            fresh = null; // could not re-read: fall back to writing our copy as it is
            preReadFailed = true;
          }
          // The person's edits are laid over the keyboard's colours at full strength, so what it holds dimmed is brought back first.
          const full = k === 'colors' && fresh ? this._toMaster(fresh) : fresh;
          const usable = full && full.length === this.cur[k].length && (k !== 'led' || P.isValidLed(full));
          base[k] = usable ? mergeEdits(full, this.dev0[k], this.cur[k]) : this.cur[k].slice();
          pre[k] = usable ? fresh : k === 'colors' && this._lastSent && this._lastSent.length === this.dev0[k].length ? this._lastSent : this.dev0[k];
        }

        const out = { led: this.cur.led, rgb: this.cur.rgb, colors: this.cur.colors };
        for (const k of keys) out[k] = base[k];
        if (keys.includes('led')) {
          // exactLed: the block is written as it is (apart from the apply flag). The low-battery light uses it to put the person's
          // own lighting back byte for byte, including a colour-mode byte the red light had to change.
          const colour = !opts.exactLed && (!!opts.restore || dirty.includes('rgb') || dirty.includes('colors') || P.editsColour(this.dev0.led, this.cur.led));
          out.led = P.prepareLedForWrite(out.led, P.effectOf(P.getMode(out.led)) || this.effect(), { colour, wired });
        }

        // The keyboard shows the per-key colours at full strength whatever the per-key brightness byte says, so the level is applied
        // here: the colours go out dimmed by it, and the app keeps (and shows, and remembers) them at full strength.
        let fullColors = null;
        if (keys.includes('colors')) {
          fullColors = out.colors;
          out.colors = P.dimColors(fullColors, this._perKeyShare(out.led));
        }

        // Only the bytes this write changes have to come back as sent. The firmware rewrites some bytes of its own (a counter,
        // a flag, the knob), and that is not a write that failed.
        const intended = {};
        for (const k of keys) intended[k] = changedOffsets(pre[k], out[k], k === 'led' ? P.OFF.APPLY : -1);

        const totalPackets = keys.reduce((n, k) => n + Math.ceil(out[k].length / P.CHUNK), 0);
        let done = 0;
        let wroteBefore = false;
        for (const k of keys) {
          // The official driver asks the keyboard for its config between the colours and the config write (over the cable).
          if (wired && k === 'led' && wroteBefore) await t.readBlock(BLOCKS.led.get, 0, 1).catch(() => {});
          try {
            await t.writeBlock(BLOCKS[k].set, out[k], 0, () => {
              done++;
              if (onProgress) onProgress(done / totalPackets);
            });
          } catch (err) {
            // The keyboard can take the block and the acknowledgement still go missing. If it now holds exactly what was
            // sent, the write worked and there is nothing to report.
            if (!(await this._landed(t, k, out[k], err))) throw err;
            this._note(`${k} block: no acknowledgement, but the keyboard holds what was sent`);
            if (onProgress) onProgress(Math.min(1, ++done / totalPackets));
          }
          if (k === 'colors') this._rememberColours(fullColors, out.colors);
          wroteBefore = true;
          await sleep(40);
        }

        let committed = true;
        this._expectEcho();
        try {
          await t.commit();
        } catch (_) {
          committed = false; // some units may not echo or need the commit; the read-back below decides
        }
        await sleep(60);

        let allOk = true;
        const back = {};
        const unverified = []; // sent, but the keyboard could not be asked what it now holds (the cable cannot give some blocks back; a 2.4G link can be slow to answer)
        let slowLink = false; // some block went unchecked because the keyboard did not answer in time (not because the link cannot do it)
        for (const k of keys) {
          if (k === 'colors' && resend && !dirty.includes('colors')) continue; // nothing new to check: the block is as the app held it
          if (this.readable[k]) {
            try {
              back[k] = await this._readBack(t, k, out[k], intended[k]);
            } catch (err) {
              // The palette and the per-key colours were acknowledged fragment by fragment as they were written, so a read-back that
              // gets no answer (the cable cannot give them back at all; a 2.4G link can be slow for one request) leaves that part
              // unchecked. It used to throw here, so a change that had already reached the keyboard showed "no answer to command 0x49".
              // The lighting block is the same once its write was acknowledged: it is sent and committed, and a keyboard that is still
              // busy saving can drop the answer to every try (it did, three times in a row). It used to be rethrown, which left the
              // person's edit marked as not yet sent and the app asking the keyboard nothing from then on, so it missed every change
              // made with the Fn keys. A link that is really gone still fails: the checks that follow and the next tick find that.
              // (The cable has no acknowledgement per fragment, so there a lighting block that cannot be read back is not known to have
              // landed, and it is still reported as a failure.)
              if (k === 'led' && (t.optionalBlocks || !(err instanceof CommError))) throw err;
              if (!t.optionalBlocks && !(err instanceof CommError)) throw err;
              if (!t.optionalBlocks) slowLink = true;
              if (k === 'led') this._lastSync = 0; // look again at the next tick, to check what the keyboard really holds
            }
          }
          if (!back[k]) {
            unverified.push(k);
            this.dev0[k] = (k === 'colors' ? fullColors : out[k]).slice();
            continue;
          }
          if (!holdsChanges(back[k], out[k], intended[k])) allOk = false;
          this.dev0[k] = k === 'colors' ? this._toMaster(back[k]) : back[k];
        }
        const modeOk = !back.led || back.led[P.OFF.MODE] === out.led[P.OFF.MODE];
        this.cur = clone(this.dev0);
        // Remember what the keyboard really accepted, so it can be put back after a reset.
        if (allOk && modeOk && !opts.noKeep) this._saveKeep(readableOnly(this.dev0, Object.fromEntries(ORDER.map((k) => [k, this.readable[k] && !unverified.includes(k)]))));
        this.emit('change');
        // The person applied lighting of their own while the red light was on: that is their choice now, so nothing is put back.
        if (this._lowLight && !opts.lowLight) this._clearLowLight();
        const result = { ok: allOk, written: keys, modeOk, committed, mode: P.getMode(this.dev0.led), unverified, slowLink, colorsResent: !!resend && !dirty.includes('colors'), colorsMissing: perKeyOn && !resend };
        this.emit('applied', result);
        return result;
      } finally {
        this._applying = false;
      }
    }

    /**
     * Reads a block back after a write until it shows what was sent. The keyboard can take a moment to apply a config after
     * the commit, and an answer read too early still describes the old settings: reading once and calling that a failure
     * showed an error for changes that went through a moment later. The last answer is returned whether it matches or not;
     * the caller decides. If nothing could be read at all the error is thrown.
     */
    async _readBack(t, k, out, idx) {
      let last = null;
      const started = Date.now();
      for (const pause of this.verifyDelays) {
        if (pause > 0) await sleep(pause);
        try {
          last = await t.readBlock(BLOCKS[k].get);
        } catch (err) {
          if (!last) throw err; // never read: the caller decides what that means
          break; // an earlier answer exists; a link that stopped answering is not made to wait through every pause
        }
        if (holdsChanges(last, out, idx)) {
          if (Date.now() - started > 400) this._note(`${k} block: the keyboard showed the change after ${Date.now() - started} ms`);
          break;
        }
      }
      return last;
    }

    /**
     * After a write that was not acknowledged: does the keyboard hold exactly what was sent anyway? Only a missing
     * acknowledgement is looked at; any other failure (the link is gone) stays an error.
     */
    async _landed(t, k, out, err) {
      if (!(err instanceof CommError) || !/not acknowledged/.test(err.message || '')) return false;
      if (!this.readable[k]) return false;
      try {
        await sleep(250);
        const got = await t.readBlock(BLOCKS[k].get, 0, 1);
        if (k === 'led' ? !P.sameLed(got, out) : !P.same(got, out)) return false;
        return true;
      } catch (_) {
        return false;
      }
    }

    // ----------------------------------------------------------- backups

    exportBackup() {
      if (!this.dev0) return null;
      return {
        app: 'aula-control',
        version: 1,
        at: new Date().toISOString(),
        mode: this.mode,
        led: Array.from(this.dev0.led),
        rgb: Array.from(this.dev0.rgb),
        colors: Array.from(this.dev0.colors),
        ...(this.unread.length ? { unread: this.unread } : {}),
      };
    }

    _backupOnce() {
      try {
        if (this.storage.getItem(KEY.backup)) return;
        if (this.unread.length) return; // stand-ins are not the keyboard's settings; a later full read makes the first backup
        this.storage.setItem(KEY.backup, JSON.stringify(this.exportBackup()));
      } catch (_) {
        /* backup is best-effort */
      }
    }

    firstBackup() {
      try {
        const raw = this.storage.getItem(KEY.backup);
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    }

    /** Loads a backup into the editable copy (nothing is written until apply). */
    importBackup(obj) {
      if (!this.cur) return { ok: false, error: 'Connect the keyboard first.' };
      if (!obj || obj.app !== 'aula-control' || !Array.isArray(obj.led) || !Array.isArray(obj.rgb) || !Array.isArray(obj.colors)) {
        return { ok: false, error: 'This file is not an Aula Control backup.' };
      }
      // A backup made over the cable can hold stand-ins for blocks the keyboard did not hand over; those are not taken from
      // it. Neither is a palette when this link could not read the keyboard's own (writing it would replace colours the app
      // has never seen). Per-key colours are taken: loading them is the user asking for exactly that.
      const skipped = (k) => (Array.isArray(obj.unread) && obj.unread.includes(k)) || (k === 'rgb' && !this.readable.rgb);
      const led = Uint8Array.from(obj.led);
      const rgb = skipped('rgb') ? this.cur.rgb.slice() : Uint8Array.from(obj.rgb);
      const colors = skipped('colors') ? this.cur.colors.slice() : Uint8Array.from(obj.colors);
      if (!P.isValidLed(led)) return { ok: false, error: 'The lighting data in this backup is damaged.' };
      if (rgb.length !== this.cur.rgb.length || colors.length !== this.cur.colors.length) {
        return { ok: false, error: 'This backup was made for a different keyboard layout.' };
      }
      this.cur = { led, rgb, colors };
      this._learnBrightness(led);
      this.emit('change');
      return { ok: true };
    }
  }

  return { Session, BLOCKS, ORDER, memoryStorage, LOW_LIGHT };
});
