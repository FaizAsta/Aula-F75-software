/*
 * How each keyboard model is pictured. One skin per model: the case, the keycaps, which keys wear an accent colour on
 * their sides, the knob (and on the F75 Max, the little screen), and the legends printed on the caps.
 *
 * These are drawings made for this app in the style of the manufacturer's own picture, not photos of the products. Each
 * model is pictured in the colours of its real board:
 *
 *   f75     black case, navy caps with black modifiers, yellow Esc / Enter / arrows / space, orange legends, round metal knob
 *   f75pro  silver case, light caps, blue-sided Esc / Enter / arrows, larger metal knob
 *   f87     black case, navy caps with black modifiers, yellow Esc / Enter / arrows / space, yellow legends, the AULA name on a black glass panel with its light bar right of Enter, no knob (TKL) (the colours of the real board)
 *   max     black case, caps graded from light grey (top row) to black (bottom row), round knob with a thin metal ring and a small TFT screen (the colours of the real board)
 *   f75he   black case, white caps with grey modifiers, darker grey F5-F8, black Esc / Enter / arrows / space, round metal knob (the colours of the real board)
 *
 * Positions are in key units (1u = one key) measured from the top-left corner of the key block, the same space layout.js
 * uses, so a skin follows whatever layout it is drawn on.
 *
 * Colours are plain hex strings. rgb() turns one into [r, g, b] (cached), so the canvas drawing can mix them with the
 * lighting colours without parsing a string on every frame.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AulaSkins = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const rgbCache = new Map();
  /** '#rrggbb' -> [r, g, b]; anything else gives mid grey rather than throwing. */
  function rgb(hex) {
    let v = rgbCache.get(hex);
    if (!v) {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
      v = m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : [128, 128, 128];
      rgbCache.set(hex, v);
    }
    return v;
  }

  /** Perceived brightness 0..1 of a colour (hex string or [r, g, b]). */
  const luma = (c) => {
    const v = Array.isArray(c) ? c : rgb(c);
    return (v[0] * 299 + v[1] * 587 + v[2] * 114) / 255000;
  };

  const SKINS = {
    // ---------------------------------------------------------------- AULA F75: black case, navy and black caps, yellow accents (the colours of the real board)
    f75: {
      id: 'f75',
      colourway: 'Navy, black and yellow',
      case: { top: '#2a2c31', bottom: '#141518', edge: 'rgba(255,255,255,0.12)', shine: 'rgba(255,255,255,0.04)' },
      plate: { fill: '#07080a', edge: 'rgba(255,255,255,0.08)' },
      slot: '#030304',
      cap: { face: ['#323d5a', '#262f49'], body: ['#222a40', '#12172a'], legend: '#f2b32b', lit: 0.02 },
      accents: {
        // an accent cap is coloured all over, and its legend is dark on the yellow
        gold: { face: ['#f2bb30', '#dc9a1a'], body: ['#e6aa26', '#a8770c'], legend: '#4a3208', keys: ['Esc', 'Enter', 'Up', 'Left', 'Down', 'Right', 'Space'] },
        black: { face: ['#303137', '#232428'], body: ['#202125', '#0f1013'], legend: '#f2b32b', keys: ['Backspace', 'Del', 'Tab', 'PgUp', 'Caps', 'PgDn', 'Shift', 'End', 'Ctrl', 'Win', 'Alt', 'Fn'] },
      },
      knob: { r: 0.56, ring: ['#eef1f4', '#a1a9b3', '#4f565f', '#cdd2d9'], face: '#0b0c0f', dent: 'rgba(255,255,255,0.07)' },
      indicators: [
        { kind: 'bar', x: 1.5, y: 0.5, len: 0.55 },
        { kind: 'dot', x: -0.26, key: 'Caps' },
      ],
      usb: true,
    },

    // ---------------------------------------------------------------- AULA F75 Pro: silver / white / blue, bigger knob
    f75pro: {
      id: 'f75pro',
      colourway: 'Silver and blue',
      case: { top: '#eceef2', bottom: '#b4bbc7', edge: 'rgba(255,255,255,0.85)', shine: 'rgba(255,255,255,0.35)' },
      plate: { fill: '#12141a', edge: 'rgba(255,255,255,0.18)' },
      slot: '#06070a',
      cap: { face: ['#f7f8fa', '#d5d9e0'], body: ['#a3abb8', '#7d8594'], legend: '#14171e', lit: 0.035 },
      accents: {
        blue: { body: ['#5b95ff', '#2c5fc4'], keys: ['Esc', 'Enter', 'Up', 'Left', 'Down', 'Right'] },
      },
      knob: { r: 0.52, ring: ['#ffffff', '#b8bec8', '#6d7480', '#e2e5ea'], face: '#1a1d25', dent: 'rgba(255,255,255,0.12)' },
      indicators: [{ kind: 'dot', x: -0.26, key: 'Caps' }],
      usb: true,
    },

    // ---------------------------------------------------------------- AULA F87 / F87 Pro: black case, navy and black caps, yellow accents, full TKL, no knob (the colours of the real board)
    // Pictured from the photos of the navy / black / yellow F87: navy letter, number and F1-F4 / F9-F12 caps with yellow print, black
    // modifiers, F5-F8 and the Print / Insert / Delete blocks, yellow Esc / Enter / space / arrows (their print is dark), and the AULA
    // name on a black glass panel with its light bar, on the case right of Enter. The key names are the ones the preview prints (layout.js).
    f87: {
      id: 'f87',
      colourway: 'Navy, black and yellow',
      case: { top: '#2a2c31', bottom: '#141518', edge: 'rgba(255,255,255,0.12)', shine: 'rgba(255,255,255,0.04)' },
      plate: { fill: '#07080a', edge: 'rgba(255,255,255,0.08)' },
      slot: '#030304',
      cap: { face: ['#323d5a', '#262f49'], body: ['#222a40', '#12172a'], legend: '#f2b32b', lit: 0.02 },
      accents: {
        // an accent cap is coloured all over, and its legend is dark on the yellow
        gold: { face: ['#f2bb30', '#dc9a1a'], body: ['#e6aa26', '#a8770c'], legend: '#4a3208', keys: ['Esc', 'Enter', 'Up', 'Left', 'Down', 'Right', 'Space'] },
        black: {
          face: ['#303137', '#232428'], body: ['#202125', '#0f1013'], legend: '#f2b32b',
          keys: ['F5', 'F6', 'F7', 'F8', 'PrtSc', 'ScrLk', 'Pause', 'Ins', 'Home', 'PgUp', 'Del', 'End', 'PgDn', 'Backspace', 'Tab', 'Caps', 'Shift', 'Ctrl', 'Win', 'Alt', 'Fn', 'Menu'],
        },
      },
      knob: null,
      // the black glass panel on the case right of Enter, under the Print / Insert / Delete block, with the AULA name and the light bar
      // (x, y in key units, as the keys are; y is the panel's middle line, the panel spans the three columns above it)
      logo: { panel: { x: 15.25, y: 3.8, w: 3, h: 0.4 }, mark: { x: 15.5, h: 0.17 }, bar: { x: 16.62, len: 1.45, h: 0.1 } },
      indicators: [
        { kind: 'hbar', x: 16.62, y: 3.8, len: 1.45 },
        { kind: 'dot', x: -0.26, key: 'Caps' },
      ],
      usb: true,
    },

    // ---------------------------------------------------------------- AULA F75 Max: black case, caps graded from light grey (top rows) to black (bottom row) (the colours of the real board)
    // Pictured from photos of the black / grey-to-black F75 Max: a black case, a keycap set that steps down a shade every row (light
    // grey Esc and function row, then the number row, then Tab / Q..., Caps / A..., Shift / Z... and a near-black bottom row), each cap
    // a little lighter at its top than at its bottom, a nearly square colour screen right of F12 and a round knob with a thin metal
    // ring and a black top beside it. The key names are the ones the preview prints (layout.js: 'Del', 'PgUp', 'Caps', 'Shift' ...).
    max: {
      id: 'max',
      colourway: 'Black, grey and black fade',
      case: { top: '#232428', bottom: '#0e0f11', edge: 'rgba(255,255,255,0.12)', shine: 'rgba(255,255,255,0.04)' },
      plate: { fill: '#0a0a0c', edge: 'rgba(255,255,255,0.08)' },
      slot: '#040405',
      // `keepFace`: the lighting never changes the colour of a cap (face, print). The light under and round the keys is the F75's own
      // (same places and strengths, preview.js): no `skirtLight` here.
      cap: { face: ['#9b9b9e', '#767679'], body: ['#78787b', '#4d4d50'], legend: '#1b1c1f', lit: 0, keepFace: true },
      accents: {
        // every cap is graded: its row decides its shade (g1 the top row ... g6 the bottom row); the print is dark on the light caps and light on the dark ones
        g1: {
          face: ['#c4c4c6', '#a6a6a9'], body: ['#9d9da0', '#6f6f72'], legend: '#1b1c1f',
          keys: ['Esc', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
        },
        g2: {
          face: ['#b3b3b6', '#939396'], body: ['#8b8b8e', '#5f5f62'], legend: '#1b1c1f',
          keys: ['`', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 'Backspace', 'Del'],
        },
        g3: {
          face: ['#9d9da0', '#79797c'], body: ['#78787b', '#4e4e51'], legend: '#1b1c1f',
          keys: ['Tab', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\', 'PgUp'],
        },
        g4: {
          face: ['#7d7d80', '#535356'], body: ['#5d5d60', '#38383b'], legend: '#ececef',
          keys: ['Caps', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'", 'Enter', 'PgDn'],
        },
        g5: {
          face: ['#58585c', '#35353a'], body: ['#424246', '#25252a'], legend: '#f0f0f2',
          keys: ['Shift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', 'Up', 'End'],
        },
        g6: {
          face: ['#3c3c40', '#1c1c20'], body: ['#2d2d31', '#141417'], legend: '#f0f0f2',
          keys: ['Ctrl', 'Win', 'Alt', 'Space', 'Fn', 'Left', 'Down', 'Right'],
        },
      },
      // `faceR`: the black top of the knob, as a fraction of its radius (a thin metal ring round a wide flat top); `dot`: no marker on it.
      knob: { r: 0.52, ring: ['#eef0f3', '#a3a9b2', '#4e535b', '#cfd3d9'], face: '#0b0b0d', dent: 'rgba(255,255,255,0.07)', x: 15.5, y: 0.5, faceR: 0.8, dish: true, dot: false },
      // The colour screen sits between F12 and the knob. On the real board it is almost square, in a black panel that is level with the case.
      screen: { x: 13.5, y: 0.02, w: 1.0, h: 0.96, ui: { date: '12/02', battery: 91, time: '16:26:21', mode: 'WIN', link: 'BT' } },
      // The case-coloured panel the screen and the knob stand in (the plate does not run under them): from x to the right edge, down to y.
      island: { x: 13.08, y: 1.0 },
      // the caps have the F75's own shape, angle and spacing (render.py: the default cap gap, nothing set here); the dark plate shows only as a thin line round the key block (render.py: wellPad, wellR)
      wellPad: 0.05, wellR: 0.12,
      // and the gap in the bottom row, between Fn and the arrow keys: case material down to the bottom rim, a thin dark line each side
      panels: [{ x: 12.54, y: 5.03, w: 0.42, h: 1.0, r: 0.05, toRim: true }],
      indicators: [{ kind: 'dot', x: -0.26, key: 'Caps' }],
      usb: true,
      usbAt: 4.95, // the real board has a small tab on the back edge, left of centre (render.py), not a notch in the middle
      usbInk: '#3a3b40',
    },

    // ---------------------------------------------------------------- AULA F75 HE: black case, white and grey caps, round knob (the colours of the real board)
    // Pictured from photos of the black / white / grey F75 HE: white letter caps with dark print, mid-grey modifiers and
    // navigation column, a darker grey F5-F8 block, near-black Esc / Enter / arrows / space, and a round knob with a metal ring at
    // the right end of the function row. The key names are the ones the preview prints (layout.js: 'Del', 'PgUp', 'Caps', 'Shift' ...).
    f75he: {
      id: 'f75he',
      colourway: 'Black, white and grey',
      case: { top: '#26272b', bottom: '#101113', edge: 'rgba(255,255,255,0.12)', shine: 'rgba(255,255,255,0.04)' },
      plate: { fill: '#0a0a0c', edge: 'rgba(255,255,255,0.08)' },
      slot: '#040405',
      // `keepFace`: the lighting never changes the colour of a cap (face, print): the light shows only under and round the keys, as on the F75.
      // `skirtLight`: white caps hide most of the light, so it is also drawn on the cap walls and wider in the gaps.
      // `glow`: how strong that is drawn (1 = full); 0.45 makes it about as easy to see as the F75's, not brighter.
      cap: { face: ['#ffffff', '#f1f1f3'], body: ['#d6d7da', '#a4a6ab'], legend: '#16171a', lit: 0, keepFace: true, skirtLight: true, glow: 0.45 },
      accents: {
        // an accent cap is coloured all over; its print is white
        grey: {
          face: ['#8d8e92', '#78797d'], body: ['#6c6d71', '#4b4c50'], legend: '#ffffff',
          keys: ['Tab', 'Caps', 'Shift', 'Ctrl', 'Win', 'Alt', 'Fn', 'Backspace', 'Del', 'PgUp', 'PgDn', 'End'],
        },
        dark: { face: ['#6d6e72', '#58595d'], body: ['#505155', '#37383b'], legend: '#ffffff', keys: ['F5', 'F6', 'F7', 'F8'] },
        black: { face: ['#2b2c2f', '#1b1c1e'], body: ['#202123', '#0c0d0e'], legend: '#ffffff', keys: ['Esc', 'Enter', 'Up', 'Left', 'Down', 'Right', 'Space'] },
      },
      knob: { r: 0.54, ring: ['#eef0f3', '#a3a9b2', '#4e535b', '#cfd3d9'], face: '#0b0b0d', dent: 'rgba(255,255,255,0.07)' },
      indicators: [
        { kind: 'bar', x: 1.5, y: 0.5, len: 0.55 },
        { kind: 'dot', x: -0.26, key: 'Caps' },
      ],
      usb: true,
    },
  };

  for (const sk of Object.values(SKINS)) for (const [name, a] of Object.entries(sk.accents || {})) a.name = name; // so a cap can say which accent it wears

  const DEFAULT_SKIN = 'f75';
  const get = (id) => SKINS[id] || SKINS[DEFAULT_SKIN];

  /** The accent (with its `body` gradient) a key wears, or null. `name` is the layout's label for the key. */
  function accentOf(skin, name) {
    const n = String(name).toLowerCase();
    for (const a of Object.values(skin.accents || {})) if (a.keys.some((key) => key.toLowerCase() === n)) return a;
    return null;
  }

  /** The skin's colours as CSS custom properties, for the parts of the app that draw a board with HTML instead of canvas. */
  function cssVars(skin) {
    const ring = skin.knob ? skin.knob.ring : ['#ddd', '#999', '#555', '#bbb'];
    return {
      '--sk-case-top': skin.case.top,
      '--sk-case-bottom': skin.case.bottom,
      '--sk-case-edge': skin.case.edge,
      '--sk-plate': skin.plate.fill,
      '--sk-plate-edge': skin.plate.edge,
      '--sk-slot': skin.slot,
      '--sk-face-a': skin.cap.face[0],
      '--sk-face-b': skin.cap.face[1],
      '--sk-body-a': skin.cap.body[0],
      '--sk-body-b': skin.cap.body[1],
      '--sk-ink': skin.cap.legend,
      '--sk-knob-ring': `linear-gradient(135deg, ${ring.join(', ')})`,
      '--sk-knob-face': skin.knob ? skin.knob.face : '#111',
    };
  }

  // ---------------------------------------------------------------- legends printed on the caps
  const SHIFTED = {
    '`': '~', '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
    '-': '_', '=': '+', '[': '{', ']': '}', '\\': '|', ';': ':', "'": '"', ',': '<', '.': '>', '/': '?',
  };
  const ARROWS = { Up: '↑', Down: '↓', Left: '←', Right: '→' };
  // The words are the ones printed on the real caps; they all share one size (preview.js), chosen so the longest still fits.
  const WORDS = { Esc: 'Esc', Caps: 'CapsLock', Del: 'Delete', Space: '', PrtSc: 'Print', ScrLk: 'Scroll', Ins: 'Insert', Menu: 'Super' };
  // Caps whose text is centred instead of sitting up in the left corner.
  const CENTRED = new Set(['Up', 'Down', 'Left', 'Right']);

  /** What is printed on a key: { text, align }. Digits and punctuation carry both symbols, as on the real caps. */
  function legendOf(name) {
    if (ARROWS[name]) return { text: ARROWS[name], align: 'center' };
    if (SHIFTED[name]) return { text: `${name} ${SHIFTED[name]}`, align: 'left', stack: [SHIFTED[name], name] }; // `stack`: the symbol above, the key below, as printed on a real cap
    const text = name in WORDS ? WORDS[name] : name;
    return { text, align: CENTRED.has(name) ? 'center' : 'left' };
  }

  // Caps that carry a small picture beside (or around) their word, as the real ones do.
  const ICON_WORDS = { Tab: 'tab', Shift: 'shift', Enter: 'enter', Backspace: 'back' };
  // Words printed slanted on the real caps (the left Ctrl is, the right one is not).
  const SLANTED = new Set(['Caps', 'Shift', 'Tab', 'Win', 'Alt']);

  /**
   * How a key's legend is drawn on a rendered cap: { kind, italic? }.
   *   letter   one big letter                 stack   shifted symbol above the plain one (digits, punctuation)
   *   arrow    a drawn arrow (kind 'arrow', dir 'up' | 'down' | 'left' | 'right')
   *   word     a short word, all of them in one size
   *   tab / shift / enter / back   a word with its picture (two arrows, hollow arrow, return arrow, left arrow)
   *   none     nothing printed (Space)
   * `x` is the key's position in key units (it tells the left Ctrl from the right one).
   */
  function legendStyle(name, x) {
    if (ARROWS[name]) return { kind: 'arrow', dir: String(name).toLowerCase() };
    if (SHIFTED[name]) return { kind: 'stack' };
    if (name === 'Space') return { kind: 'none' };
    if (/^[A-Za-z]$/.test(name)) return { kind: 'letter' };
    return { kind: ICON_WORDS[name] || 'word', italic: SLANTED.has(name) || (name === 'Ctrl' && x < 5) };
  }

  return { SKINS, DEFAULT_SKIN, get, accentOf, cssVars, legendOf, legendStyle, rgb, luma };
});
