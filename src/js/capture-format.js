/*
 * Turns the records of hid-tap.js into the text of a capture file, and checks records that come from another process.
 * Pure functions: no DOM, no files. It runs in the main process (which writes the file) and in the page (which shows the last
 * lines when there is no main process, e.g. in a browser tab).
 *
 * One line per report, in time order:
 *
 *   12:34:56.789 +   48048 ms  TX      app#1/dongle    id 0x13   19 B  13 4a 01 00 00 ...  | +12 zero bytes
 *                                       changed since the last TX 13 4a: [5] 00->4e
 *   12:34:56.795 +   48054 ms  RX      app#1/dongle    id 0x13   19 B  13 4a 01 00 01 ...
 *
 * time   UTC clock, then milliseconds since the recording began
 * what   TX / RX = output / input report, F-TX / F-RX = feature report sent / read, OPEN, CLOSE, ERROR, SLOW (a call that took long),
 *        DEVICE (a device was seen: ids, name, interfaces), PLUG, REQUEST, CLICK (official driver page), NOTE (the app's own remarks)
 * who    where it came from: app (this app's own traffic), passive (a handle that only listens), official (the official AULA driver
 *        page, run inside this app), host (the main program), then #n = the device's number in that window and the link it is on
 *        (dongle / cable). The same keyboard can be #1 in one source and #3 in another: the DEVICE lines say which is which.
 * id     the report id; the bytes that follow are the report without it (an output report 0x13 of 20 bytes is id 0x13 + 19 bytes)
 * bytes  trailing zeros are cut and counted; a report over 1024 bytes shows its first 128 bytes, its size and a checksum
 *
 * A report identical to the one right before it is not repeated: "same report 23 more times, last at 12:34:57.101".
 */
(function (root, factory) {
  const api = factory(typeof require === 'function' && typeof module === 'object' ? tryRequire('./protocol.js') : root.AulaProtocol, typeof require === 'function' && typeof module === 'object' ? tryRequire('./codes.js') : root.AulaCodes);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AulaCaptureFormat = api;
  function tryRequire(p) {
    try {
      return require(p);
    } catch (_) {
      return null;
    }
  }
})(typeof self !== 'undefined' ? self : globalThis, function (P, C) {
  'use strict';

  const KINDS = {
    tx: 'TX',
    rx: 'RX',
    ftx: 'F-TX',
    frx: 'F-RX',
    open: 'OPEN',
    close: 'CLOSE',
    err: 'ERROR',
    done: 'SLOW',
    dev: 'DEVICE',
    ui: 'CLICK',
    req: 'REQUEST',
    hot: 'PLUG',
    note: 'NOTE',
  };
  const TRAFFIC = new Set(['tx', 'rx', 'ftx', 'frx']);
  const SOURCES = ['app', 'passive', 'official', 'host'];
  const HEX_RE = /^[0-9a-f]{2}( [0-9a-f]{2})*$/;
  const MAX_HEX = 4096 * 3; // 4096 bytes, written "xx " each

  const int = (v) => (Number.isInteger(v) && v >= 0 && v < 2 ** 31 ? v : undefined);
  const str = (v, n) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').slice(0, n) : undefined);

  /**
   * A record that came from somewhere that is not trusted (the official driver's page runs somebody else's code): only known kinds,
   * only numbers and short single-line strings, hex that really is hex. Returns a clean copy, or null.
   */
  function sanitize(r, fallbackSrc) {
    if (!r || typeof r !== 'object' || !Object.prototype.hasOwnProperty.call(KINDS, r.k)) return null;
    const out = { k: r.k, src: SOURCES.includes(r.src) ? r.src : fallbackSrc || 'app', t: Number.isFinite(r.t) && r.t > 0 ? Math.floor(r.t) : Date.now() };
    const n = int(r.n);
    if (n !== undefined) out.n = n;
    const rid = int(r.rid);
    if (rid !== undefined) out.rid = rid;
    const len = int(r.len);
    if (len !== undefined) out.len = len;
    const vid = int(r.vid);
    if (vid !== undefined) out.vid = vid;
    const pid = int(r.pid);
    if (pid !== undefined) out.pid = pid;
    if (Number.isFinite(r.ms) && r.ms >= 0) out.ms = Math.round(r.ms * 10) / 10;
    if (typeof r.h === 'string' && r.h.length <= MAX_HEX && (r.h === '' || HEX_RE.test(r.h))) out.h = r.h;
    if (typeof r.sum === 'string' && /^[0-9a-f]{8}$/.test(r.sum)) out.sum = r.sum;
    const e = str(r.e, 300);
    if (e) out.e = e;
    const x = str(r.x, 600);
    if (x) out.x = x;
    const name = str(r.name, 80);
    if (name !== undefined) out.name = name;
    return out;
  }

  const clock = (t) => new Date(t).toISOString().slice(11, 23);
  const hex2 = (n) => '0x' + (n + 256).toString(16).slice(1);
  const hex4 = (n) => n.toString(16).padStart(4, '0');

  /** The bytes of a record's hex as numbers. */
  const bytesOf = (h) => (h ? h.split(' ').map((x) => parseInt(x, 16)) : []);

  function createFormatter(opts = {}) {
    const startedAt = opts.startedAt || Date.now();
    const deviceFor = opts.deviceFor || (P && P.deviceFor) || null;
    // `; READ battery` after the bytes of a report the code book knows (src/js/codes.js). opts.explain === false switches it off.
    const explainOn = opts.explain !== false && !!C && typeof C.explain === 'function';
    const devs = new Map(); // "src#n" -> { vid, pid, name, link }
    const lastBytes = new Map(); // what the last report with the same start looked like, to show what changed
    let prev = null; // { sig, count, lastT } of the traffic line that was printed last
    let lines = 0;

    function linkOf(vid, pid) {
      const d = deviceFor && vid !== undefined ? deviceFor(vid, pid) : null;
      return d ? (d.link === 'wired' ? 'cable' : d.link) : '?';
    }

    function who(r) {
      const dev = r.n !== undefined ? devs.get(`${r.src}#${r.n}`) : null;
      if (r.n === undefined) return r.src;
      return `${r.src}#${r.n}/${dev ? dev.link : '?'}`;
    }

    /** The "same report N more times" line that closes a run of identical reports, or ''. */
    function closeRun() {
      if (prev && prev.count > 0) {
        const s = `${' '.repeat(24)}... same report ${prev.count} more time${prev.count === 1 ? '' : 's'}, last at ${clock(prev.lastT)}`;
        prev.count = 0;
        lines++;
        return s + '\n';
      }
      return '';
    }

    function head(r, label) {
      return `${clock(r.t)} +${String(Math.max(0, r.t - startedAt)).padStart(8)} ms  ${label.padEnd(6)} ${who(r).padEnd(17)} `;
    }

    function body(r) {
      const parts = [];
      if (r.rid !== undefined) parts.push(`id ${hex2(r.rid)}`);
      if (r.len !== undefined) parts.push(`${String(r.len).padStart(3)} B`);
      if (r.h !== undefined) {
        const b = bytesOf(r.h);
        let end = b.length;
        while (end > 0 && b[end - 1] === 0) end--;
        const zeros = b.length - end;
        if (r.sum !== undefined) parts.push(`${r.h} ...  (first ${b.length} of ${r.len} B, checksum ${r.sum})`);
        else if (zeros >= 4) parts.push(`${b.slice(0, end).map((x) => (x + 256).toString(16).slice(1)).join(' ')}  | +${zeros} zero bytes`.trimStart());
        else if (r.h) parts.push(r.h);
      }
      if (r.ms !== undefined && !(TRAFFIC.has(r.k) && r.k !== 'frx')) parts.push(`(${r.ms} ms)`);
      if (r.x) parts.push(r.x);
      if (r.e) parts.push(`FAILED: ${r.e}`);
      const what = explainOn && TRAFFIC.has(r.k) && r.sum === undefined ? meaning(r) : '';
      if (what) parts.push(`; ${what}`);
      return parts.join('  ');
    }

    /** What the code book says this report does ('' when it does not know the report). Never throws: a capture must not fail over a label. */
    function meaning(r) {
      try {
        const dev = r.n !== undefined ? devs.get(`${r.src}#${r.n}`) : null;
        return C.explain({ kind: r.k, rid: r.rid, bytes: r.h, vid: dev ? dev.vid : undefined, pid: dev ? dev.pid : undefined }, deviceFor, { brief: true });
      } catch (_) {
        return '';
      }
    }

    /** What changed since the last report that started with the same two bytes, e.g. "[5] 00->4e  [6] 00->01". */
    function diffLine(r) {
      if (r.h === undefined || r.sum !== undefined) return '';
      const b = bytesOf(r.h);
      if (b.length < 4) return '';
      const key = `${r.src}#${r.n}|${r.k}|${b[0]}|${b[1]}`;
      const before = lastBytes.get(key);
      lastBytes.set(key, b);
      if (!before) return '';
      const changes = [];
      for (let i = 0; i < Math.max(b.length, before.length); i++) {
        if ((b[i] || 0) !== (before[i] || 0)) changes.push(`[${i}] ${((before[i] || 0) + 256).toString(16).slice(1)}->${((b[i] || 0) + 256).toString(16).slice(1)}`);
      }
      if (!changes.length) return '';
      const shown = changes.length > 24 ? `${changes.slice(0, 24).join('  ')}  ... ${changes.length - 24} more` : changes.join('  ');
      return `${' '.repeat(24)}changed since the last ${KINDS[r.k]} ${(b[0] + 256).toString(16).slice(1)} ${(b[1] + 256).toString(16).slice(1)}: ${shown}\n`;
    }

    /** The text for one record (one or two lines, each ending in a newline), or '' when it only extends a run of identical reports. */
    function line(r) {
      if (!r || !KINDS[r.k]) return '';
      let out = '';
      if (r.k === 'dev' && r.n !== undefined) {
        devs.set(`${r.src}#${r.n}`, { vid: r.vid, pid: r.pid, name: r.name, link: linkOf(r.vid, r.pid) });
      }
      if (TRAFFIC.has(r.k)) {
        const sig = `${r.src}#${r.n}|${r.k}|${r.rid}|${r.h}|${r.sum || ''}`;
        if (prev && prev.sig === sig) {
          prev.count++;
          prev.lastT = r.t;
          return '';
        }
        out += closeRun();
        prev = { sig, count: 0, lastT: r.t };
        out += head(r, KINDS[r.k]) + body(r) + '\n';
        out += diffLine(r);
        lines += out.split('\n').length - 1;
        return out;
      }
      out += closeRun();
      prev = null;
      if (r.k === 'dev') {
        const d = devs.get(`${r.src}#${r.n}`);
        const known = deviceFor && r.vid !== undefined ? deviceFor(r.vid, r.pid) : null;
        out += head(r, 'DEVICE') + `${hex4(r.vid || 0)}:${hex4(r.pid || 0)} "${r.name || ''}"  ${d ? d.link : '?'}${known ? `  (known as ${known.label})` : ''}  ${r.x || ''}`.trimEnd() + '\n';
      } else {
        out += head(r, KINDS[r.k]) + body(r) + '\n';
      }
      lines += out.split('\n').length - 1;
      return out;
    }

    /** Whatever a run of identical reports still owes (call it at the end of a batch). */
    function flush() {
      return closeRun();
    }

    function lineCount() {
      return lines;
    }

    return { line, flush, lineCount, startedAt };
  }

  /**
   * The first lines of a capture file: what it is, how to read it, which app and computer it came from.
   * info: { app, version, system, session, part, startedAt }
   */
  function header(info = {}) {
    const t = info.startedAt || Date.now();
    const off = -new Date(t).getTimezoneOffset();
    const zone = `UTC${off >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}:${String(Math.abs(off) % 60).padStart(2, '0')}`;
    return [
      `AULA CONTROL TRAFFIC CAPTURE  (format 1)${info.part > 1 ? `  part ${info.part}` : ''}`,
      `app: ${info.app || 'Aula Control'} ${info.version || ''}`.trimEnd(),
      `recording began: ${new Date(t).toISOString()}  (the computer's time zone is ${zone})`,
      info.system ? `system: ${info.system}` : null,
      '',
      'Every report between a program and an AULA keyboard, in both directions, on every link (2.4G dongle, USB-C cable), kept while the',
      'window is out of focus or hidden in the tray. Nothing here leaves this computer unless it is sent by hand. Only AULA vendor',
      'interfaces are recorded, never what is typed. Lines can be up to a second out of order between sources: sort by the clock.',
      'TX / RX = output / input report, F-TX / F-RX = feature report sent / read. Bytes are hex, trailing zeros are cut and counted.',
      'who = source#device/link. The DEVICE lines say which device number is which keyboard interface.',
      '',
    ]
      .filter((l) => l !== null)
      .join('\n') + '\n';
  }

  return { createFormatter, sanitize, header, KINDS, SOURCES, clock };
});
