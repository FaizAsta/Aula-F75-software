/*
 * AULA F75 Max: protocol, links and session.
 *
 * The F75 Max is not an F75 with a screen. It is built on different silicon (SONiX), uses other USB ids and speaks a
 * different protocol from the F75, F75 Pro and F87, so it has its own module and the F75 code never touches it.
 *
 * Source: the byte layouts here come from public notes by people who tried them on real F75 Max keyboards
 * (AULA Studio, VitalyArt/Aula-F75-Max-Driver, rexdotsh/aula-f75-max-screen). Nothing in this file has been run against
 * a physical keyboard by this app's author when it was first written; the author has since tried it on a real F75 Max, so the UI
 * no longer calls the F75 Max experimental.
 *
 * Two links, both found through WebHID:
 *
 *   USB-C   0c45:800a, usage page 0xff13. 64-byte FEATURE reports (report id 0). A command is `04 <op> ...`; its reply
 *           is read back with a feature GET_REPORT and carries 0x01 at byte 3 once the keyboard accepted it. A write is
 *           begin (04 18), a header that selects a block (04 13 lighting, 04 17 settings, 04 23 per-key colours), the
 *           data packets, apply (04 02) and, for settings kept in flash, save (04 f0). Wait ~35 ms before each report.
 *   2.4G    05ac:024f, usage page 0xff60. 32-byte OUTPUT reports (report id 0) with the low 8 bits of the sum of the
 *           other bytes in byte 31. Carries lighting, response/sleep and the battery query (20 01), whose answer is an
 *           input report 20 01 .. <percent>. It cannot carry the 576-byte per-key table.
 *
 * Key assignment (keyMapSteps) is a USB-C write too: begin, a header that selects the layer (04 11 normal, 04 27 Fn), nine data packets (the
 * same 576-byte shape as the per-key colours, but each record is what a key does), apply and save. It comes from the same public notes
 * (the decompiled vendor driver; VitalyArt/Aula-F75-Max-Driver writes layers this way) and has not been run against a keyboard by this
 * app's author. The keyboard cannot be asked what a layer holds, so nothing is read back.
 *
 * What the keyboard will not do is tell us its settings: there is no known command to read lighting or settings back, so
 * the app remembers what it last sent and says so, instead of claiming it verified anything beyond the keyboard's
 * acknowledgements.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./protocol.js'), require('./maxscreen.js'));
  else root.AulaMax = factory(root.AulaProtocol, root.AulaMaxScreen);
})(typeof self !== 'undefined' ? self : globalThis, function (P, SCREEN) {
  'use strict';

  const IDS = {
    cable: { vid: 0x0c45, pid: 0x800a, page: 0xff13, label: 'USB-C cable' },
    dongle: { vid: 0x05ac, pid: 0x024f, page: 0xff60, label: '2.4G dongle' },
    // The screen's own interface on the same USB-C connection: 4096-byte output reports (maxscreen.js). Not a link to write lighting with.
    display: { vid: 0x0c45, pid: 0x800a, page: SCREEN.DISPLAY_PAGE, label: 'screen interface' },
  };
  const PACKET = 64; // USB-C command size
  const REPORT = 32; // 2.4G report size
  const USER_DEFINED = 0x80; // lighting mode that shows the per-key table
  const KEY_PACKETS = 9; // 9 x 64 = 576 bytes of per-key colours
  const TRAILER = [0xaa, 0x55];
  const WAIT_MS = 1500; // longest the keyboard is given to acknowledge or echo one USB-C step; the first answer that fits ends the wait
  const POLL_MS = 15; // least pause between two looks at a reply that is not there yet
  // The live stream (Music rhythm): the pause before each USB-C step starts at LIVE_MIN_MS and doubles after a picture the keyboard did not
  // take, up to the vendor driver's own 35 ms. Every packet is still acknowledged or echoed before the next goes, so a keyboard that is too slow
  // for the short pause says so (the step fails) and the stream slows down; it is not left to drop packets silently.
  const LIVE_MIN_MS = 6;
  const LIVE_MAX_MS = 35;
  const LIVE_BOARD_GAP_MS = 40; // 2.4G: between the commit report and the lighting report of one picture (the vendor sequence uses 50)

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v))));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hex = (b, n = 8) => Array.from(b.slice(0, n), (x) => x.toString(16).padStart(2, '0')).join(' ');

  class MaxError extends Error {
    constructor(message, detail) {
      super(message);
      this.name = 'MaxError';
      if (detail) this.detail = detail;
    }
  }

  // ------------------------------------------------------------------ what the keyboard offers

  /** The firmware's 20 effects, in its own order (the mode number is the index). `color`: uses the chosen colour. */
  const EFFECTS = [
    { mode: 0, name: 'Off' },
    { mode: 1, name: 'Static' },
    { mode: 2, name: 'Reactive', reactive: true },
    { mode: 3, name: 'Reactive fade', reactive: true },
    { mode: 4, name: 'Glitter' },
    { mode: 5, name: 'Rain', direction: true },
    { mode: 6, name: 'Colourful' },
    { mode: 7, name: 'Breathing' },
    { mode: 8, name: 'Spectrum cycle' },
    { mode: 9, name: 'Outward' },
    { mode: 10, name: 'Wave', direction: true },
    { mode: 11, name: 'Rolling', direction: true },
    { mode: 12, name: 'Rotating' },
    { mode: 13, name: 'Explode', reactive: true },
    { mode: 14, name: 'Launch', reactive: true },
    { mode: 15, name: 'Ripple', reactive: true },
    { mode: 16, name: 'Flowing', direction: true },
    { mode: 17, name: 'Pulse' },
    { mode: 18, name: 'Tilt', direction: true },
    { mode: 19, name: 'Shuttle', direction: true },
  ].map((e) => ({ color: e.mode !== 0 && e.mode !== 8, direction: false, reactive: false, ...e }));

  const effect = (mode) => EFFECTS.find((e) => e.mode === mode) || null;
  const DIRECTIONS = ['Right', 'Down', 'Left', 'Up'];
  const SLEEP = [
    { value: 0, label: 'Never' },
    { value: 1, label: '1 minute' },
    { value: 2, label: '5 minutes' },
    { value: 3, label: '30 minutes' },
  ];
  const RESPONSE_NOTES = {
    1: 'Fastest. Wired 2 to 3 ms, 2.4G 5 to 6 ms.',
    2: 'Wired 5 to 6 ms, 2.4G 7 to 9 ms.',
    3: 'Wired 8 to 9 ms, 2.4G 10 to 12 ms.',
    4: 'Wired 13 to 14 ms, 2.4G 15 to 17 ms.',
    5: 'Most debounce. Wired 17 to 18 ms, 2.4G 19 to 21 ms.',
  };

  const DEFAULT_LIGHTING = { mode: 10, rgb: [0x6e, 0x7b, 0xff], colorful: false, brightness: 4, speed: 3, direction: 0 };
  const DEFAULT_SETTINGS = { response: 2, sleep: 2, winLock: false, altF4Lock: false, altTabLock: false, fnSwitch: false };

  /** Each key's light index, from the vendor driver's layout for the F75 Max (Esc is 1). */
  const KEYS = {
    esc: 1, f1: 2, f2: 3, f3: 4, f4: 5, f5: 6, f6: 7, f7: 8, f8: 9, f9: 10, f10: 11, f11: 12, f12: 13,
    grave: 19, 1: 20, 2: 21, 3: 22, 4: 23, 5: 24, 6: 25, 7: 26, 8: 27, 9: 28, 0: 29, minus: 30, equal: 31, backspace: 103,
    tab: 37, q: 38, w: 39, e: 40, r: 41, t: 42, y: 43, u: 44, i: 45, o: 46, p: 47, bracketleft: 48, bracketright: 49, backslash: 67,
    capslock: 55, a: 56, s: 57, d: 58, f: 59, g: 60, h: 61, j: 62, k: 63, l: 64, semicolon: 65, quote: 66, enter: 85,
    shiftleft: 73, z: 74, x: 75, c: 76, v: 77, b: 78, n: 79, m: 80, comma: 81, period: 82, slash: 83, shiftright: 84,
    ctrlleft: 91, winleft: 92, altleft: 93, space: 94, altright: 95, fn: 96, left: 99, down: 100, up: 101, right: 102,
    pageup: 118, delete: 119, end: 120, pagedown: 121,
  };

  const LABELS = {
    grave: '`', minus: '-', equal: '=', backspace: 'Bksp', bracketleft: '[', bracketright: ']', backslash: '\\', capslock: 'Caps',
    semicolon: ';', quote: "'", enter: 'Enter', shiftleft: 'Shift', shiftright: 'Shift', comma: ',', period: '.', slash: '/',
    ctrlleft: 'Ctrl', winleft: 'Win', altleft: 'Alt', altright: 'Alt', space: 'Space', fn: 'Fn', left: '←', down: '↓', up: '↑',
    right: '→', pageup: 'PgUp', pagedown: 'PgDn', delete: 'Del', end: 'End', tab: 'Tab', esc: 'Esc',
  };
  const labelOf = (name) => LABELS[name] || (/^f\d+$/.test(name) ? name.toUpperCase() : name.length === 1 ? name.toUpperCase() : name);

  /**
   * What the shared keyboard picture (layout.js, preview.js) calls each key: the F75's own labels, so the same legends, rendered caps
   * and key map serve every keyboard ('Backspace' not 'Bksp', 'Left' not an arrow).
   */
  const LEGENDS = {
    grave: '`', minus: '-', equal: '=', backspace: 'Backspace', bracketleft: '[', bracketright: ']', backslash: '\\', capslock: 'Caps',
    semicolon: ';', quote: "'", enter: 'Enter', shiftleft: 'Shift', shiftright: 'Shift', comma: ',', period: '.', slash: '/',
    ctrlleft: 'Ctrl', ctrlright: 'Ctrl', winleft: 'Win', altleft: 'Alt', altright: 'Alt', space: 'Space', fn: 'Fn', left: 'Left',
    down: 'Down', up: 'Up', right: 'Right', pageup: 'PgUp', pagedown: 'PgDn', delete: 'Del', end: 'End', tab: 'Tab', esc: 'Esc',
  };
  const legendOf = (name) => LEGENDS[name] || (/^f\d+$/.test(name) ? name.toUpperCase() : name.length === 1 ? name.toUpperCase() : name);

  /**
   * Where each key sits, in key units on a 16 x 6 board (a 75% layout with a navigation column). Only for drawing the
   * painter: the keyboard cares about the light index alone.
   */
  function keyLayout() {
    const rows = [
      ['esc', ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)],
      ['grave', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'minus', 'equal', ['backspace', 2], 'delete'],
      [['tab', 1.5], 'q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', 'bracketleft', 'bracketright', ['backslash', 1.5], 'pageup'],
      [['capslock', 1.75], 'a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'semicolon', 'quote', ['enter', 2.25], 'pagedown'],
      [['shiftleft', 2.25], 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'comma', 'period', 'slash', ['shiftright', 1.75], 'up', 'end'],
      [['ctrlleft', 1.25], ['winleft', 1.25], ['altleft', 1.25], ['space', 6.25], ['altright', 1.25], ['fn', 1.25], ['_', 0.5], 'left', 'down', 'right'],
    ];
    const out = [];
    rows.forEach((row, y) => {
      let x = 0;
      for (const item of row) {
        const [name, w] = Array.isArray(item) ? item : [item, 1];
        if (name !== '_') out.push({ name, led: KEYS[name], label: labelOf(name), legend: legendOf(name), x, y, w, h: 1 });
        x += w;
      }
    });
    return out;
  }

  // ------------------------------------------------------------------ USB-C packets (64-byte feature reports)

  function command(code, fields) {
    const p = new Uint8Array(PACKET);
    p[0] = 0x04;
    p[1] = code;
    for (const [i, v] of Object.entries(fields || {})) p[Number(i)] = v;
    return p;
  }

  const step = (name, bytes, kind) => ({ name, bytes, kind });
  const begin = () => step('begin', command(0x18), 'ack');
  // The data of a write is already on the keyboard when apply goes out, and a keyboard can be slow to answer it (it is
  // applying the change). An apply that is not acknowledged in time is reported as "not confirmed", not as a failed write.
  const apply = () => ({ ...step('apply', command(0x02), 'ack'), soft: true });
  const save = () => step('save', command(0xf0), 'send');

  /**
   * A lighting effect. begin, select, the payload (no reply is checked), apply, save.
   * Payload: [0] mode, [1..3] RGB, [8] colourful, [9] brightness 1..5, [10] speed 1..5, [11] direction 0..3, [14..15] aa 55.
   */
  function lightingSteps(s) {
    const mode = clamp(s.mode, 0, 19);
    const p = new Uint8Array(PACKET);
    p[0] = mode;
    if (mode !== 0) {
      p[1] = clamp(s.rgb[0], 0, 255);
      p[2] = clamp(s.rgb[1], 0, 255);
      p[3] = clamp(s.rgb[2], 0, 255);
      p[8] = s.colorful ? 1 : 0;
      p[9] = clamp(s.brightness, 1, 5);
      p[10] = clamp(s.speed, 1, 5);
      p[11] = clamp(s.direction, 0, 3);
    }
    p[14] = TRAILER[0];
    p[15] = TRAILER[1];
    return [begin(), step('select lighting', command(0x13, { 8: 1 }), 'ack'), step('lighting', p, 'send'), apply(), save()];
  }

  /**
   * The same block in the user-defined mode (0x80), which shows the per-key table. Brightness is at byte 9.
   * `save: false` leaves out the write to flash: the live stream (liveStart) wants the mode on, not kept.
   */
  function userDefinedSteps(brightness, { save: keep = true } = {}) {
    const p = new Uint8Array(PACKET);
    p[0] = USER_DEFINED;
    p[9] = clamp(brightness, 1, 5);
    p[14] = TRAILER[0];
    p[15] = TRAILER[1];
    return [begin(), step('select lighting', command(0x13, { 8: 1 }), 'ack'), step('lighting', p, 'send'), apply(), ...(keep ? [save()] : [])];
  }

  /**
   * The per-key table: 576 bytes, 4 per light at `index * 4` as `index r g b`, aa 55 at bytes 574..575. Lights not in
   * `colors` are left dark. Sent as 9 packets, each of which the keyboard echoes back.
   */
  function keyColorTable(colors) {
    const t = new Uint8Array(KEY_PACKETS * PACKET);
    for (const [led, rgb] of colors) {
      if (!(led >= 1 && led * 4 + 3 < t.length - TRAILER.length)) throw new MaxError(`light ${led} is outside the key table`);
      t.set([led, clamp(rgb[0], 0, 255), clamp(rgb[1], 0, 255), clamp(rgb[2], 0, 255)], led * 4);
    }
    t[t.length - 2] = TRAILER[0];
    t[t.length - 1] = TRAILER[1];
    return t;
  }

  /** The steps that write the per-key table. `save: false` leaves out the write to flash (the live stream sends a picture, not a setting). */
  function keyColorSteps(colors, { save: keep = true } = {}) {
    const table = keyColorTable(colors);
    const steps = [begin(), step('select key colours', command(0x23, { 8: KEY_PACKETS }), 'ack')];
    for (let i = 0; i < KEY_PACKETS; i++) steps.push(step(`key colours ${i + 1}/${KEY_PACKETS}`, table.slice(i * PACKET, (i + 1) * PACKET), 'echo'));
    steps.push(apply());
    if (keep) steps.push(save());
    return steps;
  }

  // ---- key assignment
  const KEYMAP_SELECT = [0x11, 0x27]; // the normal layer, the layer under Fn
  // A key record is the vendor driver's: [2, modifiers, usage, 0] for a key, [3, usage lo, usage hi, 0] for a media key. A zero record means
  // "the key stays what the keyboard made it", which is why a layer holding only the changes leaves every other key alone.
  const KEYMAP_TYPES = new Set([0x02, 0x03]);

  /**
   * The key table of one layer: 576 bytes, four per key at `index * 4`, aa 55 at bytes 574..575. `entries` maps a key's index to its four
   * bytes; every key not in it is a zero record. Refuses anything that could not be a key of this keyboard: an index outside the table or
   * that is not one of this layout's keys, the Fn key (it switches the layer), a record that is not a key or a media key.
   */
  function keyMapTable(entries) {
    const t = new Uint8Array(KEY_PACKETS * PACKET);
    const keys = new Map(keyLayout().map((k) => [k.led, k.name]));
    for (const [led, code] of entries) {
      if (!keys.has(led) || led * 4 + 4 > t.length - TRAILER.length) throw new MaxError(`key ${led} is not a key of this keyboard`);
      if (keys.get(led) === 'fn') throw new MaxError('The Fn key cannot be changed: it switches the layer.');
      if (!code || code.length !== 4 || !(code.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))) throw new MaxError('a key record is four bytes');
      if (code[0] === 0 && code[1] === 0 && code[2] === 0 && code[3] === 0) continue; // the factory key: nothing to write
      if (!KEYMAP_TYPES.has(code[0]) || code[3] !== 0) throw new MaxError(`key ${led}: this app only writes keys and media keys`);
      t.set(code, led * 4);
    }
    t[t.length - 2] = TRAILER[0];
    t[t.length - 1] = TRAILER[1];
    return t;
  }

  /** begin, select the layer, the nine packets (the keyboard answers the first two steps, not the packets), apply, save. */
  function keyMapSteps(layer, entries) {
    if (layer !== 0 && layer !== 1) throw new MaxError(`there is no key layer ${layer}`);
    const table = keyMapTable(entries);
    const steps = [begin(), step(layer ? 'select Fn layer' : 'select key layer', command(KEYMAP_SELECT[layer], { 8: KEY_PACKETS }), 'ack')];
    for (let i = 0; i < KEY_PACKETS; i++) steps.push(step(`keys ${i + 1}/${KEY_PACKETS}`, table.slice(i * PACKET, (i + 1) * PACKET), 'send'));
    steps.push(apply(), save());
    return steps;
  }

  /**
   * Response time, sleep and key locks. These are written all at once, and the keyboard cannot be asked what it holds, so
   * every field is sent from what the app remembers.
   * Payload: [1] 01, [2] Win lock, [3] Alt+F4 lock, [4] Alt+Tab lock, [5] Fn switch, [6] sleep 0..3, [8] response 1..5, aa 55 at 62..63.
   */
  function settingsSteps(s) {
    const p = new Uint8Array(PACKET);
    p[1] = 0x01;
    p[2] = s.winLock ? 1 : 0;
    p[3] = s.altF4Lock ? 1 : 0;
    p[4] = s.altTabLock ? 1 : 0;
    p[5] = s.fnSwitch ? 1 : 0;
    p[6] = clamp(s.sleep, 0, 3);
    p[8] = clamp(s.response, 1, 5);
    p[62] = TRAILER[0];
    p[63] = TRAILER[1];
    return [begin(), step('select settings', command(0x17, { 2: 1, 8: 1 }), 'ack'), step('settings', p, 'send'), apply()];
  }

  /**
   * The two command-interface halves of a screen upload. The picture itself goes over the display interface between them
   * (DisplayLink.sendChunks). The header names the slot and the number of 4096-byte chunks (u16, little-endian, at bytes 8..9). The
   * commit is not soft: the keyboard answers 01 when it took the picture and something else when the data never arrived, and that
   * must not be called a success.
   */
  function screenSteps(chunks) {
    if (!(chunks >= 1 && chunks <= 0xffff)) throw new MaxError(`A screen upload of ${chunks} chunks is not possible.`);
    return {
      before: [begin(), step('screen header', command(0x72, { 2: SCREEN.SLOT, 8: chunks & 0xff, 9: chunks >> 8 }), 'ack')],
      after: [step('screen commit', command(0x02), 'ack')],
    };
  }

  /**
   * What the keyboard's USB interfaces say about the screen, read from the descriptors WebHID already published (webhid.js describe()
   * gives the list; nothing is sent to the keyboard). It answers two questions:
   *   - the USB-C cable: is the screen interface (usage page 0xff68) there? That is what a picture goes through today.
   *   - the 2.4G dongle: does it show anything bigger than its 32-byte reports? A picture is 4096-byte chunks on the cable, and nothing
   *     says how (or whether) the keyboard takes one over 2.4G, so a dongle with only small reports gives nothing to build on, and one
   *     that shows a larger vendor interface is the lead to follow. It proves nothing either way: it only says where to look.
   * Returns { cable, dongle, verdict, lines }: the two states, one fixed sentence for each (REACH_TEXT, so they can be translated), and
   * one technical line per interface for the Diagnostics page and the compatibility report.
   */
  const REACH_TEXT = {
    cable: {
      missing: 'USB-C cable: not visible to the app.',
      screen: 'USB-C cable: the screen interface is there.',
      'no-screen': 'USB-C cable: visible, but its screen interface was not found.',
    },
    dongle: {
      missing: '2.4G dongle: not visible to the app.',
      small: '2.4G dongle: it only offers small reports, so no interface for pictures is visible. How a picture could reach the keyboard this way is not known.',
      larger: '2.4G dongle: it offers an interface with larger reports that a picture might go through. Save the compatibility report and send it to the developer.',
    },
  };

  function screenReach(list) {
    const devs = Array.isArray(list) ? list.filter(Boolean) : [];
    const largest = (a) => (a || []).reduce((m, r) => Math.max(m, r.bytes || 0), 0);
    const faces = (id) =>
      devs
        .filter((d) => d.vid === id.vid && d.pid === id.pid && d.supported !== false) // these ids are shared: another AULA model on them is not this keyboard
        .flatMap((d) =>
          (d.collections || []).map((c) => {
            const page = typeof c.page === 'number' ? c.page : parseInt(c.usagePage, 16) || 0;
            const io = c.io || {};
            return { page, usage: c.usage || '', in: largest(io.in), out: largest(io.out), feature: largest(io.feature) };
          }),
        );
    const cable = faces(IDS.cable);
    const dongle = faces(IDS.dongle);
    const hex = (n) => '0x' + n.toString(16).padStart(4, '0');
    const line = (name, id, f) => `${name} ${id.vid.toString(16).padStart(4, '0')}:${id.pid.toString(16).padStart(4, '0')}  usage page ${hex(f.page)}${f.usage ? `, usage ${f.usage}` : ''}  largest report: in ${f.in} B, out ${f.out} B, feature ${f.feature} B`;

    const cableState = !cable.length ? 'missing' : cable.some((f) => f.page === SCREEN.DISPLAY_PAGE) ? 'screen' : 'no-screen';
    // A vendor interface (usage page 0xff00 and up) with a report bigger than the dongle's 32 bytes, or the screen's own page.
    const bigger = (f) => f.page === SCREEN.DISPLAY_PAGE || (f.page >= 0xff00 && Math.max(f.in, f.out, f.feature) > REPORT);
    const dongleState = !dongle.length ? 'missing' : dongle.some(bigger) ? 'larger' : 'small';

    return {
      cable: cableState,
      dongle: dongleState,
      verdict: [REACH_TEXT.cable[cableState], REACH_TEXT.dongle[dongleState]],
      lines: [...cable.map((f) => line('USB-C cable', IDS.cable, f)), ...dongle.map((f) => line('2.4G dongle', IDS.dongle, f))],
    };
  }

  /** The keyboard accepted a command: it echoes the op and sets byte 3 to 1. */
  const accepted = (sent, reply) => reply.length > 3 && reply[1] === sent[1] && reply[3] === 0x01;

  // ------------------------------------------------------------------ 2.4G packets (32-byte output reports)

  function withChecksum(r) {
    r[REPORT - 1] = 0;
    let sum = 0;
    for (const b of r) sum = (sum + b) & 0xff;
    r[REPORT - 1] = sum;
    return r;
  }

  const rgbCommitReport = () => withChecksum(Uint8Array.of(0x0f, ...new Array(REPORT - 1).fill(0)));

  function rgbReport(s) {
    const r = new Uint8Array(REPORT);
    const mode = clamp(s.mode, 0, 19);
    r[0] = 0x05;
    r[1] = 0x10;
    r[3] = mode;
    if (mode !== 0) {
      r[4] = clamp(s.rgb[0], 0, 255);
      r[5] = clamp(s.rgb[1], 0, 255);
      r[6] = clamp(s.rgb[2], 0, 255);
      r[11] = s.colorful ? 1 : 0;
      r[12] = clamp(s.brightness, 1, 5);
      r[13] = clamp(s.speed, 1, 5);
      r[14] = clamp(s.direction, 0, 3);
    }
    r[17] = TRAILER[0];
    r[18] = TRAILER[1];
    return withChecksum(r);
  }

  /** Response, sleep and Fn switch. Game mode (bytes 12..15) is left off. */
  function responseReport(s) {
    const r = new Uint8Array(REPORT);
    r.set([0x07, 0x10, 0x00, 0x00, 0x01, 0x01, 0x01, 0x01]);
    r[8] = s.fnSwitch ? 1 : 0;
    r[9] = clamp(s.sleep, 0, 3);
    r[11] = clamp(s.response, 1, 5);
    r[17] = TRAILER[0];
    r[18] = TRAILER[1];
    return withChecksum(r);
  }

  const batteryQuery = () => withChecksum(Uint8Array.of(0x20, 0x01, ...new Array(REPORT - 2).fill(0)));

  /** The percentage in a battery answer (input report 20 01 .. <percent>), or null for any other report. */
  function parseBattery(d) {
    return d.length >= 4 && d[0] === 0x20 && d[1] === 0x01 && d[3] >= 1 && d[3] <= 100 ? d[3] : null;
  }

  // ------------------------------------------------------------------ WebHID links

  const toBytes = (v) => {
    const u = v instanceof Uint8Array ? v.slice() : new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
    return u;
  };

  async function openDevice(device, what) {
    if (device.opened) return;
    try {
      await device.open();
    } catch (err) {
      if (err && err.name === 'InvalidStateError') return; // another part of the page already has it open
      throw new MaxError(`Could not open the ${what}. Close the official AULA driver and try again. (${(err && err.message) || err})`);
    }
  }

  /** USB-C: 64-byte feature reports on usage page 0xff13. */
  class CableLink {
    constructor(device, { delayMs = 35, waitMs = WAIT_MS } = {}) {
      this.device = device;
      this.delayMs = delayMs;
      this.waitMs = waitMs;
      this.kind = 'cable';
    }

    async open() {
      await openDevice(this.device, 'USB-C connection');
    }

    async close() {
      try {
        if (this.device.opened) await this.device.close();
      } catch (_) {
        /* already gone */
      }
    }

    /** One look at the keyboard's reply. */
    async _reply() {
      let r = toBytes(await this.device.receiveFeatureReport(0));
      if (r.length === PACKET + 1 && r[0] === 0) r = r.slice(1); // some stacks keep the report id in front
      return r;
    }

    /**
     * Runs the steps in order. `ack` steps must be accepted, `echo` steps must come back unchanged, `send` steps are fire
     * and forget. A reply is looked for again and again, up to `waitMs`, and the first one that fits ends the wait: a
     * keyboard that is slow to answer (it is busy applying the change) is not called a failure for being slow. Resolves
     * { unconfirmed }, the names of `soft` steps (apply) the keyboard never acknowledged although everything before them was.
     * `delayMs` / `pollMs` override the pause before each step and between two looks at a reply (the live stream goes faster than the
     * ~35 ms the vendor driver waits; every packet is still acknowledged or echoed before the next one goes).
     */
    async run(steps, { delayMs = this.delayMs, pollMs = Math.max(this.delayMs, POLL_MS) } = {}) {
      await this.open();
      const unconfirmed = [];
      for (const s of steps) {
        await sleep(delayMs);
        try {
          if (s.kind === 'send') {
            await this.device.sendFeatureReport(0, s.bytes);
            await sleep(delayMs);
            continue;
          }
          const fits = s.kind === 'ack' ? (r) => accepted(s.bytes, r) : (r) => hex(r, PACKET) === hex(s.bytes, PACKET);
          await this.device.sendFeatureReport(0, s.bytes);
          let reply = null;
          let why = '';
          const end = Date.now() + this.waitMs;
          for (let look = 0; ; look++) {
            await sleep(look === 0 ? delayMs : pollMs);
            try {
              reply = await this._reply();
              why = '';
            } catch (err) {
              // The keyboard can refuse a read for a moment right after a command; ask again until the time is up.
              reply = null;
              why = (err && err.message) || String(err);
            }
            if ((reply && fits(reply)) || Date.now() >= end) break;
          }
          if (reply && fits(reply)) continue;
          if (!reply) throw new MaxError(`The USB-C link failed during “${s.name}”: ${why}`);
          if (s.soft) {
            unconfirmed.push(s.name);
            continue;
          }
          if (s.kind === 'ack') {
            throw new MaxError(`The keyboard did not accept “${s.name}” (it answered ${hex(reply)}).`, { step: s.name, reply: hex(reply, 16) });
          }
          throw new MaxError(`The keyboard did not echo “${s.name}” back (it answered ${hex(reply)}).`, { step: s.name, reply: hex(reply, 16) });
        } catch (err) {
          if (err instanceof MaxError) throw err;
          throw new MaxError(`The USB-C link failed during “${s.name}”: ${(err && err.message) || err}`);
        }
      }
      return { unconfirmed };
    }
  }

  /**
   * The screen interface (usage page 0xff68, USB-C only): the picture goes out as 4096-byte output reports and the keyboard answers
   * each with one input report that starts 01 5a 02. It needs every chunk answered before the next goes out, so this waits for the
   * answer. Two writers on this interface at once interleave their chunks and leave the keyboard stuck on its progress screen until
   * the next complete upload, which is why AULA's own software has to be closed, and why one upload is ever on the wire (MaxSession
   * runs it through its queue).
   */
  class DisplayLink {
    constructor(device, { ackMs = 4000 } = {}) {
      this.device = device;
      this.ackMs = ackMs;
      this.kind = 'display';
      this._acks = 0;
      this._wake = null;
      this._on = false;
      this._handler = (e) => {
        if (!SCREEN.isChunkAck(toBytes(e.data))) return;
        this._acks++;
        if (this._wake) this._wake();
      };
    }

    async open() {
      await openDevice(this.device, 'screen interface');
      if (!this._on) {
        this.device.addEventListener('inputreport', this._handler);
        this._on = true;
        await sleep(40); // reports sent in the first instants after a Windows HID open can be dropped
      }
    }

    async close() {
      try {
        if (this._on) this.device.removeEventListener('inputreport', this._handler);
        this._on = false;
        if (this.device.opened) await this.device.close();
      } catch (_) {
        /* already gone */
      }
    }

    _waitAck(count) {
      return new Promise((resolve, reject) => {
        const end = Date.now() + this.ackMs;
        const look = () => {
          if (this._acks >= count) {
            this._wake = null;
            return resolve();
          }
          if (Date.now() >= end) {
            this._wake = null;
            return reject(new MaxError(`The keyboard stopped answering during the picture (${this._acks} of ${count} chunks were acknowledged).`));
          }
          this._wake = look;
          setTimeout(look, 25); // also look on a timer: an answer that came before this started waiting only bumped the count
        };
        look();
      });
    }

    /** Sends the stream, one chunk at a time, each acknowledged before the next. `onProgress(done, total)` after every chunk. */
    async sendChunks(stream, onProgress) {
      if (stream.length % SCREEN.CHUNK !== 0) throw new MaxError('The picture is not a whole number of chunks.');
      await this.open();
      this._acks = 0; // answers left over from an earlier upload are not this one's
      const total = stream.length / SCREEN.CHUNK;
      for (let i = 0; i < total; i++) {
        try {
          await this.device.sendReport(0, stream.subarray(i * SCREEN.CHUNK, (i + 1) * SCREEN.CHUNK));
        } catch (err) {
          throw new MaxError(`The screen interface failed during the picture: ${(err && err.message) || err}`);
        }
        await this._waitAck(i + 1);
        if (onProgress) {
          try {
            onProgress(i + 1, total);
          } catch (_) {
            /* a listener must not break the upload */
          }
        }
      }
    }
  }

  /** 2.4G dongle: 32-byte output reports, and input reports for the battery. */
  class DongleLink {
    constructor(device, { delayMs = 50 } = {}) {
      this.device = device;
      this.delayMs = delayMs;
      this.kind = 'dongle';
      this._waiters = new Set();
      this._handler = (e) => {
        const d = toBytes(e.data);
        for (const w of [...this._waiters]) w(d);
      };
    }

    async open() {
      await openDevice(this.device, '2.4G dongle');
      this.device.removeEventListener('inputreport', this._handler);
      this.device.addEventListener('inputreport', this._handler);
    }

    async close() {
      try {
        this.device.removeEventListener('inputreport', this._handler);
        if (this.device.opened) await this.device.close();
      } catch (_) {
        /* already gone */
      }
    }

    async send(report) {
      await this.open();
      try {
        await this.device.sendReport(0, report);
      } catch (err) {
        throw new MaxError(`The 2.4G link failed: ${(err && err.message) || err}`);
      }
    }

    /** Asks for the battery level and waits for the answer. null when the keyboard does not answer (asleep, out of range). */
    async battery(timeoutMs = 1500) {
      await this.open();
      return new Promise((resolve) => {
        let done = false;
        const finish = (v) => {
          if (done) return;
          done = true;
          this._waiters.delete(waiter);
          clearTimeout(timer);
          resolve(v);
        };
        const waiter = (d) => {
          const p = parseBattery(d);
          if (p !== null) finish(p);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);
        this._waiters.add(waiter);
        this.send(batteryQuery()).catch(() => finish(null));
      });
    }
  }

  // ------------------------------------------------------------------ demo keyboard

  /**
   * The demo F75 Max's USB-C link. It is given the same steps a real F75 Max gets, checks that each one is a whole 64-byte
   * packet, and acknowledges it. Nothing leaves the app and no HID device is opened.
   */
  class DemoCableLink {
    constructor({ delayMs = 16 } = {}) {
      this.kind = 'cable';
      this.demo = true;
      this.delayMs = delayMs;
      this.lastSteps = []; // the names of the steps of the last run, for the tests
    }

    async open() {}

    async close() {}

    async run(steps) {
      this.lastSteps = [];
      for (const s of steps) {
        await sleep(this.delayMs);
        if (!s.bytes || s.bytes.length !== PACKET) throw new MaxError(`The demo keyboard got a packet that is not ${PACKET} bytes (“${s.name}”).`);
        this.lastSteps.push(s.name);
      }
      return { unconfirmed: [] };
    }
  }

  /** The demo F75 Max's 2.4G link: takes 32-byte reports (checksum checked) and answers the battery query. */
  class DemoDongleLink {
    constructor({ percent = 78, delayMs = 20 } = {}) {
      this.kind = 'dongle';
      this.demo = true;
      this.percent = percent;
      this.delayMs = delayMs;
      this.reports = 0;
    }

    async open() {}

    async close() {}

    async send(report) {
      await sleep(this.delayMs);
      if (!report || report.length !== REPORT) throw new MaxError(`The demo keyboard got a report that is not ${REPORT} bytes.`);
      let sum = 0;
      for (let i = 0; i < REPORT - 1; i++) sum = (sum + report[i]) & 0xff;
      if (sum !== report[REPORT - 1]) throw new MaxError('The demo keyboard got a report with a wrong checksum.');
      this.reports++;
    }

    async battery() {
      await sleep(120);
      return this.percent;
    }
  }

  // ------------------------------------------------------------------ session

  const STORE_KEY = 'aula.max.v1';

  /** The outcome of a USB-C write: confirmed when every step was acknowledged, otherwise sent but not confirmed. */
  function cableResult(run, note) {
    const left = (run && run.unconfirmed) || [];
    if (!left.length) return { via: 'cable', confirmed: true, note };
    return { via: 'cable', confirmed: false, note: `Sent over USB-C. The keyboard did not confirm the last step (${left.join(', ')}); if nothing changed, try again.` };
  }

  class MaxSession {
    /**
     * @param opts.hid       navigator.hid (or a test double)
     * @param opts.storage   { getItem, setItem }
     * @param opts.delayMs   pause between USB-C reports (the keyboard wants ~35 ms)
     */
    constructor({ hid, storage, delayMs = 35, waitMs = WAIT_MS, screenAckMs = 4000 } = {}) {
      this.screenAckMs = screenAckMs; // how long one chunk of a screen picture may go unanswered
      this.hid = hid || (typeof navigator !== 'undefined' ? navigator.hid : null) || null;
      this.storage = storage || null;
      this.delayMs = delayMs;
      this.waitMs = waitMs;
      this.cable = null;
      this.dongle = null;
      this.display = null; // the screen interface of the USB-C connection (usage page 0xff68)
      this.battery = { percent: null, at: 0 };
      this.lighting = { ...DEFAULT_LIGHTING, rgb: DEFAULT_LIGHTING.rgb.slice() };
      this.keyColors = new Map();
      this.settings = { ...DEFAULT_SETTINGS };
      this.busy = false;
      this.job = null; // { name, quiet } while something is on the wire
      this.last = null; // the result of the last apply
      this.confirmed = new Set(); // 'vid:pid' the person said are an F75 Max although the name does not say so
      this.pending = [];
      this.refused = [];
      this.demo = false; // true while the simulated F75 Max is in use (see enterDemo)
      this.softAck = false; // the person has read what a live stream does to the keyboard and said go on
      this._live = null; // the live stream that is running (Music rhythm, see liveStart)
      this._real = null; // what the session held before the demo took over
      this._queue = Promise.resolve();
      this._keyT = null;
      this._on = {};
      this._load();
    }

    on(ev, fn) {
      (this._on[ev] = this._on[ev] || new Set()).add(fn);
      return () => this._on[ev].delete(fn);
    }

    _emit(ev) {
      for (const fn of [...(this._on[ev] || [])]) {
        try {
          fn(this);
        } catch (_) {
          /* a listener must not break the session */
        }
      }
    }

    get present() {
      return !!(this.cable || this.dongle);
    }

    /** The link used for writes: the cable when it is plugged in (it acknowledges every step), else the dongle. */
    get link() {
      return this.cable ? 'cable' : this.dongle ? 'dongle' : null;
    }

    get label() {
      if (this.demo) return 'Demo keyboard';
      return this.cable ? IDS.cable.label : this.dongle ? IDS.dongle.label : null;
    }

    /** Looks for permitted F75 Max interfaces and keeps one link per kind. */
    async scan() {
      if (this.demo) return this.present; // the simulated keyboard is always there, and no real device is looked at
      let list = [];
      try {
        list = this.hid ? await this.hid.getDevices() : [];
      } catch (_) {
        list = [];
      }
      this.pending = []; // interfaces on the F75 Max's ids whose name does not say which model they are
      this.refused = []; // ... and those whose name is another AULA model
      const find = (id, track = true) => {
        // A device with no collection list (a test double) is taken for any interface; the screen interface is only ever a real one.
        const hits = list.filter((d) => d.vendorId === id.vid && d.productId === id.pid && (id.page === SCREEN.DISPLAY_PAGE ? (d.collections || []).some((c) => c.usagePage === id.page) : (d.collections || []).length === 0 || d.collections.some((c) => c.usagePage === id.page)));
        for (const d of hits) {
          const model = P.maxModel(d.productName);
          if (model === 'max' || (model === 'unknown' && this.confirmed.has(`${id.vid}:${id.pid}`))) return d;
          if (track) (model === 'unknown' ? this.pending : this.refused).push(d); // the cable's interfaces already said so: not twice
        }
        return null;
      };
      let changed = false;
      for (const [kind, Link] of [['cable', CableLink], ['dongle', DongleLink], ['display', DisplayLink]]) {
        const d = find(IDS[kind], kind !== 'display');
        const cur = this[kind];
        if (d && (!cur || cur.device !== d)) {
          if (cur) await cur.close();
          this[kind] = new Link(d, kind === 'cable' ? { delayMs: this.delayMs, waitMs: this.waitMs } : kind === 'dongle' ? { delayMs: Math.max(this.delayMs, 50) } : { ackMs: this.screenAckMs });
          changed = true;
        } else if (!d && cur) {
          await cur.close();
          this[kind] = null;
          changed = true;
        }
      }
      if (changed) this._emit('presence');
      return this.present;
    }

    async disconnect() {
      this._stopLive();
      if (this.demo) return this.leaveDemo();
      for (const kind of ['cable', 'dongle', 'display']) {
        if (this[kind]) await this[kind].close();
        this[kind] = null;
      }
      this._emit('presence');
    }

    /**
     * Switches to the simulated F75 Max: a USB-C cable and a 2.4G dongle that acknowledge everything, so every page and
     * control can be tried without hardware. The demo starts from the defaults and keeps its own state in memory only: what
     * the app remembers about a real F75 Max (on disk) is not read, changed or overwritten, and is back when the demo ends.
     */
    async enterDemo() {
      if (this.demo) return true;
      this._stopLive();
      for (const kind of ['cable', 'dongle', 'display']) {
        if (this[kind]) await this[kind].close();
        this[kind] = null;
      }
      this._real = { storage: this.storage, lighting: this.lighting, settings: this.settings, keyColors: this.keyColors, battery: this.battery, last: this.last, confirmed: this.confirmed, pending: this.pending, refused: this.refused };
      this.storage = null; // nothing of the demo is saved
      this.lighting = { ...DEFAULT_LIGHTING, rgb: DEFAULT_LIGHTING.rgb.slice() };
      this.settings = { ...DEFAULT_SETTINGS };
      this.keyColors = new Map();
      this.battery = { percent: null, at: 0 };
      this.last = null;
      this.pending = [];
      this.refused = [];
      this.demo = true;
      this.cable = new DemoCableLink();
      this.dongle = new DemoDongleLink();
      this._emit('presence');
      return true;
    }

    /** Ends the demo and puts back what the session held before it. */
    async leaveDemo() {
      if (!this.demo) return;
      const real = this._real;
      this.demo = false;
      this.cable = null;
      this.dongle = null;
      this.display = null;
      this._real = null;
      if (real) Object.assign(this, real);
      this._emit('presence');
    }

    /** The person says the unnamed devices on the F75 Max's ids are an F75 Max. Remembered. */
    async confirmModel() {
      await this.scan(); // so the answer applies to what is plugged in now, not to an old list
      for (const d of this.pending) this.confirmed.add(`${d.vendorId}:${d.productId}`);
      this._save();
      return this.scan();
    }

    // ------------------------------------------------------------ what the app remembers

    setLighting(patch) {
      const l = { ...this.lighting, ...patch };
      l.mode = clamp(l.mode, 0, 19);
      l.brightness = clamp(l.brightness, 1, 5);
      l.speed = clamp(l.speed, 1, 5);
      l.direction = clamp(l.direction, 0, 3);
      l.rgb = [0, 1, 2].map((i) => clamp(l.rgb[i], 0, 255));
      l.colorful = !!l.colorful;
      this.lighting = l;
      this._save();
      this._emit('change');
    }

    setSettings(patch) {
      const s = { ...this.settings, ...patch };
      s.response = clamp(s.response, 1, 5);
      s.sleep = clamp(s.sleep, 0, 3);
      for (const k of ['winLock', 'altF4Lock', 'altTabLock', 'fnSwitch']) s[k] = !!s[k];
      this.settings = s;
      this._save();
      this._emit('change');
    }

    /** Paints lights `leds` with `rgb`, or turns them off when rgb is null. */
    paint(leds, rgb) {
      for (const led of leds) {
        if (rgb) this.keyColors.set(led, [clamp(rgb[0], 0, 255), clamp(rgb[1], 0, 255), clamp(rgb[2], 0, 255)]);
        else this.keyColors.delete(led);
      }
      this._save();
      this._emit('change');
    }

    /** Paints lights `leds`, each with the colour `colourOf(led)` gives (null turns it off); saves and notifies once. */
    paintWith(leds, colourOf) {
      for (const led of leds) {
        const rgb = colourOf(led);
        if (rgb) this.keyColors.set(led, [clamp(rgb[0], 0, 255), clamp(rgb[1], 0, 255), clamp(rgb[2], 0, 255)]);
        else this.keyColors.delete(led);
      }
      this._save();
      this._emit('change');
    }

    clearPaint() {
      this.keyColors = new Map();
      this._save();
      this._emit('change');
    }

    _load() {
      if (!this.storage) return;
      try {
        const j = JSON.parse(this.storage.getItem(STORE_KEY) || 'null');
        if (!j) return;
        if (j.lighting) this.setLightingQuiet(j.lighting);
        if (j.settings) {
          const s = { ...DEFAULT_SETTINGS, ...j.settings };
          this.settings = { response: clamp(s.response, 1, 5), sleep: clamp(s.sleep, 0, 3), winLock: !!s.winLock, altF4Lock: !!s.altF4Lock, altTabLock: !!s.altTabLock, fnSwitch: !!s.fnSwitch };
        }
        if (Array.isArray(j.confirmed)) for (const id of j.confirmed) if (typeof id === 'string') this.confirmed.add(id);
        this.softAck = j.softAck === true;
        if (Array.isArray(j.keys)) {
          for (const [led, rgb] of j.keys) {
            if (Number.isInteger(led) && Array.isArray(rgb) && rgb.length === 3) this.keyColors.set(led, rgb.map((v) => clamp(v, 0, 255)));
          }
        }
      } catch (_) {
        /* unreadable memory: start from the defaults */
      }
    }

    setLightingQuiet(patch) {
      const l = { ...DEFAULT_LIGHTING, ...patch };
      this.lighting = {
        mode: clamp(l.mode, 0, 19),
        rgb: [0, 1, 2].map((i) => clamp((l.rgb || DEFAULT_LIGHTING.rgb)[i], 0, 255)),
        colorful: !!l.colorful,
        brightness: clamp(l.brightness, 1, 5),
        speed: clamp(l.speed, 1, 5),
        direction: clamp(l.direction, 0, 3),
      };
    }

    _save() {
      if (!this.storage) return;
      try {
        this.storage.setItem(STORE_KEY, JSON.stringify({ lighting: this.lighting, settings: this.settings, keys: [...this.keyColors], confirmed: [...this.confirmed], softAck: this.softAck }));
      } catch (_) {
        /* memory full or blocked: the settings simply are not remembered */
      }
    }

    // ------------------------------------------------------------ writing

    /**
     * One thing at a time on the wire. A failure is returned, not thrown. `quiet` jobs (the battery poll) do not replace
     * the result of the last thing the person applied, which is what the status line shows. `silent` jobs (the live stream's
     * pictures, many a second) do not announce that the session is busy either: the screen would redraw for each one.
     */
    _run(name, fn, quiet = false, silent = false) {
      const job = this._queue.then(async () => {
        if (!silent) {
          this.busy = true;
          this.job = { name, quiet }; // what is on the wire now: the window shows a send for what the person applied, a read for the battery poll
          this._emit('busy');
        }
        let result;
        try {
          result = { name, at: Date.now(), ...(await fn()), ok: true };
        } catch (err) {
          result = { name, at: Date.now(), ok: false, error: (err && err.message) || String(err), detail: err && err.detail };
        } finally {
          if (!silent) {
            this.busy = false;
            this.job = null;
            this._emit('busy');
          }
        }
        if (!quiet) {
          this.last = result;
          this._emit('result');
        }
        return result;
      });
      this._queue = job.then(() => undefined, () => undefined);
      return job;
    }

    applyLighting() {
      this._stopLive();
      return this._run('lighting', async () => {
        const s = this.lighting;
        if (this.cable) {
          return cableResult(await this.cable.run(lightingSteps(s)), 'The keyboard accepted every step.');
        }
        if (this.dongle) {
          await this.dongle.send(rgbCommitReport());
          await sleep(50);
          await this.dongle.send(rgbReport(s));
          return { via: 'dongle', confirmed: false, note: 'Sent over 2.4G. The dongle does not confirm lighting changes.' };
        }
        throw new MaxError('No F75 Max found.');
      });
    }

    applyKeyColors() {
      this._stopLive();
      return this._run('per-key colours', async () => {
        if (!this.cable) {
          throw new MaxError(this.dongle ? 'Per-key colours need the USB-C cable. The 2.4G dongle only carries 32 bytes at a time.' : 'No F75 Max found.');
        }
        return cableResult(await this.cable.run([...userDefinedSteps(this.lighting.brightness), ...keyColorSteps(this.keyColors)]), 'The keyboard accepted and echoed every step.');
      });
    }

    /**
     * Writes one key layer from the person's own record of changes (`entries`: key index -> four bytes), the whole layer, USB-C only (the
     * dongle carries 32 bytes at a time). The keyboard cannot be read, so this says what it sent and what the keyboard acknowledged, no more.
     */
    applyKeyMap(layer, entries) {
      return this._run('key assignment', async () => {
        if (!this.cable) {
          throw new MaxError(this.dongle ? 'Key assignment needs the USB-C cable. The 2.4G dongle only carries 32 bytes at a time.' : 'No F75 Max found.');
        }
        const r = cableResult(await this.cable.run(keyMapSteps(layer, entries)), 'The keyboard accepted every step. It cannot be read back, so the keys themselves are not checked.');
        return { ...r, keys: entries.size };
      });
    }

    /** What key assignment (keyassign.js ProfileKeyAssign) writes through: the USB-C link, or null. The same object while the same link is in use. */
    keyTransport() {
      const link = this.cable;
      if (!link) return null;
      if (this._keyT && this._keyT.link === link) return this._keyT;
      this._keyT = {
        link,
        writeKeyMap: async (layer, entries) => {
          const r = await this.applyKeyMap(layer, entries);
          return { ok: r.ok, error: r.error, confirmed: r.confirmed };
        },
      };
      return this._keyT;
    }

    applySettings() {
      return this._run('settings', async () => {
        const s = this.settings;
        if (this.cable) {
          return cableResult(await this.cable.run(settingsSteps(s)), 'The keyboard accepted every step.');
        }
        if (this.dongle) {
          await this.dongle.send(responseReport(s));
          return { via: 'dongle', confirmed: false, note: 'Sent over 2.4G. Key locks need the USB-C cable; response, sleep and Fn were sent.' };
        }
        throw new MaxError('No F75 Max found.');
      });
    }

    /**
     * Puts one picture (32768 bytes of RGB565, see maxscreen.js) on the keyboard's screen, or a loop of pictures when given an array
     * of frames [{ px, ms }]: the keyboard plays a loop by itself, at the delays stored in the stream's header. USB-C only. It goes through the same
     * queue as every other write, so it never overlaps a lighting write. The keyboard shows its own progress screen for about
     * 1.5 s and keeps the picture in flash. `onProgress(done, total)` is called after every 4096-byte chunk.
     * A failure leaves the keyboard on its progress screen until the next complete upload, so the screen interface is let go
     * and opened afresh next time: an answer that arrives late must not be taken for the next upload's first one.
     */
    uploadScreen(picture, { onProgress } = {}) {
      return this._run('screen', async () => {
        const build = () => (Array.isArray(picture) ? SCREEN.buildStream(picture) : SCREEN.buildStill(picture)); // a loop, or the still
        if (this.demo) {
          const total = SCREEN.chunkCount(build()); // the progress a real upload shows, chunk by chunk
          for (let i = 1; i <= total; i++) {
            await sleep(110);
            if (onProgress) {
              try {
                onProgress(i, total);
              } catch (_) {
                /* a listener must not break the upload */
              }
            }
          }
          return { via: 'demo', confirmed: true, note: 'Demo keyboard: nothing was sent.' };
        }
        if (!this.cable) throw new MaxError(this.dongle ? 'The screen needs the USB-C cable: the 2.4G dongle cannot carry pictures.' : 'No F75 Max found.');
        if (!this.display) throw new MaxError('The keyboard’s screen interface was not found. Plug in the USB-C cable, close AULA’s own software and try again.');
        const stream = build();
        const { before, after } = screenSteps(SCREEN.chunkCount(stream));
        try {
          await this.cable.run(before);
          await this.display.sendChunks(stream, onProgress);
          await this.cable.run(after);
        } catch (err) {
          await this.display.close();
          if (err instanceof MaxError) {
            err.message += ' The keyboard may keep showing its progress bar until a picture goes through completely.';
            throw err;
          }
          throw new MaxError(`The screen upload failed: ${(err && err.message) || err}`);
        }
        return { via: 'cable', confirmed: true, note: 'The keyboard accepted the picture.' };
      });
    }

    /**
     * Reset keyboard: lighting, response / sleep / key locks and per-key colours back to DEFAULT_LIGHTING and
     * DEFAULT_SETTINGS with an empty per-key table. No reset command of the F75 Max is known, so this is the same writes as
     * Apply, in one queued job. Over USB-C the empty per-key table goes first and the lighting after it (the lighting block is
     * what leaves the user-defined mode again), then the settings. Over the 2.4G dongle, which cannot carry the per-key table,
     * only lighting and response / sleep are reset and `skipped` says so. What the app remembers changes only when the keyboard
     * took the reset.
     */
    factoryReset() {
      this._stopLive();
      const before = { lighting: this.lighting, settings: this.settings, keyColors: this.keyColors };
      const lighting = { ...DEFAULT_LIGHTING, rgb: DEFAULT_LIGHTING.rgb.slice() };
      const settings = { ...DEFAULT_SETTINGS };
      const job = this._run('reset', async () => {
        if (this.cable) {
          const left = [];
          for (const steps of [[...userDefinedSteps(lighting.brightness), ...keyColorSteps([])], lightingSteps(lighting), settingsSteps(settings)]) {
            const r = await this.cable.run(steps);
            left.push(...((r && r.unconfirmed) || []));
          }
          return { ...cableResult({ unconfirmed: left }, 'The keyboard accepted every step.'), skipped: [] };
        }
        if (this.dongle) {
          await this.dongle.send(rgbCommitReport());
          await sleep(50);
          await this.dongle.send(rgbReport(lighting));
          await sleep(50);
          await this.dongle.send(responseReport(settings));
          return { via: 'dongle', confirmed: false, note: 'Sent over 2.4G. The dongle does not confirm changes, and it cannot reset the per-key colours or the key locks: plug in the USB-C cable for those.', skipped: ['per-key colours', 'key locks'] };
        }
        throw new MaxError('No F75 Max found.');
      });
      // The memory follows the keyboard, so it is set before the job runs (the screen shows the defaults while it works) and
      // put back if the job fails.
      this.lighting = lighting;
      this.settings = settings;
      this.keyColors = new Map();
      this._save();
      this._emit('change');
      return job.then((res) => {
        if (!res.ok) {
          Object.assign(this, before);
          this._save();
          this._emit('change');
        } else if (res.skipped && res.skipped.length) {
          // Over the dongle the per-key table and the key locks were not written, so they are not remembered as reset.
          this.keyColors = before.keyColors;
          this.settings = { ...settings, winLock: before.settings.winLock, altF4Lock: before.settings.altF4Lock, altTabLock: before.settings.altTabLock };
          this._save();
          this._emit('change');
        }
        return res;
      });
    }

    // ------------------------------------------------------------ a live stream drawn by this app (Music rhythm)

    /**
     * What a stream writes: 'keys' (USB-C: a per-key table for every picture) or 'board' (2.4G: one colour for the whole board, because
     * the dongle's 32-byte reports cannot carry a key table), or null when no stream is running.
     */
    get liveKind() {
      return this._live ? this._live.kind : null;
    }

    /** True when the person has said go on to a stream. Remembered. */
    get liveAck() {
      return this.softAck;
    }

    /** The person has read what a stream does to the keyboard and said go on. Remembered. */
    ackSoft() {
      this.softAck = true;
      this._save();
    }

    /** Ends the stream after the write in flight. Nothing is sent: whatever the caller applies next is. */
    _stopLive() {
      if (!this._live) return;
      this._live = null;
      this._emit('animation');
    }

    /**
     * Starts a live stream (js/music-fx.js). On the USB-C cable the keyboard is put in its per-key mode (not kept in flash) and every
     * picture is a per-key table, written without the save step. On the 2.4G dongle there is no key table, so every picture is one
     * lighting report (Static, one colour, the whole board). The keyboard cannot be read back, so liveStop() puts back what the app
     * itself last sent for the lighting. Resolves { ok, error?, note? }.
     */
    liveStart() {
      this._stopLive();
      const live = { kind: this.cable ? 'keys' : 'board', prev: null, ready: false, delay: LIVE_MIN_MS, frames: 0, fails: 0, brightness: this.lighting.brightness };
      this._live = live;
      this._emit('animation');
      const first = this._run('music', async () => {
        if (this._live !== live) return { via: this.link, confirmed: false, note: 'Stopped before it started.' };
        if (live.kind === 'keys') {
          const r = await this.cable.run(userDefinedSteps(live.brightness, { save: false }), { delayMs: LIVE_MAX_MS });
          live.ready = true;
          return { ...cableResult(r, 'Music rhythm is running.'), note: 'Music rhythm is running. It is drawn by this app: it stops with Stop, or when another effect is applied.' };
        }
        if (!this.dongle) throw new MaxError('No F75 Max found.');
        live.ready = true;
        return { via: 'dongle', confirmed: false, note: 'Music rhythm is running over 2.4G: the whole board follows the sound. Plug in the USB-C cable to light every key.' };
      });
      first.then((res) => {
        if (this._live === live && !res.ok) this._stopLive();
      });
      return first;
    }

    /**
     * One picture. `frame.colors` maps a light number to [r, g, b] (USB-C), `frame.rgb` is the one colour of the whole board (2.4G). A
     * picture equal to the last one is not sent. A picture the keyboard did not take makes the pause before each step longer (see
     * LIVE_MIN_MS). Resolves { ok, skipped?, error? }; it never throws.
     */
    liveFrame(frame) {
      const live = this._live;
      if (!live || !live.ready) return Promise.resolve({ ok: false, skipped: true, error: 'Music rhythm is not running.' });
      let key;
      let steps = null;
      let report = null;
      if (live.kind === 'keys') {
        const colors = frame.colors || new Map();
        try {
          key = keyColorTable(colors);
          steps = keyColorSteps(colors, { save: false });
        } catch (err) {
          return Promise.resolve({ ok: false, error: (err && err.message) || String(err) }); // a light the table has no place for: nothing is sent
        }
      } else {
        const rgb = frame.rgb || [0, 0, 0];
        key = Uint8Array.from([clamp(rgb[0], 0, 255), clamp(rgb[1], 0, 255), clamp(rgb[2], 0, 255)]);
        report = rgbReport({ mode: 1, rgb: Array.from(key), colorful: false, brightness: live.brightness, speed: 3, direction: 0 });
      }
      if (live.prev && live.prev.length === key.length && live.prev.every((v, i) => v === key[i])) return Promise.resolve({ ok: true, skipped: true });
      return this._run('music', async () => {
        if (this._live !== live) return { skipped: true }; // ended while this waited in the queue
        if (steps) {
          if (!this.cable) throw new MaxError('The USB-C cable is gone.');
          await this.cable.run(steps, { delayMs: live.delay, pollMs: Math.max(live.delay, 4) });
        } else {
          if (!this.dongle) throw new MaxError('The 2.4G dongle is gone.');
          await this.dongle.send(rgbCommitReport());
          await sleep(LIVE_BOARD_GAP_MS);
          await this.dongle.send(report);
        }
        return { via: live.kind === 'keys' ? 'cable' : 'dongle', confirmed: true };
      }, true, true).then((res) => {
        if (this._live === live) {
          if (res.ok) {
            if (!res.skipped) {
              live.prev = key;
              live.frames++;
            }
            live.fails = 0;
          } else {
            live.prev = null; // what the keyboard shows is not known any more: the next picture is sent whole
            live.fails++;
            live.delay = Math.min(LIVE_MAX_MS, live.delay * 2); // too fast for this keyboard: slow down
          }
        }
        return res;
      });
    }

    /**
     * Ends the stream. With `restore` the lighting the app last sent (what the Lighting page shows) is written again, which also takes the
     * keyboard out of its per-key mode. The picture on the keyboard is not read back, so its per-key colours are not restored: Apply on
     * the Per-key page writes them again. Resolves { ok, error? }.
     */
    liveStop({ restore = true } = {}) {
      const live = this._live;
      if (live) {
        this._live = null;
        this._emit('animation');
      }
      if (!live || !restore || !this.present) return Promise.resolve({ ok: true, skipped: true });
      return this.applyLighting();
    }

    /** The battery level through the 2.4G dongle (the USB-C link has no battery report). */
    pollBattery() {
      if (!this.dongle) return Promise.resolve(null);
      let percent = null;
      return this._run('battery', async () => {
        percent = await this.dongle.battery();
        if (percent !== null) {
          this.battery = { percent, at: Date.now() };
          this._emit('battery');
        }
        return { via: 'dongle', confirmed: percent !== null };
      }, true).then(() => percent);
    }
  }

  return {
    IDS, EFFECTS, effect, DIRECTIONS, SLEEP, RESPONSE_NOTES, DEFAULT_LIGHTING, DEFAULT_SETTINGS, KEYS, keyLayout, labelOf,
    PACKET, REPORT, USER_DEFINED, KEY_PACKETS,
    lightingSteps, userDefinedSteps, keyColorTable, keyColorSteps, keyMapTable, keyMapSteps, settingsSteps, screenSteps, screenReach, REACH_TEXT, accepted,
    rgbCommitReport, rgbReport, responseReport, batteryQuery, parseBattery, withChecksum,
    CableLink, DisplayLink, DongleLink, DemoCableLink, DemoDongleLink, MaxSession, MaxError,
  };
});
