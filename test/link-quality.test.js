'use strict';

/*
 * Link quality: the checksum check on received reports, the statistics every link keeps, and the code book that names every code.
 *
 * The check must only ever throw away DAMAGED data: a link that has not shown that it fills the checksum in is never held to it,
 * and a link that starts failing it over and over is let through again.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/js/protocol.js');
const T = require('../src/js/transport.js');
const C = require('../src/js/codes.js');
const fs = require('node:fs');
const path = require('node:path');

const { Transport, FeatureTransport } = T;
const CMD = P.CMD.GET_STATUS;

/** An io whose answer to every request is made by `answer(sendCount)`: an array of packets, each delivered as it is. */
function fakeIo(answer) {
  const io = {
    onReport: null,
    sent: 0,
    send: async () => {
      const n = io.sent++;
      for (const pkt of answer(n)) setTimeout(() => io.onReport && io.onReport(pkt), 0);
    },
  };
  return io;
}

const good = (cmd = CMD, data = [77]) => P.buildPacket(cmd, 1, 0, data.length, data);
const damaged = (cmd = CMD, data = [77]) => {
  const p = P.buildPacket(cmd, 1, 0, data.length, data);
  p[19] ^= 0x5a; // the checksum no longer matches
  return p;
};

test('sumOk: true for a good report, false for a damaged or short one', () => {
  assert.equal(P.sumOk(good()), true);
  assert.equal(P.sumOk(damaged()), false);
  assert.equal(P.sumOk(new Uint8Array(5)), false);
  assert.equal(P.sumOk(null), false);
});

test('a link that never fills the checksum in is never held to it (every reply still gets through)', async () => {
  const io = fakeIo(() => [damaged()]);
  const t = new Transport(io, { timeout: 80 });
  for (let i = 0; i < 6; i++) await t.readBlock(CMD, 0, 1);
  const sn = t.snapshot();
  assert.equal(sn.badSum, 6);
  assert.equal(sn.dropped, 0, 'nothing is thrown away');
  assert.deepEqual(sn.checkedCommands, []);
  t.close();
});

test('once a command has shown good checksums, a damaged reply for it is thrown away and the read asks again', async () => {
  // three good replies teach the link; then the next reply is damaged, and the one after it (the retry) is good
  const io = fakeIo((n) => [n === 3 ? damaged() : good()]);
  const t = new Transport(io, { timeout: 60 });
  for (let i = 0; i < 3; i++) await t.readBlock(CMD, 0, 1);
  assert.deepEqual(t.snapshot().checkedCommands, [CMD]);
  const data = await t.readBlock(CMD, 0, 3); // request 4: damaged, thrown away, asked again, good
  assert.equal(data[0], 77);
  const sn = t.snapshot();
  assert.equal(sn.dropped, 1);
  assert.equal(sn.badSum, 1);
  assert.ok(sn.retries >= 1);
  t.close();
});

test('a link that starts failing the check over and over fails open (the replies are used again)', async () => {
  const io = fakeIo((n) => [n < 3 ? good() : damaged()]);
  const t = new Transport(io, { timeout: 40 });
  for (let i = 0; i < 3; i++) await t.readBlock(CMD, 0, 1);
  // every reply from now on is damaged: the first few are dropped, then the link is let through again
  let got = null;
  for (let i = 0; i < 12 && got === null; i++) {
    try {
      got = await t.readBlock(CMD, 0, 4);
    } catch (_) {
      /* a read that ran out of tries */
    }
  }
  assert.ok(got && got[0] === 77, 'the data came through once the check let go');
  assert.deepEqual(t.snapshot().checkedCommands, []);
  t.close();
});

test('statistics: requests, retries, answer times and a quality word', async () => {
  const io = fakeIo((n) => (n === 1 ? [] : [good()])); // the second send is never answered
  const t = new Transport(io, { timeout: 40 });
  await t.readBlock(CMD, 0, 1);
  await t.readBlock(CMD, 0, 3); // the first try is lost, the second works
  const sn = t.snapshot();
  assert.equal(sn.requests, 2);
  assert.equal(sn.retries, 1);
  assert.ok(sn.timeouts >= 1);
  assert.ok(sn.rtt && sn.rtt.n === 2 && sn.rtt.max >= 0);
  assert.equal(sn.quality, 'unknown', 'too little traffic to judge');
  assert.match(T.describeStats(sn), /2 requests/);
  assert.match(T.describeStats(sn), /1 retries/);
  assert.equal(T.describeStats(null), 'no link statistics yet');
  t.close();
});

test('quality turns poor when a fifth or more of the requests needed a second try', () => {
  const st = { requests: 10, retries: 3, dropped: 0 };
  assert.equal(T.qualityOf(st), 'poor');
  assert.equal(T.qualityOf({ requests: 100, retries: 1, dropped: 0 }), 'good');
  assert.equal(T.qualityOf({ requests: 100, retries: 10, dropped: 0 }), 'fair');
});

test('the cable link keeps statistics too', async () => {
  const led = new Uint8Array(P.LED_SIZE);
  led[0x7e] = 0x5a;
  led[0x7f] = 0xa5;
  let armed = false;
  const io = {
    sendFeature: async () => {
      armed = true;
    },
    getFeature: async () => {
      const body = new Uint8Array(P.FEATURE_LEN - 1);
      if (armed) {
        body[0] = P.WIRE.led.read;
        body[5] = P.LED_SIZE & 0xff;
        body[6] = P.LED_SIZE >> 8;
        body.set(led, P.FEATURE_HEAD - 1);
      }
      return body;
    },
  };
  const t = new FeatureTransport(io, { timeout: 100 });
  const got = await t.readBlock(P.CMD.GET_LED, 0, 2);
  assert.ok(P.isValidLed(got));
  const sn = t.snapshot();
  assert.equal(sn.kind, 'feature');
  assert.equal(sn.requests, 1);
  assert.ok(sn.tx >= 1 && sn.rx >= 1);
  assert.ok(sn.rtt && sn.rtt.n === 1);
  t.close();
});

// ------------------------------------------------------------------------------------------------ the code book

test('code book: no two entries share a protocol, link and code', () => {
  const seen = new Set();
  for (const c of C.CODES) {
    const key = `${c.p}|${c.link || ''}|${c.code}`;
    assert.ok(!seen.has(key), `duplicate ${key}`);
    seen.add(key);
  }
});

test('code book: every command the protocol files define is named', () => {
  for (const [name, code] of Object.entries(P.CMD)) {
    if (name === 'EVENT') continue; // shares 0x0a with SAVE
    assert.ok(C.find('f75-dongle', code), `${name} (0x${code.toString(16)}) is not in the code book`);
  }
  for (const w of Object.values(P.WIRE)) {
    assert.ok(C.find('f75-cable', w.read), `cable read 0x${w.read.toString(16)} is not in the code book`);
    assert.ok(C.find('f75-cable', w.write), `cable write 0x${w.write.toString(16)} is not in the code book`);
  }
});

test('code book: the HE entries match what he.js is allowed to send, and the never-list is never in it', () => {
  const He = require('../src/js/he.js');
  const sendable = new Set(C.byProtocol('he').filter((c) => c.risk !== 'never').map((c) => c.code));
  for (const code of Object.values(He.CMD || {})) assert.ok(sendable.has(code), `he.js sends 0x${code.toString(16)} but the code book has no sendable entry for it`);
  for (const c of C.byProtocol('he').filter((c) => c.risk === 'never')) assert.ok(!Object.values(He.CMD || {}).includes(c.code), `he.js can send ${c.name}`);
});

test('explain: names a report from what the recorder keeps (report without its id, id apart)', () => {
  const dongle = (vid, pid) => P.deviceFor(vid, pid);
  const tx = C.explain({ kind: 'tx', rid: 0x13, bytes: '44 01 00 00 00', vid: 0x3554, pid: 0xfa09 }, dongle, { brief: true });
  assert.match(tx, /^GET_LED: Read the 128-byte lighting block$/);
  const refused = C.explain({ kind: 'rx', rid: 0x13, bytes: 'c4 81 00 00' }, null);
  assert.match(refused, /refused/);
  assert.match(C.explain({ kind: 'rx', rid: 0x13, bytes: '0a 01 00 04 02 01' }, null), /online or to sleep/);
  assert.match(C.explain({ kind: 'ftx', rid: 6, bytes: '84 00 00 00 01 00 80 00', vid: 0x258a, pid: 0x010c }, dongle), /^READ led/);
  assert.match(C.explain({ kind: 'tx', rid: 0, bytes: 'aa 0f 00', vid: 0x38a6, pid: 0x2729 }, dongle), /NEVER SENDS/);
  assert.match(C.explain({ kind: 'ftx', rid: 0, bytes: '04 02 00', vid: 0x0c45, pid: 0x800a }, dongle), /^apply/);
  assert.equal(C.explain({ kind: 'tx', rid: 0, bytes: '00 00 00', vid: 0x1234, pid: 0x5678 }, dongle), '');
  assert.equal(C.explain(null, null), '');
});

test('the traffic capture says what a known report does, and stays silent about one it does not know', () => {
  const F = require('../src/js/capture-format.js');
  const f = F.createFormatter({ startedAt: Date.now() });
  const t = Date.now();
  f.line({ k: 'dev', src: 'app', n: 1, vid: 0x3554, pid: 0xfa09, name: 'AULA', t });
  const known = f.line({ k: 'tx', src: 'app', n: 1, rid: 0x13, len: 19, h: '44 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 58', t });
  assert.match(known, /; GET_LED: Read the 128-byte lighting block/);
  const unknown = f.line({ k: 'tx', src: 'app', n: 1, rid: 0x13, len: 19, h: '7e 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 58', t });
  assert.doesNotMatch(unknown, /;/);
  const off = F.createFormatter({ startedAt: t, explain: false });
  assert.doesNotMatch(off.line({ k: 'tx', src: 'app', n: 1, rid: 0x13, len: 19, h: '44 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 58', t }), /;/);
});

test('docs/PROTOCOL.md is the code book written out (run node scripts/gen-protocol-doc.js to refresh it)', () => {
  const file = path.join(__dirname, '..', 'docs', 'PROTOCOL.md');
  assert.ok(fs.existsSync(file), 'docs/PROTOCOL.md is missing');
  assert.equal(fs.readFileSync(file, 'utf8'), C.toMarkdown());
});
