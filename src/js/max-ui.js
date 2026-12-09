/*
 * The F75 Max screen, which also serves the F75 HE. When one of them is connected this replaces the F75's preview and panels
 * (these boards have their own effects, levels and per-key tables, see max.js and he.js) with one panel of sections:
 * Lighting, Per-key, Keyboard (key assignment) and, on the F75 Max, TFT Editor.
 *
 * The keyboard's own settings are not on that panel: the F75 Max's key response, sleep and key locks, and the F75 HE's information
 * and "Read from keyboard" button, are a section at the top of Settings > Keyboard (mountSettings), built here and taken out again
 * when the keyboard goes.
 *
 * It only ever shows what the app really knows. The Max cannot be read back, so its controls show what was last sent, and the
 * status line says whether the keyboard acknowledged the last write or whether it was sent blind (2.4G). The F75 HE can be
 * read (lighting, per-key colours, who it is), so its screen starts from what the keyboard says; it has no settings to change,
 * because the Hall-effect settings are not driven (he.js).
 *
 * One instance of the screen per keyboard family (FAMILIES below); the object `create` returns lets the app treat them as one.
 *
 * The keyboard picture at the top is not drawn here. It is the F75 window's own (preview.js, the canvas the F75, F75 Pro and F87 use), so
 * the hover, the lean, the click ripples, the lights-on sweep, the key presses, the Live / Picture switch, the send animation and the
 * tint of the window are one piece of code for every keyboard and cannot drift apart. This screen only tells it which layout to draw
 * (layout.js define()), what each key shows (state.paint) and which keys the pointer picks on the Per-key page.
 */
(function () {
  'use strict';

  if (!window.AulaMax && !window.AulaHe) return;

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids) if (kid !== undefined && kid !== null) n.append(kid);
    return n;
  };

  // the small icons the F75 screen puts in front of its settings (same paths as index.html)
  const ICON = {
    bright: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>',
    speed: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="m12 16 4-5"/>',
    colour: '<path d="M12 3.5s6 6.2 6 10.3a6 6 0 0 1-12 0C6 9.7 12 3.5 12 3.5z"/>',
    direction: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    sleep: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  };
  const ico = (name) => {
    const w = document.createElement('span');
    w.innerHTML = `<svg class="fh-ico" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
    return w.firstChild;
  };

  const hexOf = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  const rgbOf = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
    return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null;
  };
  const QUICK = ['#ff2d2d', '#ff7a00', '#ffd400', '#00d26a', '#00c8ff', '#2f5bff', '#8a2be2', '#ff2fa0', '#ffffff'];

  // The little animated keyboard on each effect card (max-fx.js). The F75 screen has the same on its cards.
  const FX = window.AulaMaxFx || null;

  /** One line on what each of the F75 Max's 20 effects does (the hover text and the line under "Effect"). */
  const EFFECT_INFO_MAX = {
    0: 'All lighting is switched off.',
    1: 'Every key stays one colour.',
    2: 'Keys light up when you press them.',
    3: 'Pressed keys light up, then fade away slowly.',
    4: 'Keys twinkle at random.',
    5: 'Drops of light fall across the board.',
    6: 'Every key has its own colour.',
    7: 'The whole board brightens and dims.',
    8: 'The whole board steps through every colour.',
    9: 'Light spreads outward from the middle.',
    10: 'A wave of light sweeps across the board.',
    11: 'Bands of colour roll across the board.',
    12: 'Light sweeps around the middle of the board.',
    13: 'A key press sends a burst of light across the board.',
    14: 'A key press shoots light up its column.',
    15: 'A key press sends a ripple out from the key.',
    16: 'Soft bands of colour flow across the board.',
    17: 'Pulses of light spread out from the middle.',
    18: 'A slanted stripe of light sweeps across.',
    19: 'A bar of light sweeps back and forth.',
  };

  /**
   * What differs between the keyboards this screen serves. `api` is the protocol module, `skin` the picture (skins.js), `fxMode`
   * and `fxDir` say which of the Max's drawn effects (max-fx.js) to show on a card (the F75 HE has none of its own: its
   * pictures are the Max's, so they are called approximate).
   */
  const FAMILIES = {
    max: {
      id: 'max',
      name: 'F75 Max',
      model: 'AULA F75 Max',
      api: window.AulaMax || null,
      session: 'MaxSession',
      skin: 'max',
      layout: 'f75max', // the id its key table goes by in layout.js
      effectInfo: EFFECT_INFO_MAX,
      note: '', // no note: the F75 Max works, so it carries no Experimental label (the F75 HE still has its note)
      fxNote: 'The small pictures and the keyboard picture only show roughly what each effect does; the keyboard’s own look may differ a little.',
      fxMode: (m) => m,
      fxDir: (d) => d,
      readBack: false,
      perkeyOverDongle: false,
      hasSettings: true,
      brightLevels: 5, // brightness runs 1..5
    },
    he: {
      id: 'he',
      name: 'F75 HE',
      model: 'AULA F75 HE',
      api: window.AulaHe || null,
      session: 'HeSession',
      skin: 'f75he',
      layout: 'f75he',
      effectInfo: Object.fromEntries([...((window.AulaHe && window.AulaHe.EFFECTS) || []), ...((window.AulaHe && window.AulaHe.SOFT_EFFECTS) || [])].map((e) => [e.mode, e.info])), // said no more than the vendor's names say
      note: 'Support for the F75 HE is experimental. Reading from the keyboard (who it is, its lighting, its per-key colours) has been checked against a real F75 HE, firmware V1.55, over USB-C and over 2.4G. The effects and the lighting bytes written for each are the ones AULA’s own driver was seen to write to a real F75 HE. The app’s own writes have not been confirmed on a real F75 HE yet. The picture follows photos of the real board; which key number belongs to which cap is still provisional. If something does not behave, tell me what you saw.',
      fxNote: 'The small pictures and the keyboard picture are the F75 Max’s drawings and only roughly show what each effect does; the keyboard’s own look will differ.',
      fxMode: (m) => m,
      fxDir: (d) => (d === 1 ? 2 : 0), // Forward / Reverse -> the drawings' Right / Left
      colourCards: true, // the small pictures show each effect in colour, as the F75 screen's do (see cardState)
      readBack: true,
      perkeyOverDongle: true,
      hasSettings: false,
      brightLevels: (window.AulaHe && window.AulaHe.BRIGHT_LEVELS) || 9, // brightness runs 1..9, as on the F75
    },
  };

  /** Short label for how an effect treats colour, used on the cards and as a chip (same wording as the F75 cards). */
  function effectTag(e) {
    if (e.mode === 0) return 'Lights off';
    if (e.soft) return 'Drawn by this app';
    if (e.reactive) return 'Reacts to typing';
    if (!e.color) return 'Multicolour';
    return e.mode === 1 ? 'Single colour' : 'Colour or multi';
  }
  const ink = (rgb) => ((rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 > 150 ? '#10131a' : '#ffffff');

  function hue(h) {
    const f = (n) => {
      const k = (n + h / 60) % 6;
      return Math.round(255 * (1 - Math.max(0, Math.min(k, 4 - k, 1))));
    };
    return [f(5), f(3), f(1)];
  }

  function createFamily(ctx, FAM) {
    const { storage, toast = () => {} } = ctx;
    const MX = FAM.api;
    const EFFECT_INFO = FAM.effectInfo;
    const max = new MX[FAM.session]({ storage });
    const root = document.getElementById('maxRoot');
    const shell = document.querySelector('.shell');
    if (!root || !shell) return null;

    let active = false;
    let screenCard = null; // the F75 Max's "Screen cover" card (maxscreen-ui.js), built with its Keyboard page
    let screenEditor = null; // the F75 Max's "TFT Editor" page (maxscreen-editor.js): draw, text, pictures and frames for its screen
    let tab = 'lighting'; // which section of the Max screen is showing: lighting | perkey | keyboard | tft
    const sel = new Set(); // the keys picked with the Select tool on the Per-key page (lights, as on the F75 screen)
    let missed = 0;
    let drag = null; // 'add' | 'del' | 'brush' while the pointer is down on the picture
    window.addEventListener('pointerup', () => (drag = null));
    const refs = {};

    const $ = (sel) => root.querySelector(sel);
    const $s = (sel) => (refs.settings ? refs.settings.querySelector(sel) : null); // the keyboard's settings are on Settings > Keyboard, outside #maxRoot
    const can = () => !max.busy && max.present;

    // ------------------------------------------------------------------ per-key paint (the F75 screen's Per-key controls)
    // What Brush, Paint selected and Fill all keys paint with: one colour, a gradient from a start to an end colour, or a rainbow,
    // running left to right, top to bottom or diagonally. Only the picture changes; Apply writes it to the keyboard.

    const PK_STORE = `aula.${FAM.id}.paint`;
    const PAINTS = ['solid', 'gradient', 'rainbow', 'image']; // image: the colours come from a picture (image-paint.js, image-paint-ui.js)
    const DIRS = ['x', 'y', 'xy'];
    const HEX6 = /^#[0-9a-f]{6}$/i;
    const GRADIENTS = [
      { name: 'Sunset', a: '#ffb300', b: '#ff2fa0' },
      { name: 'Fire', a: '#ffd400', b: '#ff2d2d' },
      { name: 'Ocean', a: '#00e5ff', b: '#2f5bff' },
      { name: 'Aurora', a: '#00d26a', b: '#8a2be2' },
      { name: 'Candy', a: '#ff2fa0', b: '#7cd6ff' },
      { name: 'Ice', a: '#ffffff', b: '#00b4ff' },
    ];
    const saved = (() => {
      try {
        return JSON.parse((storage && storage.getItem(PK_STORE)) || 'null') || {};
      } catch (e) {
        return {};
      }
    })();
    const pk = {
      tool: saved.tool === 'brush' ? 'brush' : 'select',
      paint: PAINTS.includes(saved.paint) ? saved.paint : 'solid',
      a: HEX6.test(saved.a) ? saved.a.toLowerCase() : '#7cd6ff',
      b: HEX6.test(saved.b) ? saved.b.toLowerCase() : '#ff2fa0',
      dir: DIRS.includes(saved.dir) ? saved.dir : 'x',
      stop: 'a',
    };
    const savePk = () => {
      try {
        if (storage) storage.setItem(PK_STORE, JSON.stringify({ tool: pk.tool, paint: pk.paint, a: pk.a, b: pk.b, dir: pk.dir }));
      } catch (e) {
        /* not saved: the choice only lasts until the window closes */
      }
    };
    const LAYOUT = MX.keyLayout();
    // The shared keyboard picture: the keys go to layout.js under the labels the F75 uses, so its legends, rendered caps and key map serve
    // this keyboard too. Registering only adds the table; the app switches to it when this screen takes the window (stage()).
    const L = ctx.L || window.AulaLayout || null;
    const LAYOUT_ID = FAM.layout;
    const skinOf = window.AulaSkins ? window.AulaSkins.get(FAM.skin) : null;
    if (L && L.define) {
      const grid = MX.GRID || { w: 16, h: 6 }; // the key block in key units (the F75 HE's function row sits apart, so it is taller than 6)
      L.define(LAYOUT_ID, { name: FAM.name, skin: FAM.skin, width: grid.w, height: grid.h, knob: !!(skinOf && skinOf.knob), keys: LAYOUT.map((k) => ({ n: k.legend, led: k.led, x: k.x, y: k.y, w: k.w })) });
    }
    const getView = () => (ctx.canvasView ? ctx.canvasView() : null);
    const BYLED = new Map(LAYOUT.map((k) => [k.led, k]));

    // The picture editor of Paint with > Image (the same one the F75's Per-key page has). Choosing a picture, moving its frame or changing
    // the saturation paints every key at once; Apply writes the result to the keyboard like any other paint.
    const IMG = window.AulaImagePaint && window.AulaImagePaint.createEditor
      ? window.AulaImagePaint.createEditor({
          keys: () => LAYOUT.map((k) => ({ led: k.led, x: k.x, y: k.y, w: k.w, h: k.h || 1 })),
          size: () => {
            const g = MX.GRID || { w: 16, h: 6 };
            return { w: g.w, h: g.h };
          },
          onChange: (colors) => {
            if (pk.paint === 'image') max.paintWith(LAYOUT.map((k) => k.led), (led) => colors.get(led) || null);
          },
          toast: (m, kind) => toast(m, kind),
          onState: () => refreshPerkey(),
        })
      : null;
    const imageReady = () => !!IMG && IMG.hasImage();

    // ---- key assignment: the Keyboard tab's card
    // The F75's Keys card (keys-ui.js, copied from the Keys tab's markup) over this keyboard's own key records (keys.js family()). The F75 HE
    // can be read and written (KeyAssign: read the table, change the picked keys, write it back, read it again); the F75 Max can only be
    // written, so it works from a record of the person's changes and says it cannot check them (ProfileKeyAssign).
    const KEY_ROWS = LAYOUT.map((k) => ({ n: k.legend, led: k.led, x: k.x, y: k.y, w: k.w }));
    // The demo keyboard's keys are never filed with the real one's
    const kstore = {
      getItem: (k) => (max.demo || !storage ? null : storage.getItem(k)),
      setItem: (k, v) => {
        if (!max.demo && storage) storage.setItem(k, v);
      },
    };
    let KUI = null; // the card's controller while the screen is built
    let kuiTimer = 0;
    const kuiRender = () => {
      if (kuiTimer) return;
      kuiTimer = setTimeout(() => {
        kuiTimer = 0;
        if (active) render();
      }, 0);
    };
    const keysTab = () => active && tab === 'keyboard' && !!KUI;

    function buildKeyCard() {
      const AK = window.AulaKeyAssign;
      const KK = window.AulaKeys;
      const tpl = document.getElementById('panel-keys');
      if (!AK || !KK || !window.AulaKeysUI || !tpl || !tpl.querySelector('.split')) return null;
      const he = FAM.readBack;
      const common = { keys: () => KEY_ROWS, model: () => LAYOUT_ID, storage: kstore, onChange: () => kuiRender(), codec: KK.family(he ? 'he' : 'max'), transport: () => max.keyTransport() };
      const assign = he
        ? new AK.KeyAssign(common)
        : new AK.ProfileKeyAssign({ ...common, why: () => (max.dongle ? 'Key assignment needs the USB-C cable: the 2.4G dongle carries 32 bytes at a time and a key table is 576.' : 'No keyboard is connected.') });
      const body = tpl.querySelector('.split').cloneNode(true);
      for (const n of body.querySelectorAll('[id]')) n.id = `mx_${n.id}`; // this copy's own ids: the F75's Keys tab keeps its own
      for (const h of body.querySelectorAll('p.hint')) {
        if (/Restore puts keys back/.test(h.textContent)) {
          h.textContent = he
            ? 'Changes go to the keyboard when you press Apply, and are read back to check them. Restore puts keys back as they were when you first opened this keyboard here. The Fn key and the keyboard’s special keys are never changed.'
            : 'Changes go to the keyboard when you press Apply. Restore puts keys back to what the keyboard makes them. The Fn key is never changed.';
        }
      }
      const note = he
        ? 'Key assignment is experimental. The F75 HE’s keys have been read on a real keyboard, but writing them has not been tried yet. Nothing is sent until you press Apply.'
        : 'Key assignment is experimental and has not been tried on a real F75 Max yet. It needs the USB-C cable. Nothing is sent until you press Apply.';
      // No title row: the Keyboard tab is this card (the tab and the picture say where you are, as on the F75's Keys tab)
      const card = el('div', { class: 'mx-assign', id: 'mxKeyAssign' },
        el('div', { class: 'ka-exp' }, el('span', { class: 'exp-badge', text: 'Experimental' }), el('p', { class: 'hint', text: note })),
        body);
      const ui = window.AulaKeysUI.create({
        assign,
        root: card,
        prefix: 'mx_',
        live: () => max.present,
        modelId: () => LAYOUT_ID,
        keys: () => KEY_ROWS,
        storage: kstore,
        toast: (m, kind, ms) => toast(m, kind, ms),
        rerender: kuiRender,
        isTab: () => keysTab(),
        busy: () => max.busy,
        link: (kind, text) => link(kind, text),
      });
      ui.wire();
      return { node: card, ui };
    }

    function pkColourAt(t) {
      const a = rgbOf(pk.a) || [255, 255, 255];
      if (pk.paint === 'rainbow') return hue(t * 306);
      if (pk.paint === 'gradient') {
        const b = rgbOf(pk.b) || [255, 255, 255];
        return a.map((v, i) => Math.round(v + (b[i] - v) * t));
      }
      return a;
    }
    /** The span (of key centres) a gradient or rainbow runs across. */
    function pkSpan(keys) {
      const sp = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
      for (const k of keys) {
        const cx = k.x + k.w / 2;
        const cy = k.y + k.h / 2;
        sp.x0 = Math.min(sp.x0, cx);
        sp.x1 = Math.max(sp.x1, cx);
        sp.y0 = Math.min(sp.y0, cy);
        sp.y1 = Math.max(sp.y1, cy);
      }
      return sp;
    }
    function pkT(k, sp) {
      const nx = sp.x1 > sp.x0 ? (k.x + k.w / 2 - sp.x0) / (sp.x1 - sp.x0) : 0;
      const ny = sp.y1 > sp.y0 ? (k.y + k.h / 2 - sp.y0) / (sp.y1 - sp.y0) : 0;
      return pk.dir === 'y' ? ny : pk.dir === 'xy' ? (nx + ny) / 2 : nx;
    }
    /** Paints the given lights. fit = true runs a gradient or rainbow across just these keys (Paint selected); otherwise across the whole board. */
    function paintLeds(leds, fit = false) {
      if (pk.paint === 'image') {
        // The picture decides each key's colour. Nothing to paint with until one is chosen (the hint says so).
        if (imageReady()) max.paintWith(leds, (led) => IMG.colorFor(led) || null);
        return;
      }
      const sp = pkSpan(fit ? leds.map((l) => BYLED.get(l)).filter(Boolean) : LAYOUT);
      max.paintWith(leds, (led) => {
        const k = BYLED.get(led);
        return pkColourAt(k ? pkT(k, sp) : 0);
      });
    }
    function setPkColour(hex, { keepHex = false } = {}) {
      const rgb = rgbOf(hex);
      if (!rgb) return;
      pk[pk.paint === 'gradient' ? pk.stop : 'a'] = hexOf(rgb);
      savePk();
      syncPaint({ keepHex });
      renderPerkey();
    }

    // ------------------------------------------------------------------ building

    function seg(id, count, labels, aria, onPick) {
      const box = el('div', { class: 'seg', id, role: 'radiogroup', 'aria-label': aria, style: `--n:${count};grid-template-columns:repeat(${count},1fr)` });
      labels.forEach((label, v) => box.append(el('button', { class: 'seg-btn', role: 'radio', 'aria-checked': 'false', type: 'button', 'data-v': v, text: label, onclick: () => onPick(v) })));
      // Hold and drag, like the F75's selectors; here the keyboard is written to, so the level is set once, when the button is let go.
      if (window.AulaDragSeg) window.AulaDragSeg.attach(box, { pick: (v) => onPick(v) });
      return box;
    }

    function colourBlock(prefix, getRgb, setRgb, { swatches = true } = {}) {
      const input = el('input', { type: 'color', id: `${prefix}Pick`, value: hexOf(getRgb()) });
      const text = el('input', { class: 'text-in mono', id: `${prefix}Hex`, type: 'text', maxlength: 7, spellcheck: 'false', 'aria-label': 'Hex colour', placeholder: '#RRGGBB', value: hexOf(getRgb()) });
      input.addEventListener('input', () => setRgb(rgbOf(input.value)));
      text.addEventListener('change', () => {
        const rgb = rgbOf(text.value.startsWith('#') ? text.value : `#${text.value}`);
        if (rgb) setRgb(rgb);
        else text.setAttribute('aria-invalid', 'true');
      });
      const sw = el('div', { class: 'swatches small', 'aria-label': 'Quick colours' });
      for (const q of QUICK) sw.append(el('button', { class: 'swatch', type: 'button', title: q, 'aria-label': `Use ${q}`, style: `background:${q}`, onclick: () => setRgb(rgbOf(q)) }));
      return { input, text, sw, node: el('div', {}, el('div', { class: 'color-edit' }, el('label', { class: 'color-pick' }, el('span', { class: 'sr', text: 'Colour' }), input), text), swatches ? sw : null) };
    }

    /**
     * The F75 Max's keyboard settings: key response, sleep and the key locks (what the app last sent: the Max cannot be read back).
     * They are on Settings > Keyboard (mountSettings), not on the Keyboard tab: that tab is for key assignment.
     */
    function buildSettingsPage() {
      // The F75 Max's screen cards ("Screen cover" and "Custom GIF") are on the Lighting page, not here.
      refs.resp = seg('mxResp', 5, ['1', '2', '3', '4', '5'], 'Key response', (v) => max.setSettings({ response: v + 1 }));
      refs.resp.classList.add('seg-resp');
      refs.sleep = el('select', { class: 'select', id: 'mxSleep', 'aria-label': 'Lights and keyboard go to sleep after' });
      for (const o of MX.SLEEP) refs.sleep.append(el('option', { value: o.value, text: o.label }));
      refs.sleep.addEventListener('change', () => max.setSettings({ sleep: Number(refs.sleep.value) }));
      const toggle = (id, label, key) => {
        const b = el('button', { class: 'switch', id, role: 'switch', 'aria-checked': 'false', 'aria-label': label, type: 'button', onclick: () => max.setSettings({ [key]: !max.settings[key] }) }, el('i'));
        refs[key] = b;
        return el('div', { class: 'srow' }, el('div', { class: 'srow-text' }, el('b', { text: label })), el('div', { class: 'srow-ctl' }, b));
      };
      refs.applyS = el('button', { class: 'btn primary', type: 'button', id: 'mxApplyS', onclick: () => run(max.applySettings()) }, el('span', { class: 'lbl', text: 'Apply to keyboard' }));
      return el('section', { class: 'set', id: 'mxSettings' },
        el('h2', { text: FAM.name }),
        el('div', { class: 'group' },
          el('div', { class: 'srow' },
            el('div', { class: 'srow-text' },
              el('b', { text: 'Key response' }),
              ' ',
              el('span', { class: 'val', id: 'mxRespVal' }),
              el('p', { class: 'hint', id: 'mxRespNote' })),
            el('div', { class: 'srow-ctl' }, refs.resp)),
          el('div', { class: 'srow' },
            el('div', { class: 'srow-text' }, el('b', { text: 'Sleep after' })),
            el('div', { class: 'srow-ctl' }, refs.sleep)),
          toggle('mxWin', 'Disable the Windows key', 'winLock'),
          toggle('mxAltF4', 'Disable Alt + F4', 'altF4Lock'),
          toggle('mxAltTab', 'Disable Alt + Tab', 'altTabLock'),
          toggle('mxFn', 'Swap F-keys and media keys', 'fnSwitch'),
          el('div', { class: 'srow' },
            el('div', { class: 'srow-text' },
              el('p', { class: 'hint first', text: 'The keyboard cannot be asked what it holds, so Apply writes all of these from what this app last sent. Over 2.4G only response, sleep and the F-key swap are sent; the key locks need the USB-C cable.' })),
            el('div', { class: 'srow-ctl' }, refs.applyS))));
    }

    /**
     * The F75 HE's keyboard section of Settings > Keyboard: what the keyboard said about itself, and the button that reads it again.
     * There are no settings to change: the Hall-effect ones (actuation point, Rapid Trigger, SOCD) are not driven by this app (he.js).
     */
    function buildInfoPage() {
      refs.readBtn = el('button', { class: 'btn primary', type: 'button', id: 'mxRead', onclick: () => run(max.sync()) }, el('span', { class: 'lbl', text: 'Read from keyboard' }));
      const row = (id, label) => el('div', { class: 'srow' }, el('div', { class: 'srow-text' }, el('b', { text: label })), el('div', { class: 'srow-ctl' }, el('span', { class: 'val', id })));
      return el('section', { class: 'set', id: 'mxSettings' },
        el('h2', { text: FAM.name }),
        el('div', { class: 'group' },
          row('mxInfoModel', 'Keyboard'),
          row('mxInfoLink', 'Connected over'),
          row('mxInfoIds', 'USB ids'),
          row('mxInfoFw', 'Firmware'),
          row('mxInfoBat', 'Battery'),
          row('mxInfoSrc', 'Lighting shown'),
          el('div', { class: 'srow' },
            el('div', { class: 'srow-text' },
              el('p', { class: 'hint first', text: 'Reading asks the keyboard who it is, how its lights are set and, if it is showing per-key colours, which ones. It changes nothing on the keyboard.' })),
            el('div', { class: 'srow-ctl' }, refs.readBtn)),
          el('div', { class: 'srow' },
            el('div', { class: 'srow-text' },
              el('b', { text: 'Hall-effect settings' }),
              el('p', { class: 'hint', text: 'Actuation point, Rapid Trigger and the other Hall-effect settings are not part of this app yet. It never reads or changes them, so what you set in AULA’s own driver stays as it is.' })))));
    }

    /**
     * Puts the keyboard's own settings at the top of Settings > Keyboard (the app's own page, index.html), above the app-wide tools.
     * Nothing is added where the page is missing. unbuild() takes the section out again, so another keyboard never sees it.
     */
    function mountSettings(node) {
      const page = document.getElementById('setpage-keyboard');
      if (!page || !node) return;
      for (const old of page.querySelectorAll('#mxSettings')) if (old !== node) old.remove();
      page.prepend(node);
    }

    function build() {
      root.textContent = '';
      // same note row as the F75's experimental Keys page; the title row is gone (the tabs and the picture say where you are).
      // A model with no note (the F75 Max) has no row at all.
      refs.exp = FAM.note
        ? el('div', { class: 'ka-exp mx-exp' },
          el('span', { class: 'exp-badge', text: 'Experimental' }),
          el('p', { class: 'hint', text: FAM.note }))
        : null;

      // The F75 Max's screen cards (maxscreen-ui.js): both go on the Lighting page below.
      if (screenEditor) screenEditor.stop();
      if (screenCard) screenCard.stop();
      screenCard = FAM.id === 'max' && window.AulaMaxScreenUI ? window.AulaMaxScreenUI.create({ max, el, storage, toast, host: window.aulaHost }) : null;
      screenEditor = screenCard && window.AulaMaxScreenEditor ? window.AulaMaxScreenEditor.create({ max, el, storage, toast, host: window.aulaHost, cover: screenCard }) : null;

      // ---- lighting
      refs.effects = el('div', { class: 'effects', role: 'radiogroup', 'aria-label': 'Lighting effect' });
      refs.fx = new Map();
      let n = 0;
      for (const e of [...MX.EFFECTS, ...(MX.SOFT_EFFECTS || [])].filter((x) => !x.hidden)) { // an effect the keyboard has but its maker's own app does not offer (the F75 HE's 14) is not offered here either
        const c = el('canvas', { width: 224, height: 76, 'aria-hidden': 'true' });
        const b = el('button', { class: 'effect', role: 'radio', 'aria-checked': 'false', type: 'button', 'data-mode': e.mode, style: `--n:${n++}`, title: EFFECT_INFO[e.mode] || '', onclick: () => max.setLighting({ mode: e.mode }) },
          c,
          el('span', { class: 'effect-name' }, el('span', { text: e.name })),
          el('span', { class: 'effect-tag', text: effectTag(e) }));
        refs.effects.append(b);
        const entry = { b, c, e, hot: false, raf: 0, t0: 0 };
        refs.fx.set(e.mode, entry);
        bindFxHover(entry);
      }
      // Brightness is a slider like the F75's (1 to FAM.brightLevels, the keyboard has no Off level: Off is an effect).
      const BL = FAM.brightLevels;
      refs.bright = el('input', { class: 'range', id: 'mxBright', type: 'range', min: 1, max: BL, step: 1, value: Math.min(4, BL), 'aria-label': 'Brightness' });
      refs.bright.addEventListener('input', () => max.setLighting({ brightness: Number(refs.bright.value) }));
      const meter = (id, count) => el('span', { class: 'meter', id, 'aria-hidden': 'true' }, ...Array.from({ length: count }, () => el('i')));
      refs.speed = seg('mxSpeed', 5, ['1', '2', '3', '4', '5'], 'Speed', (v) => max.setLighting({ speed: v + 1 }));
      refs.dir = seg('mxDir', MX.DIRECTIONS.length, MX.DIRECTIONS, 'Direction', (v) => max.setLighting({ direction: v }));
      refs.light = colourBlock('mxL', () => max.lighting.rgb, (rgb) => rgb && max.setLighting({ rgb, colorful: false }), { swatches: false });
      refs.swatches = el('div', { class: 'swatches', id: 'mxSwatches', role: 'radiogroup', 'aria-label': 'Colour' });
      for (const q of QUICK) {
        refs.swatches.append(el('button', { class: 'swatch', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-hex': q, title: q, 'aria-label': `Colour ${q}`, style: `background:${q}`, onclick: () => max.setLighting({ rgb: rgbOf(q), colorful: false }) }));
      }
      refs.swatches.append(el('button', { class: 'swatch rainbow', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-hex': 'rainbow', title: 'Multicolour', 'aria-label': 'Multicolour', onclick: () => max.setLighting({ colorful: true }) }));
      refs.applyL = el('button', { class: 'btn primary', type: 'button', id: 'mxApplyL', onclick: () => applyLighting() }, el('span', { class: 'lbl', text: 'Apply to keyboard' }));

      const effectsBlock = el('div', { class: 'block' },
        el('div', { class: 'eff-top' },
          el('div', { class: 'block-head' }, el('h2', { text: 'Effect' }), el('span', { class: 'val', id: 'mxEffName' })),
          el('p', { class: 'eff-desc', id: 'mxEffDesc' }),
          el('div', { class: 'eff-chips', id: 'mxEffChips' })),
        refs.effects,
        el('p', { class: 'note', id: 'mxEffNote' }));
      // The Stock / Custom switch goes right above the small effect pictures, and the custom pictures under them (custom-fx.js)
      if (window.AulaCustomFx) window.AulaCustomFx.mount(refs.effects);
      const controlsGroup = el('div', { class: 'group' },
        el('div', { class: 'field', id: 'mxBrightField' },
          el('div', { class: 'field-head' }, el('h3', {}, ico('bright'), 'Brightness'), el('span', { class: 'fh-right' }, meter('mxMeterBright', BL), el('span', { class: 'val', id: 'mxValBright' }))),
          el('div', { class: 'range-wrap' }, refs.bright, el('div', { class: 'range-ends', 'aria-hidden': 'true' }, el('span', { text: 'Min' }), el('span', { text: 'Max' })))),
        el('div', { class: 'field', id: 'mxSpeedField' },
          el('div', { class: 'field-head' }, el('h3', {}, ico('speed'), 'Speed'), el('span', { class: 'fh-right' }, meter('mxMeterSpeed', 5), el('span', { class: 'val', id: 'mxValSpeed' }))),
          refs.speed),
        el('div', { class: 'field', id: 'mxDirField' }, el('div', { class: 'field-head' }, el('h3', {}, ico('direction'), 'Direction'), el('span', { class: 'val', id: 'mxValDir' })), refs.dir),
        el('div', { class: 'field', id: 'mxColourField' },
          el('div', { class: 'field-head' }, el('h3', {}, ico('colour'), 'Colour'), el('span', { class: 'val', id: 'mxValColour' })),
          refs.swatches,
          refs.light.node,
          el('p', { class: 'hint', id: 'mxColourHint' })),
        el('div', { class: 'field', id: 'mxApplyField' }, el('div', { class: 'btn-row first' }, refs.applyL)));
      // Music rhythm (music-fx.js) is one more card at the top of this column while it is chosen; the stock cards and Apply give way (music-fx.css)
      if (window.AulaMusicFx && window.AulaMusicFx.attach) window.AulaMusicFx.attach(controlsGroup);
      // On the F75 Max each column stacks its own cards: the effects with the "Custom GIF" card under them, and the lighting controls with the
      // "Screen cover" card under them (max.css: mx-split-cover, mx-col). Every other keyboard has the two plain columns.
      const lighting = el('div', { id: 'mxLighting' },
        screenCard
          ? el('div', { class: 'split mx-split-cover' },
            el('div', { class: 'mx-col' }, effectsBlock, screenCard.gifNode),
            el('div', { class: 'mx-col' }, controlsGroup, screenCard.coverNode))
          : el('div', { class: 'split' }, effectsBlock, controlsGroup));

      // ---- TFT Editor
      // The F75 Max's screen editor has a page of its own: the "TFT Editor" tab in the header, which is only there while an F75 Max is on screen.
      const tft = el('div', { id: 'mxTft' }, screenEditor ? screenEditor.node : null);

      // ---- per-key
      // The painting happens on the keyboard picture at the top of the window (the F75 screen does the same): the picture's pointer goes to
      // pick() below, so this page only holds the paint colour and the presets.

      // The card: the same one the F75's Per-key page has (keys.css), in three columns: Tool and Selection, Colour, then Direction,
      // Presets and the two actions.
      const pseg = (id, count, aria, items, attr, onPick) => {
        const box = el('div', { class: `seg seg-${count}`, id, style: `--n:${count}`, role: 'radiogroup', 'aria-label': aria });
        for (const it of items) {
          const btn = el('button', { class: 'seg-btn', role: 'radio', 'aria-checked': 'false', type: 'button', [`data-${attr}`]: it.v, title: it.title, 'aria-label': it.title, onclick: () => onPick(it.v) });
          if (it.svg) btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${it.svg}</svg>`;
          else btn.textContent = it.label;
          box.append(btn);
        }
        return box;
      };
      refs.tool = pseg('mxTool', 2, 'Tool', [{ v: 'select', label: 'Select' }, { v: 'brush', label: 'Brush' }], 'tool', (v) => {
        pk.tool = v;
        savePk();
        refreshPerkey();
      });
      refs.paintSeg = pseg('mxPaintWith', 4, 'Paint with', [{ v: 'solid', label: 'Solid' }, { v: 'gradient', label: 'Gradient' }, { v: 'rainbow', label: 'Rainbow' }, { v: 'image', label: 'Image' }], 'paint', (v) => {
        pk.paint = v;
        savePk();
        syncPaint();
        refreshPerkey();
      });
      refs.dirSeg = pseg('mxPkDir', 3, 'Direction', [
        { v: 'x', title: 'Left to right', svg: '<path d="M5 12h14M13 6l6 6-6 6"/>' },
        { v: 'y', title: 'Top to bottom', svg: '<path d="M12 5v14M6 13l6 6 6-6"/>' },
        { v: 'xy', title: 'Diagonal', svg: '<path d="M6 6l12 12M18 9v9H9"/>' },
      ], 'dir', (v) => {
        pk.dir = v;
        savePk();
        syncPaint();
      });
      refs.dirSeg.classList.add('seg-sm');
      const stop = (which, label) => {
        const btn = el('button', { class: 'pk-stop', type: 'button', 'data-stop': which, 'aria-pressed': which === 'a' ? 'true' : 'false', 'aria-label': `${label} colour`, onclick: () => { pk.stop = which; syncPaint(); renderPerkey(); } },
          el('span', { class: 'pk-dot' }), el('span', { class: 'pk-lbl', text: label }));
        return btn;
      };
      refs.stopA = stop('a', 'Start');
      refs.stopB = stop('b', 'End');
      refs.pkBar = el('div', { class: 'pk-bar', 'aria-hidden': 'true' });
      refs.pkInput = el('input', { type: 'color', id: 'mxPkInput', value: pk.a });
      refs.pkHex = el('input', { class: 'text-in mono', id: 'mxPkHex', type: 'text', maxlength: 7, spellcheck: 'false', 'aria-label': 'Hex paint colour', value: pk.a });
      refs.pkInput.addEventListener('input', () => setPkColour(refs.pkInput.value));
      refs.pkHex.addEventListener('input', () => {
        const v = refs.pkHex.value.startsWith('#') ? refs.pkHex.value : `#${refs.pkHex.value}`;
        const rgb = rgbOf(v);
        refs.pkHex.setAttribute('aria-invalid', rgb ? 'false' : 'true');
        if (rgb) setPkColour(hexOf(rgb), { keepHex: true });
      });
      refs.swap = el('button', { class: 'btn ghost pk-swap', type: 'button', title: 'Swap the start and end colours', onclick: () => {
        [pk.a, pk.b] = [pk.b, pk.a];
        savePk();
        syncPaint();
      } });
      refs.swap.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4"/></svg>Swap';
      refs.pkSwatches = el('div', { class: 'swatches small', 'aria-label': 'Quick colours' });
      for (const q of QUICK) refs.pkSwatches.append(el('button', { class: 'swatch', type: 'button', 'aria-label': `Use ${q}`, title: q, style: `background:${q}`, onclick: () => setPkColour(q) }));
      refs.presets = el('div', { class: 'pk-presets', role: 'group', 'aria-label': 'Gradient presets' });
      for (const g of GRADIENTS) {
        refs.presets.append(el('button', { class: 'pk-preset', type: 'button', 'aria-pressed': 'false', 'aria-label': `${g.name} gradient`, title: g.name, 'data-a': g.a, 'data-b': g.b, style: `background:linear-gradient(90deg, ${g.a}, ${g.b})`, onclick: () => {
          pk.a = g.a;
          pk.b = g.b;
          pk.stop = 'a';
          pk.paint = 'gradient';
          savePk();
          syncPaint();
          renderPerkey();
        } }));
      }
      const act = (id, text, cls, onclick) => el('button', { class: cls, type: 'button', id, text, onclick });
      refs.selAll = act('mxSelAll', 'Select all', 'btn ghost', () => {
        for (const k of LAYOUT) sel.add(k.led);
        refreshPerkey();
      });
      refs.selNone = act('mxSelNone', 'Clear selection', 'btn ghost', () => {
        sel.clear();
        refreshPerkey();
      });
      refs.pkOff = act('mxPkOff', 'Turn all off', 'btn ghost', () => max.clearPaint());
      refs.paintSel = act('mxPaintSel', 'Paint selected', 'btn', () => paintLeds([...sel], true));
      refs.fillAll = act('mxFillAll', 'Fill all keys', 'btn', () => paintLeds(LAYOUT.map((k) => k.led)));
      refs.applyK = el('button', { class: 'btn primary', type: 'button', id: 'mxApplyK', onclick: () => run(max.applyKeyColors()) }, el('span', { class: 'lbl', text: 'Apply to keyboard' }));
      const perkey = el('div', { id: 'mxPerkey' },
        el('div', { class: 'split split-one' },
          el('div', { class: 'group pk-card', id: 'mxPkCard', 'data-paint': pk.paint },
            el('div', { class: 'field pk-col pk-col-tool' },
              el('div', { class: 'field-head' }, el('h3', { text: 'Tool' }), el('span', { class: 'val', id: 'mxSelCount' })),
              refs.tool,
              el('div', { class: 'pk-selection' },
                el('div', { class: 'field-head' }, el('h3', { text: 'Selection' })),
                el('div', { class: 'btn-row first' }, refs.selAll, refs.selNone, refs.pkOff))),
            el('div', { class: 'field pk-col pk-col-colour' },
              el('div', { class: 'field-head' }, el('h3', { text: 'Colour' }), el('span', { class: 'val pk-editing', id: 'mxPkEditing' })),
              refs.paintSeg,
              el('div', { class: 'pk-stops' }, refs.stopA, refs.pkBar, refs.stopB),
              el('div', { class: 'pk-edit' },
                el('div', { class: 'color-edit pk-color' }, el('label', { class: 'color-pick' }, el('span', { class: 'sr', text: 'Paint colour' }), refs.pkInput), refs.pkHex),
                refs.swap),
              refs.pkSwatches,
              el('div', { class: 'pk-img-slot' }, IMG ? IMG.controls : null)),
            el('div', { class: 'field pk-col pk-col-do' },
              el('div', { class: 'pk-opts' },
                el('div', { class: 'pk-opt pk-opt-dir' }, el('h3', { text: 'Direction' }), refs.dirSeg),
                el('div', { class: 'pk-opt pk-opt-presets' }, el('h3', { text: 'Presets' }), refs.presets)),
              el('div', { class: 'pk-image' }, IMG ? IMG.stage : null),
              el('div', { class: 'pk-act' }, refs.paintSel, refs.fillAll))),
          el('div', { class: 'pk-foot' },
            el('div', { class: 'btn-row first' }, refs.applyK),
            el('p', { class: 'hint pk-hint', id: 'mxToolHint' }),
            el('p', { class: 'hint', id: 'mxPkHint' }))));

      // ---- keyboard
      // The Keyboard tab is key assignment and nothing else; the keyboard's settings (key response, sleep, key locks, or the F75 HE's
      // information) are on Settings > Keyboard.
      refs.settings = FAM.hasSettings ? buildSettingsPage() : buildInfoPage();
      mountSettings(refs.settings);
      const kc = buildKeyCard();
      KUI = kc ? kc.ui : null;
      const keyboard = el('div', { id: 'mxKeyboard' }, kc ? kc.node : el('p', { class: 'hint', text: 'Key assignment is not available in this window.' }));

      refs.status = el('p', { class: 'hint mx-status', id: 'mxStatus', role: 'status', 'aria-live': 'polite' });
      root.append(...[refs.exp, lighting, perkey, keyboard, tft, refs.status].filter(Boolean));
      refs.sections = { lighting, perkey, keyboard, tft };
    }

    /**
     * Apply on the Lighting page. An effect this app draws (the F75 HE's Snake) keeps writing colours to the keyboard while it runs, which no
     * firmware effect does and which has not been tried on a real F75 HE, so the first time on a real keyboard the person is told and says go on.
     */
    function applyLighting() {
      const e = MX.effect(max.lighting.mode);
      if (e && e.soft && !max.demo && !max.softAck) {
        const ok = window.confirm(`${e.name} is drawn by this app, not by the keyboard. While it runs, the app sends the keyboard a new set of key colours many times a second, and it stops when the app is closed or the keyboard is unplugged.\n\nThis has not been tried on a real ${FAM.name} yet, and it is not known whether the keyboard keeps every update in its permanent memory. Start it?`);
        if (!ok) return;
        max.ackSoft();
      }
      return run(max.applyLighting());
    }

    async function run(promise) {
      const r = await promise;
      if (r.ok) toast(r.confirmed ? 'Applied to the keyboard.' : 'Sent to the keyboard.', 'ok');
      else toast(r.error, 'bad', 7000);
      render();
    }

    // ------------------------------------------------------------------ the effect cards' little keyboards

    const canAnimate = () => (ctx.animate ? !!ctx.animate() : !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches));
    const fxState = () => {
      const l = max.lighting;
      return { rgb: l.rgb, colorful: l.colorful, direction: FAM.fxDir(l.direction), speed: l.speed };
    };
    // What a card's little keyboard is drawn with. The F75 HE's cards are colourful like the F75 screen's: an effect that always runs in
    // several colours is drawn that way whatever single colour was last chosen, and one that can run in either is drawn in multicolour
    // unless it is the running effect (that card shows the real light), Static (its card is the chosen colour) or Off (dark).
    const cardState = (entry) => {
      const st = { ...fxState(), spread: true }; // spread: a card whose effect shows one colour over the whole board is drawn as a rainbow across the keys (max-fx.js draw)
      if (!FAM.colourCards) return st;
      const e = entry.e;
      if (e.mode === 0 || e.mode === 1) return st;
      if (e.color === false) return { ...st, colorful: true };
      return e.mode === max.lighting.mode ? st : { ...st, colorful: true };
    };
    const drawFx = (entry, t) => FX && FX.draw(entry.c, FAM.fxMode(entry.e.mode), t, cardState(entry));

    // Hovering a card plays its effect in its picture, as on the F75 screen.
    function bindFxHover(entry) {
      const run = (now) => {
        if (!entry.t0) entry.t0 = now;
        drawFx(entry, FX.stillTime(FAM.fxMode(entry.e.mode)) + (now - entry.t0) / 1000);
        entry.raf = requestAnimationFrame(run);
      };
      const stop = () => {
        if (!entry.hot) return;
        cancelAnimationFrame(entry.raf);
        entry.hot = false;
        drawFx(entry);
      };
      entry.b.addEventListener('pointerenter', () => {
        if (!FX || !canAnimate() || entry.e.mode === 0) return;
        entry.hot = true;
        entry.t0 = 0;
        entry.raf = requestAnimationFrame(run);
      });
      entry.b.addEventListener('pointerleave', stop);
      entry.b.addEventListener('blur', stop);
    }

    // The chosen effect keeps playing in its own card (the loop ends when the page is left or hidden; render() starts it again).
    let fxRaf = 0;
    let fxLast = 0;
    function fxLoop(now) {
      fxRaf = 0;
      if (!active || tab !== 'lighting' || (ctx.shown && !ctx.shown())) return;
      fxRaf = requestAnimationFrame(fxLoop);
      if (document.hidden || !canAnimate() || now - fxLast < 48) return;
      const entry = refs.fx.get(max.lighting.mode);
      if (!entry || entry.hot || entry.e.mode < 2) return;
      fxLast = now;
      drawFx(entry, FX.stillTime(FAM.fxMode(entry.e.mode)) + now / 1000);
    }
    function kickFx() {
      if (FX && !fxRaf && active && tab === 'lighting') fxRaf = requestAnimationFrame(fxLoop);
    }

    // ------------------------------------------------------------------ the keyboard picture (the F75 window's canvas)
    // The window's tint needs nothing here: the picture reports the average light of what it draws, every frame, and the app tints the
    // window with it (app.js setGlow), for this keyboard as for the F75. Static is its one colour, Per-key is the painted keys, and a moving
    // effect walks the window through its colours as it plays.

    /** Picture: a still image, nothing moves. The app decides (it is the Live / Picture switch, and key editing is always live). */
    const stillPicture = () => (ctx.pictureOnly ? ctx.pictureOnly() : (ctx.getView ? ctx.getView() : 'live') === 'picture');

    // ------------------------------------------------------------------ drawing

    const setSeg = (box, index) => {
      box.style.setProperty('--i', Math.max(0, index));
      for (const b of box.querySelectorAll('.seg-btn')) b.setAttribute('aria-checked', Number(b.dataset.v) === index ? 'true' : 'false');
    };

    /** Redraws the Colour section of the Per-key card from the paint state. keepHex leaves the hex box alone (so typing is not rewritten). */
    function syncPaint({ keepHex = false } = {}) {
      if (pk.paint !== 'gradient') pk.stop = 'a';
      $('#mxPkCard').dataset.paint = pk.paint;
      refs.paintSeg.style.setProperty('--i', PAINTS.indexOf(pk.paint));
      for (const b of refs.paintSeg.children) b.setAttribute('aria-checked', b.dataset.paint === pk.paint ? 'true' : 'false');
      for (const [which, btn] of [['a', refs.stopA], ['b', refs.stopB]]) {
        btn.style.setProperty('--pk-c', pk[which]);
        btn.setAttribute('aria-pressed', pk.stop === which ? 'true' : 'false');
      }
      const cols = [];
      if (pk.paint === 'rainbow') for (let i = 0; i <= 10; i++) cols.push(hexOf(hue((i / 10) * 306)));
      else cols.push(pk.a, pk.b);
      refs.pkBar.style.background = `linear-gradient(90deg, ${cols.join(', ')})`;
      refs.dirSeg.style.setProperty('--i', DIRS.indexOf(pk.dir));
      for (const b of refs.dirSeg.children) b.setAttribute('aria-checked', b.dataset.dir === pk.dir ? 'true' : 'false');
      for (const b of refs.presets.children) b.setAttribute('aria-pressed', pk.paint === 'gradient' && b.dataset.a === pk.a && b.dataset.b === pk.b ? 'true' : 'false');
      $('#mxPkEditing').textContent = pk.paint === 'gradient' ? `Editing the ${pk.stop === 'a' ? 'start' : 'end'} colour` : '';
      const cur = pk[pk.stop];
      refs.pkInput.value = cur;
      if (!keepHex) {
        refs.pkHex.value = cur;
        refs.pkHex.removeAttribute('aria-invalid');
      }
    }

    /** The Tool column, the hints and which buttons can be pressed. */
    function renderPerkey() {
      $('#mxSelCount').textContent = `${sel.size} ${sel.size === 1 ? 'key' : 'keys'} selected`;
      refs.tool.style.setProperty('--i', pk.tool === 'brush' ? 1 : 0);
      for (const b of refs.tool.children) b.setAttribute('aria-checked', b.dataset.tool === pk.tool ? 'true' : 'false');
      const imgMode = pk.paint === 'image';
      const withWhat = pk.paint === 'gradient' ? 'the gradient below (each key gets the colour for its place)' : pk.paint === 'rainbow' ? 'the rainbow below (each key gets the colour for its place)' : imgMode ? 'the picture on the right (each key gets the colour of the part of the picture under it)' : 'the colour below';
      if (IMG) IMG.refresh();
      $('#mxToolHint').textContent = imgMode && !imageReady()
        ? 'Choose a picture first. Moving the frame over it then colours the whole keyboard.'
        : pk.tool === 'brush'
          ? `Click or drag across the keys above to paint them with ${withWhat}.`
          : `Click or drag across the keys above to select them, then press Paint selected${pk.paint === 'solid' || imgMode ? '' : ` (the ${pk.paint} fits those keys)`}.`;
      const note = max.cable
        ? 'Painting only changes the picture. Press Apply to keyboard to write it and switch the keyboard to its user-defined lighting.'
        : max.dongle
          ? FAM.perkeyOverDongle
            ? 'Painting only changes the picture. Over 2.4G the colours go in 21 small pieces, which is the least tried way: the USB-C cable is the safer one.'
            : 'Per-key colours need the USB-C cable: the 2.4G dongle only carries 32 bytes at a time.'
          : '';
      $('#mxPkHint').textContent = `${max.keyColors.size} of ${LAYOUT.length} keys lit. ${note}`.trim();
      refs.paintSel.disabled = sel.size === 0 || (imgMode && !imageReady());
      refs.fillAll.disabled = imgMode && !imageReady();
      refs.selNone.disabled = sel.size === 0;
    }
    function refreshPerkey() {
      paintStage();
      renderPerkey();
    }

    // ------------------------------------------------------------------ the keyboard picture (the F75 screen's stage)

    /**
     * What each key shows on the picture, as the function the shared preview calls for every key and frame (state.paint): the painted
     * colours on the Per-key page, the one colour of the Static effect, and, for the moving effects, the same drawing the effect's card
     * plays (max-fx.js), as the F75 screen's picture plays its effects. The keyboard keeps these effects to itself and the app cannot
     * read them back, so this is the app's picture of what the effect does, not a capture of the real thing (the note under the effects
     * says so). `t` is the picture's own clock in seconds; while the picture is still (Picture, animations off) `eff.animating` is false
     * and the effect shows its still moment. A key you press on your own keyboard lights too, with the effects that answer key presses.
     */
    function makePaint() {
      if (tab === 'perkey' || keysTab()) return (k) => max.keyColors.get(k.led) || null; // painting and key assignment always show the painted colours
      const music = window.AulaMusicFx && window.AulaMusicFx.paint ? window.AulaMusicFx.paint() : null;
      if (music) return music; // Music rhythm is running: the picture shows what it sends the keyboard
      const l = max.lighting;
      if (!max.present || l.mode === 0) return null;
      if (l.mode === 1 && !l.colorful) {
        const rgb = l.rgb;
        return () => rgb;
      }
      if (!FX) return null;
      const m = FAM.fxMode(l.mode);
      const reactive = !!(MX.effect(l.mode) || {}).reactive;
      const st = { ...fxState(), layout: LAYOUT }; // the effects that follow a path through the keys (the Snake) walk this picture's own keys
      return (k, t, eff) => {
        const mk = BYLED.get(k.led);
        const c = mk ? FX.lit(m, mk, eff.animating ? FX.stillTime(m) + t : undefined, st) : null;
        const g = reactive && eff.animating ? eff.pressed(k.led, t) : 0;
        if (g < 0.03) return c;
        const real = st.colorful ? hue((k.led * 53) % 360).map((v) => Math.round(v * g)) : st.rgb.map((v) => Math.round(v * g));
        return !c || real[0] + real[1] + real[2] > c[0] + c[1] + c[2] ? real : c;
      };
    }

    /** How much of full strength the picture's light is drawn at: the brightness level as a share of the keyboard's levels (1 / levels .. 1). */
    function brightShare() {
      const n = Math.max(1, FAM.brightLevels);
      const v = Number(max.lighting.brightness);
      return Number.isFinite(v) ? Math.min(1, Math.max(1 / n, v / n)) : 1;
    }

    const musicLive = () => !!(window.AulaMusicFx && window.AulaMusicFx.paint && window.AulaMusicFx.paint());
    const NO_KEYS = new Set();
    /** The state the shared picture is drawn from (what app.js previewState() gives for the F75): this keyboard's lighting, as `paint`. */
    function previewState() {
      const perkey = tab === 'perkey';
      const keys = keysTab(); // key assignment: the board is drawn flat with what each key does written on it
      return {
        mode: 0, // the F75's own effect numbers do not apply: `paint` says what each key shows
        speed: 2,
        colorIndex: 7,
        palette: [],
        colors: null,
        legends: keys ? KUI.legends() : null,
        brightness: brightShare() * 4, // the picture's scale is 0..4 whatever the keyboard offers
        dim: !stillPicture() && !perkey && !keys && !musicLive() && (!max.present || max.lighting.mode === 0), // Live: dark while the lights are off. Picture shows what it has
        selection: perkey ? sel : keys ? KUI.selection() : NO_KEYS,
        paint: makePaint(),
      };
    }

    /** Gives the shared picture this keyboard's layout, how it is drawn (flat while painting) and what each key shows. */
    function syncStage() {
      const view = getView();
      if (!view) return;
      if (ctx.stage) ctx.stage(LAYOUT_ID);
      view.opts.flat = tab === 'perkey' || keysTab();
      view.setState(previewState());
    }

    // Click or drag on the picture: Select adds (or, starting on a picked key, removes) keys; Brush paints them. The picture's pointer
    // is the F75's (preview.js); it asks `picking()` whether it is a brush right now and reports each key it crosses to `pick()`.
    const touch = (led) => {
      if (led === null || led === undefined) return;
      if (drag === 'brush') paintLeds([led]);
      else {
        if (drag === 'add') sel.add(led);
        else sel.delete(led);
        refreshPerkey();
      }
    };
    const picking = () => active && (tab === 'perkey' || keysTab());
    function pick(k, e, phase) {
      if (keysTab()) {
        // key assignment: a click picks the key whose card is edited; nothing is dragged
        if (phase === 'down' && k && !max.busy) KUI.pick(k);
        return;
      }
      if (!picking()) return;
      if (phase === 'up') {
        drag = null;
        return;
      }
      if (phase === 'down') {
        if (!k) {
          if (pk.tool === 'select' && sel.size) {
            sel.clear();
            refreshPerkey();
          }
          return;
        }
        drag = pk.tool === 'brush' ? 'brush' : sel.has(k.led) ? 'del' : 'add';
        touch(k.led);
        return;
      }
      if (phase === 'move' && k && drag) touch(k.led);
    }

    function paintStage() {
      syncStage();

      // the chips along the foot of the picture and the Live / Picture switch: the same ones the F75 screen has
      const $$ = (sel) => document.querySelector(sel);
      const l = max.lighting;
      const e = MX.effect(l.mode);
      const perkey = tab === 'perkey';
      const link = max.present ? [max.cable ? 'USB-C' : null, max.dongle ? '2.4G' : null].filter(Boolean).join(' + ') : 'Not found';
      const set = (sel, text) => { const n = $$(`${sel} b`); if (n) n.textContent = text; };
      set('#sbModel', FAM.model);
      set('#sbLink', link);
      if ($$('#sbLink')) $$('#sbLink').dataset.s = max.present ? 'ok' : 'bad';
      if ($$('#sbTx')) $$('#sbTx').hidden = true;
      const fx = $$('#sbFx');
      if (fx) {
        fx.hidden = !perkey && !e;
        set('#sbFx', perkey ? 'Per-key' : e ? e.name : '');
      }
      const sw = $$('#sbColor');
      if (sw) {
        const showColour = !perkey && !!e && e.color;
        sw.hidden = !showColour;
        if (showColour) {
          sw.querySelector('.sb-sw').style.background = l.colorful ? 'conic-gradient(#f33, #fa0, #ee0, #3d6, #0cf, #55f, #b4f, #f3a, #f33)' : hexOf(l.rgb);
          sw.querySelector('b').textContent = l.colorful ? 'Multicolour' : hexOf(l.rgb).toUpperCase();
        }
      }
      const sp = $$('#sbSpeed');
      if (sp) {
        sp.hidden = perkey || !e || l.mode === 0 || l.mode === 1;
        set('#sbSpeed', `Speed ${l.speed}/5`);
      }
      const br = $$('#sbBright');
      if (br) {
        br.hidden = !perkey && l.mode === 0;
        set('#sbBright', `Brightness ${l.brightness}/${FAM.brightLevels}`);
      }
      // The Live / Picture switch is the app's (it hides it while painting, presses the right button and sets the stage to Picture, app.js
      // renderStageView); only the dot beside it is this keyboard's: lit while its lights are on.
      const sv = $$('#stageView');
      if (sv) sv.dataset.live = stillPicture() ? 'pic' : !max.present || l.mode === 0 ? 'off' : 'on';
    }

    /** The F75 HE's Keyboard page: what the keyboard said about itself (nothing is invented: unread things say so). */
    function renderInfo() {
      const i = max.info;
      const set = (id, text) => {
        const n = $s(id);
        if (n) n.textContent = text;
      };
      const hex4 = (v) => v.toString(16).padStart(4, '0');
      set('#mxInfoModel', max.present ? `${FAM.model}${max.demo ? ' (demo)' : ''}` : 'Not found');
      set('#mxInfoLink', max.present ? [max.cable ? 'USB-C' : null, max.dongle ? '2.4G dongle' : null].filter(Boolean).join(' + ') : 'Not found');
      set('#mxInfoIds', i ? `${hex4(i.vid)}:${hex4(i.pid)}` : 'Not read yet');
      set('#mxInfoFw', i ? i.version || 'Not reported' : 'Not read yet');
      const p = batteryPercent();
      set('#mxInfoBat', p !== null ? `${p}%${max.battery.charging ? ', charging' : ''}` : max.dongle && max.cable ? 'Not shown while the cable is plugged in' : max.dongle ? 'No reading' : 'Needs the 2.4G dongle');
      set('#mxInfoSrc', max.fromKeyboard ? 'Read from the keyboard' : max.present ? 'What this app last sent (not read yet)' : '—');
    }

    // What the lights-on sweep needs to remember to know when to play: the effect that was showing and whether the view was Picture.
    let lastMode = null;
    let lastPic = null;
    /**
     * The picture's lights sweep on from left to right when the keyboard is first shown (slowly), and again, quickly, when the effect
     * changes on the Lighting page or Live comes back after Picture: the cues the F75 screen has. Called before the keys are painted, so
     * the sweep's first moment is what gets painted.
     */
    function motionCue(l) {
      const view = getView();
      if (!view) return;
      const pic = stillPicture();
      if (lastMode === null) view.playIntro(false);
      else if ((l.mode !== lastMode && tab === 'lighting') || (lastPic && !pic)) view.playIntro(true);
      lastMode = l.mode;
      lastPic = pic;
    }

    function render() {
      if (!active) return;
      const l = max.lighting;
      const e = MX.effect(l.mode);
      for (const [name, node] of Object.entries(refs.sections)) node.hidden = name !== tab;
      motionCue(l);

      // lighting
      const animating = canAnimate();
      for (const [mode, entry] of refs.fx) {
        const on = mode === l.mode;
        entry.b.setAttribute('aria-checked', on ? 'true' : 'false');
        if (!entry.hot && !(on && animating && mode > 1)) drawFx(entry);
      }
      kickFx();
      $('#mxEffName').textContent = e ? e.name : '';
      $('#mxEffDesc').textContent = e ? EFFECT_INFO[e.mode] || '' : '';
      const chips = $('#mxEffChips');
      chips.textContent = '';
      if (e && e.mode !== 0) {
        chips.append(el('span', { class: 'chip accent', text: effectTag(e) }));
        chips.append(el('span', { class: 'chip', text: e.mode === 1 ? 'Fixed speed' : 'Adjustable speed' }));
        if (e.direction) chips.append(el('span', { class: 'chip', text: 'Adjustable direction' }));
        chips.append(e.soft ? el('span', { class: 'chip', text: 'Runs while the app is open' }) : el('span', { class: 'chip mono', text: `Mode ${e.mode}` }));
      }
      $('#mxEffNote').textContent = e && e.mode === 0
        ? 'All lighting is switched off.'
        : e && e.soft
          ? (max.animating
              ? `${e.name} is running. To stop it, choose another effect and press Apply to keyboard. Changes to speed, colour or direction take effect when you press Apply again.`
              : `${e.name} is drawn by this app, not by the keyboard: it runs only while the app is open. Press Apply to keyboard to start it. It takes over the keyboard’s per-key colours while it runs; Apply on the Per-key page puts yours back.`)
          : FAM.fxNote;
      refs.bright.value = String(l.brightness);
      refs.bright.style.setProperty('--pf', (l.brightness - 1) / Math.max(1, FAM.brightLevels - 1));
      refs.bright.setAttribute('aria-valuetext', `Level ${l.brightness} of ${FAM.brightLevels}`);
      setSeg(refs.speed, l.speed - 1);
      setSeg(refs.dir, l.direction);
      $('#mxValBright').textContent = `Level ${l.brightness} of ${FAM.brightLevels}`;
      $('#mxValSpeed').textContent = `Level ${l.speed} of 5`;
      for (const [id, n] of [['#mxMeterBright', l.brightness], ['#mxMeterSpeed', l.speed]]) [...$(id).children].forEach((tick, i) => tick.classList.toggle('on', i < n));
      $('#mxValDir').textContent = MX.DIRECTIONS[l.direction] || '';
      $('#mxValColour').textContent = l.colorful ? 'Multicolour' : hexOf(l.rgb).toUpperCase();
      const off = l.mode === 0;
      $('#mxBrightField').hidden = off;
      $('#mxSpeedField').hidden = off || l.mode === 1;
      $('#mxDirField').hidden = !(e && e.direction);
      $('#mxColourField').hidden = !(e && e.color);
      for (const sw of refs.swatches.children) {
        const hit = sw.dataset.hex === 'rainbow' ? l.colorful : !l.colorful && sw.dataset.hex === hexOf(l.rgb).toLowerCase();
        sw.setAttribute('aria-checked', hit ? 'true' : 'false');
      }
      refs.light.input.value = hexOf(l.rgb);
      if (document.activeElement !== refs.light.text) refs.light.text.value = hexOf(l.rgb);
      refs.light.input.closest('.color-edit').hidden = l.colorful;
      const hint = $('#mxColourHint');
      hint.hidden = !l.colorful;
      hint.textContent = l.colorful ? 'Multicolour is on, so the keyboard uses its own palette.' : '';

      // per-key, and the keyboard picture at the top
      paintStage();
      syncPaint({ keepHex: document.activeElement === refs.pkHex });
      renderPerkey();

      // keyboard
      if (FAM.hasSettings) {
        const s = max.settings;
        setSeg(refs.resp, s.response - 1);
        $s('#mxRespVal').textContent = `Level ${s.response} of 5`;
        $s('#mxRespNote').textContent = `${MX.RESPONSE_NOTES[s.response]} Raise it if keys double-type.`;
        refs.sleep.value = String(s.sleep);
        for (const k of ['winLock', 'altF4Lock', 'altTabLock', 'fnSwitch']) refs[k].setAttribute('aria-checked', s[k] ? 'true' : 'false');
      } else renderInfo();

      if (KUI) KUI.render();

      // apply buttons and the status line
      const free = can();
      refs.applyL.disabled = !free;
      if (refs.applyS) refs.applyS.disabled = !free;
      if (refs.readBtn) refs.readBtn.disabled = !free;
      refs.applyK.disabled = !free || (!max.cable && !FAM.perkeyOverDongle);
      for (const b of [refs.applyL, refs.applyK, refs.applyS]) if (b) b.querySelector('.lbl').textContent = max.busy ? 'Applying…' : 'Apply to keyboard';
      if (refs.readBtn) refs.readBtn.querySelector('.lbl').textContent = max.busy ? 'Reading…' : 'Read from keyboard';
      const r = max.last;
      refs.status.dataset.s = r ? (r.ok ? 'ok' : 'bad') : '';
      refs.status.textContent = !max.present
        ? 'Looking for the keyboard. Plug in the USB-C cable or the 2.4G dongle.'
        : r ? (r.ok ? `${r.name[0].toUpperCase()}${r.name.slice(1)}: ${r.note || 'done.'}` : `${r.name[0].toUpperCase()}${r.name.slice(1)} failed: ${r.error}`) : '';
      paintTop();
    }

    /**
     * The battery level worth showing, or null. It is read through the 2.4G dongle. On the F75 HE the dongle has nothing behind it
     * while the cable is plugged in (the keyboard runs wired), so a level kept from before is not shown then.
     */
    function batteryPercent() {
      const p = max.battery.percent;
      if (p === null || !max.dongle) return null;
      if (FAM.readBack && max.cable && !max.demo) return null;
      return p;
    }

    // The header is shared with the F75 screen: connection chip and battery chip.
    function paintTop() {
      if (!active) return;
      const $$ = (id) => document.getElementById(id);
      const text = max.present ? `${FAM.name}, ${max.label}` : 'No keyboard found';
      if ($$('connText')) $$('connText').textContent = text;
      if ($$('connDot')) $$('connDot').dataset.s = max.present ? 'ok' : 'bad';
      const p = batteryPercent();
      if ($$('batChipText')) $$('batChipText').textContent = p !== null ? `${p}%` : 'No reading';
      if ($$('batChip')) {
        $$('batChip').dataset.chg = FAM.readBack && p !== null && max.battery.charging ? '1' : '';
        $$('batChip').dataset.unk = '';
        $$('batChip').dataset.wide = p === null ? '1' : '';
        $$('batChip').dataset.s = p === null ? '' : p <= 15 ? 'bad' : p < 40 ? 'warn' : 'ok';
        $$('batChip').title = max.demo ? 'Battery of the demo keyboard (simulated)' : max.dongle ? 'Battery, read through the 2.4G dongle' : 'The USB-C cable has no battery report. Use the 2.4G dongle to see the level.';
      }
      if ($$('batFill')) $$('batFill').style.width = `${p === null ? 0 : p}%`;
    }

    // ------------------------------------------------------------------ lifecycle

    async function enter({ confirmed = false } = {}) {
      if (confirmed) await max.confirmModel();
      await max.scan();
      if (!max.present) return false;
      if (!active) build(); // built when it takes the window: the other keyboard's screen shares the same panel
      active = true;
      if (ctx.stage) ctx.stage(LAYOUT_ID); // the F75 window's picture draws this keyboard's layout from now on
      shell.dataset.family = 'max'; // the F75 HE uses the Max's screen layout, so the same styles apply
      shell.dataset.kb = FAM.id;
      shell.dataset.maxView = 'max';
      root.setAttribute('aria-label', FAM.model);
      relabel(true);
      tftTab(!!screenEditor);
      root.hidden = false;
      render();
      if (ctx.onEnter) ctx.onEnter(); // the header's tab bar has changed: the app draws it again
      if (screenCard) screenCard.start(); // reads what is playing for as long as this screen is open
      // The F75 HE can be read: start from what the keyboard holds rather than from what the app last sent.
      if (FAM.readBack) max.sync().then(() => max.pollBattery()).then(render).catch(() => {});
      else max.pollBattery().then(render);
      return true;
    }

    /** The simulated keyboard (Start screen, "Demo F75 Max" / "Demo F75 HE"): every page works, nothing reaches real hardware. */
    async function enterDemo() {
      if (active && max.demo) return true;
      if (active) leave(); // a real keyboard on screen is let go first
      await max.enterDemo();
      return enter();
    }

    /** Takes this screen's pieces out of the shared panel and the picture (the next keyboard builds its own). */
    function unbuild() {
      if (KUI) {
        KUI.clearPending();
        KUI.ka.reset();
        KUI = null;
      }
      clearTimeout(kuiTimer);
      kuiTimer = 0;
      if (screenEditor) {
        screenEditor.stop();
        screenEditor = null;
      }
      if (screenCard) {
        screenCard.stop();
        screenCard = null;
      }
      if (window.AulaMusicFx && window.AulaMusicFx.detach) window.AulaMusicFx.detach(); // its card goes back to the F75 page, not away with this one
      root.textContent = '';
      if (refs.settings) refs.settings.remove(); // the keyboard's section of Settings > Keyboard goes with it
      for (const k of Object.keys(refs)) delete refs[k];
    }

    function leave() {
      if (!active) return;
      active = false;
      lastMode = lastPic = null; // the next keyboard's first picture sweeps on again
      if (ctx.glow) ctx.glow([0, 0, 0], true); // back to the default light blue until the F75 preview (or the next keyboard) sets its own
      if (ctx.stage) ctx.stage(null); // and back to the F75's
      shell.dataset.family = '';
      shell.dataset.kb = '';
      shell.dataset.maxView = '';
      relabel(false);
      tftTab(false);
      root.hidden = true;
      unbuild();
      max.disconnect();
      if (ctx.onLeave) ctx.onLeave();
    }

    // The header's tab bar is shared: while an F75 Max or F75 HE is connected its "Keys" tab is that keyboard's Keyboard section.
    // The tabs are icons now, so the relabel changes the tab's name (tooltip and screen-reader label), not its text.
    let savedKeysLabel = null;
    function relabel(on) {
      const k = document.getElementById('tab-keys');
      if (!k) return;
      if (on) {
        if (savedKeysLabel === null) savedKeysLabel = { label: k.getAttribute('aria-label'), title: k.title };
        k.setAttribute('aria-label', 'Keyboard');
        k.title = 'Keyboard';
      } else if (savedKeysLabel !== null) {
        if (savedKeysLabel.label !== null) k.setAttribute('aria-label', savedKeysLabel.label);
        k.title = savedKeysLabel.title;
        savedKeysLabel = null;
      }
    }

    /** The header's "TFT Editor" tab: the F75 Max's screen editor, so it is there only while an F75 Max is on screen (not for the F75 HE or any other keyboard). */
    function tftTab(on) {
      const t = document.getElementById('tab-tft');
      if (t) t.hidden = !on;
    }

    /** The app's tab → the Max section it stands for, or null for the app's own panels (Settings). */
    const SECTION = { lighting: 'lighting', perkey: 'perkey', keys: 'keyboard', tft: 'tft' };
    function show(appTab) {
      const sec = SECTION[appTab] || null;
      if (sec) tab = sec;
      shell.dataset.maxView = sec ? 'max' : 'app';
      render();
    }

    /** Looks for the keyboard now and then (the page has no plug events for interfaces it has not opened). */
    let timer = 0;
    let batteryTimer = 0;
    // Out of focus (a game in front, or hidden in the tray): nothing is sent to the keyboard, apart from a battery read
    // every AWAY_MS. Coming back to the window looks again within a tick.
    const AWAY_MS = 10 * 60 * 1000;
    let awaySince = 0;
    let lastAway = 0;
    const offFocus = () => {
      try {
        return !!ctx.isAway && !!ctx.isAway();
      } catch (_) {
        return false;
      }
    };
    /** 0 = not away, 1 = away, ask nothing, 2 = away and the slow battery read is due. */
    function away() {
      if (!offFocus()) {
        awaySince = 0;
        return 0;
      }
      const now = Date.now();
      if (!awaySince) {
        awaySince = now;
        lastAway = now;
        return 1;
      }
      if (now - lastAway >= AWAY_MS) {
        lastAway = now;
        return 2;
      }
      return 1;
    }
    // Computer left alone: the keyboard's own sleep timer counts from the last thing that happens to it, and a battery read every
    // 15 s keeps it awake. Same rule as the F75 window (engine.js, _quiet): after QUIET_AFTER_S seconds without keyboard or mouse input
    // on the computer the battery is read only every QUIET_MS, and someone touching the computer picks the 15 s reads up again at once.
    // Never for the demo keyboard, and not when the page cannot tell how long the computer has been idle.
    const QUIET_AFTER_S = 20;
    const QUIET_MS = 5 * 60 * 1000;
    let quietSince = 0;
    let lastQuiet = 0;
    async function quiet() {
      if (!ctx.idleSeconds || max.demo) return false;
      let idle = 0;
      try {
        idle = Number(await ctx.idleSeconds());
      } catch (_) {
        return false;
      }
      if (!(idle >= QUIET_AFTER_S)) {
        quietSince = 0;
        return false;
      }
      const now = Date.now();
      if (!quietSince) {
        quietSince = now;
        lastQuiet = now;
        return true;
      }
      if (now - lastQuiet >= QUIET_MS) {
        lastQuiet = now;
        return false;
      }
      return true;
    }
    /** The 15 s battery read: skipped out of focus (away() has its own slow read) and while the computer sits idle. */
    async function batteryTick() {
      if (!active || !max.dongle || offFocus()) return;
      if (await quiet()) return;
      if (!active || !max.dongle || offFocus()) return; // things can change while the idle time was being asked
      await max.pollBattery().then(render);
    }
    async function tick() {
      const a = away();
      if (a) {
        if (a === 2 && active && max.dongle) max.pollBattery().then(render).catch(() => {});
        return;
      }
      const had = max.present;
      const found = await max.scan();
      if (active) {
        missed = found ? 0 : missed + 1;
        if (missed >= 2) leave();
        else render();
      } else if (found && !ctx.busyElsewhere()) {
        await enter();
      } else if (had !== found) {
        ctx.onPresence && ctx.onPresence();
      }
    }

    function watch(ms = 2500) {
      if (timer) return;
      timer = setInterval(() => tick().catch(() => {}), ms);
      batteryTimer = setInterval(() => batteryTick().catch(() => {}), 15000);
      tick().catch(() => {});
    }

    // The data-link animation on the keyboard picture, the F75 window's own (motion.js): a send while something the person applied is on the
    // wire, a read for the quiet jobs (the battery poll), then the short done / failed flash.
    const link = (kind, text) => ctx.link && ctx.link(kind, text);
    let linkQuiet = null; // the kind of job the animation is showing: true for a read, false for a send, null for none
    max.on('busy', () => {
      const job = max.job;
      if (max.busy && job) {
        linkQuiet = !!job.quiet;
        link(linkQuiet ? 'rx' : 'tx', linkQuiet ? (job.name === 'read keys' ? 'Reading keys' : 'Reading battery') : job.name === 'read' ? 'Reading' : 'Sending');
      } else if (!max.busy && linkQuiet !== null) {
        if (linkQuiet) link(''); // a send is followed by its 'result', which flashes done or failed
        linkQuiet = null;
      }
    });
    max.on('result', () => {
      const r = max.last;
      if (r) link(r.ok ? 'ok' : 'bad', r.ok ? (r.name === 'read' ? 'Read' : 'Sent') : 'Failed');
    });
    max.on('change', render);
    max.on('presence', render);
    max.on('busy', render);
    if (max.animating !== undefined) max.on('animation', render); // the F75 HE's Snake starting or stopping
    max.on('battery', render);

    return {
      family: FAM.id,
      max,
      active: () => active,
      enter,
      enterDemo,
      leave,
      watch,
      render,
      paintTop,
      show,
      picking,
      pick,
      previewState,
      refresh: async () => {
        await max.scan();
        if (max.dongle) await max.pollBattery();
        render();
      },
      stop: () => {
        clearInterval(timer);
        clearInterval(batteryTimer);
        timer = batteryTimer = 0;
      },
    };
  }

  /**
   * The screen for every keyboard family here, as one thing for the app: at most one of them is on screen, and the others
   * are not started while it is. `max` is the session of the keyboard on screen (or the F75 Max's, when none is).
   */
  function create(ctx) {
    const inst = [];
    const others = (me) => inst.some((u) => u !== me && u.active());
    for (const fam of Object.values(FAMILIES)) {
      if (!fam.api) continue;
      let me = null;
      me = createFamily({ ...ctx, busyElsewhere: () => ctx.busyElsewhere() || others(me) }, fam);
      if (me) inst.push(me);
    }
    if (!inst.length) return null;
    const current = () => inst.find((u) => u.active()) || null;
    const by = (id) => inst.find((u) => u.family === id) || null;
    return {
      get max() {
        return (current() || inst[0]).max;
      },
      sessions: inst.map((u) => u.max),
      families: inst.map((u) => u.family),
      session: (id) => (by(id) ? by(id).max : null),
      family: () => (current() ? current().family : null),
      active: () => !!current(),
      async enter({ family = 'max', confirmed = false } = {}) {
        const u = by(family);
        if (!u) return false;
        for (const o of inst) if (o !== u) o.leave();
        return u.enter({ confirmed });
      },
      async enterDemo(family = 'max') {
        const u = by(family);
        if (!u) return false;
        for (const o of inst) if (o !== u) o.leave();
        return u.enterDemo();
      },
      leave: () => inst.forEach((u) => u.leave()),
      watch: (ms) => inst.forEach((u) => u.watch(ms)),
      stop: () => inst.forEach((u) => u.stop()),
      render: () => current() && current().render(),
      paintTop: () => current() && current().paintTop(),
      show: (appTab) => current() && current().show(appTab),
      picking: () => !!current() && current().picking(),
      pick: (k, e, phase) => current() && current().pick(k, e, phase),
      refresh: () => (current() ? current().refresh() : Promise.resolve()),
    };
  }

  window.AulaMaxUI = { create, FAMILIES };
})();
