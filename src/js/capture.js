/*
 * Traffic recorder, page side.
 *
 * What it does:
 *   - puts the HID tap (hid-tap.js) on WebHID before anything opens the keyboard, so every report of every link (2.4G dongle, USB-C
 *     cable, F75 Max, F75 HE) is recorded, whichever part of the app sends it;
 *   - hands the records to the main process in small batches (every quarter of a second, and at once when the window hides or
 *     closes). The main process writes them to a file (main.js, capture-store.js). The window being out of focus, minimised or hidden in
 *     the tray changes nothing: timers here are not throttled (main.js: backgroundThrottling false) and the file is written by the
 *     main process;
 *   - listens passively: every AULA vendor interface that the app is not using is opened only to read, so the keyboard's own
 *     notices and its answers to ANOTHER program (the official AULA driver) are recorded too. The moment the app wants such a
 *     device, the tap lets go of it first (hid-tap.js), so the app never meets a device that is "already open";
 *   - forwards the notes the engine makes ("link is up but silent", "cable plugged in", status changes) as NOTE lines.
 *
 * It sends nothing to the keyboard, ever. Without the desktop app (a browser tab, the tests) the last records are kept in memory.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (!root.AULA_PREVIEW) {
    // The little live pictures of the UI chooser do not record. Started right here, so the tap is on WebHID before the app opens anything.
    root.AulaCapture = api.create({ root });
    root.AulaCapture.start();
  }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const NAME_RE = /aula|f75|f87/i;
  const MEMORY_MAX = 6000;

  /**
   * @param env  { root, host (the capture bridge, or null), Tap, F, P, navigator, flushMs, scanMs } (everything optional; tests give fakes)
   */
  function create(env = {}) {
    const root = env.root || globalThis;
    const host = env.host !== undefined ? env.host : (root.aulaHost && root.aulaHost.capture) || null;
    const Tap = env.Tap || root.AulaHidTap;
    const F = env.F || root.AulaCaptureFormat;
    const P = env.P || root.AulaProtocol;
    const nav = env.navigator || root.navigator || {};
    const flushMs = env.flushMs ?? 250;
    const scanMs = env.scanMs ?? 5000;

    const state = { on: true, passive: true, file: '', folder: '', bytes: 0, total: 0, files: 0, error: '', official: false, installed: false, why: '' };
    let buf = [];
    let flushTimer = null;
    let scanTimer = null;
    let scanning = false;
    let control = null;
    const memory = []; // records kept here when there is no main process to write them
    const fails = new WeakMap(); // device -> { n, next } for passive opens that failed
    const listeners = new Set();
    const changed = () => listeners.forEach((fn) => { try { fn(); } catch (_) { /* a broken listener must not stop the recorder */ } });

    // ---------------------------------------------------------------- records out

    function send(batch) {
      if (!batch.length) return;
      if (host) {
        try {
          host.append(batch);
        } catch (_) {
          /* the main process is gone: nothing to do */
        }
      } else {
        memory.push(...batch);
        if (memory.length > MEMORY_MAX) memory.splice(0, memory.length - MEMORY_MAX);
      }
    }

    function flush() {
      clearTimeout(flushTimer);
      flushTimer = null;
      if (!buf.length) return;
      const batch = buf;
      buf = [];
      send(batch);
    }

    function push(rec) {
      if (!state.on) return;
      buf.push(rec);
      if (buf.length >= 200) flush();
      else if (!flushTimer) flushTimer = setTimeout(flush, flushMs);
    }

    /** A remark in the capture ("window hidden", "status: ready"). */
    function note(text, src = 'app') {
      push({ k: 'note', src, t: Date.now(), x: String(text).slice(0, 500) });
    }

    // ---------------------------------------------------------------- passive listening

    const isAulaVendor = (d) => {
      if (!(d.collections || []).some((c) => c.usagePage >= 0xff00)) return false;
      return !!(P && P.deviceFor && P.deviceFor(d.vendorId, d.productId)) || NAME_RE.test(d.productName || '');
    };

    /** Looks at what is plugged in: announces every AULA vendor interface, and (when allowed) opens the idle ones to listen. */
    async function scan() {
      if (!control || !nav.hid || scanning) return;
      scanning = true;
      try {
        const devices = await nav.hid.getDevices();
        const now = Date.now();
        for (const d of devices) {
          if (!isAulaVendor(d)) continue;
          control.attach(d);
          if (!state.on || !state.passive) {
            await control.passiveClose(d); // listening was switched off: let go of what the tap had opened
            continue;
          }
          if (d.opened) continue;
          const f = fails.get(d);
          if (f && now < f.next) continue;
          const r = await control.passiveOpen(d);
          if (r.ok) fails.delete(d);
          else if (!/already open|a moment ago/.test(r.error || '')) fails.set(d, { n: (f ? f.n : 0) + 1, next: now + Math.min(60000, 2000 * 2 ** (f ? f.n : 0)) });
        }
      } catch (_) {
        /* the device list was not available this time */
      } finally {
        scanning = false;
      }
    }

    // ---------------------------------------------------------------- settings

    function apply(s) {
      if (!s) return;
      state.on = !!s.on;
      state.passive = !!s.passive;
      for (const k of ['file', 'folder', 'bytes', 'total', 'files', 'error', 'official']) if (k in s) state[k] = s[k];
      if (control) control.setEnabled(state.on);
      if (!state.on) buf = [];
      changed();
    }

    async function refresh() {
      if (!host) return state;
      try {
        apply(await host.status());
      } catch (_) {
        /* keep what is known */
      }
      return state;
    }

    async function set(patch) {
      if (!host) {
        if (typeof patch.on === 'boolean') state.on = patch.on;
        if (typeof patch.passive === 'boolean') state.passive = patch.passive;
        apply({ on: state.on, passive: state.passive });
      } else {
        try {
          flush();
          apply(await host.set(patch));
        } catch (_) {
          /* unchanged */
        }
      }
      scan();
      return state;
    }

    // ---------------------------------------------------------------- reading it back

    /** The last lines of the capture, as text. From the file when the desktop app has it, from memory otherwise. */
    async function tail(n = 300) {
      flush();
      if (host) {
        try {
          return (await host.tail(n)) || '';
        } catch (_) {
          return '';
        }
      }
      if (!F || !memory.length) return '';
      const fmt = F.createFormatter({ startedAt: memory[0].t });
      let text = '';
      for (const r of memory) text += fmt.line(F.sanitize(r, 'app'));
      text += fmt.flush();
      return text.split('\n').filter(Boolean).slice(-n).join('\n');
    }

    // ---------------------------------------------------------------- the engine's own notes

    /**
     * Writes what a session says about itself into the capture. `session` is an engine Session (F75 / dongle / cable) or a Max / HE
     * session: they all have on(name, fn).
     */
    function attachSession(session, name) {
      if (!session || typeof session.on !== 'function') return;
      // Whatever a session emits, a remark that cannot be made never reaches the session: the recorder is only ever a bystander.
      const safe = (fn) => (arg) => {
        try {
          fn(arg);
        } catch (_) {
          /* not worth stopping anything for */
        }
      };
      session.on('log', safe((l) => { if (l && l.dir === 'note') note(`${name}: ${l.hex}`); }));
      session.on('status', safe((s) => { if (s && s.status) note(`${name}: status ${s.status}${s.detail ? ` (${s.detail})` : ''}`); }));
      session.on('result', safe(() => {
        const r = session.last;
        if (r) note(`${name}: ${r.name || 'job'} ${r.ok ? 'finished' : 'FAILED'}${r.error ? ` (${r.error})` : ''}`);
      }));
      session.on('presence', safe(() => note(`${name}: ${session.present ? `keyboard seen on the ${session.link || 'link'}` : 'keyboard gone'}`)));
    }

    // ---------------------------------------------------------------- start

    function start() {
      if (state.installed) return state;
      if (Tap && Tap.install) {
        const t = Tap.install(push, { src: 'app', root });
        if (t && t.ok) {
          control = t;
          state.installed = true;
        } else {
          state.why = (t && t.reason) || 'not installed';
        }
      }
      if (root.addEventListener) {
        root.addEventListener('pagehide', flush);
        root.addEventListener('beforeunload', flush);
      }
      if (root.document && root.document.addEventListener) {
        root.document.addEventListener('visibilitychange', () => {
          note(`page ${root.document.visibilityState}`);
          if (root.document.visibilityState === 'hidden') flush();
        });
      }
      if (nav.hid && nav.hid.addEventListener) {
        let t = null;
        for (const type of ['connect', 'disconnect']) nav.hid.addEventListener(type, () => { clearTimeout(t); t = setTimeout(scan, 300); });
      }
      refresh().then(() => scan());
      scanTimer = setInterval(() => { scan(); }, scanMs);
      if (scanTimer && scanTimer.unref) scanTimer.unref();
      if (host && host.onOfficialState) host.onOfficialState((s) => { state.official = !!(s && s.open); changed(); });
      return state;
    }

    function stop() {
      clearInterval(scanTimer);
      clearTimeout(flushTimer);
      flush();
      if (control && control.uninstall) control.uninstall();
      control = null;
      state.installed = false;
    }

    return {
      start,
      stop,
      note,
      flush,
      scan,
      refresh,
      set,
      tail,
      attachSession,
      apply,
      get state() {
        return state;
      },
      get control() {
        return control;
      },
      get hasHost() {
        return !!host;
      },
      onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      openFolder: () => (host ? host.openFolder() : Promise.resolve(false)),
      saveCopy: () => (host ? host.saveCopy() : Promise.resolve(false)),
      clearOld: () => (host ? host.clearOld() : Promise.resolve(0)),
      openOfficial: () => (host ? host.openOfficial() : Promise.resolve({ ok: false })),
      closeOfficial: () => host && host.closeOfficial && host.closeOfficial(),
    };
  }

  return { create };
});
