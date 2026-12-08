'use strict';

/*
 * What the capture file looks like (src/js/capture-format.js), and what is let in from a page that is not ours.
 *
 * Why this is tested: the file is read by a person or a developer who was not there. A line that hides the report id, drops the
 * link the traffic was on, or loses the last bytes makes the file useless, and a record from the official driver's web page is
 * somebody else's data: it must never be able to write anything but a plain line.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/js/capture-format.js');

const T0 = Date.UTC(2026, 11, 5, 17, 32, 10, 0);
const fmt = () => F.createFormatter({ startedAt: T0 });
const dev = (extra = {}) => ({ k: 'dev', src: 'app', n: 1, t: T0 + 5, vid: 0x3554, pid: 0xfa09, name: 'AULA F75', x: 'ff02/0002 in[0x13:19B]', ...extra });
const rec = (k, h, extra = {}) => ({ k, src: 'app', n: 1, t: T0 + 100, rid: 0x13, len: h ? h.split(' ').length : 0, h, ...extra });

test('a report is one line: the clock, the time since the start, the direction, the source#device/link, the id, the size and the bytes', () => {
  const f = fmt();
  f.line(dev());
  const out = f.line(rec('tx', '04 01 00 00', { t: T0 + 48048 }));
  assert.match(out, /^17:32:58\.048 \+   48048 ms  TX +app#1\/dongle +id 0x13 +4 B  04 01 00 00(?:  ; [^\n]+)?\n$/); // a report the code book knows ends with "; what it does"
});

test('the link comes from the keyboard ids: the dongle, the cable, and "?" for something it does not know', () => {
  const f = fmt();
  const label = (d) => f.line(d).match(/app#\d\/(\S+)/)[1];
  assert.equal(label(dev({ n: 1, vid: 0x3554, pid: 0xfa09 })), 'dongle');
  assert.equal(label(dev({ n: 2, vid: 0x258a, pid: 0x010c })), 'cable');
  assert.equal(label(dev({ n: 3, vid: 0x38a6, pid: 0x2729 })), 'cable', 'the F75 HE on its cable');
  assert.equal(label(dev({ n: 4, vid: 0x0c45, pid: 0xfefe })), 'dongle', 'the F75 HE dongle');
  assert.equal(label(dev({ n: 5, vid: 0x1234, pid: 0x5678 })), '?');
  assert.match(f.line(dev({ n: 6, vid: 0x258a, pid: 0x010c })), /\(known as USB-C cable\)/);
});

test('the same device number in two sources stays two devices', () => {
  const f = fmt();
  f.line(dev({ src: 'app', n: 1 }));
  f.line(dev({ src: 'official', n: 1, vid: 0x38a6, pid: 0x2729 }));
  assert.match(f.line(rec('tx', '01 02 03 04', { src: 'app' })), /app#1\/dongle/);
  assert.match(f.line(rec('tx', '01 02 03 04', { src: 'official' })), /official#1\/cable/);
});

test('trailing zeros are cut and counted; a few are left alone; an all-zero report says so', () => {
  const f = fmt();
  assert.match(f.line(rec('rx', '55 12 00 00 00 00 00 00')), /55 12  \| \+6 zero bytes\n$/);
  assert.match(f.line(rec('rx', '55 13 00 00')), /55 13 00 00\n$/);
  assert.match(f.line(rec('frx', '00 00 00 00 00 00')), /\| \+6 zero bytes/);
});

test('a big report shows its start, its size and its checksum, never pretending to be whole', () => {
  const f = fmt();
  const h = Array.from({ length: 128 }, (_, i) => (i % 200).toString(16).padStart(2, '0')).join(' ');
  const out = f.line({ k: 'tx', src: 'app', n: 1, t: T0, rid: 0, len: 4096, h, sum: 'deadbeef' });
  assert.match(out, /4096 B/);
  assert.match(out, /\(first 128 of 4096 B, checksum deadbeef\)/);
});

test('what changed since the last report that started the same way is spelled out', () => {
  const f = fmt();
  f.line(rec('tx', '13 4a 01 00 00 00'));
  const out = f.line(rec('tx', '13 4a 01 00 4e 01'));
  assert.match(out, /changed since the last TX 13 4a: \[4\] 00->4e  \[5\] 00->01\n$/);
  assert.equal(f.line(rec('tx', '13 4b 01 00 00 00')).split('\n').length, 2, 'a different command has nothing to compare with');
  assert.match(f.line(rec('tx', '13 4a 01 00 00 00')), /changed since the last TX 13 4a: \[4\] 4e->00  \[5\] 01->00/, 'back to the first values is a change too');
  assert.equal(f.line(rec('tx', '13 4a 01 00 00 01')).split('\n').length, 3, 'one byte changed');
});

test('identical reports in a row are one line and a count, so a polling loop does not fill the file', () => {
  const f = fmt();
  const first = f.line(rec('frx', '00 00 00 00 00 00', { t: T0 + 10 }));
  assert.match(first, /F-RX/);
  assert.equal(f.line(rec('frx', '00 00 00 00 00 00', { t: T0 + 22 })), '');
  assert.equal(f.line(rec('frx', '00 00 00 00 00 00', { t: T0 + 34 })), '');
  const next = f.line(rec('frx', '55 12 01 02 03 04', { t: T0 + 40 }));
  assert.match(next, /^ +\.\.\. same report 2 more times, last at 17:32:10\.034\n/);
  assert.match(next, /F-RX.*55 12 01 02 03 04/);
});

test('a run still open at the end of a batch is closed by flush, and flush says nothing when there is no run', () => {
  const f = fmt();
  f.line(rec('rx', '55 01 02 03'));
  f.line(rec('rx', '55 01 02 03'));
  assert.match(f.flush(), /same report 1 more time, last at/);
  assert.equal(f.flush(), '');
  // the run goes on across the batch boundary: one more of the same is counted, and the next flush says so
  assert.equal(f.line(rec('rx', '55 01 02 03', { t: T0 + 500 })), '');
  assert.match(f.flush(), /same report 1 more time, last at 17:32:10\.500/);
});

test('a note, a click, a failure and a slow call read as plain lines', () => {
  const f = fmt();
  assert.match(f.line({ k: 'note', src: 'host', t: T0 + 1, x: 'window out of focus' }), /NOTE +host +window out of focus\n$/);
  assert.match(f.line({ k: 'ui', src: 'official', t: T0 + 2, x: 'click button "Apply"' }), /CLICK +official +click button "Apply"\n$/);
  assert.match(f.line({ k: 'err', src: 'app', n: 1, t: T0 + 3, x: 'sendReport', rid: 0x13, e: 'NotAllowedError: Failed to write' }), /ERROR.*id 0x13  sendReport  FAILED: NotAllowedError: Failed to write\n$/);
  assert.match(f.line({ k: 'done', src: 'app', n: 1, t: T0 + 4, x: 'sendReport', rid: 0x13, ms: 812.5 }), /SLOW.*\(812\.5 ms\)  sendReport/);
  assert.match(f.line({ k: 'hot', src: 'app', t: T0 + 5, x: 'unplugged: 3554:fa09 "AULA F75"' }), /PLUG.*unplugged/);
});

test('the header says what the file is, when it began, and how to read it', () => {
  const h = F.header({ app: 'Aula Control', version: '1.5.8', system: 'Windows_NT 10.0 x64', part: 1, startedAt: T0 });
  assert.match(h, /^AULA CONTROL TRAFFIC CAPTURE/);
  assert.match(h, /2026-12-05T17:32:10\.000Z/);
  assert.match(h, /Aula Control 1\.5\.8/);
  assert.match(h, /system: Windows_NT/);
  assert.match(h, /out of focus or hidden in the tray/);
  assert.match(h, /never what is typed/);
  assert.match(F.header({ part: 3, startedAt: T0 }), /part 3/);
});

test('a record from a web page is cleaned: known kinds only, numbers and short single lines only, real hex only', () => {
  const ok = F.sanitize({ k: 'tx', src: 'official', t: T0, n: 2, rid: 0x13, len: 3, h: '01 02 ff', ms: 1.234, x: 'a\nb\tc', e: 'e'.repeat(1000) }, 'app');
  assert.equal(ok.src, 'official');
  assert.equal(ok.h, '01 02 ff');
  assert.equal(ok.ms, 1.2);
  assert.equal(ok.x, 'a b c', 'no line breaks: a record can never forge a second line');
  assert.equal(ok.e.length, 300);
  assert.equal(F.sanitize({ k: 'bogus' }), null);
  assert.equal(F.sanitize(null), null);
  assert.equal(F.sanitize('tx'), null);
  assert.equal(F.sanitize({ k: 'tx', h: 'zz 01' }).h, undefined, 'not hex: dropped');
  assert.equal(F.sanitize({ k: 'tx', h: '01 02\n03' }).h, undefined);
  assert.equal(F.sanitize({ k: 'tx', rid: -1, n: 1.5, len: 'x', vid: '1' }).rid, undefined);
  assert.equal(F.sanitize({ k: 'tx', src: '../../etc' }, 'app').src, 'app', 'an unknown source falls back');
  assert.equal(F.sanitize({ k: 'tx', t: 'now' }).t > 0, true);
  assert.equal(F.sanitize({ k: 'tx', h: '00 '.repeat(5000).trim() }).h, undefined, 'a report bigger than the tap ever sends is refused');
  const bad = F.sanitize({ k: 'note', x: 'x', __proto__: { evil: 1 }, extra: 'ignored' });
  assert.deepEqual(Object.keys(bad).sort(), ['k', 'src', 't', 'x']);
});

test('a line with a time that is not a time cannot throw', () => {
  const f = fmt();
  assert.doesNotThrow(() => f.line(F.sanitize({ k: 'note', t: NaN, x: 'x' })));
  assert.equal(f.line(null), '');
  assert.equal(f.line({ k: 'nope' }), '');
});
