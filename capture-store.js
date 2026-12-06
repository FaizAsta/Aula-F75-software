'use strict';

/*
 * Where the traffic recorder keeps its files (main process only).
 *
 * One text file per run of the app ("aula-capture-2026-12-05_17-32-10.txt"), started again as "...-part2.txt" when it gets big, in a
 * folder of its own inside the app's data folder. Every write goes straight to disk (a synchronous append), so a crash, a Windows
 * shutdown or the app being killed loses nothing that was already handed over. The folder is kept small: the oldest files go first
 * once there are too many or they add up to too much, and the newest file is never deleted.
 *
 * Nothing here knows what a record is: it is given text. See src/js/capture-format.js for the text.
 */

const fs = require('node:fs');
const path = require('node:path');

const PREFIX = 'aula-capture-';
const NAME_RE = /^aula-capture-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:-part\d+)?\.txt$/;

const pad = (n) => String(n).padStart(2, '0');
function stamp(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

/**
 * @param opts.dir            the folder (created when missing)
 * @param opts.maxFileBytes   a file is closed and a new part started past this size (default 24 MB)
 * @param opts.maxTotalBytes  all capture files together are kept under this (default 120 MB)
 * @param opts.maxFiles       and at most this many (default 40)
 * @param opts.now            () => ms, for tests
 * @param opts.header         (part, startedAt) => text put at the top of every file
 */
function createStore(opts) {
  const dir = opts.dir;
  const maxFileBytes = opts.maxFileBytes || 24 * 1024 * 1024;
  const maxTotalBytes = opts.maxTotalBytes || 120 * 1024 * 1024;
  const maxFiles = opts.maxFiles || 40;
  const now = opts.now || Date.now;
  const header = opts.header || (() => '');

  let fd = null;
  let file = null; // the path being written
  let session = null; // the stamp of this run
  let part = 0;
  let bytes = 0; // size of the current file
  let failed = null; // the last write error, or null

  const list = () => {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => NAME_RE.test(n));
    } catch (_) {
      return [];
    }
    const rows = [];
    for (const name of names) {
      try {
        const st = fs.statSync(path.join(dir, name));
        rows.push({ name, bytes: st.size, mtime: st.mtimeMs });
      } catch (_) {
        /* deleted between the two calls */
      }
    }
    // Oldest first: by the stamp (it sorts by time), then by part. (Sorting the names as text would put "...-part2.txt" before "....txt".)
    const key = (r) => `${r.name.slice(PREFIX.length, PREFIX.length + 19)}|${String((r.name.match(/-part(\d+)\.txt$/) || [0, 1])[1]).padStart(6, '0')}`;
    return rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  };

  /** Deletes the oldest files until the folder is within its limits. The file being written is never touched. */
  function prune() {
    const rows = list().filter((r) => path.join(dir, r.name) !== file);
    let total = rows.reduce((n, r) => n + r.bytes, 0) + bytes;
    let count = rows.length + (file ? 1 : 0);
    for (const r of rows) {
      if (total <= maxTotalBytes && count <= maxFiles) break;
      try {
        fs.unlinkSync(path.join(dir, r.name));
        total -= r.bytes;
        count--;
      } catch (_) {
        /* in use or already gone: the next prune tries again */
      }
    }
  }

  function openPart() {
    close();
    part++;
    const startedAt = now();
    if (!session) session = stamp(startedAt);
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, `${PREFIX}${session}${part > 1 ? `-part${part}` : ''}.txt`);
    fd = fs.openSync(file, 'a');
    const head = header(part, startedAt);
    bytes = 0;
    if (head) bytes += fs.writeSync(fd, head);
    prune();
  }

  function close() {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* already closed */
      }
    }
    fd = null;
  }

  /** Appends text. Never throws: a full disk or a locked folder must not stop the keyboard link, so the error is kept in `error`. */
  function write(text) {
    if (!text) return true;
    try {
      if (fd === null) openPart();
      const buf = Buffer.from(text, 'utf8');
      fs.writeSync(fd, buf);
      bytes += buf.length;
      failed = null;
      if (bytes >= maxFileBytes) openPart(); // the next write goes to a fresh part
      return true;
    } catch (err) {
      failed = err;
      close(); // reopened by the next write, in case the folder came back
      return false;
    }
  }

  /** The last `maxLines` lines of what has been written in this run (all its parts, newest last), read from disk. */
  function tail(maxLines = 300) {
    const mine = list().filter((r) => session && r.name.startsWith(PREFIX + session));
    const out = [];
    for (let i = mine.length - 1; i >= 0 && out.length < maxLines; i--) {
      let text = '';
      try {
        const full = path.join(dir, mine[i].name);
        const size = mine[i].bytes;
        const want = Math.min(size, 256 * 1024);
        const h = fs.openSync(full, 'r');
        try {
          const b = Buffer.alloc(want);
          fs.readSync(h, b, 0, want, size - want);
          text = b.toString('utf8');
        } finally {
          fs.closeSync(h);
        }
      } catch (_) {
        continue;
      }
      const ls = text.split('\n');
      if (ls[ls.length - 1] === '') ls.pop();
      out.unshift(...ls.slice(-(maxLines - out.length)));
    }
    return out.join('\n');
  }

  /** This run's files joined in order, as one Buffer of at most `maxBytes` (the end of it when it is bigger). */
  function readSession(maxBytes = 32 * 1024 * 1024) {
    const mine = list().filter((r) => session && r.name.startsWith(PREFIX + session));
    const chunks = [];
    let total = 0;
    for (let i = mine.length - 1; i >= 0 && total < maxBytes; i--) {
      try {
        const buf = fs.readFileSync(path.join(dir, mine[i].name));
        const take = buf.length > maxBytes - total ? buf.subarray(buf.length - (maxBytes - total)) : buf;
        chunks.unshift(take);
        total += take.length;
      } catch (_) {
        /* a part that cannot be read is left out */
      }
    }
    return Buffer.concat(chunks);
  }

  /** Deletes every capture file except the one being written. Returns how many went. */
  function clearOld() {
    let n = 0;
    for (const r of list()) {
      if (path.join(dir, r.name) === file) continue;
      try {
        fs.unlinkSync(path.join(dir, r.name));
        n++;
      } catch (_) {
        /* in use: left */
      }
    }
    return n;
  }

  return {
    dir,
    /** Starts this run's file now (otherwise it starts with the first write). */
    begin() {
      if (fd === null) openPart();
      return file;
    },
    write,
    tail,
    readSession,
    list,
    clearOld,
    close,
    get file() {
      return file;
    },
    get bytes() {
      return bytes;
    },
    get error() {
      return failed ? String(failed.message || failed) : '';
    },
    /** Total size of every capture file on disk. */
    totalBytes: () => list().reduce((n, r) => n + r.bytes, 0),
  };
}

module.exports = { createStore, NAME_RE, PREFIX };
