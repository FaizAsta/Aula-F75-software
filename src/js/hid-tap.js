/*
 * HID tap: sees every report that passes through WebHID in this window, whichever part of the app (or of a web page) sends it.
 *
 * Why here and not in each protocol file: the F75 dongle (transport.js), the USB-C cable (its feature reports), the F75 Max
 * (max.js) and the F75 HE (he.js) all end up at the same four calls on a HIDDevice: sendReport, sendFeatureReport,
 * receiveFeatureReport and the "inputreport" event. Watching those four sees every byte on every link, with the real report
 * id and size, and nothing that is added to the app later can forget to log.
 *
 * It only watches. The calls go through unchanged (same arguments, same result, same errors); what it adds is a record
 * handed to `sink(record)`. A record is a plain object of strings and numbers so it can cross into another process:
 *   k     kind: tx | rx (output / input report), ftx | frx (feature report sent / read), open, close, err, done (a slow call),
 *         dev (a device was seen), ui (a click or a changed control on a web page), req (requestDevice), hot (plug / unplug), note
 *   t     Date.now() when it happened          src   who: 'app' | 'passive' | 'official' | 'host'
 *   n     the device's number in this window   rid   report id            len   bytes in the report
 *   h     the bytes as hex ("13 04 00 ...")    sum   checksum of the bytes, only when `h` is cut short (see fullBytes)
 *   ms    how long the call took               e     the error text, when the call failed          x   free text
 *
 * "Passive" listening: a device nobody is using can still be opened just to read what the keyboard sends (its answers to
 * another program, its own notices). The tap owns such a handle only until the app wants the device: the app's own open()
 * closes the passive handle first, so a caller never meets "already open".
 *
 * `install` is written as ONE self-contained function on purpose: it is run as it stands inside a web page of the official
 * AULA driver (the main process hands out its source text, see official-driver.js), where nothing outside it exists.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AulaHidTap = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  /**
   * @param sink     function(record)
   * @param options  { src: 'app', root: globalThis, enabled: true, fullBytes: 1024, headBytes: 128, slowMs: 150, idleMs: 15000,
   *                   clicks: false (record clicks and changed controls of the page), requests: true (requestDevice, plug events),
   *                   plain: false (return only { ok } instead of the control object) }
   * @returns the control object (see the end), or { ok: false, reason }
   */
  function install(sink, options) {
    const o = options || {};
    const root = o.root || globalThis;
    const HID = root.HIDDevice;
    const MARK = Symbol.for('aula.hidTap');
    if (typeof sink !== 'function') return { ok: false, reason: 'no sink' };
    if (!HID || !HID.prototype) return { ok: false, reason: 'WebHID is not available in this window' };
    const proto = HID.prototype;
    if (proto[MARK]) return o.plain ? { ok: true, already: true } : proto[MARK];

    const SRC = o.src || 'app';
    const FULL = o.fullBytes || 1024; // a report up to this size is recorded whole; a bigger one (the F75 Max's 4096-byte picture chunks) as its start, its size and a checksum
    const HEAD = o.headBytes || 128;
    const SLOW = o.slowMs || 150; // a call that takes longer than this gets a line of its own
    const IDLE = o.idleMs || 15000; // how long the app must have left a closed device alone before a passive listener may take it
    let enabled = o.enabled !== false;

    const hexTab = [];
    for (let i = 0; i < 256; i++) hexTab.push((i + 256).toString(16).slice(1));
    const now = () => Date.now();
    const perf = () => (root.performance && typeof root.performance.now === 'function' ? root.performance.now() : Date.now());
    const since = (t0) => Math.round((perf() - t0) * 10) / 10;
    const errText = (err) => {
      try {
        return (err && (err.name ? err.name + ': ' : '') + (err.message || '')) || String(err);
      } catch (_) {
        return 'error';
      }
    };

    function bytesOf(d) {
      try {
        if (d && ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
        if (d && Object.prototype.toString.call(d) === '[object ArrayBuffer]') return new Uint8Array(d);
      } catch (_) {
        /* not bytes */
      }
      return new Uint8Array(0);
    }

    /** Puts the bytes on the record: all of them as hex, or for a big report its start, its length and an FNV-1a checksum of all of it. */
    function pack(rec, u8) {
      rec.len = u8.length;
      const cut = u8.length > FULL;
      const n = cut ? Math.min(HEAD, u8.length) : u8.length;
      let s = '';
      for (let i = 0; i < n; i++) s += (i ? ' ' : '') + hexTab[u8[i]];
      rec.h = s;
      if (cut) {
        let h = 0x811c9dc5;
        for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 0x01000193) >>> 0;
        rec.sum = ('00000000' + h.toString(16)).slice(-8);
      }
      return rec;
    }

    /** "ff60/0061 in[0x00:32B] out[0x00:32B] feature[]" for every collection the device publishes. Read from the descriptor; nothing is sent. */
    function usageText(dev) {
      try {
        const size = (list) =>
          (list || []).map((r) => {
            const bits = (r.items || []).reduce((n, i) => n + (i.reportSize || 0) * (i.reportCount || 0), 0);
            return '0x' + ((r.reportId || 0) + 256).toString(16).slice(1) + ':' + Math.ceil(bits / 8) + 'B';
          });
        return (dev.collections || [])
          .map((c) => (c.usagePage || 0).toString(16).padStart(4, '0') + '/' + (c.usage || 0).toString(16).padStart(4, '0') + ' in[' + size(c.inputReports).join(',') + '] out[' + size(c.outputReports).join(',') + '] feature[' + size(c.featureReports).join(',') + ']')
          .join('  ');
      } catch (_) {
        return '';
      }
    }
    const devText = (d) => {
      try {
        return (d.vendorId || 0).toString(16).padStart(4, '0') + ':' + (d.productId || 0).toString(16).padStart(4, '0') + ' "' + (d.productName || '') + '"';
      } catch (_) {
        return 'a device';
      }
    };

    function emit(rec) {
      if (!enabled) return;
      rec.t = now();
      if (!rec.src) rec.src = SRC;
      try {
        sink(rec);
      } catch (_) {
        /* a broken sink must never break the keyboard link */
      }
    }

    // Per device: its number in this window, who has it ('none' | 'passive' | 'app'), when the app last touched it.
    const st = new WeakMap();
    let nextN = 1;
    function stateOf(dev) {
      let s = st.get(dev);
      if (!s) {
        s = { n: nextN++, owner: 'none', touched: 0, handler: null, announced: false };
        st.set(dev, s);
      }
      return s;
    }
    /** Says which device number n is (once, and only while recording, so the line is never missing from the file that holds its traffic). */
    function announce(dev) {
      const s = stateOf(dev);
      if (enabled && !s.announced) {
        s.announced = true;
        emit({ k: 'dev', n: s.n, vid: dev.vendorId, pid: dev.productId, name: dev.productName || '', x: usageText(dev) });
      }
      return s;
    }
    /** Records something about a device; the first record of a device is preceded by a line saying which device it is. */
    function emitDev(dev, rec) {
      if (!enabled) return;
      rec.n = announce(dev).n;
      emit(rec);
    }

    function attach(dev) {
      const s = stateOf(dev);
      if (s.handler) return s;
      s.handler = (e) => emitDev(dev, pack({ k: 'rx', rid: e.reportId }, bytesOf(e.data)));
      try {
        dev.addEventListener('inputreport', s.handler);
      } catch (_) {
        s.handler = null;
      }
      return s;
    }
    const touch = (dev) => {
      const s = attach(dev);
      s.owner = 'app';
      s.touched = now();
      return s;
    };

    const orig = {};
    for (const name of ['open', 'close', 'sendReport', 'sendFeatureReport', 'receiveFeatureReport']) orig[name] = proto[name];

    if (typeof orig.open === 'function') {
      proto.open = function (...args) {
        const dev = this;
        const wasPassive = stateOf(dev).owner === 'passive';
        touch(dev);
        const t0 = perf();
        return (async () => {
          // A handle the tap opened only to listen is let go first, so the app's open() is the first one it knows of.
          if (wasPassive) {
            try {
              await orig.close.call(dev);
            } catch (_) {
              /* already closed */
            }
          }
          try {
            const r = await orig.open.apply(dev, args);
            emitDev(dev, { k: 'open', ms: since(t0) });
            return r;
          } catch (err) {
            emitDev(dev, { k: 'open', e: errText(err), ms: since(t0) });
            throw err;
          }
        })();
      };
    }

    if (typeof orig.close === 'function') {
      proto.close = function (...args) {
        const dev = this;
        touch(dev);
        const t0 = perf();
        return orig.close.apply(dev, args).then(
          (r) => {
            emitDev(dev, { k: 'close', ms: since(t0) });
            return r;
          },
          (err) => {
            emitDev(dev, { k: 'close', e: errText(err), ms: since(t0) });
            throw err;
          },
        );
      };
    }

    /** sendReport and sendFeatureReport: the record is written BEFORE the call, so a send that hangs is still on record. */
    function wrapSend(name, kind) {
      if (typeof orig[name] !== 'function') return;
      proto[name] = function (...args) {
        const dev = this;
        touch(dev);
        const t0 = perf();
        emitDev(dev, pack({ k: kind, rid: args[0] }, bytesOf(args[1])));
        let p;
        try {
          p = orig[name].apply(dev, args);
        } catch (err) {
          emitDev(dev, { k: 'err', x: name, rid: args[0], e: errText(err) });
          throw err;
        }
        return Promise.resolve(p).then(
          (r) => {
            const ms = since(t0);
            if (ms >= SLOW) emitDev(dev, { k: 'done', x: name, rid: args[0], ms });
            return r;
          },
          (err) => {
            emitDev(dev, { k: 'err', x: name, rid: args[0], e: errText(err), ms: since(t0) });
            throw err;
          },
        );
      };
    }
    wrapSend('sendReport', 'tx');
    wrapSend('sendFeatureReport', 'ftx');

    if (typeof orig.receiveFeatureReport === 'function') {
      proto.receiveFeatureReport = function (...args) {
        const dev = this;
        touch(dev);
        const t0 = perf();
        let p;
        try {
          p = orig.receiveFeatureReport.apply(dev, args);
        } catch (err) {
          emitDev(dev, { k: 'err', x: 'receiveFeatureReport', rid: args[0], e: errText(err) });
          throw err;
        }
        return Promise.resolve(p).then(
          (r) => {
            emitDev(dev, pack({ k: 'frx', rid: args[0], ms: since(t0) }, bytesOf(r)));
            return r;
          },
          (err) => {
            emitDev(dev, { k: 'err', x: 'receiveFeatureReport', rid: args[0], e: errText(err), ms: since(t0) });
            throw err;
          },
        );
      };
    }

    // requestDevice (what a web page asks for and gets) and plug / unplug events.
    const hid = root.navigator && root.navigator.hid;
    const hidHandlers = [];
    let origRequest = null;
    if (o.requests !== false && hid) {
      if (typeof hid.requestDevice === 'function') {
        origRequest = hid.requestDevice;
        hid.requestDevice = function (opts) {
          const nf = opts && opts.filters ? opts.filters.length : 0;
          emit({ k: 'req', x: 'requestDevice with ' + nf + ' filter(s)' });
          return Promise.resolve(origRequest.apply(this, arguments)).then(
            (list) => {
              for (const d of list || []) attach(d);
              emit({ k: 'req', x: 'requestDevice gave ' + (list || []).length + ' device(s): ' + (list || []).map(devText).join(', ') });
              return list;
            },
            (err) => {
              emit({ k: 'req', x: 'requestDevice failed', e: errText(err) });
              throw err;
            },
          );
        };
      }
      if (typeof hid.addEventListener === 'function') {
        for (const type of ['connect', 'disconnect']) {
          const fn = (e) => emit({ k: 'hot', x: (type === 'connect' ? 'plugged in: ' : 'unplugged: ') + devText(e.device || {}) });
          hid.addEventListener(type, fn);
          hidHandlers.push([type, fn]);
        }
      }
    }

    // What was clicked or changed on a web page, so the packets that follow can be tied to a button. Never what was typed.
    const pageHandlers = [];
    const doc = root.document;
    if (o.clicks && doc && typeof doc.addEventListener === 'function') {
      const label = (el) => {
        let e = el;
        for (let i = 0; i < 4 && e && e.closest; i++) {
          const hit = e.closest('button, a, [role=button], [role=tab], [role=menuitem], [role=switch], label, li');
          if (hit) {
            e = hit;
            break;
          }
          e = e.parentElement;
        }
        e = e || el;
        if (!e || !e.tagName) return 'something';
        const cls = (typeof e.className === 'string' ? e.className : '').split(/\s+/).filter(Boolean).slice(0, 2).join('.');
        const text = String(e.getAttribute ? e.getAttribute('aria-label') || e.innerText || e.textContent || '' : '').replace(/\s+/g, ' ').trim().slice(0, 48);
        return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (cls ? '.' + cls : '') + (text ? ' "' + text + '"' : '');
      };
      const onClick = (e) => emit({ k: 'ui', x: 'click ' + label(e.target) });
      const onChange = (e) => {
        const t = e.target;
        if (!t || !t.tagName) return;
        const type = String(t.type || '').toLowerCase();
        const tag = t.tagName.toLowerCase();
        if (!(tag === 'select' || type === 'range' || type === 'checkbox' || type === 'radio')) return; // text fields are never recorded
        emit({ k: 'ui', x: 'changed ' + tag + (type ? '[' + type + ']' : '') + ' "' + String(t.getAttribute('aria-label') || t.name || t.id || '').slice(0, 40) + '" = ' + String(type === 'checkbox' || type === 'radio' ? !!t.checked : t.value).slice(0, 40) });
      };
      doc.addEventListener('click', onClick, true);
      doc.addEventListener('change', onChange, true);
      pageHandlers.push(['click', onClick], ['change', onChange]);
    }

    const control = {
      ok: true,
      setEnabled(on) {
        enabled = !!on;
      },
      isEnabled: () => enabled,
      /** Starts recording what the keyboard sends on this device (and announces the device). Opens nothing. */
      attach(dev) {
        attach(dev);
        announce(dev);
      },
      numberOf: (dev) => stateOf(dev).n,
      owner: (dev) => stateOf(dev).owner,
      /** Opens a device only to listen. Never when the app has it, or has just had it. Resolves { ok, error }. */
      async passiveOpen(dev) {
        const s = attach(dev);
        if (dev.opened) return { ok: false, error: 'already open' };
        if (s.owner === 'app' && now() - s.touched < IDLE) return { ok: false, error: 'the app used it a moment ago' };
        const t0 = perf();
        try {
          await orig.open.call(dev);
          s.owner = 'passive';
          emitDev(dev, { k: 'open', x: 'listening only', ms: since(t0) });
          return { ok: true };
        } catch (err) {
          emitDev(dev, { k: 'open', x: 'listening only', e: errText(err), ms: since(t0) });
          return { ok: false, error: errText(err) };
        }
      },
      /** Lets go of a handle the tap opened. A device the app took over is left alone. */
      async passiveClose(dev) {
        const s = stateOf(dev);
        if (s.owner !== 'passive') return false;
        s.owner = 'none';
        try {
          await orig.close.call(dev);
        } catch (_) {
          /* already closed */
        }
        return true;
      },
      uninstall() {
        for (const name of Object.keys(orig)) if (typeof orig[name] === 'function') proto[name] = orig[name];
        if (origRequest && hid) hid.requestDevice = origRequest;
        for (const [type, fn] of hidHandlers) hid.removeEventListener(type, fn);
        for (const [type, fn] of pageHandlers) doc.removeEventListener(type, fn, true);
        delete proto[MARK];
      },
    };
    proto[MARK] = control;
    return o.plain ? { ok: true } : control;
  }

  return { install };
});
