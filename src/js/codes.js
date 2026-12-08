/*
 * CODE BOOK: what every code the app sends to, or hears from, an AULA keyboard means.
 *
 * Pure data and pure functions (no DOM, no I/O), so it runs in the page (window.AulaCodes), in the main program (require) and
 * in the tests. Nothing here talks to a keyboard: the protocol files (protocol.js, max.js, he.js) still build the packets. This
 * file only NAMES them, so a line in a traffic capture, a connection log or the protocol document can say "read the lighting
 * block" instead of "13 44 01 00 00 ...".
 *
 * Four protocols, because AULA built its keyboards on four different chips:
 *
 *   f75-dongle   F75 / F75 Pro / F87, 2.4G dongle        20-byte output reports, id 0x13, 14-byte fragments, checksum in byte 19
 *   f75-cable    F75 / F75 Pro / F87, USB-C cable        one 520-byte feature report, id 0x06 (a register file)
 *   max          F75 Max, USB-C (64-byte) and 2.4G (32)  commands "04 <op>" on the cable, "<op> 10 ..." on the dongle
 *   he           F75 HE (Hall effect), both links        frames "AA <cmd> ..." out, "55 <cmd> ..." back (the "HFD" family)
 *
 * Every entry says: the code, its name, who sends it (host = this app, keyboard = the keyboard), and what it does in plain words.
 * `risk` is 'read' (only asks), 'write' (changes a setting the app can read back or put back) or 'never' (a code the app is not
 * allowed to send: it can wipe or brick a board). `explain()` turns real bytes into one of these sentences.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AulaCodes = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const h2 = (n) => '0x' + (n + 256).toString(16).slice(1);

  // ------------------------------------------------------------------------------------------------ the four protocols

  const PROTOCOLS = [
    {
      id: 'f75-dongle',
      title: 'F75 / F75 Pro / F87 over the 2.4G dongle',
      ids: '3554:fa09 (dongle)',
      frame:
        'Output/input report id 0x13, 20 bytes with the id. [0] 13, [1] command, [2] fragments in the message, [3] this fragment, ' +
        '[4] (sub << 4) | payload length (max 14), [5..18] payload, [19] sum of bytes 0..18 modulo 256. Reads: the host sends the ' +
        'command with an empty payload, the keyboard answers with the fragments. Writes: the host sends the fragments one by one, ' +
        'the keyboard acknowledges each one by echoing it. Bit 7 of byte 1 or byte 2 in an answer means the keyboard refused.',
      source: 'src/js/protocol.js, src/js/transport.js (Transport)',
    },
    {
      id: 'f75-cable',
      title: 'F75 / F75 Pro / F87 over the USB-C cable',
      ids: '258a:010c (cable)',
      frame:
        'One 519-byte feature report, id 0x06 (520 bytes with the id). [0] 06, [1] command (bit 7 set = read), [2..5] address, always ' +
        '00 00 01 00 (byte 2 doubles as the layer number for the key matrix), [6..7] length of the data, little endian, [8..] data. A read is a ' +
        'SET_FEATURE with the read command followed by a GET_FEATURE on the same id; a GET on its own returns nothing. ' +
        'Nothing is ever pushed to the host, so there is no battery or "awake" report on the cable. The blocks carry the same bytes as over ' +
        'the dongle, only framed differently.',
      source: 'src/js/protocol.js (buildFeature, WIRE), src/js/transport.js (FeatureTransport)',
    },
    {
      id: 'max',
      title: 'F75 Max (SONiX silicon)',
      ids: '0c45:800a (cable), 05ac:024f (dongle)',
      frame:
        'USB-C: 64-byte feature reports, id 0. A command is "04 <op> ..."; its reply is read with a feature GET and has 01 at byte 3 ' +
        'once the keyboard accepted it. A write is begin (04 18), a header that selects a block, the data packets, apply (04 02) and ' +
        'for settings kept in flash save (04 f0). 2.4G: 32-byte output reports, id 0, the low 8 bits of the sum of bytes 0..30 in ' +
        'byte 31; the battery answer comes back as an input report "20 01 .. <percent>". The keyboard cannot be asked what its lighting ' +
        'or settings hold, so the app remembers what it last sent.',
      source: 'src/js/max.js',
    },
    {
      id: 'he',
      title: 'F75 HE (Hall effect, AULA "HFD" family)',
      ids: '38a6:2729 (cable), 0c45:fefe (dongle, shared with other HE boards)',
      frame:
        'Reports of 64 bytes (cable, usage page 0xff68) or 32 bytes (dongle, usage page 0xff60), id 0. Request: AA <cmd> <len> ' +
        '<offset lo> <offset hi> 00 <last> 00 <payload...>. Reply: 55 <cmd> <len> <offset lo> <offset hi> ... data from byte 8. A table ' +
        'is paged: each frame carries (frame size - 8) bytes at its byte offset, the last page has byte 6 set, every page is acknowledged ' +
        'before the next goes. The app only ever builds the commands in the table below.',
      source: 'src/js/he.js',
    },
  ];

  // --------------------------------------------------------------------------------------------------- the codes

  // Each entry: p = protocol id, code = number, name, dir = 'host' | 'keyboard' | 'both', risk, what.
  const CODES = [
    // ---- F75 over the 2.4G dongle: byte 1 of a 0x13 report
    { p: 'f75-dongle', code: 0x01, name: 'SET_MATRIX', dir: 'host', risk: 'write', what: 'Write one key layer (what each key does). The layer number is the "sub" nibble of byte 4.' },
    { p: 'f75-dongle', code: 0x02, name: 'SET_COLORS', dir: 'host', risk: 'write', what: 'Write the per-key colour block (planar: 126 reds, then 126 greens, then 126 blues; 384 bytes with padding).' },
    { p: 'f75-dongle', code: 0x04, name: 'SET_LED', dir: 'host', risk: 'write', what: 'Write the 128-byte lighting block: running effect, brightness, speed, colour choice, sleep time.' },
    { p: 'f75-dongle', code: 0x07, name: 'GET_ONLINE', dir: 'host', risk: 'read', what: 'Ask whether the keyboard is awake and linked to the dongle.' },
    { p: 'f75-dongle', code: 0x09, name: 'SET_RGBTAB', dir: 'host', risk: 'write', what: 'Write the palette table: 7 colours for each effect.' },
    { p: 'f75-dongle', code: 0x0a, name: 'SAVE / EVENT', dir: 'both', risk: 'write', what: 'From the app (payload 07): commit, "keep what I just wrote". From the keyboard: a notification, byte 5 = 2 is "now online / asleep".' },
    { p: 'f75-dongle', code: 0x41, name: 'GET_MATRIX', dir: 'host', risk: 'read', what: 'Read one key layer.' },
    { p: 'f75-dongle', code: 0x42, name: 'GET_COLORS', dir: 'host', risk: 'read', what: 'Read the per-key colour block.' },
    { p: 'f75-dongle', code: 0x44, name: 'GET_LED', dir: 'host', risk: 'read', what: 'Read the 128-byte lighting block (it must end in 5A A5, or it is not a real block).' },
    { p: 'f75-dongle', code: 0x49, name: 'GET_RGBTAB', dir: 'host', risk: 'read', what: 'Read the palette table.' },
    { p: 'f75-dongle', code: 0x4a, name: 'GET_STATUS', dir: 'host', risk: 'read', what: 'Read the battery: the first data byte is the percentage (0..100).' },
    { p: 'f75-dongle', code: 0x88, name: 'REALTIME', dir: 'keyboard', risk: 'read', what: 'Live lighting frames for Music rhythm; anything the keyboard sends back is ignored.' },

    // ---- F75 over the USB-C cable: byte 1 of the 0x06 feature report (bit 7 = read)
    { p: 'f75-cable', code: 0x04, name: 'WRITE led', dir: 'host', risk: 'write', what: 'Write the 128-byte lighting block (the same bytes as the dongle\'s SET_LED).' },
    { p: 'f75-cable', code: 0x84, name: 'READ led', dir: 'host', risk: 'read', what: 'Read the lighting block.' },
    { p: 'f75-cable', code: 0x0a, name: 'WRITE rgb', dir: 'host', risk: 'write', what: 'Write the palette table (512 bytes).' },
    { p: 'f75-cable', code: 0x8a, name: 'READ rgb', dir: 'host', risk: 'read', what: 'Read the palette table.' },
    { p: 'f75-cable', code: 0x06, name: 'WRITE colors', dir: 'host', risk: 'write', what: 'Write the per-key colours (378 bytes, planar).' },
    { p: 'f75-cable', code: 0x86, name: 'READ colors', dir: 'host', risk: 'read', what: 'Read the per-key colours. Not documented anywhere else: a failed read is taken as "not available over the cable".' },
    { p: 'f75-cable', code: 0x03, name: 'WRITE matrix', dir: 'host', risk: 'write', what: 'Write one key layer (byte 2 of the header is the layer).' },
    { p: 'f75-cable', code: 0x83, name: 'READ matrix', dir: 'host', risk: 'read', what: 'Read one key layer.' },

    // ---- F75 Max, USB-C: "04 <op>"
    { p: 'max', link: 'cable', code: 0x18, name: 'begin', dir: 'host', risk: 'write', what: 'Start a write sequence. Every write begins with this.' },
    { p: 'max', link: 'cable', code: 0x13, name: 'select lighting', dir: 'host', risk: 'write', what: 'The next packet is the lighting block: mode, RGB, colourful, brightness 1..5, speed 1..5, direction, then AA 55.' },
    { p: 'max', link: 'cable', code: 0x17, name: 'select settings', dir: 'host', risk: 'write', what: 'The next packet is the settings block: Win / Alt+F4 / Alt+Tab locks, Fn switch, sleep 0..3, response 1..5.' },
    { p: 'max', link: 'cable', code: 0x23, name: 'select key colours', dir: 'host', risk: 'write', what: 'The next nine packets are the per-key colour table (576 bytes, 4 per light: index r g b).' },
    { p: 'max', link: 'cable', code: 0x11, name: 'select key layer', dir: 'host', risk: 'write', what: 'The next nine packets are the normal key layer (what each key does).' },
    { p: 'max', link: 'cable', code: 0x27, name: 'select Fn layer', dir: 'host', risk: 'write', what: 'The next nine packets are the layer that is active under Fn.' },
    { p: 'max', link: 'cable', code: 0x72, name: 'screen header', dir: 'host', risk: 'write', what: 'Announce a picture for the screen: the slot and the number of 4096-byte chunks (bytes 8..9, little endian).' },
    { p: 'max', link: 'cable', code: 0x02, name: 'apply', dir: 'host', risk: 'write', what: 'Make what was just sent take effect. Also the screen commit after the picture chunks.' },
    { p: 'max', link: 'cable', code: 0xf0, name: 'save', dir: 'host', risk: 'write', what: 'Keep the change in flash memory so it survives power-off.' },

    // ---- F75 Max, 2.4G: first byte of a 32-byte report
    { p: 'max', link: 'dongle', code: 0x05, name: 'lighting report', dir: 'host', risk: 'write', what: 'Byte 1 = 10, byte 3 mode, 4..6 RGB, 11 colourful, 12 brightness, 13 speed, 14 direction, 17..18 AA 55.' },
    { p: 'max', link: 'dongle', code: 0x07, name: 'response report', dir: 'host', risk: 'write', what: 'Fn switch (byte 8), sleep 0..3 (byte 9), response time 1..5 (byte 11).' },
    { p: 'max', link: 'dongle', code: 0x0f, name: 'lighting commit', dir: 'host', risk: 'write', what: 'Commit after a lighting report.' },
    { p: 'max', link: 'dongle', code: 0x20, name: 'battery', dir: 'both', risk: 'read', what: 'Query (20 01 ...) from the app; the keyboard answers 20 01 .. <percent> at byte 3.' },

    // ---- F75 HE: byte 1 of a frame
    { p: 'he', code: 0x10, name: 'INFO', dir: 'host', risk: 'read', what: 'Read the device info: its USB ids, firmware version, battery percentage and charging state. This is how an HE is told from other HFD boards on the shared receiver.' },
    { p: 'he', code: 0x12, name: 'GET_KEYMAP', dir: 'host', risk: 'read', what: 'Read the key table of the normal layer (126 records of 4 bytes).' },
    { p: 'he', code: 0x22, name: 'SET_KEYMAP', dir: 'host', risk: 'write', what: 'Write the key table of the normal layer. Only sent as read, change the keys the person edited, write all of it back.' },
    { p: 'he', code: 0x13, name: 'GET_LIGHT', dir: 'host', risk: 'read', what: 'Read the 16-byte lighting block.' },
    { p: 'he', code: 0x23, name: 'SET_LIGHT', dir: 'host', risk: 'write', what: 'Write the 16-byte lighting block: mode, RGB, colourful, brightness, speed, direction, then AA 55.' },
    { p: 'he', code: 0x14, name: 'GET_KEYS', dir: 'host', risk: 'read', what: 'Read the per-key colour table (records of key, r, g, b).' },
    { p: 'he', code: 0x24, name: 'SET_KEYS', dir: 'host', risk: 'write', what: 'Write the per-key colour table.' },
    { p: 'he', code: 0x16, name: 'GET_FNMAP', dir: 'host', risk: 'read', what: 'Read the key table of the layer under Fn.' },
    { p: 'he', code: 0x26, name: 'SET_FNMAP', dir: 'host', risk: 'write', what: 'Write the key table of the layer under Fn.' },
    // Codes of the same family that the app refuses to build a frame for (he.js: SAFE). The names are the ones the public notes use.
    { p: 'he', code: 0x0f, name: 'FACTORY RESET', dir: 'host', risk: 'never', what: 'Wipes the keyboard\'s settings. The app never sends it.' },
    { p: 'he', code: 0x4f, name: 'FIRMWARE FLASH', dir: 'host', risk: 'never', what: 'Starts a firmware update. A wrong one bricks the board. The app never sends it.' },
    { p: 'he', code: 0x64, name: 'CALIBRATION', dir: 'host', risk: 'never', what: 'Hall-sensor calibration. The app never sends it.' },
    { p: 'he', code: 0x65, name: 'CALIBRATION', dir: 'host', risk: 'never', what: 'Hall-sensor calibration. The app never sends it.' },
    { p: 'he', code: 0x66, name: 'UNKNOWN', dir: 'host', risk: 'never', what: 'Not understood; listed with the commands that can wipe or brick a board. The app never sends it.' },
    { p: 'he', code: 0x67, name: 'UNKNOWN', dir: 'host', risk: 'never', what: 'Not understood; listed with the commands that can wipe or brick a board. The app never sends it.' },
    { p: 'he', code: 0x30, name: 'UNKNOWN', dir: 'host', risk: 'never', what: 'Not understood; listed with the commands that can wipe or brick a board. The app never sends it.' },
    { p: 'he', code: 0x31, name: 'UNKNOWN', dir: 'host', risk: 'never', what: 'Not understood; listed with the commands that can wipe or brick a board. The app never sends it.' },
  ];

  // ----------------------------------------------------------------------------------------------- byte-level maps

  /** The 128-byte lighting block of the F75 family (identical over the dongle and the cable). Offsets are in hex. */
  const LED_BLOCK = [
    { at: 0x09, name: 'APPLY / CUSTOM flag', what: 'Dongle: the firmware sets it to 1 once it applied a config, and ignores a write that still carries 1, so the app sends 0. Cable: it is the per-key flag, written 1 with the Per-key effect and 0 with every other effect.' },
    { at: 0x0a, name: 'MODE', what: 'The running effect number (0 off, 1 Static ... 21 Per-key). See the effect list.' },
    { at: 0x0b, name: 'KNOB', what: 'What the knob does: 0 lighting, 1 volume. Set on the keyboard by holding the knob, so the app never changes it.' },
    { at: 0x0c, name: 'COLOR_MODE', what: '1 = use the palette / multicolour the config selects, 3 = firmware defaults. The app writes 1 when the edit is about colour.' },
    { at: 0x18, name: 'SLEEP', what: 'Lights-off timeout in units of 30 seconds (10 = 5 minutes).' },
    { at: 0x3a, name: 'SLOTS', what: 'Two bytes per effect from here: byte A = brightness level (0..9), byte B = speed in the high nibble (0..4) and colour index in the low nibble (0..6 palette entry, 7 multicolour). Slot = mode - 1; Per-key uses slot 18 for the old byte and slot 20 for brightness.' },
    { at: 0x7e, name: 'TRAILER', what: '5A A5. A block without it is not a lighting block, and the app refuses to write it back.' },
  ];

  /** The F75 effects by mode number (kept short on purpose: the full table with flags is EFFECTS in protocol.js). */
  const F75_EFFECTS = {
    0: 'Off', 1: 'Static', 2: 'Breathing', 3: 'Rainbow', 4: 'Flash away', 5: 'Raindrops', 6: 'Rainbow wheel', 7: 'Ripples',
    8: 'Twinkling stars', 10: 'Snake', 11: 'Neon stream', 12: 'Reactive', 13: 'Sine wave', 15: 'Windmill', 16: 'Color waterfall',
    17: 'Blossom', 21: 'Per-key',
  };

  // ---------------------------------------------------------------------------------------------------- lookups

  const byProtocol = (p) => CODES.filter((c) => c.p === p);
  const find = (p, code, link) => CODES.find((c) => c.p === p && c.code === code && (!c.link || !link || c.link === link)) || null;

  /** The sentence for a code entry, e.g. "GET_LED (0x44): Read the 128-byte lighting block". */
  const sentence = (c) => `${c.name} (${h2(c.code)}): ${c.what}`;

  function toBytes(x) {
    if (!x) return [];
    if (typeof x === 'string') return x.trim() ? x.trim().split(/\s+/).map((v) => parseInt(v, 16)) : [];
    return Array.from(x);
  }

  /**
   * What a report does, in one short sentence.
   *
   * @param info   { kind: 'tx' | 'rx' | 'ftx' | 'frx', rid, bytes, vid, pid }. `bytes` and `rid` are what the traffic recorder (hid-tap.js)
   *               keeps: the report WITHOUT its report id, and the id on its own. A report whose id is 0 has no id, and `bytes`
   *               is all of it.
   * @param lookup optional (vid, pid) => { family, link } (protocol.js deviceFor). It decides which protocol the bytes are read as;
   *               without it the first byte decides (0x13 dongle, 0x06 cable, AA / 55 HE).
   * @param opts   { brief: true } for the first clause only
   * @returns the sentence, or '' for a report this app does not know (a data packet, a keystroke report, another program's traffic).
   */
  function explain(info, lookup, opts) {
    if (!info) return '';
    // brief: only the first clause of what a code does, for one-line places such as the traffic capture
    const say = (c) => (opts && opts.brief ? String(c.what).split(/[.:;(]/)[0].trim() : c.what);
    const rest = toBytes(info.bytes);
    if (!rest.length) return '';
    const rid = Number.isInteger(info.rid) ? info.rid : 0;
    const b = rid ? [rid, ...rest] : rest; // the whole report, id first when it has one
    const dev = lookup && info.vid !== undefined ? lookup(info.vid, info.pid) : null;
    const tx = info.kind === 'tx' || info.kind === 'ftx';
    const feature = info.kind === 'ftx' || info.kind === 'frx';
    const family = dev ? dev.family : b[0] === 0x13 && !feature ? 'f75' : b[0] === 0x06 && feature ? 'f75' : b[0] === 0xaa || b[0] === 0x55 ? 'he' : null;
    const link = dev ? dev.link : null;
    const answer = tx ? '' : ' (answer)';

    if (family === 'f75') {
      if (feature) {
        if (b[0] !== 0x06) return '';
        const c = find('f75-cable', b[1]);
        return c ? `${c.name}${answer}: ${say(c)}` : '';
      }
      if (b[0] !== 0x13) return '';
      const cmd = b[1] & 0x7f;
      const c = find('f75-dongle', cmd);
      if (!c) return '';
      if (cmd === 0x0a) {
        if (tx) return `${c.name}: commit, keep what was just written`;
        return b[5] === 2 ? `${c.name}: the keyboard went online or to sleep (value ${b[6]})` : `${c.name}: a notification from the keyboard`;
      }
      const refused = !tx && ((b[1] & 0x80) || (b[2] & 0x80)) ? ' (the keyboard refused)' : '';
      const frag = (b[2] & 0x7f) > 1 ? `, part ${(b[3] || 0) + 1} of ${b[2] & 0x7f}` : '';
      return `${c.name}${answer}${frag}${refused}: ${say(c)}`;
    }

    if (family === 'he') {
      if (b[0] !== 0xaa && b[0] !== 0x55) return '';
      const c = find('he', b[1]);
      if (!c) return `HE code ${h2(b[1])}: not one this app knows`;
      return `${c.name}${b[0] === 0x55 ? ' (answer)' : ''}${c.risk === 'never' ? '  !! THIS APP NEVER SENDS THIS' : ''}: ${say(c)}`;
    }

    if (family === 'max') {
      const onDongle = link ? link === 'dongle' : b.length === 32;
      if (onDongle) {
        const c = find('max', b[0], 'dongle');
        if (!c) return '';
        if (c.code === 0x20) return tx ? 'battery: ask for the battery percentage' : `battery (answer): ${b[3]}%`;
        return `${c.name}: ${say(c)}`;
      }
      if (b[0] === 0x04) {
        const c = find('max', b[1], 'cable');
        return c ? `${c.name}${answer}: ${say(c)}` : '';
      }
      return ''; // the data packets of a block carry no code of their own
    }
    return '';
  }

  // ------------------------------------------------------------------------------------------------ the document

  /** docs/PROTOCOL.md, written from the tables above so the document can never drift from the code. */
  function toMarkdown() {
    const o = [];
    const cell = (s) => String(s).replace(/\|/g, '\\|');
    o.push('# What every code means');
    o.push('');
    o.push('<!-- Generated from src/js/codes.js by `node scripts/gen-protocol-doc.js`. Do not edit by hand: edit codes.js and regenerate. `npm test` checks that this file is up to date. -->');
    o.push('');
    o.push('AULA built its keyboards on four different chips, so the app speaks four protocols. This page names every code the app sends or hears.');
    o.push('');
    o.push('- **read**: only asks the keyboard a question.');
    o.push('- **write**: changes a setting. The app reads it back where the keyboard allows it, and keeps a copy to put back.');
    o.push('- **never**: a code the app is not allowed to send (it can wipe or brick a board).');
    o.push('');
    for (const pr of PROTOCOLS) {
      o.push(`## ${pr.title}`);
      o.push('');
      o.push(`- USB ids: ${pr.ids}`);
      o.push(`- Source files: \`${pr.source}\``);
      o.push(`- Frame: ${pr.frame}`);
      o.push('');
      const rows = byProtocol(pr.id);
      const withLink = rows.some((r) => r.link);
      o.push(withLink ? '| Code | Link | Name | From | Kind | What it does |' : '| Code | Name | From | Kind | What it does |');
      o.push(withLink ? '|---|---|---|---|---|---|' : '|---|---|---|---|---|');
      for (const r of rows) {
        const from = r.dir === 'host' ? 'app' : r.dir === 'keyboard' ? 'keyboard' : 'both';
        const base = [`\`${h2(r.code)}\``];
        if (withLink) base.push(r.link || 'both');
        base.push(cell(r.name), from, r.risk, cell(r.what));
        o.push(`| ${base.join(' | ')} |`);
      }
      o.push('');
    }
    o.push('## The F75 lighting block, byte by byte');
    o.push('');
    o.push('128 bytes, the same over the dongle (`0x44` / `0x04`) and the cable (`0x84` / `0x04`). Offsets in hex.');
    o.push('');
    o.push('| Offset | Name | What it does |');
    o.push('|---|---|---|');
    for (const r of LED_BLOCK) o.push(`| \`${h2(r.at)}\` | ${cell(r.name)} | ${cell(r.what)} |`);
    o.push('');
    o.push('## F75 effect numbers');
    o.push('');
    o.push('| Mode | Effect |');
    o.push('|---|---|');
    for (const [m, n] of Object.entries(F75_EFFECTS)) o.push(`| ${m} | ${n} |`);
    o.push('');
    o.push('Modes 9, 14 and 18 exist in the firmware table but are not present on the F75.');
    o.push('');
    return o.join('\n');
  }

  return { PROTOCOLS, CODES, LED_BLOCK, F75_EFFECTS, byProtocol, find, sentence, explain, toMarkdown, h2 };
});
