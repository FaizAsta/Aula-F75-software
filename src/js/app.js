(() => {
  'use strict';

  const P = window.AulaProtocol;
  const L = window.AulaLayout;
  const V = window.AulaPreview;
  const W = window.AulaWebHID;
  const E = window.AulaEngine;
  const M = window.AulaMock;
  const T = window.AulaTheme || null; // theme.js, loaded in <head>
  const BG = window.AulaBg; // background.js: the custom background picture
  const G = window.AulaGlass || null; // glass.js, loaded in <head>: the Liquid glass style
  const SP = window.AulaStylePick || null; // stylepick.js: the "Which UI do you want to use?" question after Start
  const LP = window.AulaLangPick || null; // langpick.js: the "Choose your language" question that comes before it on a first install
  const host = window.aulaHost || null;
  const B = window.AulaBattery; // battery.js: estimates, hourly bars, stretch since the last charge
  const MO = window.AulaMotion || null; // motion.js: ripples, button tasks and the data-link animation (optional)
  const DS = window.AulaDragSeg || null; // dragseg.js: hold and drag on the tab bar and the level selectors (optional)

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null) n.append(c);
    return n;
  };

  // ------------------------------------------------------------------ prefs

  // Everything the app remembers goes through `store`. In the desktop app it lives in a file in the user's data folder
  // (written immediately, so a restart cannot lose it); in a plain browser tab it falls back to localStorage.
  // Data an older version left in localStorage is picked up the first time it is read.
  // The live picture on the "Which UI do you want to use?" cards (boot.js sets AULA_PREVIEW) is this same app inside an iframe. It starts
  // from the look it was given, on the demo keyboard, and keeps its settings in memory only: nothing it does reaches the real ones.
  const PV = window.AULA_PREVIEW || null;
  const store = (() => {
    if (PV) {
      const m = E.memoryStorage();
      m.setItem(
        'aula.prefs',
        JSON.stringify({ demo: true, model: 'f75', modelSet: true, styleAsked: true, theme: PV.theme, style: PV.style, blur: PV.blur, stageBgOn: PV.stageBgOn, glass: PV.glass }),
      );
      if (PV.bg) {
        m.setItem('aula.bgPreset', String(PV.bg));
        m.setItem('aula.bgOpacity', String(PV.bgOpacity != null ? PV.bgOpacity : 0.5));
      }
      return m;
    }
    let ls = null;
    try {
      localStorage.getItem('aula.probe');
      ls = localStorage;
    } catch (_) {
      ls = null;
    }
    if (!host || !host.loadMemory || !host.setMemory) {
      return ls || E.memoryStorage();
    }
    let disk = {};
    try {
      disk = host.loadMemory() || {};
    } catch (_) {
      disk = {};
    }
    return {
      getItem(k) {
        if (Object.prototype.hasOwnProperty.call(disk, k)) return disk[k];
        let v = null;
        try {
          v = ls ? ls.getItem(k) : null;
        } catch (_) {
          v = null;
        }
        if (v != null) {
          disk[k] = v;
          host.setMemory(k, v);
        }
        return v;
      },
      setItem(k, v) {
        v = String(v);
        disk[k] = v;
        host.setMemory(k, v);
      },
      removeItem(k) {
        delete disk[k];
        host.removeMemory(k);
        try {
          if (ls) ls.removeItem(k);
        } catch (_) {
          /* ignore */
        }
      },
    };
  })();

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PREF_KEY = 'aula.prefs';
  // Shown under the switch. The light is written by this app, so it needs the app to be running: hidden in the tray counts, quitting does not.
  const LOW_LIGHT_NOTE =
    'This only works while Aula Control is running in the background (hidden in the tray is fine). If the app is closed or quit, nothing watches the battery and the light will not turn red. Turn on Start with Windows in Settings > App to keep it running. Needs the 2.4G dongle or the USB-C cable. Hover the tray icon to see what the app uses right now.';
  const prefs = { demo: false, low: 20, full: true, lowLight: true, animate: !reduceMotion, tool: 'select', style: 'classic', frost: true }; // theme is decided below: theme.js knows whether this is a new install
  try {
    Object.assign(prefs, JSON.parse(store.getItem(PREF_KEY) || '{}'));
  } catch (_) {
    /* storage unavailable: defaults apply for this run */
  }
  // The pause button is gone, so an old saved "paused" state must not stick.
  prefs.animate = !reduceMotion;
  // The app always opens on Lighting. A tab saved by an older version is ignored (and dropped on the next save).
  delete prefs.tab;
  prefs.lowLight = prefs.lowLight !== false; // red breathing light on the keyboard while the battery is low: on unless the person turned it off
  prefs.frost = prefs.frost !== false; // frosted window (Settings > Theme, Classic): on unless the person turned it off
  prefs.glassFrost = prefs.glassFrost === true; // the same switch with Liquid glass: off until the person turns it on (it is a look of its own, see css/glass-frost.css)
  prefs.style = prefs.style === 'glass' ? 'glass' : 'classic'; // Settings > Theme > Style: the original look until Liquid glass is picked
  prefs.styleAsked = prefs.styleAsked === true; // has the person answered "Which UI do you want to use?" yet (asked after Start, once; see stylepick.js)
  prefs.langAsked = prefs.langAsked === true; // has the person answered "Choose your language" yet (asked after Start on a first install, before the UI question; see langpick.js)
  prefs.blur = prefs.blur !== false; // Settings > Theme > Blur (Classic only): the frosted blur is on unless the person turned it off
  document.documentElement.classList.toggle('no-blur', !prefs.blur); // lite.css does the rest
  // Settings > Theme > Keyboard background (Classic only): the card behind the keyboard picture is OFF until the person turns it on.
  // The first version of this switch was on by default and saved its choice as "stageBg", which cannot tell a choice from the default,
  // so that old key is ignored (and dropped on the next save) and the choice lives under a new one.
  delete prefs.stageBg;
  prefs.stageBgOn = prefs.stageBgOn === true;
  document.documentElement.classList.toggle('no-stage-bg', !prefs.stageBgOn); // lite.css (Classic) does the rest; Liquid glass ignores it
  if (G) prefs.glass = G.fromSaved(prefs.glass); // the four Liquid glass sliders (the old Blur glass numbers are the Default look now)
  if (G) prefs.glassTransparency = G.cleanTransparency(prefs.glassTransparency); // Customise > Transparency (0 to 100, 50 is the usual tint); saved on its own like the edge shape
  if (G) prefs.glassShape = G.cleanShape(prefs.glassShape); // Customise > Edge shape (circle or squircle); not one of the four numbers, so a look button does not change it
  delete prefs.glassType; // the old Normal / Realistic choice: Realistic is the only Liquid glass now, so the key is dropped on the next save
  // Keyboard model: decides the preview layout and which LED each key is. Unknown or missing falls back to the F75.
  // What the keyboard picture shows: 'live' (follows the keyboard, the original behaviour) or 'picture' (just the board).
  prefs.view = prefs.view === 'picture' ? 'picture' : 'live';
  if (!L.hasModel(prefs.model)) prefs.model = L.DEFAULT_MODEL;
  L.use(prefs.model);
  // The model the person had before a demo of one particular model (a card on the Demo keyboards screen) started: see startDemo. It is
  // saved with the other prefs, so a demo that is still on when the app is restarted can still put it back. Meaningless once the demo is off.
  if (!prefs.demo || !L.hasModel(prefs.modelBeforeDemo)) delete prefs.modelBeforeDemo;
  /** The model of the person's own keyboard: the one they had before a demo changed the layout, or the one in use when no demo has. */
  const ownModel = () => (prefs.demo && L.hasModel(prefs.modelBeforeDemo) ? prefs.modelBeforeDemo : prefs.model);
  /** The model a real keyboard of the F75 family is, for its picture on the Connected devices screen (layout.js deviceModel). It never follows a demo. */
  const modelFor = (name) => L.deviceModel(name, { modelSet: prefs.modelSet === true, own: ownModel() });
  // Colour theme: dark, light, or system. theme.js already applied the saved one before first paint. With nothing saved (a new install)
  // that is "system", so the app opens light on a light desktop and dark on a dark one; older settings without a theme stay dark.
  if (!['dark', 'light', 'system'].includes(prefs.theme)) prefs.theme = T ? T.pref() : 'dark';
  if (T && T.pref() !== prefs.theme) T.set(prefs.theme);
  const savePrefs = () => {
    try {
      store.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch (_) {
      /* ignore */
    }
  };

  // ----------------------------------------------------------------- session

  // Keyboards the person added by hand (custom-devices.json). The main program reads the file; the page registers the entries in its own
  // table so the scan treats them like built-in ones. Asked again at most every few seconds, so editing the file needs no restart.
  let customInfo = { devices: [], problems: [], file: '' };
  let customAt = 0;
  async function loadCustomDevices() {
    if (!host || !host.customDevices || Date.now() - customAt < 4000) return customInfo;
    customAt = Date.now();
    try {
      const r = await host.customDevices();
      if (r && Array.isArray(r.devices)) {
        P.clearCustomDevices();
        P.addDevices(r.devices);
        customInfo = { devices: r.devices, problems: r.problems || [], file: r.file || '' };
      }
    } catch (_) {
      /* the built-in keyboards still work */
    }
    return customInfo;
  }

  let demoKb = null;
  const discover = async () => {
    if (prefs.demo) {
      demoKb = demoKb || new M.MockKeyboard({ latency: 14, battery: 78, ledCount: L.requiredLeds() > 96 ? 126 : 96, layoutKeys: L.KEYS.slice() }); // key layers follow the chosen model
      return [{ io: demoKb, meta: { id: 'demo', mode: 'demo', label: 'Demo keyboard', supported: true } }];
    }
    await loadCustomDevices();
    return W.discover();
  };
  const session = new E.Session({ discover, storage: store, idleSeconds: host && host.idleSeconds ? () => host.idleSeconds() : null, isAway: () => !prefs.demo && !document.hasFocus() });

  // Key assignment (the Keys tab) lives in keys-ui.js; it gets the session, the layout and a few callbacks.
  const KUI = window.AulaKeysUI
    ? window.AulaKeysUI.create({
        session,
        L,
        MO,
        storage: store,
        toast: (m, kind, ms) => toast(m, kind, ms),
        rerender: () => scheduleRender(),
        isTab: () => tab === 'keys',
        busy: () => applying || session.restoring,
      })
    : null;

  // F75 Max (max-ui.js): its own protocol and screen. It takes over the window while an F75 Max is connected, and only
  // starts looking when nothing else is: the F75 session never talks to a Max.
  const MXU = window.AulaMaxUI
    ? window.AulaMaxUI.create({
        storage: store,
        toast: (m, kind, ms) => toast(m, kind, ms),
        busyElsewhere: () => !!prefs.demo || !!session.connected,
        isAway: () => !prefs.demo && !document.hasFocus(),
        idleSeconds: host && host.idleSeconds ? () => host.idleSeconds() : null, // seconds since the last keyboard / mouse input on the computer: the battery is read rarely while it sits idle (max-ui.js)
        getView: () => prefs.view, // the Live / Picture switch on the keyboard picture
        animate: () => !!prefs.animate && !reduceMotion, // the effect cards' little keyboards play only when animation is on
        shown: () => windowShown, // false while the window is in the tray or minimised: nothing is drawn then
        glow: (mean, force) => setGlow(mean, force), // the window takes the colour of the keyboard's light, as on the F75 screen
        link: (kind, text) => MO && MO.link(kind, text), // the data-link animation on the picture while something is sent to / read from the keyboard
        // The Max and the HE are drawn by this window's own keyboard picture (the canvas `view`): the same hover, lean, ripples, sweep, key
        // presses and Live / Picture. They only say which layout it draws (L.define in max-ui.js) and what each key shows (state.paint).
        L,
        canvasView: () => view, // looked up when used: the picture is made further down
        pictureOnly: () => pictureOnly(),
        stage: (id) => useLayout(id),
        onLeave: () => scheduleRender(),
        onEnter: () => scheduleRender(),
      })
    : null;

  let KEYMAP = new Map();
  let ALL_LEDS = [];
  const rebuildKeyCaches = () => {
    KEYMAP = new Map(L.KEYS.map((k) => [k.led, k]));
    ALL_LEDS = L.KEYS.map((k) => k.led);
  };
  rebuildKeyCaches();

  /**
   * Which layout the keyboard picture draws: a keyboard of the Max's / HE's screen names its own (`id`), null goes back to the model
   * chosen for the F75 family. The picture, its pointer effects and its loop are the same for all of them; only the keys differ.
   */
  function useLayout(id) {
    if (!L.use(id || prefs.model)) return false;
    rebuildKeyCaches();
    sel.clear();
    drag = null;
    view.hover = null;
    view.ripples = [];
    view.pressedAt.clear();
    view.resize();
    return true;
  }

  let tab = 'lighting';
  let applying = false;
  const sel = new Set();
  let drag = null;

  // ------------------------------------------------------------------ helpers

  const hexOf = (c) => P.rgbToHex(c);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return `${s} s ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  }

  function toast(msg, kind = 'info', ms = 4600) {
    const box = $('#toasts');
    while (box.children.length >= 3) box.firstChild.remove();
    const n = el('div', { class: 'toast', 'data-k': kind, text: msg });
    box.append(n);
    setTimeout(() => {
      n.classList.add('out');
      setTimeout(() => n.remove(), 280);
    }, ms);
  }

  async function saveText(name, text) {
    if (host && host.saveFile) {
      // The app side throws when the file cannot be written (a read-only folder, a full disk). Say so, instead of doing nothing.
      try {
        return await host.saveFile(name, text);
      } catch (_) {
        toast('Could not save the file. Check that the folder can be written to.', 'bad');
        return false;
      }
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = el('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
  }

  async function pickJson() {
    if (host && host.openFile) {
      try {
        return await host.openFile();
      } catch (_) {
        toast('Could not read that file.', 'bad');
        return null;
      }
    }
    return new Promise((resolve) => {
      const input = $('#bkFile');
      input.value = '';
      input.onchange = async () => {
        const f = input.files && input.files[0];
        resolve(f && f.size < 1024 * 1024 ? await f.text() : null);
      };
      input.click();
    });
  }

  // ------------------------------------------------------------------ canvas

  const canvas = $('#kb');
  const rootStyle = document.documentElement.style;
  let lastGlow = 0;
  let glowNow = [124, 214, 255];
  // --glow is the keyboard's bright colour (tints, fills). --glow-ink is the same hue for text and thin lines: unchanged
  // on the dark theme, darkened on the light one until it can be read on white.
  const applyGlowInk = () => {
    const ink = T ? T.inkFor(glowNow) : glowNow;
    rootStyle.setProperty('--glow-ink', ink.map((v) => Math.round(v)).join(' '));
  };
  applyGlowInk();

  const view = new V.KeyboardView(canvas, {
    interactive: true,
    animate: prefs.animate,
    inset: { top: 16, bottom: 38 }, // room for the status bar under the keyboard
    flat: false,
    enabled: () => (MXU && MXU.active() ? MXU.picking() : (tab === 'perkey' || tab === 'keys') && session.ready && !applying),
    onPick: (k, e, phase) => (MXU && MXU.active() ? MXU.pick(k, e, phase) : handlePick(k, e, phase)),
    onHover: () => {},
  });
  /**
   * Tints the whole window with the keyboard's colour. `mean` is the board's average light as [r, g, b] (0..255 each; a dark or
   * switched-off board is [0, 0, 0] and gives the default light blue). The F75 preview reports it every frame; the F75 Max / F75 HE
   * screen reports it from its own lighting (max-ui.js). Changes come at most every 140 ms, unless `force` is set (a change the
   * person just made), and only when the colour has really moved.
   */
  const setGlow = (mean, force = false) => {
    const now = performance.now();
    if (!force && now - lastGlow < 140) return;
    lastGlow = now;
    const m = Math.max(mean[0], mean[1], mean[2]);
    const c = m < 14 ? [124, 214, 255] : mean.map((v) => Math.min(255, (v * 255) / m));
    if (Math.abs(c[0] - glowNow[0]) + Math.abs(c[1] - glowNow[1]) + Math.abs(c[2] - glowNow[2]) < 8) return;
    glowNow = c;
    rootStyle.setProperty('--glow', c.map((v) => Math.round(v)).join(' '));
    applyGlowInk();
  };
  view.onFrameColor = (mean) => setGlow(mean);
  if (prefs.animate && prefs.view !== 'picture') view.start(); // Picture (saved from last time) is a still image: no loop

  /** Picture: only a still image of the board in the colours it has now. Key editing always needs the live board. */
  const pictureOnly = () => prefs.view === 'picture' && tab !== 'perkey' && tab !== 'keys';

  /**
   * Switches the keyboard view between live and Picture. Picture is a single still frame of the board in its current
   * light colours: the drawing loop is stopped, and the pointer effects (keys that rise, the lean, the bob, click
   * ripples), the intro sweep, key presses and the fades are all off, so nothing on it ever moves. Going back to Live
   * turns them all on again. Safe to call as often as needed; it only acts when the mode changes.
   */
  let picWas = null;
  function syncPicture() {
    const pic = pictureOnly();
    if (pic === picWas) return;
    picWas = pic;
    view.opts.animate = pic ? false : prefs.animate;
    view.opts.hoverFx = !pic;
    if (pic) {
      view.stop();
      // Drop anything half way through, so the one frame that is drawn is a clean still.
      view.ripples = [];
      view.hover = null;
      view.introAt = -1;
      view.pressedAt.clear();
      view.hm.ta = 0;
      view.hm.a = 0;
    } else if (prefs.animate) view.start();
  }
  /**
   * The real keyboard is off: asleep, unplugged, not found, or nothing read from it yet. While the app is only
   * (re)connecting or reading settings it keeps the last answer, so a sleeping keyboard that is being checked every few
   * seconds does not make the picture flash on and off.
   */
  let kbOff = true;
  const keyboardOff = () => {
    const st = session.status;
    if (!session.cur) return true;
    if (st === 'ready') kbOff = false;
    else if (['idle', 'searching', 'asleep', 'unsupported', 'error'].includes(st)) kbOff = true;
    return kbOff;
  };

  function previewState() {
    const s = session;
    if (!s.cur) {
      return { mode: 0, dim: true, brightness: 4, speed: 2, colorIndex: 7, palette: M.DEFAULT_PALETTE, colors: null, selection: sel, legends: null, paint: null };
    }
    const e = s.effect();
    const perKey = tab === 'perkey' || tab === 'keys'; // both draw the board flat, as it is typed on, in the colours painted per key
    const eff = perKey ? P.effectOf(P.MODE_CUSTOM) : e;
    const palette = e.slot >= 0 ? [0, 1, 2, 3, 4, 5, 6].map((j) => P.getPaletteColor(s.cur.rgb, e, j)) : M.DEFAULT_PALETTE;
    return {
      mode: perKey ? P.MODE_CUSTOM : e.mode,
      dim: !pictureOnly() && !perKey && keyboardOff(), // Live: dark while the real keyboard is off or asleep. Picture shows its current colours
      brightness: (P.getBrightness(s.cur.led, eff) * P.LEVEL_MAX) / s.brightMax, // the preview's scale is 0..4 whatever the keyboard offers
      speed: P.getSpeed(s.cur.led, e),
      colorIndex: P.effectiveColorIndex(s.cur.led, e),
      palette,
      colors: s.cur.colors,
      selection: tab === 'perkey' ? sel : tab === 'keys' && KUI ? KUI.selection() : new Set(),
      legends: tab === 'keys' && KUI ? KUI.legends() : null,
      paint: null, // only the F75 Max / F75 HE screen sets this: what each key shows, for keyboards with effects of their own
    };
  }

  // ------------------------------------------------------------ static UI build

  const EFFECT_LIST = [...P.EFFECTS, P.EFFECT_OFF];

  /** One line on what each effect looks like, shown under the Effect heading and as the card's tooltip. */
  const EFFECT_INFO = {
    0: 'All lighting is switched off.',
    1: 'Every key stays lit in one colour.',
    2: 'All keys fade up and down together, like a slow breath.',
    3: 'The whole board steps from one colour to the next.',
    4: 'Keys flash and fade away one after another.',
    5: 'Drops of light fall down through the board.',
    6: 'Colour rotates around the middle of the board.',
    7: 'Rings of light spread out across the keys.',
    8: 'Keys twinkle on and off at random.',
    10: 'A trail of light winds across the keys.',
    11: 'Bands of colour flow across the board.',
    12: 'Keys light up when you press them.',
    13: 'A wave of light sweeps across the board.',
    15: 'Coloured spokes spin around the board.',
    16: 'Colours flow down the board like a waterfall.',
    17: 'Colour blooms outward from the middle.',
    21: 'Shows the colours you paint in the Per-key tab.',
  };

  /** Short label for how an effect treats colour, used on the cards and as a chip. */
  function effectTag(e) {
    if (e.off) return 'Lights off';
    if (e.custom) return 'Your colours';
    if (e.mode === 12) return 'Reacts to typing';
    if (e.colorful) return 'Multicolour';
    if (e.color && e.multi) return 'Colour or multi';
    if (e.color) return 'Single colour';
    return '';
  }
  const effectButtons = new Map();

  function buildEffects() {
    const box = $('#effects');
    let n = 0;
    for (const e of EFFECT_LIST) {
      const c = el('canvas', { width: 224, height: 76, 'aria-hidden': 'true' });
      const b = el(
        'button',
        { class: 'effect', role: 'radio', 'aria-checked': 'false', type: 'button', 'data-mode': e.mode, style: `--n:${n++}`, title: EFFECT_INFO[e.mode] || '', onclick: () => session.setEffect(e.mode) },
        c,
        el('span', { class: 'effect-name' }, el('span', { text: e.name }), el('i', { class: 'live-dot', title: 'Running on the keyboard' })),
        el('span', { class: 'effect-tag', text: effectTag(e) }),
      );
      box.append(b);
      const entry = { b, c, e, hot: false };
      effectButtons.set(e.mode, entry);
      bindThumbHover(entry);
    }
  }

  // Hovering an effect plays it in its thumbnail.
  function bindThumbHover(entry) {
    let raf = 0;
    let t0 = 0;
    const run = (now) => {
      if (!t0) t0 = now;
      drawThumb(entry.c, entry.e, V.stillTime(entry.e.mode) + (now - t0) / 1000);
      raf = requestAnimationFrame(run);
    };
    const stop = () => {
      if (!entry.hot) return;
      cancelAnimationFrame(raf);
      entry.hot = false;
      drawThumb(entry.c, entry.e);
    };
    entry.b.addEventListener('pointerenter', () => {
      if (reduceMotion || !prefs.animate || entry.b.disabled || entry.e.off) return;
      entry.hot = true;
      t0 = 0;
      raf = requestAnimationFrame(run);
    });
    entry.b.addEventListener('pointerleave', stop);
    entry.b.addEventListener('blur', stop);
  }

  /**
   * Switches the keyboard model (preview layout and LED map). The firmware effects do not depend on it, so a wrong
   * choice only makes the preview and per-key painting land on the wrong keys; it never changes what is sent.
   * `manual` marks a choice the person made, which the app then stops second-guessing from the USB name.
   */
  function applyModel(id, { manual = false } = {}) {
    if (!L.hasModel(id)) return;
    if (manual) {
      prefs.modelSet = true;
      delete prefs.modelBeforeDemo; // a model picked by hand in Settings during a demo is theirs to keep: the demo ending must not undo it
    }
    prefs.model = id;
    savePrefs();
    if (L.use(id)) {
      rebuildKeyCaches();
      sel.clear();
      drag = null;
      view.hover = -1;
      if (prefs.demo) {
        // The simulated keyboard's colour block is sized for the model, so it starts again.
        demoKb = null;
        session.disconnect();
        session.connectAuto().catch(() => {});
      }
      render();
    }
  }

  // Once per connection: when the USB product name says which model this is and nobody picked one by hand, follow it.
  let modelHintFor = null;
  function suggestModel() {
    const s = session;
    if (!s.connected || prefs.demo || prefs.modelSet) return;
    const key = `${s.ifaceId}|${s.productName}`;
    if (modelHintFor === key) return;
    modelHintFor = key;
    const guess = L.guessModel(s.productName);
    if (guess && guess !== prefs.model) {
      applyModel(guess);
      toast(`Detected ${L.modelName(guess)}: preview layout switched.`, 'info');
    }
  }

  // A keyboard that reports fewer lights than the chosen layout has keys cannot be the model the layout is for.
  let fitWarnedFor = null;
  function checkModelFits() {
    const s = session;
    if (!s.ready || !s.cur || prefs.demo) return;
    const have = P.ledCount(s.cur.colors);
    const need = L.requiredLeds();
    const key = `${prefs.model}|${have}`;
    if (L.fits(have) || fitWarnedFor === key) return;
    fitWarnedFor = key;
    toast(`This keyboard has ${have} lights but the ${L.modelName(prefs.model)} layout needs ${need}. Pick the right model in Settings.`, 'warn');
  }

  function drawThumb(c, e, t) {
    const tt = t === undefined ? V.stillTime(e.mode) : t;
    const g = c.getContext('2d');
    const w = c.width;
    const h = c.height;
    g.clearRect(0, 0, w, h);
    const pad = 7;
    const sx = (w - pad * 2) / L.WIDTH;
    const sy = (h - pad * 2) / L.HEIGHT;
    const cur = session.cur;
    const palette = cur && e.slot >= 0 ? [0, 1, 2, 3, 4, 5, 6].map((j) => P.getPaletteColor(cur.rgb, e, j)) : M.DEFAULT_PALETTE;
    const st = {
      palette,
      colorIndex: cur && e.slot >= 0 ? P.effectiveColorIndex(cur.led, e) : P.MULTICOLOR,
      speed: t === undefined ? 2 : 3,
      colors: cur ? cur.colors : null,
      pressed: (led, now) => ((Math.floor((t === undefined ? 0 : now) * 3) + led * 37) % 11 === 0 ? 1 : 0),
    };
    for (const k of L.KEYS) {
      // Rainbow: the tile shows the whole RGB spread across the keys (like the F75 Max's Colourful card), not the one colour the
      // keyboard happens to be showing at that instant (red). Only the card is drawn this way; the big keyboard picture is untouched.
      const col = e.off
        ? [34, 38, 48]
        : e.mode === 3
          ? P.hsv(((k.x + k.w / 2) / L.WIDTH) * 0.85 - (t === undefined ? 0 : tt) * 0.12, 1, 1)
          : V.keyColor(e.mode, k, tt, st);
      const lit = e.off ? col : col.map((v) => Math.max(v, 22));
      g.fillStyle = `rgb(${lit[0] | 0},${lit[1] | 0},${lit[2] | 0})`;
      g.fillRect(pad + k.x * sx + 0.8, pad + k.y * sy + 0.8, k.w * sx - 1.6, sy - 1.6);
    }
  }

  // The selected effect keeps playing in its own thumbnail (hovered ones play via bindThumbHover).
  let lastThumb = 0;
  // Whether anyone can see the window. Hidden in the tray or minimized it is false: the keyboard picture and the thumbnail loop
  // stop drawing (the window itself keeps running, so the battery is still read and the red light still works).
  let windowShown = true;
  let thumbRaf = 0;
  function kickThumb() {
    if (!thumbRaf && windowShown) thumbRaf = requestAnimationFrame(thumbLoop);
  }
  function thumbLoop(now) {
    thumbRaf = 0;
    if (!windowShown) return; // the loop ends here and is started again by kickThumb when the window is back
    thumbRaf = requestAnimationFrame(thumbLoop);
    if (document.hidden || tab !== 'lighting' || !prefs.animate || reduceMotion || now - lastThumb < 48) return;
    const cur = session.cur;
    if (!cur) return;
    const entry = effectButtons.get(P.getMode(cur.led));
    if (!entry || entry.hot || entry.e.off || entry.e.custom) return;
    lastThumb = now;
    drawThumb(entry.c, entry.e, V.stillTime(entry.e.mode) + now / 1000);
  }

  // The brightness slider and the little meter follow how many levels the keyboard has (session.brightMax), so they are
  // set up again whenever that changes.
  let brightBuilt = 0;
  function buildBrightScale() {
    const max = session.brightMax;
    if (brightBuilt === max) return;
    brightBuilt = max;
    // The Lighting page and the Per-key page each have a slider and a meter for the same level.
    for (const [rng, mtr] of [['#rngBright', '#meterBright'], ['#rngPkBright', '#meterPkBright']]) {
      $(rng).max = max;
      const meter = $(mtr);
      meter.replaceChildren();
      for (let i = 0; i < max; i++) {
        const tick = el('i');
        if (max !== P.LEVEL_MAX) tick.style.height = `${Math.round(4 + (9 * i) / (max - 1))}px`;
        meter.append(tick);
      }
    }
  }

  /** True while Per-key is the effect in the settings being edited: the only time the Per-key page's brightness slider is usable. */
  const perKeyEffectOn = () => !!session.cur && P.getMode(session.cur.led) === P.MODE_CUSTOM;

  function buildSegs() {
    buildBrightScale();
    $('#rngBright').addEventListener('input', (e) => session.setBrightness(+e.target.value));
    // The Per-key page's slider is the same level, set only while Per-key is the effect (otherwise it would change another effect's).
    $('#rngPkBright').addEventListener('input', (e) => {
      if (perKeyEffectOn()) session.setBrightness(+e.target.value);
      else scheduleRender();
    });
    const speed = $('#segSpeed');
    ['1', '2', '3', '4', '5'].forEach((label, v) =>
      speed.append(el('button', { class: 'seg-btn', role: 'radio', 'aria-checked': 'false', type: 'button', 'data-v': v, 'aria-label': `Speed level ${v + 1}`, text: label, onclick: () => session.setSpeed(v) })),
    );
    // Hold and drag: the speed highlight follows the pointer and the level changes as it crosses each step (an in-memory edit,
    // like the brightness slider; nothing is written to the keyboard until Apply).
    if (DS) DS.attach(speed, { live: true, pick: (v) => session.setSpeed(v) });
  }

  const QUICK = ['#ff2d2d', '#ff7a00', '#ffd400', '#00d26a', '#00c8ff', '#2f5bff', '#8a2be2', '#ff2fa0', '#ffffff', '#000000'];

  function buildQuickSwatches() {
    const box = $('#pkSwatches');
    for (const hex of QUICK) {
      box.append(
        el('button', {
          class: 'swatch', type: 'button', role: 'button', 'aria-label': `Use ${hex}`, title: hex,
          style: `background:${hex}`,
          onclick: () => setPkColor(hex),
        }),
      );
    }
  }

  function buildGradientPresets() {
    const box = $('#pkPresets');
    for (const g of GRADIENT_PRESETS) {
      box.append(
        el('button', {
          class: 'pk-preset', type: 'button', 'aria-pressed': 'false', 'aria-label': `${g.name} gradient`, title: g.name,
          'data-a': g.a, 'data-b': g.b,
          style: `background:linear-gradient(90deg, ${g.a}, ${g.b})`,
          onclick: () => {
            pk.a = g.a;
            pk.b = g.b;
            pk.stop = 'a';
            prefs.paint = 'gradient';
            prefs.pkA = pk.a;
            prefs.pkB = pk.b;
            savePrefs();
            syncPaintUI();
            render();
          },
        }),
      );
    }
  }

  // Per-key paint: what Brush, Paint selected and Fill all keys paint with. One of three:
  //   solid    the start colour on every key
  //   gradient the start colour on the left running into the end colour on the right
  //   rainbow  the colours of the rainbow, left to right
  // The picker, hex box and quick colours edit the "active" stop (start or end), so there is only one place to choose a colour.
  //   image    a picture: every key takes the colour of the part of the picture under it (image-paint.js, image-paint-ui.js)
  const PAINT_MODES = ['solid', 'gradient', 'rainbow', 'image'];
  const HEX6 = /^#[0-9a-f]{6}$/i;
  const pk = { a: HEX6.test(prefs.pkA) ? prefs.pkA.toLowerCase() : '#7cd6ff', b: HEX6.test(prefs.pkB) ? prefs.pkB.toLowerCase() : '#ff2fa0', stop: 'a' };
  prefs.paint = PAINT_MODES.includes(prefs.paint) ? prefs.paint : 'solid';
  const PAINT_DIRS = ['x', 'y', 'xy']; // left to right, top to bottom, diagonal
  prefs.pkDir = PAINT_DIRS.includes(prefs.pkDir) ? prefs.pkDir : 'x';
  // One tap sets both ends of the gradient.
  const GRADIENT_PRESETS = [
    { name: 'Sunset', a: '#ffb300', b: '#ff2fa0' },
    { name: 'Fire', a: '#ffd400', b: '#ff2d2d' },
    { name: 'Ocean', a: '#00e5ff', b: '#2f5bff' },
    { name: 'Aurora', a: '#00d26a', b: '#8a2be2' },
    { name: 'Candy', a: '#ff2fa0', b: '#7cd6ff' },
    { name: 'Ice', a: '#ffffff', b: '#00b4ff' },
  ];

  // The picture editor for Image: its controls go in the Colour column, its picture in a row under the columns (mounted in init).
  // Choosing a picture, moving the frame or changing the saturation paints every key at once (a preview, like every other paint).
  const IMG = window.AulaImagePaint && window.AulaImagePaint.createEditor
    ? window.AulaImagePaint.createEditor({
        keys: () => L.KEYS,
        size: () => ({ w: L.WIDTH, h: L.HEIGHT }),
        onChange: (colors) => {
          if (session.ready && prefs.paint === 'image') session.paintKeysWith(ALL_LEDS, (led) => colors.get(led) || [0, 0, 0]);
        },
        toast: (m, kind) => toast(m, kind),
        onState: () => scheduleRender(),
      })
    : null;
  const imageReady = () => !!IMG && IMG.hasImage();

  const rainbowAt = (t) => P.hsv(t * 0.85, 1, 1);
  /** The colour for a place t (0 = left edge of the keyboard, 1 = right edge) with the paint that is chosen now. */
  function pkColorAt(t) {
    const a = P.hexToRgb(pk.a) || [255, 255, 255];
    if (prefs.paint === 'rainbow') return rainbowAt(t);
    if (prefs.paint === 'gradient') return P.mix(a, P.hexToRgb(pk.b) || [255, 255, 255], t);
    return a;
  }
  /** The span (of key centres) a gradient or rainbow runs across: the whole keyboard, or just the given keys. */
  function pkSpan(leds) {
    const sp = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    for (const led of leds) {
      const k = KEYMAP.get(led);
      if (!k) continue;
      const cx = k.x + k.w / 2;
      const cy = k.y + k.h / 2;
      sp.x0 = Math.min(sp.x0, cx);
      sp.x1 = Math.max(sp.x1, cx);
      sp.y0 = Math.min(sp.y0, cy);
      sp.y1 = Math.max(sp.y1, cy);
    }
    return sp;
  }
  /** 0 at the start edge of the span and 1 at the far edge, along the chosen direction. */
  function pkT(k, sp) {
    const nx = sp.x1 > sp.x0 ? (k.x + k.w / 2 - sp.x0) / (sp.x1 - sp.x0) : 0;
    const ny = sp.y1 > sp.y0 ? (k.y + k.h / 2 - sp.y0) / (sp.y1 - sp.y0) : 0;
    return prefs.pkDir === 'y' ? ny : prefs.pkDir === 'xy' ? (nx + ny) / 2 : nx;
  }
  /**
   * Paints the given keys with the chosen paint. fit = true runs a gradient or rainbow across just these keys (Paint selected: a
   * row you selected goes from the start colour to the end colour); otherwise it runs across the whole keyboard (Fill all keys,
   * and Brush, so a stroke matches what Fill all keys would give).
   */
  function paintLeds(leds, fit = false) {
    if (prefs.paint === 'image') {
      // The picture decides each key's colour, so there is no span to fit. Nothing to paint with until a picture is chosen (the hint says so).
      if (!imageReady()) return false;
      return session.paintKeysWith(leds, (led) => IMG.colorFor(led) || [0, 0, 0]);
    }
    const sp = pkSpan(fit ? leds : ALL_LEDS);
    return session.paintKeysWith(leds, (led) => {
      const k = KEYMAP.get(led);
      return pkColorAt(k ? pkT(k, sp) : 0);
    });
  }

  /** Sets the colour of the stop being edited (the start colour when painting solid). */
  function setPkColor(hex, { keepHex = false } = {}) {
    const rgb = P.hexToRgb(hex);
    if (!rgb) return;
    pk[prefs.paint === 'gradient' ? pk.stop : 'a'] = hexOf(rgb);
    prefs.pkA = pk.a;
    prefs.pkB = pk.b;
    savePrefs();
    syncPaintUI({ keepHex });
  }

  /** Redraws the Colour section from the paint state. keepHex leaves the hex box alone (so typing in it is not rewritten). */
  function syncPaintUI({ keepHex = false } = {}) {
    const mode = prefs.paint;
    if (mode !== 'gradient') pk.stop = 'a';
    const card = $('#pkCard');
    card.dataset.paint = mode;
    for (const b of $$('#segPaint .seg-btn')) b.setAttribute('aria-checked', b.dataset.paint === mode ? 'true' : 'false');
    $('#segPaint').style.setProperty('--i', PAINT_MODES.indexOf(mode));
    for (const which of ['a', 'b']) {
      const b = $(which === 'a' ? '#pkStopA' : '#pkStopB');
      b.style.setProperty('--pk-c', pk[which]);
      b.setAttribute('aria-pressed', pk.stop === which ? 'true' : 'false');
    }
    const cols = [];
    if (mode === 'rainbow') for (let i = 0; i <= 10; i++) cols.push(hexOf(rainbowAt(i / 10)));
    else cols.push(pk.a, pk.b);
    $('#pkBar').style.background = `linear-gradient(90deg, ${cols.join(', ')})`;
    for (const b of $$('#segDir .seg-btn')) b.setAttribute('aria-checked', b.dataset.dir === prefs.pkDir ? 'true' : 'false');
    $('#segDir').style.setProperty('--i', PAINT_DIRS.indexOf(prefs.pkDir));
    for (const b of $$('#pkPresets .pk-preset')) {
      const on = mode === 'gradient' && b.dataset.a === pk.a && b.dataset.b === pk.b;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    $('#pkEditing').textContent = mode === 'gradient' ? `Editing the ${pk.stop === 'a' ? 'start' : 'end'} colour` : '';
    const cur = pk[pk.stop];
    $('#pkInput').value = cur;
    if (!keepHex) {
      $('#pkHex').value = cur;
      $('#pkHex').removeAttribute('aria-invalid');
    }
  }

  // ---------------------------------------------------------------- rendering

  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      render();
    });
  }

  /** The TFT Editor tab is the F75 Max's (max-ui.js shows it only while one is on screen); every other keyboard has no such page. */
  function tftTabOn() {
    const t = $('#tab-tft');
    return !!t && !t.hidden;
  }

  function render() {
    suggestModel();
    checkModelFits();
    if (tab === 'tft' && !tftTabOn()) tab = 'lighting'; // the F75 Max went away (unplugged, or another keyboard took the window) while its TFT Editor was open
    renderTabs();
    renderTop();
    renderOverlay();
    renderLighting();
    renderStageBar();
    renderStageView();
    renderPerKey();
    if (KUI) KUI.render();
    renderBattery();
    renderDevice();
    renderApply();
    if (MO) MO.writing(applying || session.restoring);
    view.opts.flat = tab === 'perkey' || tab === 'keys';
    syncPicture();
    if (MXU && MXU.active()) MXU.show(tab); // sets the picture's state from the Max's lighting, and repaints the header chips with its link and battery
    else view.setState(previewState());
  }

  function renderTabs() {
    // The Battery screen has no tab of its own: the battery pill in the header opens it, and shows it is open.
    const btns = $$('.tab-btn');
    const anyOn = btns.some((b) => b.dataset.tab === tab);
    for (const b of btns) {
      const on = b.dataset.tab === tab;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on || (!anyOn && b === btns[0]) ? 0 : -1; // keep the tab bar reachable by keyboard
    }
    const chip = $('#batChip');
    if (chip) {
      if (tab === 'battery') chip.setAttribute('aria-current', 'page');
      else chip.removeAttribute('aria-current');
    }
    for (const p of $$('.panel')) p.hidden = p.id !== `panel-${tab}`;
    placeTabInd();
  }

  let tabPlaced = false;
  function placeTabInd() {
    const b = $('.tab-btn[aria-selected="true"]');
    const ind = $('#tabInd');
    if (!ind) return;
    if (!b) {
      // On the Battery screen no tab is selected: hide the highlight, and jump it into place when a tab comes back.
      ind.style.opacity = '0';
      tabPlaced = false;
      return;
    }
    ind.style.opacity = '';
    const set = () => {
      ind.style.setProperty('--x', `${b.offsetLeft}px`);
      ind.style.setProperty('--w', `${b.offsetWidth}px`);
    };
    if (!tabPlaced) {
      // First placement jumps into position instead of sliding in from the left.
      ind.style.transition = 'none';
      set();
      ind.getBoundingClientRect();
      ind.style.transition = '';
      tabPlaced = true;
    } else {
      set();
    }
  }

  const STATUS = {
    idle: ['No keyboard found', 'bad'],
    searching: ['Looking for keyboard', 'busy'],
    connecting: ['Connecting', 'busy'],
    reading: ['Reading settings', 'busy'],
    asleep: ['Keyboard asleep', 'warn'],
    unsupported: ['Model not supported', 'warn'],
    error: ['Not connected', 'bad'],
  };

  const batState = (p) => (p === null ? '' : p <= Math.max(prefs.low, 15) ? 'bad' : p < 40 ? 'warn' : 'ok');

  function renderTop() {
    const s = session;
    let text;
    let kind;
    if (s.status === 'ready') {
      text = s.mode === 'demo' ? 'Demo keyboard' : s.iface;
      kind = 'ok';
    } else {
      [text, kind] = STATUS[s.settling ? 'connecting' : s.status] || ['Unknown', 'warn'];
    }
    $('#connText').textContent = text;
    $('#connDot').dataset.s = kind;
    $('#connChip').title = text;
    $('#sbLink b').textContent = text;
    $('#sbLink').dataset.s = kind;

    const p = s.battery.percent;
    const chg = s.charging;
    $('#batChipText').textContent = p !== null ? `${p}%` : chg ? 'Charging' : 'No reading';
    $('#batChip').dataset.stale = p !== null && !s.connected ? '1' : '';
    $('#batChip').dataset.chg = chg ? '1' : '';
    $('#batChip').dataset.unk = chg && p === null ? '1' : '';
    $('#batChip').dataset.wide = p === null ? '1' : ''; // "No reading" / "Charging" is wide: the header drops it first when space runs out
    let title = 'Battery';
    if (chg && !s.onCable) title = p === null ? 'Charging. The USB-C cable is plugged in.' : `Charging, ${p}%`;
    else if (chg) title = p === null ? 'Charging over USB-C. The cable does not report the charge level.' : s.battery.source === 'usb' ? 'Charging over USB-C' : 'Charging over USB-C. The percentage is the last one the keyboard reported.';
    else if (p !== null && !s.connected) title = 'Last reading. The keyboard is not connected.';
    $('#batChip').title = title;
    $('#batChip').dataset.s = batState(p);
    // Charging with no reading: a full bar that the style sheet fills up again and again, so no level is claimed.
    $('#batFill').style.width = `${p === null ? (chg ? 100 : 0) : p}%`;
  }

  /** Look now: end any wait for an answer that is still running, then join (or start) the connect. */
  function tryAgain() {
    session.poke();
    return session.connectAuto();
  }

  let ovSig = null;
  let ovLeave = 0;
  // The message card fades out (and the keyboard drawing fades back in) instead of vanishing.
  const hideOv = (o) => {
    if (o.hidden || o.classList.contains('leaving')) return;
    if (!MO || MO.reduced()) {
      o.hidden = true;
      return;
    }
    o.classList.add('leaving');
    clearTimeout(ovLeave);
    ovLeave = setTimeout(() => {
      o.hidden = true;
      o.classList.remove('leaving');
    }, 240);
  };
  const showOv = (o) => {
    clearTimeout(ovLeave);
    o.classList.remove('leaving');
    o.hidden = false;
  };
  function renderOverlay() {
    const s = session;
    const o = $('#overlay');
    // Rebuilding the buttons on every render would swallow clicks, so only do it when the content changes.
    const btOnly = s.status === 'idle' && s.battery.source === 'bluetooth' && s.battery.at && Date.now() - s.battery.at < 5 * 60 * 1000;
    const sig = `${s.status}|${s.statusDetail}|${prefs.demo}|${s.candidates.map((c) => c.mode).join()}|${s.cur ? 1 : 0}|${s.connecting ? 1 : 0}|${s.settling ? 1 : 0}|${btOnly ? 'bt' : ''}`;
    if (sig === ovSig) return;
    ovSig = sig;
    const title = $('#ovTitle');
    const body = $('#ovBody');
    const acts = $('#ovActions');
    acts.textContent = '';
    const show = (t, b, actions = []) => {
      title.textContent = t;
      body.textContent = b;
      for (const a of actions) acts.append(a);
      // A spinner shows while the app is working rather than waiting for the user. An error that is still within its
      // grace time counts as working: the app keeps trying behind it.
      const busy = ['searching', 'connecting', 'reading'].includes(s.status) || s.settling;
      o.dataset.busy = busy ? '1' : '';
      title.dataset.dots = busy ? '1' : '';
      showOv(o);
    };
    const btn = (label, fn, cls = 'btn') => el('button', { class: cls, type: 'button', text: label, onclick: fn });

    switch (s.status) {
      case 'ready':
        hideOv(o);
        return;
      case 'idle':
        show(
          btOnly ? 'Keyboard found over Bluetooth' : 'No keyboard found',
          btOnly
            ? `Windows reports its battery (${s.battery.percent}%). Windows does not let apps change lighting over Bluetooth: for that, plug in the 2.4G dongle or the USB-C cable and set the keyboard’s switch to match.`
            : W.hasHid() || prefs.demo
            ? 'Plug in the 2.4G dongle or the USB-C cable and set the keyboard’s switch to match. It shows up here within a few seconds.'
            : 'This window cannot reach USB devices.',
          [btn('Connect keyboard', connectFlow), btn('Try the demo keyboard', () => setDemo(true), 'btn ghost')],
        );
        return;
      case 'reading':
        if (s.cur) {
          hideOv(o);
          return;
        }
        show('Reading your keyboard', 'This takes a couple of seconds.');
        return;
      case 'searching':
      case 'connecting':
        show('Reading your keyboard', s.statusDetail || 'This takes a couple of seconds.');
        return;
      case 'asleep':
        show('Keyboard is asleep', 'Press any key to wake it. Settings load as soon as it responds.');
        return;
      case 'unsupported':
        show(
          'This model is not supported yet',
          `Found: ${s.statusDetail}. This app speaks the protocol of the AULA F75, F75 Pro and F87. This device uses a different one, and sending it commands meant for another model could change settings you did not intend, so the app leaves it alone. Settings, Connection help, Save compatibility report records what this keyboard looks like so support can be added.`,
          [btn('Search again', tryAgain), btn('Try the demo keyboard', () => setDemo(true), 'btn ghost')],
        );
        return;
      case 'error': {
        const cable = s.candidates.some((c) => c.mode === 'wired');
        const dongle = s.candidates.some((c) => c.mode === 'dongle');
        if (s.settling) {
          // Still inside the first stretch of trying: keep the animation going and only show the error if it does not work out.
          show('Connecting to your keyboard', 'Waking it up. Press any key on the keyboard if it stays asleep.');
          return;
        }
        // "no answer to command 0x44" is for the packet log; the screen says what it means.
        const what = /^no answer to command/i.test(s.statusDetail || '') ? 'The keyboard did not answer.' : s.statusDetail || 'No answer.';
        show(
          'Could not talk to the keyboard',
          `${what} ` +
            (dongle ? 'Press any key on the keyboard to wake it. ' : '') +
            'Close other keyboard software (such as the official AULA driver), then try again.' +
            (cable ? ' The keyboard was found on the USB-C cable but did not hand over its settings. Check that its mode switch is set to cable and try again. The cable uses its own protocol, which has not been checked on every unit: if it stays silent, the 2.4G dongle is the more tested path, and Settings, Connection help, Save compatibility report records what the cable did so it can be fixed.' : '') +
            (s.connecting ? ' Still trying in the background; this screen clears by itself when the keyboard answers.' : ''),
          [btn('Try again', tryAgain), btn('Open Settings', () => { setSettingsPage('keyboard'); setTab('settings'); }, 'btn ghost')],
        );
        return;
      }
      default:
        hideOv(o);
    }
  }

  // ------------------------------------------------------------- lighting tab

  let sleepSig = '';
  let lastMode = null;

  /** Lights the first `n` ticks of a level meter. */
  function setMeter(sel, n) {
    [...$(sel).children].forEach((tick, i) => tick.classList.toggle('on', i < n));
  }

  /** The status bar under the keyboard: model, link, and what is running (follows the Per-key tab too). */
  function renderStageBar() {
    const s = session;
    const cur = s.cur;
    $('#sbModel b').textContent = L.modelName(prefs.model);
    const e = cur ? s.effect() : null;
    const eff = e && tab === 'perkey' ? P.effectOf(P.MODE_CUSTOM) : e;
    const hasSlot = !!eff && eff.slot >= 0;
    $('#sbFx').hidden = !eff || !!eff.unknown;
    if (eff) $('#sbFx b').textContent = eff.name;
    $('#sbSpeed').hidden = !(hasSlot && eff.speed);
    if (hasSlot && eff.speed) $('#sbSpeed b').textContent = `Speed ${P.getSpeed(cur.led, eff) + 1}/5`;
    $('#sbBright').hidden = !hasSlot;
    if (hasSlot) {
      const b = P.getBrightness(cur.led, eff);
      $('#sbBright b').textContent = b === 0 ? 'Brightness off' : `Brightness ${b}/${session.brightMax}`;
    }
    const sw = $('#sbColor');
    const hasColor = hasSlot && !eff.custom && (eff.color || eff.colorful || eff.multi);
    sw.hidden = !hasColor;
    if (hasColor) {
      const ci = P.effectiveColorIndex(cur.led, eff);
      const multi = ci === P.MULTICOLOR;
      const hex = multi ? '' : hexOf(P.getPaletteColor(cur.rgb, eff, ci));
      sw.querySelector('.sb-sw').style.background = multi ? 'conic-gradient(#f33, #fa0, #ee0, #3d6, #0cf, #55f, #b4f, #f3a, #f33)' : hex;
      sw.querySelector('b').textContent = multi ? 'Multicolour' : hex.toUpperCase();
    }
  }

  function renderStageView() {
    const box = $('#stageView');
    if (!box) return;
    box.hidden = tab === 'perkey' || tab === 'keys'; // painting and key assignment always show the live board
    const picture = prefs.view === 'picture';
    for (const b of box.querySelectorAll('.sv-btn')) b.setAttribute('aria-pressed', String((b.dataset.view === 'picture') === picture));
    box.dataset.live = picture ? 'pic' : keyboardOff() ? 'off' : 'on';
    const stage = box.closest('.stage');
    if (stage) stage.dataset.pic = pictureOnly() ? '1' : ''; // Picture: the style sheet hides everything laid over the image
  }

  function renderLighting() {
    const s = session;
    const ready = s.ready;
    const cur = s.cur;
    const e = cur ? s.effect() : null;
    const mode = cur ? P.getMode(cur.led) : -1;

    const liveMode = s.dev0 ? P.getMode(s.dev0.led) : null;
    const animSel = prefs.animate && !reduceMotion;
    for (const entry of effectButtons.values()) {
      const on = !!cur && entry.e.mode === mode;
      entry.b.setAttribute('aria-checked', on ? 'true' : 'false');
      entry.b.dataset.live = liveMode !== null && entry.e.mode === liveMode ? 'true' : 'false';
      entry.b.disabled = !ready;
      if (!entry.hot && !(on && animSel && !entry.e.off && !entry.e.custom)) drawThumb(entry.c, entry.e);
    }
    $('#effName').textContent = e ? e.name : '';
    $('#effDesc').textContent = e ? (e.unknown ? '' : EFFECT_INFO[e.mode] || '') : '';
    // The chips are rebuilt only when what they say changes (another effect), not on every render: moving the brightness
    // slider renders the page many times a second, and in Liquid glass a chip made anew shows without its glass for a
    // moment, so all of them blinked.
    const chips = $('#effChips');
    const chipList = [];
    if (e && !e.unknown && !e.off) {
      const tag = effectTag(e);
      if (tag) chipList.push(['chip accent', tag]);
      chipList.push(['chip', e.speed ? 'Adjustable speed' : 'Fixed speed']);
      if (e.slot >= 0) chipList.push(['chip', 'Own brightness']);
      chipList.push(['chip mono', `Mode ${e.mode}`]);
    }
    const chipSig = JSON.stringify(chipList);
    if (chips.dataset.sig !== chipSig || chips.childElementCount !== chipList.length) {
      chips.dataset.sig = chipSig;
      chips.textContent = '';
      for (const [cls, text] of chipList) chips.append(el('span', { class: cls, text }));
    }
    // Switching effect sweeps the new look across the big preview once.
    if (cur && lastMode !== null && mode !== lastMode && tab === 'lighting' && !pictureOnly()) view.playIntro(true);
    lastMode = cur ? mode : null;

    const hasSlot = !!e && e.slot >= 0;
    $('#cardBright').hidden = !hasSlot;
    $('#cardSpeed').hidden = !(hasSlot && e.speed);
    $('#cardColor').hidden = !(hasSlot && (e.color || e.multi));

    if (hasSlot) {
      buildBrightScale();
      const b = P.getBrightness(cur.led, e);
      const sp = P.getSpeed(cur.led, e);
      $('#valBright').textContent = b === 0 ? 'Off' : `Level ${b} of ${session.brightMax}`;
      $('#valSpeed').textContent = `Level ${sp + 1} of 5`;
      setMeter('#meterBright', b);
      setMeter('#meterSpeed', sp + 1);
      const rng = $('#rngBright');
      if (+rng.value !== b) rng.value = b;
      rng.style.setProperty('--pf', b / session.brightMax);
      rng.setAttribute('aria-valuetext', b === 0 ? 'Off' : `Level ${b} of ${session.brightMax}`);
      rng.disabled = !ready;
      $('#segSpeed').style.setProperty('--i', sp);
      for (const x of $$('#segSpeed .seg-btn')) {
        x.setAttribute('aria-checked', +x.dataset.v === sp ? 'true' : 'false');
        x.disabled = !ready;
      }
      renderColorCard(e, cur, ready);
    }

    // note under the effect grid
    const notes = [];
    if (e) {
      if (e.off) notes.push('All lighting is switched off.');
      else if (e.unknown) notes.push(`The keyboard is set to a mode (${mode}) this app does not know. Choose an effect to replace it.`);
      else if (e.custom) notes.push('Shows the colours you paint in the Per-key tab, dimmed by the brightness level.');
      else if (e.colorful) notes.push('This effect always runs in multicolour.');
      if (hasSlot && P.getBrightness(cur.led, e) === 0) notes.push('Brightness is Off, so this effect shows nothing.');
      if (hasSlot && e.color) {
        const ci = P.getColorIndex(cur.led, e);
        if (ci < 7 && P.getPaletteColor(cur.rgb, e, ci).every((v) => v < 3)) notes.push('The selected colour is black, so the effect looks off. Pick another swatch.');
        if (!s.readable.rgb) notes.push('Over the USB-C cable the keyboard did not hand over its colour palette. The swatches show typical colours and the keyboard may show slightly different ones. Choosing a swatch still works; editing its colour needs the 2.4G dongle.');
      }
    }
    $('#effNote').textContent = notes.join(' ');

    renderSleep(ready, cur);
  }

  function renderColorCard(e, cur, ready) {
    const box = $('#swatches');
    const ci = P.effectiveColorIndex(cur.led, e);
    const wanted = (e.color ? 7 : 0) + (e.multi ? 1 : 0);
    if (box.children.length !== wanted || box.dataset.slot !== String(e.slot)) {
      box.textContent = '';
      box.dataset.slot = String(e.slot);
      if (e.color) {
        for (let j = 0; j < 7; j++) {
          box.append(el('button', { class: 'swatch', type: 'button', role: 'radio', 'data-j': j, 'aria-checked': 'false', onclick: () => session.setColorIndex(j) }));
        }
      }
      if (e.multi) {
        box.append(el('button', { class: 'swatch rainbow', type: 'button', role: 'radio', 'data-j': 7, 'aria-checked': 'false', 'aria-label': 'Multicolour', title: 'Multicolour', onclick: () => session.setColorIndex(7) }));
      }
    }
    for (const b of box.children) {
      const j = +b.dataset.j;
      b.setAttribute('aria-checked', j === ci ? 'true' : 'false');
      b.disabled = !ready;
      if (j < 7) {
        const hex = hexOf(P.getPaletteColor(cur.rgb, e, j));
        b.style.background = hex;
        b.title = session.readable.rgb ? hex : `${hex} (typical colour, not read from the keyboard)`;
        b.setAttribute('aria-label', `Colour ${j + 1}, ${hex}`);
      }
    }
    const multi = ci === P.MULTICOLOR;
    $('#colorEdit').hidden = multi || !e.color;
    $('#valColor').textContent = multi ? 'Multicolour' : e.color ? `Swatch ${ci + 1}` : '';
    if (!multi && e.color) {
      const hex = hexOf(P.getPaletteColor(cur.rgb, e, ci));
      const input = $('#palInput');
      const hexIn = $('#palHex');
      if (document.activeElement !== hexIn) hexIn.value = hex;
      if (input.value.toLowerCase() !== hex) input.value = hex;
      input.disabled = !ready || !session.readable.rgb;
      hexIn.disabled = !ready || !session.readable.rgb;
    }
  }

  function renderSleep(ready, cur) {
    const sel_ = $('#sleepSel');
    const raw = cur ? P.getSleepValue(cur.led) : null;
    const known = P.SLEEP_OPTIONS.some((o) => o.value === raw);
    const sig = `${raw !== null && !known ? raw : ''}`;
    if (!sel_.options.length || sig !== sleepSig) {
      sleepSig = sig;
      sel_.textContent = '';
      for (const o of P.SLEEP_OPTIONS) {
        const label = o.seconds < 120 ? `${o.seconds} seconds` : `${o.seconds / 60} minutes`;
        sel_.append(el('option', { value: o.value, text: o.seconds === 60 ? '1 minute' : label }));
      }
      if (raw !== null && !known) sel_.append(el('option', { value: raw, text: `Custom (${raw * 30} seconds)` }));
    }
    if (raw !== null) sel_.value = String(raw);
    sel_.disabled = !ready;
  }

  // -------------------------------------------------------------- per-key tab

  function renderPerKey() {
    const ready = session.ready;
    $('#selCount').textContent = `${plural(sel.size, 'key')} selected`;
    for (const b of $$('#segTool .seg-btn')) b.setAttribute('aria-checked', b.dataset.tool === prefs.tool ? 'true' : 'false');
    $('#segTool').style.setProperty('--i', prefs.tool === 'brush' ? 1 : 0);
    const imgMode = prefs.paint === 'image';
    const withWhat = prefs.paint === 'gradient' ? 'the gradient below (each key gets the colour for its place, left to right)' : prefs.paint === 'rainbow' ? 'the rainbow below (each key gets the colour for its place, left to right)' : imgMode ? 'the picture on the right (each key gets the colour of the part of the picture under it)' : 'the colour below';
    if (IMG) {
      IMG.refresh();
      IMG.setEnabled(ready);
    }
    $('#toolHint').textContent =
      (imgMode && !imageReady()
        ? 'Choose a picture first. Moving the frame over it then colours the whole keyboard.'
        : prefs.tool === 'brush'
          ? `Click or drag across the keys above to paint them with ${withWhat}.`
          : `Click or drag across the keys above to select them, then press Paint selected${prefs.paint === 'solid' || imgMode ? '' : ` (the ${prefs.paint} fits those keys)`}.`) +
      (ready && !session.readable.colors
        ? ' Over the USB-C cable the keyboard cannot report the colours it shows now, so keys you do not paint go dark when you apply, and the result cannot be read back to check it.'
        : '');
    for (const id of ['pkPaintSel', 'pkSelAll', 'pkSelNone', 'pkAll', 'pkBlack', 'pkInput', 'pkHex', 'pkSwap', 'pkStopA', 'pkStopB']) $('#' + id).disabled = !ready;
    for (const b of $$('#segDir .seg-btn, #pkPresets .pk-preset')) b.disabled = !ready;
    $('#pkPaintSel').disabled = !ready || sel.size === 0 || (imgMode && !imageReady());
    $('#pkAll').disabled = !ready || (imgMode && !imageReady());
    $('#pkSelNone').disabled = !ready || sel.size === 0;
    renderPerKeyBrightness(ready);
  }

  /** The brightness row on the Per-key page: the level of the Per-key effect, usable only while that effect is the one in use. */
  function renderPerKeyBrightness(ready) {
    if (!session.cur) return;
    buildBrightScale();
    const on = ready && perKeyEffectOn();
    const b = P.getBrightness(session.cur.led, P.effectOf(P.MODE_CUSTOM));
    const rng = $('#rngPkBright');
    $('#pkBright').dataset.on = on ? 'true' : 'false';
    if (+rng.value !== b) rng.value = b;
    rng.style.setProperty('--pf', b / session.brightMax);
    rng.disabled = !on;
    rng.title = on ? '' : 'Available while the Per-key effect is on. Press Apply to keyboard first.';
    const text = b === 0 ? 'Off' : `Level ${b} of ${session.brightMax}`;
    rng.setAttribute('aria-valuetext', text);
    setMeter('#meterPkBright', b);
    $('#valPkBright').textContent = on || !ready ? text : 'Apply Per-key first';
  }

  function handlePick(k, e, phase) {
    if (tab === 'keys') {
      if (phase === 'down' && k && session.ready && !applying && KUI) KUI.pick(k);
      return;
    }
    if (tab !== 'perkey' || !session.ready || applying) return;
    if (phase === 'up') {
      drag = null;
      return;
    }
    const toggle = (led, mode) => {
      if (mode === 'add') sel.add(led);
      else sel.delete(led);
      scheduleRender();
    };
    if (phase === 'down') {
      if (!k) {
        if (prefs.tool === 'select' && sel.size) {
          sel.clear();
          scheduleRender();
        }
        return;
      }
      if (prefs.tool === 'brush') {
        drag = 'brush';
        paintLeds([k.led]);
        return;
      }
      drag = sel.has(k.led) ? 'del' : 'add';
      toggle(k.led, drag);
      return;
    }
    if (phase === 'move' && k) {
      if (drag === 'brush') paintLeds([k.led]);
      else if (drag) toggle(k.led, drag);
    }
  }

  // -------------------------------------------------------------- battery tab

  // Names Windows may list the keyboard under when it is paired over Bluetooth.
  const BT_PATTERN = 'AULA|F75|F87';
  const SOURCES = { dongle: '2.4G dongle', usb: 'USB-C cable', demo: 'Demo keyboard', bluetooth: 'Bluetooth, via Windows' };

  function renderBattery() {
    const b = session.battery;
    const p = b.percent;
    const chg = session.charging;
    $('#gauge').dataset.s = batState(p);
    $('#gauge').dataset.chg = chg ? '1' : '';
    $('#gauge').dataset.unk = chg && p === null ? '1' : '';
    $('#gChg').hidden = !chg;
    $('#gFill').style.width = `${p === null ? (chg ? 100 : 0) : p}%`;
    countTo($('#gNum'), p);
    // Right of the level: the time to full or empty when the readings so far allow an estimate, else a plain word.
    const hist = histData();
    const rate = p === null ? null : chg ? B.chargeRate(hist, Date.now()) : B.drainRate(hist, Date.now());
    let est = '';
    if (rate && p < 100 && (chg || p > 0)) est = chg ? `${B.duration((100 - p) / rate)} until full` : `${B.duration(p / rate)} left`;
    $('#gLbl').textContent = est || (p === 100 ? (chg ? 'Fully charged' : 'Full') : chg ? 'Charging' : p === null ? 'No reading yet' : p <= 10 ? 'Charge soon' : p <= 25 ? 'Getting low' : 'Good');
    $('#gStatus').textContent = chg ? (session.onCable || session.cablePlugged ? 'USB-C cable connected' : 'The level is rising, so the keyboard is charging') : p === null ? '' : 'Running on battery';
    $('#swFull').setAttribute('aria-checked', prefs.full ? 'true' : 'false');
    $('#swLowLight').setAttribute('aria-checked', prefs.lowLight ? 'true' : 'false');
    $('#lowLightHint').textContent = `${
      session.lowLight ? 'The keyboard is breathing red because the battery is low. Your own lighting comes back when you plug in the cable. ' : ''
    }${LOW_LIGHT_NOTE}`;
    $('#batSource').textContent = b.source ? SOURCES[b.source] || b.source : '—';
    renderBatteryAge();

    let hint = '';
    if (chg && !session.onCable) {
      if (p === 100) hint = 'Fully charged. You can unplug the cable.';
      else if (session.cablePlugged) hint = 'USB-C cable detected, so the keyboard is charging. The level is read every few seconds and goes up as it charges.';
      else hint = 'Charging. The level is read every few seconds and goes up as the keyboard charges.';
    }
    else if (chg && p === null) hint = 'Plugged in over USB-C, so the keyboard is charging. The cable has no battery report, so there is no percentage and no fully charged alert. Switch the keyboard to the 2.4G dongle (leave the cable plugged in to charge) to see the level rise.';
    else if (chg && b.source !== 'usb') hint = 'Charging over USB-C. The percentage is the last reading; the cable does not report it live. Switch to the 2.4G dongle to read it.';
    else if (p === null) {
      if (session.link === 'feature') hint = 'The USB-C cable has no battery report. Switch the keyboard to the 2.4G dongle to read it.';
      else if (session.mode === 'wired') hint = 'Some keyboards do not report battery over the USB-C cable. Switch to the 2.4G dongle to read it.';
      else if (!session.connected) hint = host ? 'Connect the keyboard, or pair it over Bluetooth so Windows can report its battery.' : 'Connect the keyboard to read its battery.';
    }
    $('#batHint').textContent = hint;

    renderChart();

    const low = $('#lowSel');
    if (!low.options.length) {
      for (const v of [0, 10, 15, 20, 30, 40, 50]) low.append(el('option', { value: v, text: v === 0 ? 'Never' : `${v}%` }));
    }
    low.value = String(prefs.low);
  }

  // The big battery number counts up or down to a new reading instead of jumping.
  const counters = new WeakMap();
  function countTo(node, value) {
    const prev = counters.get(node);
    const show = (v) => (node.textContent = v === null ? '\u2014' : `${Math.round(v)}%`);
    // Same reading again (every render repeats it): leave a count that is still running alone.
    if (prev && prev.value === value) {
      if (!prev.raf) show(value);
      return;
    }
    if (prev && prev.raf) cancelAnimationFrame(prev.raf);
    if (value === null || !prefs.animate || !prev || prev.value === null) {
      counters.set(node, { value, raf: 0 });
      show(value);
      return;
    }
    const from = prev.shown ?? prev.value;
    const t0 = performance.now();
    const state = { value, raf: 0, shown: from };
    counters.set(node, state);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 700);
      const e = 1 - Math.pow(1 - k, 3);
      state.shown = from + (value - from) * e;
      show(state.shown);
      state.raf = k < 1 ? requestAnimationFrame(step) : 0;
    };
    state.raf = requestAnimationFrame(step);
  }

  function renderBatteryAge() {
    const b = session.battery;
    $('#batAge').textContent = b.at ? ago(Date.now() - b.at) : '—';
  }

  const SVGNS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}, text) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };

  // The history the charts draw. The demo keyboard has none, so it gets a made-up week (never saved) to show the layout.
  function histData() {
    const h = session.history;
    if (h.length >= 2 || session.mode !== 'demo') return h;
    const now = Math.floor(Date.now() / B.HOUR * 2) * (B.HOUR / 2);
    const pNow = session.battery.percent ?? 78;
    const phase0 = (100 - pNow) / 0.95; // hours since the last full charge, so the last point meets the live reading
    const out = [];
    for (let k = 336; k >= 0; k--) {
      const hBack = k / 2;
      const ph = (((phase0 - hBack) % 75) + 75) % 75;
      const charging = ph >= 72;
      out.push({ t: now - k * (B.HOUR / 2), p: Math.round(charging ? 31.6 + (ph - 72) * 22.8 : 100 - ph * 0.95), c: charging ? 1 : 0 });
    }
    return out;
  }

  let histDay = 0; // 0 is today, 6 is six days ago
  let chartSig = '';
  let daysSig = 0;
  // Dates and times follow the chosen language (js/i18n.js); in English they keep following the computer's own format.
  const LOC = () => (window.AulaI18n ? window.AulaI18n.locale : []);
  const TR = (x) => (window.AulaI18n ? window.AulaI18n.t(x) : x);
  const monthOf = (d) => d.toLocaleDateString(LOC(), { month: 'short' });

  function renderChart() {
    const now = Date.now();
    const hist = histData();
    const p = session.battery.percent;
    const chg = session.charging;
    $('#histClear').hidden = !session.history.length;
    const sig = [histDay, hist.length, hist.length ? hist[hist.length - 1].t : 0, p, chg ? 1 : 0, Math.floor(now / 60000)].join(':');
    if (sig === chartSig) return;
    chartSig = sig;
    renderDays(now);
    drawActivity(now, hist, p, chg);
    drawSince(now, hist, p, chg);
  }

  // The seven day buttons are built once a day; picking one only moves the pressed state, so keyboard focus stays on it.
  function renderDays(now) {
    const box = $('#days');
    const today = B.dayStart(now, 0);
    if (daysSig !== today) {
      daysSig = today;
      box.textContent = '';
      for (let back = 6; back >= 0; back--) {
        const d = new Date(B.dayStart(now, back));
        box.append(el('button', {
          class: 'day', type: 'button', 'data-back': back, text: String(d.getDate()),
          title: d.toLocaleDateString(LOC(), { weekday: 'long', day: 'numeric', month: 'long' }),
          onclick: () => { histDay = back; chartSig = ''; renderChart(); },
        }));
      }
    }
    for (const b of $$('.day', box)) b.setAttribute('aria-pressed', String(Number(b.dataset.back) === histDay));
  }

  const BOLT = '13 2 3 14 12 14 11 22 21 10 12 10 13 2';

  /** Hourly bars for the picked day, like the phone's battery activity: green while charging, a marker at "now". */
  function drawActivity(now, hist, p, chg) {
    const box = $('#chart');
    const start = B.dayStart(now, histDay);
    const d = new Date(start);
    $('#dayTitle').textContent = `${d.getDate()} ${monthOf(d)} ${histDay === 0 ? TR('Today') : histDay === 1 ? TR('Yesterday') : d.toLocaleDateString(LOC(), { weekday: 'long' })}`;
    const today = histDay === 0;
    $('#lgEst').hidden = !today;
    box.textContent = '';
    const bars = B.hourBuckets(hist, start);
    const pts = hist.filter((h) => h.t >= start && h.t < start + B.DAY);
    if (!pts.length) {
      $('#histSummary').textContent = '';
      box.append(el('div', { class: 'empty', text: today ? 'History builds up while the app is running and the keyboard reports its battery.' : 'No readings on this day. The app records the battery only while it is running.' }));
      return;
    }
    const lo = Math.min(...pts.map((q) => q.p));
    const hi = Math.max(...pts.map((q) => q.p));
    $('#histSummary').textContent = `${plural(pts.length, 'reading')}, low ${lo}%, high ${hi}%`;

    const W_ = 600, H_ = 200;
    const m = { l: 6, r: 44, t: 38, b: 26 };
    const pw = W_ - m.l - m.r;
    const slot = pw / 24;
    const bw = slot * 0.52;
    const y = (v) => m.t + (1 - v / 100) * (H_ - m.t - m.b);
    const s = svg('svg', { viewBox: `0 0 ${W_} ${H_}`, role: 'img', 'aria-label': `Battery level by hour on ${$('#dayTitle').textContent}, from ${hi}% at most to ${lo}% at least.` });
    for (const [h0, h1] of [[0, 6], [18, 24]]) s.append(svg('rect', { class: 'night', x: m.l + h0 * slot, y: m.t, width: (h1 - h0) * slot, height: y(0) - m.t }));
    for (const g of [0, 100]) {
      s.append(svg('line', { class: 'grid', x1: m.l, x2: W_ - m.r, y1: y(g), y2: y(g) }));
      s.append(svg('text', { class: 'axis', x: W_ - m.r + 10, y: y(g) + 4 }, String(g)));
    }
    s.append(svg('text', { class: 'axis', x: W_ - m.r + 10, y: H_ - 6 }, '(%)'));
    s.append(svg('text', { class: 'axis', x: m.l, y: H_ - 6 }, '12 AM'));
    s.append(svg('text', { class: 'axis', x: m.l + 12 * slot, y: H_ - 6, 'text-anchor': 'middle' }, '12 PM'));

    const frac = (now - start) / B.DAY;
    const xn = m.l + Math.min(1, Math.max(0, frac)) * pw;
    const rate = today && p !== null ? (chg ? B.chargeRate(hist, now) : B.drainRate(hist, now)) : null;
    if (rate) { // the estimate: where the level is heading by the end of the day
      const mins = (B.DAY - (now - start)) / B.MIN;
      const end = chg ? Math.min(100, p + rate * mins) : Math.max(0, p - rate * mins);
      s.append(svg('polygon', { class: chg ? 'est up' : 'est', points: `${xn},${y(p)} ${W_ - m.r},${y(end)} ${W_ - m.r},${y(0)} ${xn},${y(0)}` }));
    }
    bars.forEach((b, h) => {
      if (!b) return;
      const top = Math.min(y(b.p), y(0) - 3);
      const r = svg('rect', { class: b.c ? 'bar chg' : 'bar', x: m.l + h * slot + (slot - bw) / 2, y: top, width: bw, height: y(0) - top, rx: bw / 2 });
      const hour = new Date(start + h * B.HOUR).toLocaleTimeString(LOC(), { hour: 'numeric' });
      r.append(svg('title', {}, `${hour}: ${b.p}%${b.c ? ', charging' : ''}`));
      s.append(r);
    });
    if (today && p !== null) {
      s.append(svg('line', { class: 'now', x1: xn, x2: xn, y1: 30, y2: y(0) }));
      const bx = Math.min(W_ - m.r - 26, Math.max(m.l + 26, xn));
      s.append(svg('rect', { class: 'bub', x: bx - 26, y: 4, width: 52, height: 26, rx: 13 }));
      if (chg) s.append(svg('polygon', { class: 'bub-bolt', points: BOLT, transform: `translate(${bx - 21} 9) scale(0.5)` }));
      s.append(svg('text', { class: 'bub-t', x: bx + (chg ? 6 : 0), y: 22, 'text-anchor': 'middle' }, String(p)));
    }
    box.append(s);
  }

  /** The level since the last charge (or during this one), with a dotted line to where it is heading. */
  function drawSince(now, hist, p, chg) {
    const box = $('#since');
    const run = B.sinceCharge(hist, chg, now);
    $('#sinceTitle').textContent = chg ? 'This charge' : run.known ? 'Since last charge' : 'Recent use';
    const pts = run.points.slice();
    if (p !== null) pts.push({ t: now, p, c: chg ? 1 : 0 });
    box.textContent = '';
    if (pts.length < 2) {
      $('#sinceSummary').textContent = '';
      box.append(el('div', { class: 'empty', text: 'Readings since the last charge will show here.' }));
      return;
    }
    const change = chg ? Math.max(0, p - pts[0].p) : Math.max(0, pts[0].p - p);
    $('#sinceSummary').textContent = chg ? `+${change}% so far` : `${change}% used`;

    const W_ = 600, H_ = 150;
    const m = { l: 6, r: 44, t: 10, b: 26 };
    const rate = p === null ? null : chg ? B.chargeRate(hist, now) : B.drainRate(hist, now);
    const rem = rate && p > 0 && p < 100 ? (chg ? (100 - p) / rate : p / rate) : 0; // minutes to full / to empty
    const t0 = pts[0].t;
    const tEnd = rem ? now + rem * B.MIN : Math.max(now, t0 + B.HOUR);
    const x = (t) => m.l + ((t - t0) / Math.max(1, tEnd - t0)) * (W_ - m.l - m.r);
    const y = (v) => m.t + (1 - v / 100) * (H_ - m.t - m.b);
    const s = svg('svg', { viewBox: `0 0 ${W_} ${H_}`, role: 'img', 'aria-label': `Battery level ${chg ? 'during this charge' : 'since the last charge'}, ${chg ? `up ${change}%` : `${change}% used`}${rem ? `, about ${B.duration(rem)} ${chg ? 'until full' : 'left'}` : ''}.` });
    for (const g of [0, 100]) {
      s.append(svg('line', { class: 'grid', x1: m.l, x2: W_ - m.r, y1: y(g), y2: y(g) }));
      s.append(svg('text', { class: 'axis', x: W_ - m.r + 10, y: y(g) + 4 }, String(g)));
    }
    s.append(svg('text', { class: 'axis', x: W_ - m.r + 10, y: H_ - 6 }, '(%)'));
    const line = pts.map((q) => `${x(q.t).toFixed(1)},${y(q.p).toFixed(1)}`).join(' ');
    s.append(svg('polygon', { class: chg ? 'sarea up' : 'sarea', points: `${x(t0)},${y(0)} ${line} ${x(now)},${y(0)}` }));
    if (rem) {
      s.append(svg('line', { class: 'sline', x1: x(now), y1: y(p), x2: W_ - m.r, y2: y(chg ? 100 : 0) }));
      s.append(svg('text', { class: 'axis hi', x: W_ - m.r, y: H_ - 6, 'text-anchor': 'end' }, `${B.duration(rem)} ${chg ? 'until full' : 'left'}`));
    }
    s.append(svg('text', { class: 'axis', x: m.l, y: H_ - 6 }, new Date(t0).toLocaleString(LOC(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
    $('#sinceLegend').lastElementChild.hidden = !rem;
    box.append(s);
  }

  // --------------------------------------------------------------- device tab

  function renderDevice() {
    const s = session;
    const cur = !!s.cur;
    $('#bkExport').disabled = !cur;
    $('#bkImport').disabled = !s.ready;
    $('#bkFirst').disabled = !s.ready || !s.firstBackup();
    renderKeep();
    renderReset();
  }

  function setTheme(pref) {
    if (!T || !T.CHOICES.includes(pref)) return;
    prefs.theme = pref;
    savePrefs();
    T.set(pref); // fires the change handler, which repaints the controls
    renderTheme();
  }

  // Style (Settings > Theme): Classic, or Liquid glass with its four sliders (blur, edge width, refraction, colour fringe).
  const GLASS_UNITS = { blur: ' px', bezel: ' px', amount: ' px', chroma: '%' };
  const TRANSPARENCY_UNIT = '%'; // Customise > Transparency, which is not one of the four numbers
  // Settings > Theme > Liquid glass: four ready-made looks (clear, blur, frosted, default), and a Customise button that shows the four
  // sliders. A look is not saved by name: it is whatever the four numbers are (G.presetOf), so a look picked by hand that lands
  // on a ready-made one lights that button, and any other mix is "custom" (no button lit). The sliders start hidden every time.
  const GLASS_PRESET_HINT = {
    clear: 'Clear glass: no blur, so the picture shows through sharply and the edge bends it strongly.',
    frosted: 'Frosted glass: a heavy blur and the strong bend at the edge, like frosted glass. No colour fringe.',
    default: 'Default: a soft blur and the strongest bend at the edge. No colour fringe. This is the default look.',
    custom: 'Custom: your own settings. Pick a look above to go back to a ready-made one.',
  };
  let glassCustomOpen = false;
  function renderGlassPreset() {
    const preset = G.presetOf(prefs.glass);
    const seg = $('#segGlass');
    const btns = $$('.seg-btn', seg);
    for (const b of btns) b.setAttribute('aria-checked', b.dataset.glassPreset === preset ? 'true' : 'false');
    seg.style.setProperty('--i', Math.max(0, btns.findIndex((b) => b.dataset.glassPreset === preset)));
    seg.classList.toggle('seg-none', preset === 'custom'); // no look is lit while the sliders hold a mix of their own
    $('#glassPresetHint').textContent = GLASS_PRESET_HINT[preset];
    $('#glassCustom').hidden = !glassCustomOpen;
    const cb = $('#glassCustomBtn');
    cb.setAttribute('aria-expanded', glassCustomOpen ? 'true' : 'false');
    cb.textContent = glassCustomOpen ? 'Hide' : 'Customise';
  }
  function renderStyle() {
    if (!G) {
      for (const b of $$('#segStyle .seg-btn')) b.disabled = true;
      return;
    }
    const glass = prefs.style === 'glass';
    const seg = $('#segStyle');
    for (const b of $$('.seg-btn', seg)) b.setAttribute('aria-checked', b.dataset.stylePref === prefs.style ? 'true' : 'false');
    seg.style.setProperty('--i', glass ? 1 : 0);
    $('#glassSection').hidden = !glass;
    $('#blurRow').hidden = glass; // the Blur switch is a Classic setting; Liquid glass has its own Blur slider
    $('#stageBgRow').hidden = glass; // so is Keyboard background: Liquid glass always shows its glass behind the keyboard picture
    $('#swBlur').setAttribute('aria-checked', prefs.blur ? 'true' : 'false');
    $('#styleHint').textContent = glass
      ? 'Liquid glass blurs the picture behind the controls. Looks best with a background picture.'
      : 'Classic is the original look. Liquid glass makes the controls glass that blurs the picture behind them, like iOS.';
    for (const rng of $$('#glassSection input[data-glass]')) {
      const k = rng.dataset.glass;
      const v = prefs.glass[k];
      if (+rng.value !== v) rng.value = v;
      rng.style.setProperty('--pf', (v - +rng.min) / (+rng.max - +rng.min));
      $(`#${rng.id}Val`).textContent = `${v}${GLASS_UNITS[k]}`;
    }
    renderGlassTransparency();
    renderGlassShape();
    renderGlassPreset();
  }
  // Customise > Transparency: the slider shows the saved number.
  function renderGlassTransparency() {
    const rng = $('#gTransparency');
    if (!rng) return;
    const v = prefs.glassTransparency;
    if (+rng.value !== v) rng.value = v;
    rng.style.setProperty('--pf', (v - +rng.min) / (+rng.max - +rng.min));
    $('#gTransparencyVal').textContent = `${v}${TRANSPARENCY_UNIT}`;
  }
  // Customise > Edge shape: the lit button is the saved shape.
  function renderGlassShape() {
    const seg = $('#segGlassShape');
    const btns = $$('.seg-btn', seg);
    for (const b of btns) b.setAttribute('aria-checked', b.dataset.glassShape === prefs.glassShape ? 'true' : 'false');
    seg.style.setProperty('--i', Math.max(0, btns.findIndex((b) => b.dataset.glassShape === prefs.glassShape)));
  }
  // Keyboard background (Settings > Theme, Classic only): the card behind the keyboard picture. The class on <html> is what lite.css
  // reads; Liquid glass ignores it (glass.css) and hides the switch, so the choice is kept for when Classic is back.
  function renderStageBg() {
    $('#swStageBg').setAttribute('aria-checked', prefs.stageBgOn ? 'true' : 'false');
  }
  /**
   * Classic and Liquid glass give the window, the pages, the boxes, the rows and the tiles different animation names, and different sizes
   * and paddings with transitions of their own. Switching from one to the other therefore started every entrance animation over (the whole
   * window zoomed in on a bouncy spring and every box rose in again) and slid each box, tab and row to its new size, so the page seemed to
   * bump. Nothing is meant to enter or move when only the look changes, so whatever the switch itself started is finished on the spot, before
   * it is painted. Left alone: animations that were already running, endless ones (the ambient light, the live dots) and the highlight of a
   * segmented control, which is the click's own feedback. Call this before the switch; it returns the function that finishes what started.
   */
  function calmSwitch() {
    if (typeof document.getAnimations !== 'function') return () => {};
    const known = new Set(document.getAnimations());
    return () => {
      for (const a of document.getAnimations()) {
        if (known.has(a) || (a.animationName === undefined && a.transitionProperty === undefined)) continue; // a script's animation or one that was already playing
        const fx = a.effect;
        if (!fx || !fx.getComputedTiming || fx.getComputedTiming().iterations === Infinity) continue; // finish() throws on an endless one
        if (fx.target && fx.target.closest && fx.target.closest('.seg')) continue;
        if (String(fx.pseudoElement || '').startsWith('::view-transition')) continue; // the slow dissolve below is meant to play
        try {
          a.finish();
        } catch {
          /* one that cannot finish simply plays */
        }
      }
    };
  }
  /** Whether a change of look may dissolve slowly: the window can do it, the person has not turned animation off or asked for less motion. */
  const canDissolve = () => typeof document.startViewTransition === 'function' && !reduceMotion && prefs.animate && !document.hidden;
  function setStyle(style, { smooth = false } = {}) {
    if (!G || (style !== 'classic' && style !== 'glass')) return;
    const apply = () => {
      const calm = calmSwitch();
      prefs.style = style;
      savePrefs();
      G.setParams(prefs.glass);
      G.setTransparency(prefs.glassTransparency);
      G.setShape(prefs.glassShape);
      G.set(style === 'glass');
      renderStyle();
      renderBackground(); // the frosted window steps aside while the glass paints its own backdrop
      // Once now, and again before the next two paints: the glass scripts add their own classes a moment after the switch (a microtask later),
      // and those change the look again.
      calm();
      requestAnimationFrame(() => {
        calm();
        requestAnimationFrame(calm);
      });
    };
    // From the Settings buttons the old look dissolves into the new one (a view transition: motion.css, section 6). The change itself is made
    // inside it, so everything that moves because of it (boxes, rows, tabs) is already in place when the dissolve starts, and nothing bounces.
    if (smooth && style !== prefs.style && canDissolve()) {
      try {
        const vt = document.startViewTransition(apply);
        for (const p of [vt.ready, vt.finished]) p.catch(() => {}); // skipped (window hidden, or another change started): the change is still made
        vt.updateCallbackDone.catch((e) => console.error('Changing the style failed:', e));
        return;
      } catch {
        /* no transition: change it at once */
      }
    }
    apply();
  }
  // The question after Start (home.js draws it): owed until the person has answered, and only when there is a choice to make
  // (glass.js did not load: Classic is all there is). Answering applies the style, saves it and remembers that it was asked.
  const styleOwed = () => !!(G && SP && SP.owed(prefs));
  // The question before it, on a first install only (langpick.js says who): which language the app speaks. The language itself is kept by
  // i18n.js (the same saved choice as Settings, App, Language); here only the "asked" mark is kept, next to styleAsked.
  const I18 = window.AulaI18n || null;
  const langCodes = () => (I18 ? I18.LANGS.map((l) => l.code) : ['en']);
  const langOwed = () => !!(LP && I18 && I18.LANGS.length > 1 && LP.owed(prefs, I18.saved));
  const langStart = () => (LP ? LP.initial(langCodes(), I18 ? I18.lang : 'en') : 'en'); // what is highlighted when the question opens
  function chooseLang(code) {
    const a = LP ? LP.answer(langCodes(), code) : { lang: 'en', langAsked: true };
    if (I18) I18.set(a.lang); // applies it and saves it
    prefs.langAsked = a.langAsked;
    savePrefs();
  }
  const styleStart = () => (SP ? SP.initial(prefs) : 'classic'); // what is highlighted when the question opens
  // The options that go with a style, as the question shows them under the selected card: Classic has Blur and Keyboard background,
  // Liquid glass has its four sliders. Painting them does not save them; chooseStyle (and the Settings controls) do that.
  const styleOptions = () => ({ blur: prefs.blur, stageBgOn: prefs.stageBgOn, glass: { ...prefs.glass } });
  function applyStyleOptions(o) {
    if (!o) return;
    const root = document.documentElement;
    if (typeof o.blur === 'boolean') {
      prefs.blur = o.blur;
      root.classList.toggle('no-blur', !prefs.blur);
    }
    if (typeof o.stageBgOn === 'boolean') {
      prefs.stageBgOn = o.stageBgOn;
      root.classList.toggle('no-stage-bg', !prefs.stageBgOn);
    }
    if (G && o.glass) {
      prefs.glass = G.clean(o.glass);
      G.setParams(prefs.glass);
    }
  }
  // The picture the live preview sits over: the preset the person already uses, else the first one that ships with the app.
  function previewBg() {
    const cur = store.getItem(BG_PRESET_KEY);
    return BG && BG.isPresetName(cur) ? cur : bgPresets[0] || null;
  }
  function chooseStyle(style, opts) {
    const a = SP ? SP.answer(G ? style : 'classic') : { style: 'classic', styleAsked: true };
    applyStyleOptions(opts);
    if (G && a.style !== prefs.style) setStyle(a.style);
    prefs.styleAsked = a.styleAsked;
    savePrefs();
    renderStyle();
    renderStageBg();
  }

  function renderTheme() {
    if (!T) return;
    const seg = $('#segTheme');
    const i = Math.max(0, T.CHOICES.indexOf(T.pref()));
    for (const b of $$('.seg-btn', seg)) b.setAttribute('aria-checked', b.dataset.themePref === T.pref() ? 'true' : 'false');
    seg.style.setProperty('--i', i);
    $('#themeHint').textContent = T.pref() === 'system' ? `Following your system, which is ${T.resolved()} right now.` : 'Dark, light, or the same as your system.';
  }

  // Background: a picture the person picked (kept as a data URL under 'aula.bg'), one of the preset pictures in
  // src/img/backgrounds (only its file name is kept, under 'aula.bgPreset'), or a video / live wallpaper (the desktop app keeps
  // a copy in its own folder and only the copy's name is kept, under 'aula.bgVideo'). Only one is kept at a time and none is the
  // default. #appBg shows a picture (or an animated GIF); #appBgVideo shows a video.
  const BG_KEY = 'aula.bg';
  const BG_PRESET_KEY = 'aula.bgPreset';
  const BG_VIDEO_KEY = 'aula.bgVideo';
  const BG_PIC_KEY = 'aula.bgPicName'; // the kept copy (a recent-list name) of the picture saved under BG_KEY, so its tile is the selected one
  const BG_RECENT_KEY = 'aula.bgRecent'; // the pictures, videos and GIFs used lately, newest first: a JSON list of kept file names
  let sessionVideo = null; // a plain browser tab cannot keep a big file: the video lives until the tab closes ({ url, media })
  let bgCur = { kind: 'none', css: '' }; // what renderBackground() last painted
  const BG_OPACITY_KEY = 'aula.bgOpacity'; // how strongly the picture shows (0.1 to 1); one setting for both kinds
  let bgPresets = []; // the file names main.js found in the presets folder
  let bgRecent = BG.parseRecent(store.getItem(BG_RECENT_KEY)); // the recently used pictures / videos / GIFs (kept file names, newest first)
  // Only the desktop app can keep files, so only it keeps the recently used list. A plain browser tab shows just the one it is using.
  const canKeepRecent = () => !!(host && host.bgVideoBase && host.saveBackgroundPicture && host.readBackgroundPicture && host.tidyBackgroundVideo);
  // The tiles' fixed parts live in index.html; renderBgTiles() puts them in order (None, +, your own, recent, presets) each time.
  const bgBox = $('#bgPresets');
  const pickBtn = $('#bgPick'); // the "+" box
  const pickName = $('#bgPickName'); // its caption
  const customTile = $('#bgCustom'); // shown only for a picture or video of yours that has no recent tile
  const bgOpacity = () => BG.clampOpacity(store.getItem(BG_OPACITY_KEY));
  // Shows an opacity on the layer, the slider and its label. Does not save it.
  function paintOpacity(op) {
    $('#appBg').style.setProperty('--bg-opacity', String(op));
    $('#appBgVideo').style.setProperty('--bg-opacity', String(op)); // the video is a layer of its own, so it needs the value too
    const rng = $('#bgOpacity');
    const pct = Math.round(op * 100);
    if (+rng.value !== pct) rng.value = pct;
    rng.style.setProperty('--pf', (pct - +rng.min) / (+rng.max - +rng.min));
    rng.setAttribute('aria-valuetext', `${pct}%`);
    $('#bgOpacityVal').textContent = `${pct}%`;
  }
  function currentBackground() {
    const data = store.getItem(BG_KEY);
    if (BG.isDataImage(data)) {
      const pic = store.getItem(BG_PIC_KEY);
      return { kind: 'custom', css: BG.cssUrl(data), pic: BG.isPictureName(pic) ? pic : '' };
    }
    const name = store.getItem(BG_PRESET_KEY);
    if (BG.isPresetName(name)) return { kind: 'preset', name, css: BG.presetCss(name) };
    // A video: media is 'video' (played on #appBgVideo) or 'animated' (a GIF, painted on #appBg like a picture).
    const vname = store.getItem(BG_VIDEO_KEY);
    const base = host && host.bgVideoBase;
    if (BG.isVideoName(vname) && BG.videoUrl(base, vname)) {
      return { kind: 'video', name: vname, media: BG.mediaKind(vname), url: BG.videoUrl(base, vname), css: BG.videoCss(base, vname) };
    }
    if (sessionVideo) return { kind: 'video', name: '', media: sessionVideo.media, url: sessionVideo.url, css: `url("${sessionVideo.url}")` };
    return { kind: 'none', css: '' };
  }
  // Frosted window (Windows 11): the switch in Settings > Theme. It only shows through on the default background, so with
  // a picture (preset or the person's own) the window stays solid whatever the switch says. Hidden where it cannot work.
  // Classic and Liquid glass each keep their own setting (prefs.frost, on by default; prefs.glassFrost, off by default): the
  // glass over a frosted window is the light kind (js/glass.js, css/glass-frost.css), a look the person chooses.
  const frostOn = () => (prefs.style === 'glass' ? prefs.glassFrost : prefs.frost);
  function renderFrost(picture) {
    const F = window.AulaFrost;
    const can = !!(F && F.supported);
    const glass = prefs.style === 'glass';
    $('#frostRow').hidden = !can;
    if (!can) return;
    $('#swFrost').setAttribute('aria-checked', frostOn() ? 'true' : 'false');
    $('#frostHint').textContent = picture
      ? 'Not shown while a background picture is chosen. Remove the picture to see it.'
      : glass
        ? 'Frosted glass over your blurred desktop, like a glass pane. Only with the default background. The glass inside stays light and smooth.'
        : 'Lets the desktop show through the window, blurred. Only with the default background.';
    F.set(frostOn() && !picture);
  }
  // Stops the video layer and lets go of its file (so it can be deleted), and the small preview in Settings too.
  function releaseVideo() {
    const v = $('#appBgVideo');
    if (v.getAttribute('src')) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    delete v.dataset.url;
    const t = $('#bgThumb video');
    if (t) {
      t.removeAttribute('src');
      t.load();
      t.remove();
    }
  }
  // Whether this window is the one in front (the person is using it, not another program). Where there is no way to ask, it counts as yes.
  const windowFocused = () => typeof document.hasFocus !== 'function' || document.hasFocus();
  // What plays behind the app right now. A video or GIF only runs while somebody can see it and is using the app: the window shown
  // (not in the tray or minimised), the tab visible, the window in focus (it pauses when another program is clicked) and an app
  // screen up (the start screen hides the layer). The person chose it themselves, so "reduce motion" is not applied to it; Remove
  // is one click away.
  function syncBgMedia() {
    const shell = $('.shell');
    const go = windowShown && !document.hidden && windowFocused() && !!shell && shell.dataset.screen === 'app';
    const v = $('#appBgVideo');
    for (const p of $$('.bg-tile-pic[data-css]', bgBox)) p.style.backgroundImage = go ? p.dataset.css : ''; // the small previews of kept GIFs move only while the window is in use too
    if (bgCur.kind === 'video' && bgCur.media === 'video') {
      if (!go) v.pause();
      else if (v.getAttribute('src')) {
        const p = v.play();
        if (p && p.catch) p.catch(() => {}); // a video that cannot play is reported by its error event
      }
    } else if (bgCur.kind === 'video') {
      $('#appBg').style.backgroundImage = go ? bgCur.css : ''; // a GIF cannot be paused, so it is taken away while nobody looks or the window is out of focus
      $('#bgThumb').style.backgroundImage = go ? bgCur.css : ''; // and so is its small preview in Settings
    }
  }
  function renderBackground() {
    const cur = currentBackground();
    bgCur = cur;
    const on = cur.kind !== 'none';
    const isVideo = cur.kind === 'video' && cur.media === 'video'; // played on #appBgVideo, not painted on #appBg
    const layer = $('#appBg');
    document.documentElement.classList.toggle('has-picture', on); // the panels turn see-through (app.css)
    renderFrost(on);
    layer.style.backgroundImage = cur.kind === 'video' ? '' : cur.css; // a GIF is painted by syncBgMedia()
    layer.hidden = !on || isVideo;
    const vid = $('#appBgVideo');
    vid.muted = true;
    vid.hidden = !isVideo;
    if (isVideo) {
      if (vid.dataset.url !== cur.url) {
        vid.dataset.url = cur.url;
        vid.src = cur.url;
        vid.load();
      }
    } else releaseVideo();
    // A picture or video of yours (not a preset) is the selected recent tile. Where it has none (a browser tab, an older saved picture) a
    // tile of its own stands next to the + box instead; None takes it away again.
    const own = cur.kind === 'custom' || cur.kind === 'video';
    const tiles = $$('.bg-tile', bgBox).filter((t) => t !== pickBtn && t !== customTile);
    const isMine = (t) => (t.dataset.recent ? recentActive(cur, t.dataset.recent) : t.dataset.preset ? cur.kind === 'preset' && cur.name === t.dataset.preset : cur.kind === 'none');
    const recentShown = tiles.some((t) => t.dataset.recent && isMine(t));
    const alone = own && !recentShown;
    const thumb = $('#bgThumb');
    thumb.style.backgroundImage = alone && cur.kind === 'custom' ? cur.css : ''; // a GIF is painted by syncBgMedia()
    customTile.hidden = !alone;
    $('#bgCustomName').textContent = cur.media === 'video' ? 'Your video' : cur.media === 'animated' ? 'Your GIF' : 'Your picture';
    if (isVideo && alone) {
      // A still of the video: a small paused <video> showing its first frame (a canvas copy would be refused for a file: address).
      let tv = $('video', thumb);
      if (!tv) {
        tv = el('video', { class: 'bg-thumb-video', muted: true, preload: 'metadata', playsinline: true, tabindex: '-1', 'aria-hidden': 'true' });
        tv.muted = true;
        thumb.append(tv);
      }
      if (tv.dataset.url !== cur.url) {
        tv.dataset.url = cur.url;
        tv.src = `${cur.url}#t=0.1`;
      }
    } else {
      const tv = $('video', thumb);
      if (tv) {
        tv.removeAttribute('src');
        tv.load();
        tv.remove();
      }
    }
    $('#bgOpacity').disabled = !on;
    paintOpacity(bgOpacity());
    const anyMine = tiles.some(isMine);
    for (const t of tiles) {
      const mine = isMine(t);
      t.setAttribute('aria-checked', mine ? 'true' : 'false');
      t.tabIndex = mine || (!anyMine && t === tiles[0]) ? 0 : -1; // with a tile-less picture chosen no tile is selected, so the first (None) stays reachable by keyboard
    }
    syncBgMedia();
  }
  // Whether `name` (a recent tile) is the background in use: its video, or the picture it was kept as.
  function recentActive(cur, name) {
    return (cur.kind === 'video' && cur.name === name) || (cur.kind === 'custom' && cur.pic === name);
  }
  function setBackground(kind, value, picName) {
    store.removeItem(BG_KEY);
    store.removeItem(BG_PIC_KEY);
    store.removeItem(BG_PRESET_KEY);
    store.removeItem(BG_VIDEO_KEY);
    if (sessionVideo) {
      try {
        URL.revokeObjectURL(sessionVideo.url);
      } catch (_) {
        /* already gone */
      }
      sessionVideo = null;
    }
    if (kind === 'custom') {
      store.setItem(BG_KEY, value);
      if (BG.isPictureName(picName)) store.setItem(BG_PIC_KEY, picName);
    } else if (kind === 'preset') store.setItem(BG_PRESET_KEY, value);
    else if (kind === 'video') store.setItem(BG_VIDEO_KEY, value);
    // The kept files are looked after by the recent list (rememberRecent() / forgetRecent()), not by what is in use.
  }

  // ---- recently used: the last few pictures, videos and GIFs, shown as tiles right after the + box
  const saveRecent = () => {
    try {
      store.setItem(BG_RECENT_KEY, JSON.stringify(bgRecent));
    } catch (_) {
      /* not saved: the list is empty next time */
    }
  };
  let keepTimer = 0;
  // Deletes the kept files that are no longer in the list or in use. A moment later, so a tile's preview has let go of its file first
  // (Windows will not delete a file that is open); whatever cannot be deleted goes at the next start.
  function syncKeptFiles() {
    if (!canKeepRecent()) return;
    clearTimeout(keepTimer);
    keepTimer = setTimeout(() => {
      const active = store.getItem(BG_VIDEO_KEY);
      host.tidyBackgroundVideo([...bgRecent, ...(BG.isVideoName(active) ? [active] : [])]).catch(() => {});
    }, 400);
  }
  // Puts a name first in the list (the one just used). Gives true when the order of the tiles changed.
  function rememberRecent(name) {
    const r = BG.pushRecent(bgRecent, name);
    const changed = r.list.join('|') !== bgRecent.join('|');
    bgRecent = r.list;
    if (changed) saveRecent();
    if (r.dropped.length) syncKeptFiles(); // the oldest one is pushed out and its file goes
    return changed;
  }
  // After the background changed to `name` (or to something that is not a recent): redraw the tiles if their order changed, else just the selection.
  function showRecent(name) {
    if (name && rememberRecent(name)) renderBgTiles();
    else renderBackground();
  }
  // The x on a tile: forget it. If it is the background in use, the background goes back to None.
  function forgetRecent(name) {
    if (!bgRecent.includes(name)) return;
    if (recentActive(currentBackground(), name)) {
      setBackground('none');
      renderBackground(); // lets go of the video layer too
    }
    bgRecent = BG.dropRecent(bgRecent, name);
    saveRecent();
    renderBgTiles();
    syncKeptFiles();
  }
  // A shrunk picture (a data URL) -> kept as a file for the list. Gives its name, or '' where it cannot be kept.
  async function keepPictureFile(data) {
    if (!canKeepRecent() || !BG.isDataImage(data) || !data.startsWith('data:image/webp')) return '';
    try {
      const bin = atob(data.slice(data.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const r = await host.saveBackgroundPicture(bytes);
      return r && r.ok && BG.isPictureName(r.name) ? r.name : '';
    } catch (_) {
      return '';
    }
  }
  const bytesToDataUrl = (bytes, type) =>
    new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error('Could not open that picture.'));
      fr.readAsDataURL(new Blob([bytes], { type }));
    });
  let recentBusy = false;
  // A tile of the list was tapped: bring that picture or video back.
  async function chooseRecent(name) {
    if (recentBusy || !bgRecent.includes(name)) return;
    const kind = BG.recentKind(name);
    recentBusy = true;
    try {
      if (kind === 'image') {
        const r = await host.readBackgroundPicture(name);
        if (!r || !r.ok || !r.data) {
          forgetRecent(name); // its file is gone or damaged
          throw new Error((r && r.error) || 'Could not open that picture.');
        }
        const data = await bytesToDataUrl(r.data, r.type);
        if (!BG.isDataImage(data) || data.length > BG.MAX_STORED) throw new Error('Could not open that picture.');
        setBackground('custom', data, name);
      } else if (kind === 'video' || kind === 'animated') setBackground('video', name);
      else return;
      showRecent(name);
      toast('Background set.', 'ok');
    } catch (err) {
      toast(err && err.message ? err.message : 'Could not use that file.', 'bad');
    } finally {
      recentBusy = false;
    }
  }
  // An older version kept one picture or video of yours without a list: it becomes the first recent one, so its tile is shown selected.
  async function adoptCurrentBackground() {
    if (!canKeepRecent()) return;
    const vname = store.getItem(BG_VIDEO_KEY);
    if (BG.isVideoName(vname) && !bgRecent.includes(vname)) showRecent(vname);
    const data = store.getItem(BG_KEY);
    const pic = store.getItem(BG_PIC_KEY);
    if (BG.isDataImage(data) && !(BG.isPictureName(pic) && bgRecent.includes(pic))) {
      const name = await keepPictureFile(data);
      if (!name) return;
      if (store.getItem(BG_KEY) === data) store.setItem(BG_PIC_KEY, name); // still the same picture: this is its copy
      showRecent(name);
    }
  }
  // Builds the tiles: None, the "+" box, your own picture or video (only when it has no tile of its own below), the recently used ones,
  // then the built-in pictures found in the presets folder.
  function renderBgTiles() {
    // The previews of kept videos let go of their files before the tiles are replaced (a file that is open cannot be deleted on Windows).
    for (const v of $$('.bg-tile-wrap video', bgBox)) {
      v.removeAttribute('src');
      v.load();
    }
    const base = host && host.bgVideoBase;
    const radio = (attrs, pic, label, title) =>
      el('button', { class: 'bg-tile', type: 'button', role: 'radio', 'aria-checked': 'false', title: title || label, ...attrs }, pic, el('span', { class: 'bg-tile-name', text: label }));
    const none = radio({ class: 'bg-tile bg-tile-none' }, el('span', { class: 'bg-tile-pic', 'aria-hidden': 'true' }), 'None');
    const recent = bgRecent.map((name) => {
      const kind = BG.recentKind(name);
      const pic = el('span', { class: 'bg-tile-pic', 'aria-hidden': 'true' });
      if (kind === 'image') pic.style.backgroundImage = BG.recentCss(base, name);
      else if (kind === 'animated') pic.dataset.css = BG.recentCss(base, name); // a GIF moves: syncBgMedia() paints it only while the window is in use
      else {
        // A still of the video: a small paused <video> showing its first frame.
        const tv = el('video', { class: 'bg-thumb-video', muted: true, preload: 'metadata', playsinline: true, tabindex: '-1', 'aria-hidden': 'true' });
        tv.muted = true;
        tv.src = `${BG.recentUrl(base, name)}#t=0.1`;
        pic.append(tv);
      }
      const forget = el('button', { class: 'bg-tile-x', type: 'button', tabindex: '-1', 'data-forget': name, title: 'Remove from recent', 'aria-label': 'Remove from recent', text: '\u00d7' });
      return el('div', { class: 'bg-tile-wrap', role: 'presentation' }, radio({ 'data-recent': name }, pic, BG.recentLabel(name)), forget);
    });
    const presets = bgPresets.map((n) => {
      const pic = el('span', { class: 'bg-tile-pic', 'aria-hidden': 'true' });
      pic.style.backgroundImage = BG.presetCss(n);
      return radio({ 'data-preset': n }, pic, BG.presetLabel(n));
    });
    bgBox.replaceChildren(none, pickBtn, customTile, ...recent, ...presets);
    renderBackground();
  }
  // The presets folder was listed: make the tiles for its pictures. A remembered preset whose file is no longer there is forgotten.
  function renderBgPresets(names) {
    bgPresets = BG.presetNames(names);
    const saved = store.getItem(BG_PRESET_KEY);
    if (saved && !bgPresets.includes(saved)) store.removeItem(BG_PRESET_KEY);
    renderBgTiles();
  }

  function renderKeep() {
    const s = session;
    const snap = s.keepSnapshot();
    $('#swKeep').setAttribute('aria-checked', s.keepEnabled ? 'true' : 'false');
    let info;
    if (prefs.demo) info = 'Not used with the demo keyboard.';
    else if (!s.keepEnabled) info = 'Off. The app leaves the keyboard exactly as it finds it.';
    else if (snap && snap.at) info = `Remembered ${ago(Date.now() - snap.at)}. Settings you apply here, or change on the keyboard while this app is open, are remembered.`;
    else info = 'Nothing remembered yet. The app remembers your keyboard the first time it connects.';
    $('#keepInfo').textContent = info;
    $('#keepNow').disabled = !s.ready || prefs.demo || !snap || applying || s.restoring;
  }

  // Reset keyboard (Settings > Keyboard). The F75 Max and the F75 HE have their own sessions, so the button goes to whichever keyboard is connected.
  const maxOn = () => !!(MXU && MXU.active());
  let resetArmed = false;
  let resetTimer = 0;
  const RESET_LABEL = 'Reset keyboard';
  function disarmReset() {
    clearTimeout(resetTimer);
    resetArmed = false;
    const b = $('#kbReset');
    if (b) {
      b.textContent = RESET_LABEL;
      b.classList.add('ghost');
      b.removeAttribute('data-armed');
    }
  }

  function renderReset() {
    const b = $('#kbReset');
    if (!b) return;
    const max = maxOn() ? MXU.max : null;
    const free = max ? max.present && !max.busy : session.ready && !applying && !session.restoring;
    b.disabled = !free;
    if (!free && resetArmed) disarmReset();
    let info = '';
    if (max) {
      if (!max.present) info = 'Connect the keyboard first.';
      else if (MXU.family() === 'he') info = 'Sets the lighting back to its defaults and clears the per-key colours. The Hall-effect settings are not touched.';
      else if (!max.cable) info = 'On the 2.4G dongle the F75 Max resets its lighting, response and sleep. Plug in the USB-C cable to reset the per-key colours and key locks too.';
    } else if (!session.ready) info = 'Connect the keyboard first.';
    else {
      const left = [!session.readable.rgb && 'the palette', !session.readable.colors && 'the per-key colours'].filter(Boolean);
      if (left.length) info = `Over this connection the keyboard does not hand over ${left.join(' or ')}, so ${left.length > 1 ? 'they are' : 'it is'} left as it is.`;
    }
    $('#resetInfo').textContent = info;
    renderResetHotkey(max);
  }

  // The note under the button: the keyboard's own hard reset, for the keyboard that is connected. It is a hotkey pressed on the
  // keyboard, so the app sends nothing for it. With no keyboard connected (or the demo one) it lists the models instead.
  function renderResetHotkey(max) {
    const box = $('#resetHotkey');
    if (!box) return;
    const real = !prefs.demo && (max ? max.present : session.connected);
    if (max && MXU.family() === 'he') {
      // the F75 HE's own hard reset is not documented anywhere this app was built from, so no keys are named for it
      box.replaceChildren(el('b', { text: 'AULA F75 HE hard reset:' }), ' see the keyboard’s manual for its reset keys. This app does not send a reset to it.');
      return;
    }
    const hk = L.hardReset(max ? 'f75' : prefs.model); // every model uses the same keys; the Max is not in layout.js
    const name = max ? 'AULA F75 Max' : L.modelName(prefs.model);
    const keys = [];
    hk.keys.forEach((k, i) => keys.push(i ? ' + ' : '', el('kbd', { text: k })));
    box.replaceChildren(
      el('b', { text: real ? `${name} hard reset:` : 'Hard reset hotkey:' }),
      ' hold ',
      ...keys,
      ` on the keyboard for ${hk.hold} seconds.`,
      real ? '' : ' It works on the F75, F75 Pro, F87 and F75 Max. Connect a keyboard to see yours here.',
    );
  }

  async function doKeyboardReset() {
    if (maxOn()) {
      const max = MXU.max;
      if (max.busy || !max.present) return;
      const task = (fn) => (MO ? MO.task($('#kbReset'), fn) : fn());
      await task(async () => {
        const r = await max.factoryReset();
        if (!r.ok) {
          toast(`Could not reset the keyboard: ${r.error}`, 'bad', 8000);
          return false;
        }
        if (r.skipped && r.skipped.length) toast(`Lighting, response and sleep were reset. The ${r.skipped.join(' and ')} need the USB-C cable.`, 'warn', 8000);
        else if (!r.confirmed) toast(r.note, 'warn', 8000);
        else toast('The keyboard is back to its defaults.', 'ok');
        return r.confirmed && !(r.skipped && r.skipped.length);
      });
      MXU.render();
      render();
      return;
    }
    if (applying || session.restoring || !session.ready) return;
    applying = true;
    txPhase = '';
    clearTimeout(txHoldTimer);
    txHold = null;
    setProgress(0);
    if (MO) MO.link('tx', 'Resetting');
    renderApply();
    let kind = 'bad';
    try {
      if (KUI) KUI.clearPending(); // key edits that were not applied would no longer match the keyboard
      const r = await session.factoryReset(setProgress);
      if (!r.ok && !r.written.length && r.error) {
        toast(`Could not reset the keyboard: ${r.error}`, 'bad', 8000);
        return;
      }
      let keys = { ok: true, changed: 0, failed: 0, skipped: true };
      if (KUI && session.ready && r.ok) keys = await KUI.ka.resetToOriginal();
      const lightingOk = r.ok && r.modeOk !== false;
      const parts = [];
      if (r.skipped && r.skipped.length) parts.push(`The ${r.skipped.join(' and ')} cannot be read over this connection, so they were left as they are.`);
      if (!keys.skipped && keys.changed) parts.push(`${plural(keys.changed, 'key')} put back.`);
      if (!keys.skipped && keys.failed) parts.push(`${plural(keys.failed, 'key')} could not be put back${keys.error ? `: ${keys.error}` : '.'}`);
      if (lightingOk && !keys.failed) {
        kind = 'ok';
        toast(`The keyboard is back to its defaults. ${parts.join(' ')}`.trim(), 'ok', parts.length ? 7000 : 4600);
      } else if (!lightingOk) {
        kind = 'warn';
        toast(`The keyboard answered but did not keep every default. Close other keyboard software (such as the official AULA driver) and try again. ${parts.join(' ')}`.trim(), 'warn', 9000);
      } else {
        kind = 'warn';
        toast(`Lighting was reset. ${parts.join(' ')}`.trim(), 'warn', 9000);
      }
    } catch (err) {
      toast(`Could not reset the keyboard: ${err.message}`, 'bad', 8000);
    } finally {
      applying = false;
      holdTx(kind);
      render();
    }
  }

  let ifaceBusy = false;
  /** A plain-text report on what is plugged in and how this app got on with it, for adding support for a model. */
  async function buildCompatReport() {
    const s = session;
    const lines = [
      `Aula Control ${$('#verText') ? $('#verText').textContent : ''}`.trim(),
      `Date: ${new Date().toISOString()}`,
      `System: ${navigator.userAgent}`,
      `Model selected in the app: ${L.modelName(prefs.model)}${prefs.modelSet ? ' (chosen by hand)' : ' (automatic)'}`,
      `Status: ${s.status}${s.statusDetail ? ` (${s.statusDetail})` : ''}`,
      `Connected through: ${s.iface || 'nothing'}${s.productName ? `, USB name "${s.productName}"` : ''}`,
      `Spoken to with: ${s.link === 'feature' ? 'feature report 0x06 (USB-C cable protocol)' : s.link === 'output' ? '20-byte reports 0x13 (dongle protocol)' : s.link || 'nothing'}`,
      `Not read from the keyboard: ${s.unread.length ? s.unread.join(', ') : 'nothing missing'}`,
      `Link statistics: ${window.AulaTransport && window.AulaTransport.describeStats ? window.AulaTransport.describeStats(s.linkStats) : 'not available'}`,
      '',
      'USB devices visible to the app (ids, usages and report sizes come from the descriptor the keyboard already publishes; nothing was sent to it for this):',
    ];
    try {
      const list = prefs.demo ? [] : await W.listPermitted();
      if (!list.length) lines.push('  none');
      for (const d of list) {
        lines.push(`  ${d.id}  "${d.name}"  ${d.known ? `known as ${d.known}, ${d.supported ? 'supported' : 'NOT supported'}` : `not in the known list${d.why ? `, NOT supported: ${d.why}` : ''}`}  feature report 0x06: ${d.feature === null ? 'unknown' : d.feature ? 'declared' : 'not declared'}`);
        for (const c of d.collections) lines.push(`      usage page ${c.usagePage}, usage ${c.usage}${c.reports ? `  ${c.reports}` : ''}`);
      }
    } catch (err) {
      lines.push(`  could not list devices: ${err.message}`);
    }
    await loadCustomDevices();
    if (customInfo.devices.length || customInfo.problems.length) {
      lines.push('', `Keyboards added by hand${customInfo.file ? ` (${customInfo.file})` : ''}:`);
      for (const d of customInfo.devices) lines.push(`  ${d.vid.toString(16).padStart(4, '0')}:${d.pid.toString(16).padStart(4, '0')}  ${d.label}, ${d.link}`);
      for (const why of customInfo.problems) lines.push(`  refused: ${why}`);
    }
    // What the interfaces say about the F75 Max screen (read from the same descriptors; nothing is sent).
    try {
      const reach = !prefs.demo && window.AulaMax ? window.AulaMax.screenReach(await W.listPermitted()) : null;
      if (reach && (reach.lines.length || reach.cable !== 'missing' || reach.dongle !== 'missing')) {
        lines.push('', 'F75 Max screen:', ...reach.verdict.map((v) => `  ${v}`), ...reach.lines.map((l) => `  ${l}`));
      }
    } catch (_) {
      /* the report is still useful without it */
    }
    const log = s.exportLog();
    lines.push('', 'Connection log:', log || '  (empty)');
    // The traffic recorder (js/capture-ui.js): where the full recording is, and its last lines, so one file says what went over the link.
    try {
      if (window.AulaCapture && window.AulaCapture.reportText) lines.push(await window.AulaCapture.reportText(200));
    } catch (_) {
      /* the report is still useful without it */
    }
    return lines.join('\n');
  }

  /** Diagnostics: where the F75 Max screen can be reached. Reads the interface list only. */
  async function checkMaxScreen() {
    const box = $('#maxReach');
    if (!box) return;
    box.textContent = '';
    if (prefs.demo) {
      box.append(el('p', { class: 'empty', text: 'Demo mode is on, so real USB devices are ignored.' }));
      return;
    }
    if (!window.AulaMax || !W.hasHid()) {
      box.append(el('p', { class: 'empty', text: 'USB access is not available in this window.' }));
      return;
    }
    try {
      const r = window.AulaMax.screenReach(await W.listPermitted());
      const tone = (state, good) => (state === good ? 'good' : state === 'missing' ? '' : 'warn');
      const row = (text, cls) => box.append(el('div', { class: 'iface' }, el('div', { class: 'iface-top' }, el('span', { text }), cls ? el('span', { class: `tag ${cls}`, text: cls === 'good' ? 'Found' : 'Not found' }) : null)));
      row(r.verdict[0], tone(r.cable, 'screen'));
      row(r.verdict[1], r.dongle === 'larger' ? 'good' : r.dongle === 'small' ? 'warn' : '');
      for (const l of r.lines) box.append(el('div', { class: 'iface-sub', text: l }));
    } catch (err) {
      box.append(el('p', { class: 'empty', text: `Could not list devices: ${err.message}` }));
    }
  }

  async function refreshIfaces() {
    if (ifaceBusy) return;
    ifaceBusy = true;
    const box = $('#ifaces');
    try {
      box.textContent = '';
      if (prefs.demo) {
        box.append(el('p', { class: 'empty', text: 'Demo mode is on, so real USB devices are ignored.' }));
        return;
      }
      const list = await W.listPermitted();
      if (!list.length) {
        box.append(el('p', { class: 'empty', text: W.hasHid() ? 'No AULA interfaces visible to the app yet.' : 'USB access is not available in this window.' }));
        return;
      }
      for (const d of list) {
        const tag = d.known && d.vendor
          ? d.supported ? el('span', { class: 'tag good', text: d.custom ? 'Added by hand' : 'Supported' }) : el('span', { class: 'tag warn', text: 'Not supported' })
          : el('span', { class: 'tag', text: d.vendor ? 'Vendor interface' : 'Standard input' });
        box.append(
          el('div', { class: 'iface' },
            el('div', { class: 'iface-top' }, el('span', { text: d.name }), tag),
            el('div', { class: 'iface-sub', text: `${d.id}  ${d.collections.map((c) => `${c.usagePage}/${c.usage}`).join('  ')}` }),
          ),
        );
      }
    } catch (err) {
      box.append(el('p', { class: 'empty', text: `Could not list devices: ${err.message}` }));
    } finally {
      ifaceBusy = false;
    }
  }

  // ---------------------------------------------------------------- apply bar

  function describeDirty() {
    const k = session.dirtyKeys();
    const parts = [];
    if (k.includes('led')) parts.push('lighting');
    if (k.includes('rgb')) parts.push('colours');
    if (k.includes('colors')) parts.push('per-key colours');
    return parts.length ? `Unsaved changes to ${parts.join(' and ')}` : 'Unsaved changes';
  }

  // The apply bar doubles as the transfer display. While writing it goes through three phases: 'prep' (the keyboard's
  // current blocks are read first), 'send' (packets going out; the fill is the real progress) and 'check' (reading it back).
  // When the write ends the bar stays for a moment showing the result ('ok', 'warn' or 'bad') before it leaves.
  let txPhase = '';
  let txHold = null; // { kind, msg }
  let txHoldTimer = 0;
  let barLeave = 0;
  const TX_TEXT = { prep: 'Preparing', send: 'Transmitting', check: 'Verifying' };
  const HOLD_TEXT = { ok: 'Sent to keyboard', warn: 'Sent, check the result', bad: 'Could not send' };

  function setProgress(p) {
    const pct = Math.max(0, Math.min(100, Math.round(p * 100)));
    $('#progressFill').style.width = `${pct}%`;
    $('#txPct').textContent = `${pct}%`;
    const phase = p <= 0 ? 'prep' : p >= 1 ? 'check' : 'send';
    txPhase = phase;
    $('#applybar').dataset.tx = phase;
    $('#applyMsg').textContent = TX_TEXT[phase];
    if (MO) MO.label(phase === 'send' ? `Sending ${pct}%` : TX_TEXT[phase]);
  }

  /** Keeps the apply bar (and the link animation on the preview) on screen for a moment with the outcome. */
  function holdTx(kind) {
    clearTimeout(txHoldTimer);
    txHold = { kind, msg: HOLD_TEXT[kind] };
    txHoldTimer = setTimeout(() => {
      txHold = null;
      render();
    }, kind === 'ok' ? 1300 : 1900);
    if (MO) MO.link(kind, kind === 'ok' ? 'Sent' : kind === 'warn' ? 'Check result' : 'Failed');
  }

  function renderApply() {
    const bar = $('#applybar');
    const dirtyNow = session.ready && session.dirty && !session.restoring;
    const show = dirtyNow || applying || !!txHold;
    if (show) {
      clearTimeout(barLeave);
      bar.classList.remove('leaving');
      bar.hidden = false;
    } else if (!bar.hidden && !bar.classList.contains('leaving')) {
      if (!MO || MO.reduced()) {
        bar.hidden = true;
      } else {
        bar.classList.add('leaving');
        barLeave = setTimeout(() => {
          bar.hidden = true;
          bar.classList.remove('leaving');
        }, 220);
      }
    }
    if (!show) return;
    const holding = !applying && !dirtyNow ? txHold : null;
    bar.dataset.tx = applying ? txPhase || 'prep' : holding ? holding.kind : '';
    if (!applying) $('#applyMsg').textContent = holding ? holding.msg : describeDirty();
    const label = applying ? 'Sending…' : holding ? (holding.kind === 'ok' ? 'Sent' : holding.kind === 'warn' ? 'Check' : 'Failed') : 'Apply to keyboard';
    const lbl = $('#btnApply .lbl');
    if (lbl.textContent !== label) lbl.textContent = label;
    $('#btnApply').disabled = applying || !session.ready || !!holding;
    $('#btnRevert').disabled = applying || !!holding;
    $('#progress').hidden = !(applying || holding);
  }

  async function doApply() {
    if (applying || session.restoring || !session.ready || !session.dirty) return;
    applying = true;
    txPhase = '';
    clearTimeout(txHoldTimer);
    txHold = null;
    setProgress(0);
    if (MO) MO.link('tx', 'Preparing');
    renderApply();
    const asked = session.effect();
    try {
      const r = await session.apply(setProgress);
      const live = P.effectOf(r.mode);
      if (r.colorsMissing && r.ok && r.modeOk) {
        // Per-key is on, but the keyboard does not hand its colours over this link and none were painted in this app: nothing could go out with the change.
        toast('The change was sent, but the per-key colours could not be sent with it: this link cannot read them from the keyboard and none were painted in this app yet. If the keys went dark, paint any key in the Per-key tab and press Apply to bring them back.', 'warn', 12000);
      } else if (r.ok && r.modeOk && r.unverified && r.unverified.length) {
        const unchecked = r.unverified.includes('led') ? 'the lighting settings' : r.unverified.includes('colors') ? 'per-key colours' : 'the palette';
        const why = r.slowLink ? `The keyboard was slow to send ${unchecked} back, so that part could not be checked.` : `The cable cannot report ${unchecked} back, so that part could not be checked.`;
        toast(`${r.written.includes('led') && live ? `${live.name} is now running on the keyboard.` : 'Sent to the keyboard.'} ${why}`, 'ok', 7000);
      } else if (r.ok && r.modeOk) {
        toast(r.written.includes('led') && live ? `${live.name} is now running on the keyboard.` : 'Saved to the keyboard.', 'ok');
      } else if (!r.modeOk) {
        toast(`The keyboard is running ${live ? live.name : `mode ${r.mode}`} instead of ${asked ? asked.name : 'the effect you chose'}. Close other keyboard software (such as the official AULA driver) and try again.`, 'warn', 10000);
      } else {
        toast('The keyboard answered but did not keep every change. Try the other connection mode and close other keyboard software.', 'warn', 8000);
      }
      holdTx(r.ok && r.modeOk && !r.colorsMissing ? 'ok' : 'warn');
    } catch (err) {
      toast(`Could not write to the keyboard: ${err.message} Your changes are still here, so you can try again.`, 'bad', 8000);
      holdTx('bad');
    } finally {
      applying = false;
      render();
    }
  }

  // ------------------------------------------------------------------ actions

  const TAB_ORDER = ['lighting', 'perkey', 'keys', 'tft', 'battery', 'settings'];

  // Settings has four pages: Keyboard, App, Theme and Debugging (always last). It opens on Keyboard; the page is not saved.
  const SET_PAGES = ['keyboard', 'app', 'theme', 'debug'];
  let setPage = 'keyboard';
  function renderSettingsPage() {
    const seg = $('#segSetPage');
    seg.style.setProperty('--i', SET_PAGES.indexOf(setPage));
    for (const b of $$('.seg-btn', seg)) {
      const on = b.dataset.setPage === setPage;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    for (const pg of $$('.set-page')) pg.hidden = pg.id !== `setpage-${setPage}`;
  }
  function setSettingsPage(p) {
    if (!SET_PAGES.includes(p) || p === setPage) return;
    setPage = p;
    renderSettingsPage();
    if (p === 'debug') refreshIfaces(); // the list of interfaces is current when the page opens
  }
  function setTab(t) {
    if (MXU && MXU.active() && t === 'battery') return; // the Max's battery sits in the header chip; the F75 panel does not apply
    if (t === 'tft' && !tftTabOn()) return; // only an F75 Max has a TFT Editor
    // Panels slide in from the side the new tab sits on.
    const panels = $('.panels');
    if (panels && t !== tab) panels.dataset.dir = TAB_ORDER.indexOf(t) >= TAB_ORDER.indexOf(tab) ? 'fwd' : 'back';
    tab = t;
    drag = null;
    render();
    if (t === 'settings') refreshIfaces();
  }

  async function connectFlow() {
    if (prefs.demo) return setDemo(false);
    try {
      await W.requestAccess();
    } catch (err) {
      if (err && err.name !== 'NotFoundError' && err.name !== 'AbortError') toast(`Could not open the device chooser: ${err.message}`, 'bad');
    }
    await session.connectAuto();
    refreshIfaces();
  }

  // prefs.modelBeforeDemo (see where the prefs are loaded) is put back when the demo ends, unless they picked a model by hand in Settings
  // meanwhile (applyModel drops it then), so trying the demo F87 does not leave a real F75 drawn as an F87. This holds whether or not
  // the model had been chosen by hand before the demo.

  async function setDemo(on, label = 'Demo keyboard') {
    if (on && MXU && MXU.active() && MXU.max.demo) MXU.leave(); // the demo F75 Max gives way to the demo F75
    prefs.demo = !!on;
    if (!on) {
      const back = prefs.modelBeforeDemo;
      delete prefs.modelBeforeDemo;
      if (L.hasModel(back) && back !== prefs.model) applyModel(back);
    }
    savePrefs();
    session.disconnect();
    demoKb = null;
    sel.clear();
    await session.connectAuto();
    refreshIfaces();
    if (on) toast(`${label} on. Changes stay in the demo.`, 'info');
  }

  /** The simulated keyboard as one exact model: 'f75', 'f75pro' or 'f87' (the cards of the Demo keyboards screen). */
  async function startDemo(modelId) {
    if (!L.hasModel(modelId)) return setDemo(true);
    if (!L.hasModel(prefs.modelBeforeDemo)) prefs.modelBeforeDemo = prefs.model; // saved by applyModel just below
    const label = `Demo ${L.modelName(modelId)}`;
    if (prefs.demo) {
      // Already simulating: applyModel starts the simulated keyboard again on the new model.
      if (prefs.model !== modelId) {
        applyModel(modelId);
        toast(`${label} on. Changes stay in the demo.`, 'info');
      }
      return undefined;
    }
    applyModel(modelId); // the demo is off, so this only switches the layout; the demo then starts on it
    return setDemo(true, label);
  }

  async function readBatteryNow() {
    const btn = $('#batRefresh');
    if (btn.classList.contains('is-busy')) return;
    const read = async () => {
      let p = null;
      if (session.ready) {
        try {
          p = await session.pollBattery();
        } catch (_) {
          p = null;
        }
      }
      if (p === null && host && !prefs.demo) {
        const r = await host.bluetoothBattery(BT_PATTERN);
        if (r) {
          session.setBattery(r.level, 'bluetooth');
          p = r.level;
        }
      }
      if (p === null) toast('The keyboard did not report a battery level. Over USB-C some keyboards do not; try the 2.4G dongle.', 'warn', 7000);
      return p !== null;
    };
    if (MO) MO.link('rx', 'Reading battery');
    try {
      const got = MO ? await MO.task(btn, read) : await read();
      if (MO) MO.link(got ? 'ok' : 'warn', got ? 'Updated' : undefined);
    } catch (_) {
      if (MO) MO.link('bad');
    } finally {
      render();
    }
  }

  // ------------------------------------------------------- refresh (F5 / Ctrl+R)

  let refreshing = false;
  let refreshArmedAt = 0;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function doRefresh() {
    if (MXU && MXU.active()) return MXU.refresh();
    if (refreshing) return;

    // A refresh throws away edits that were not applied, so ask once before doing it.
    if (session.ready && session.dirty && Date.now() - refreshArmedAt > 4000) {
      refreshArmedAt = Date.now();
      toast('Refreshing replaces your unsaved changes. Press F5 again to continue.', 'warn', 4200);
      return;
    }
    refreshArmedAt = 0;

    refreshing = true;
    if (MO) MO.link('rx', 'Reading');
    const t0 = Date.now();
    let result = { kind: 'ok', msg: '' };
    try {
      if (!session.connected || session.status === 'error') {
        await session.connectAuto();
        if (!session.ready && host && !prefs.demo) {
          const r = await host.bluetoothBattery(BT_PATTERN).catch(() => null);
          if (r) session.setBattery(r.level, 'bluetooth');
        }
        if (session.ready) result.msg = 'Keyboard found. Settings and battery read.';
        else if (session.status === 'asleep') result = { kind: 'warn', msg: 'The keyboard is asleep. Press any key on it to wake it.' };
        else if (session.battery.source === 'bluetooth' && session.battery.at && Date.now() - session.battery.at < 5000) result.msg = `Battery read over Bluetooth: ${session.battery.percent}%.`;
        else result = { kind: 'warn', msg: 'No keyboard answered. Check the cable or dongle and try again.' };
      } else if (session.status === 'asleep') {
        await session.checkOnline();
        if (session.ready) result.msg = 'The keyboard is awake. Settings read.';
        else result = { kind: 'warn', msg: 'The keyboard is still asleep. Press any key on it.' };
      } else {
        await session.refresh();
        const p = session.battery.percent;
        result.msg = p === null ? 'Settings read from the keyboard.' : `Settings read from the keyboard. Battery ${p}%.`;
      }
    } catch (err) {
      result = { kind: 'bad', msg: `Refresh failed: ${err.message}` };
    }
    // Keep the "Reading" animation on the status dot up long enough to be seen, even when the keyboard answers instantly.
    const left = 700 - (Date.now() - t0);
    if (left > 0) await wait(left);
    toast(result.msg, result.kind === 'ok' ? 'ok' : result.kind, result.kind === 'ok' ? 3200 : 6000);
    if (MO) MO.link(result.kind, result.kind === 'ok' ? 'Updated' : undefined);
    refreshing = false;
    refreshIfaces();
    render();
  }

  // Low battery alert fires once per drop, and re-arms after the level recovers.
  let lowArmed = true;
  function checkLowBattery(p) {
    if (!prefs.low) return;
    if (p > prefs.low + 5) lowArmed = true;
    if (p <= prefs.low && lowArmed) {
      lowArmed = false;
      const msg = `${p}% left. Plug in the USB-C cable to charge.`;
      toast(`Keyboard battery is low. ${msg}`, 'warn', 9000);
      if (host) host.notify('Keyboard battery is low', msg);
    }
  }

  // The red breathing light on the keyboard (Session.setLowLight). It comes on at the same level as the low battery alert and
  // goes off when the keyboard is charging or has climbed 5 points above that level, so a reading that hovers at the limit
  // does not make it flicker. It only ever acts while the keyboard is connected over the dongle or the cable.
  let lowLightBusy = false;
  let lowLightRetryAt = 0;
  async function syncLowLight() {
    if (lowLightBusy || !session.ready) return;
    const p = session.battery.percent;
    if (p === null && !session.charging) return; // no reading yet (just connected): the light stays as it is until there is one
    const low = prefs.lowLight && prefs.low > 0 && p !== null && !session.charging;
    const want = !!low && p <= (session.lowLight ? prefs.low + 5 : prefs.low);
    if (want === session.lowLight) return;
    if (Date.now() < lowLightRetryAt) return;
    lowLightBusy = true;
    try {
      const r = await session.setLowLight(want);
      // A write that failed is not tried again for two minutes, so a keyboard that refuses it is not written to every poll.
      if (!r.changed && (r.reason === 'write-failed' || r.reason === 'error')) lowLightRetryAt = Date.now() + 2 * 60 * 1000;
    } catch (_) {
      lowLightRetryAt = Date.now() + 2 * 60 * 1000;
    } finally {
      lowLightBusy = false;
      scheduleRender();
    }
  }

  // Fully charged: the engine says so once per charge, when a reading reaches 100 after a lower one.
  function onFullyCharged(b) {
    if (!prefs.full) return;
    const msg = 'Battery is at 100%. You can unplug the cable.';
    toast(`Keyboard fully charged. ${msg}`, 'ok', 9000);
    if (host) host.notify('Keyboard fully charged', msg);
  }

  // ------------------------------------------------------------------- wiring

  function wire() {
    if (KUI) KUI.wire();
    for (const b of $$('.tab-btn')) b.addEventListener('click', () => setTab(b.dataset.tab));
    $('.tabs').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const btns = $$('.tab-btn').filter((b) => !b.hidden); // the TFT Editor tab is left out while no F75 Max is on screen
      const i = btns.findIndex((b) => b.dataset.tab === tab);
      const next = i < 0 ? btns[e.key === 'ArrowRight' ? 0 : btns.length - 1] : btns[(i + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length];
      setTab(next.dataset.tab);
      next.focus();
      e.preventDefault();
    });
    // Hold and drag on the tab bar: the lens follows the pointer and the screen changes when the button is let go.
    if (DS) {
      DS.attach($('.tabs'), {
        items: () => $$('.tab-btn').filter((b) => !b.hidden && b.offsetWidth > 0),
        paint: (f, box) => {
          const ind = $('#tabInd');
          ind.style.opacity = ''; // it is hidden on the Battery screen, where no tab is selected
          ind.style.setProperty('--x', `${box.left}px`);
          ind.style.setProperty('--w', `${box.width}px`);
        },
        pick: (i, list) => {
          if (list[i].dataset.tab !== tab) setTab(list[i].dataset.tab);
        },
        end: placeTabInd,
      });
    }
    $('#batChip').addEventListener('click', () => setTab('battery'));

    // settings pages
    for (const b of $$('#segSetPage .seg-btn')) b.addEventListener('click', () => setSettingsPage(b.dataset.setPage));
    $('#segSetPage').addEventListener('keydown', (e) => {
      const i = SET_PAGES.indexOf(setPage);
      let n = -1;
      if (e.key === 'ArrowRight') n = (i + 1) % SET_PAGES.length;
      else if (e.key === 'ArrowLeft') n = (i + SET_PAGES.length - 1) % SET_PAGES.length;
      else if (e.key === 'Home') n = 0;
      else if (e.key === 'End') n = SET_PAGES.length - 1;
      if (n < 0) return;
      setSettingsPage(SET_PAGES[n]);
      $(`#setnav-${SET_PAGES[n]}`).focus();
      e.preventDefault();
    });
    renderSettingsPage();

    // lighting
    $('#palInput').addEventListener('input', (e) => {
      const rgb = P.hexToRgb(e.target.value);
      const fx = session.effect();
      if (rgb && fx) session.setPaletteColor(P.getColorIndex(session.cur.led, fx), rgb);
    });
    $('#palHex').addEventListener('input', (e) => {
      const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
      const rgb = P.hexToRgb(v);
      e.target.setAttribute('aria-invalid', rgb ? 'false' : 'true');
      if (!rgb) return;
      const fx = session.effect();
      if (fx) session.setPaletteColor(P.getColorIndex(session.cur.led, fx), rgb);
    });
    $('#palHex').addEventListener('blur', () => scheduleRender());
    $('#sleepSel').addEventListener('change', (e) => session.setSleepValue(+e.target.value));

    // per-key
    if (IMG) {
      $('#pkImgCtl').append(IMG.controls);
      $('#pkImage').append(IMG.stage);
    }
    for (const b of $$('#segTool .seg-btn')) {
      b.addEventListener('click', () => {
        prefs.tool = b.dataset.tool;
        savePrefs();
        render();
      });
    }
    for (const b of $$('#segPaint .seg-btn')) {
      b.addEventListener('click', () => {
        prefs.paint = b.dataset.paint;
        savePrefs();
        syncPaintUI();
        render();
      });
    }
    for (const b of $$('#segDir .seg-btn')) {
      b.addEventListener('click', () => {
        prefs.pkDir = b.dataset.dir;
        savePrefs();
        syncPaintUI();
      });
    }
    for (const b of $$('.pk-stop')) {
      b.addEventListener('click', () => {
        pk.stop = b.dataset.stop;
        syncPaintUI();
      });
    }
    $('#pkSwap').addEventListener('click', () => {
      [pk.a, pk.b] = [pk.b, pk.a];
      prefs.pkA = pk.a;
      prefs.pkB = pk.b;
      savePrefs();
      syncPaintUI();
    });
    $('#pkInput').addEventListener('input', (e) => setPkColor(e.target.value));
    $('#pkHex').addEventListener('input', (e) => {
      const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
      const rgb = P.hexToRgb(v);
      e.target.setAttribute('aria-invalid', rgb ? 'false' : 'true');
      if (rgb) setPkColor(hexOf(rgb), { keepHex: true });
    });
    $('#pkPaintSel').addEventListener('click', () => paintLeds([...sel], true));
    $('#pkSelAll').addEventListener('click', () => {
      for (const l of ALL_LEDS) sel.add(l);
      render();
    });
    $('#pkSelNone').addEventListener('click', () => {
      sel.clear();
      render();
    });
    $('#pkAll').addEventListener('click', () => paintLeds(ALL_LEDS));
    $('#pkBlack').addEventListener('click', () => session.paintKeys(ALL_LEDS, [0, 0, 0]));

    // battery
    $('#batRefresh').addEventListener('click', readBatteryNow);
    $('#histClear').addEventListener('click', () => {
      session.clearHistory();
      chartSig = '';
      render();
    });
    $('#swBlur').addEventListener('click', () => {
      prefs.blur = !prefs.blur;
      document.documentElement.classList.toggle('no-blur', !prefs.blur);
      savePrefs();
      renderStyle();
    });
    $('#swStageBg').addEventListener('click', () => {
      prefs.stageBgOn = !prefs.stageBgOn;
      document.documentElement.classList.toggle('no-stage-bg', !prefs.stageBgOn);
      savePrefs();
      renderStageBg();
    });
    $('#swFrost').addEventListener('click', () => {
      if (prefs.style === 'glass') prefs.glassFrost = !prefs.glassFrost;
      else prefs.frost = !prefs.frost;
      savePrefs();
      renderFrost(currentBackground().kind !== 'none');
    });
    $('#swFull').addEventListener('click', () => {
      prefs.full = !prefs.full;
      savePrefs();
      render();
      if (prefs.full) toast('You will be told when the keyboard is fully charged.', 'info');
    });
    $('#lowSel').addEventListener('change', (e) => {
      prefs.low = +e.target.value;
      lowArmed = true;
      savePrefs();
      syncLowLight();
    });
    $('#swLowLight').addEventListener('click', () => {
      prefs.lowLight = !prefs.lowLight;
      lowLightRetryAt = 0;
      savePrefs();
      render();
      syncLowLight();
    });

    // device
    const withTask = (sel, fn) => (MO ? MO.task($(sel), fn) : fn());
    $('#devList').addEventListener('click', refreshIfaces);
    $('#maxReachBtn').addEventListener('click', checkMaxScreen);
    // What the app saw while looking for the keyboard (which interface answered, what each one said), for troubleshooting.
    $('#devLog').addEventListener('click', async () => {
      const text = session.exportLog();
      if (!text) return toast('Nothing has been logged yet.', 'warn');
      const ok = await saveText(`aula-connection-log-${new Date().toISOString().slice(0, 10)}.txt`, text);
      if (ok) toast('Log saved.', 'ok');
    });
    // theme: Settings has the three choices (dark, light, system)
    for (const b of $$('#segTheme .seg-btn')) b.addEventListener('click', () => setTheme(b.dataset.themePref));
    // style: Classic or Liquid glass, and the glass sliders (the picture follows the slider while it moves; saved on release)
    for (const b of $$('#segStyle .seg-btn')) b.addEventListener('click', () => setStyle(b.dataset.stylePref, { smooth: true }));
    for (const rng of $$('#glassSection input[data-glass]')) {
      rng.addEventListener('input', () => {
        prefs.glass = G.clean({ ...prefs.glass, [rng.dataset.glass]: rng.value });
        G.setParams(prefs.glass);
        renderStyle();
      });
      rng.addEventListener('change', savePrefs);
    }
    for (const b of $$('#segGlass .seg-btn')) {
      b.addEventListener('click', () => {
        const look = G.PRESETS[b.dataset.glassPreset];
        if (!look) return;
        prefs.glass = G.clean(look);
        G.setParams(prefs.glass);
        savePrefs();
        renderStyle(); // the sliders below follow the look, so Customise starts from it
      });
    }
    for (const b of $$('#segGlassShape .seg-btn')) {
      b.addEventListener('click', () => {
        prefs.glassShape = G.cleanShape(b.dataset.glassShape);
        G.setShape(prefs.glassShape);
        savePrefs();
        renderStyle();
      });
    }
    // Transparency: like the four sliders, the glass follows the slider while it moves and the number is saved on release
    const gTr = $('#gTransparency');
    if (gTr) {
      gTr.addEventListener('input', () => {
        prefs.glassTransparency = G.cleanTransparency(gTr.value);
        G.setTransparency(prefs.glassTransparency);
        renderGlassTransparency();
      });
      gTr.addEventListener('change', savePrefs);
    }
    $('#glassCustomBtn').addEventListener('click', () => {
      glassCustomOpen = !glassCustomOpen;
      renderGlassPreset();
    });
    $('#glassReset').addEventListener('click', () => {
      prefs.glass = G.clean(null);
      prefs.glassShape = G.DEFAULT_SHAPE; // Reset is back to the Default look, edge shape included
      prefs.glassTransparency = G.DEFAULT_TRANSPARENCY; // and the usual tint
      G.setParams(prefs.glass);
      G.setShape(prefs.glassShape);
      G.setTransparency(prefs.glassTransparency);
      savePrefs();
      renderStyle();
    });
    // theme page: background. One button for a picture, a video or an animated GIF. In the desktop app the main process opens
    // the one file dialog (the page never sees a path): a picture comes back as its bytes and is shrunk and kept here, a video or a
    // GIF is copied into the app's own folder and only its new name comes back. In a plain browser tab the one file input does the
    // same by the file's type, and a video is played from memory until the tab is closed.
    const PICK_LABEL = 'Add picture or video';
    // A still picture (a File) -> shrunk, kept and shown.
    async function useBgPicture(file) {
      const data = await BG.fromFile(file);
      const kept = await keepPictureFile(data); // the desktop app also keeps a copy, for the recently used tiles
      try {
        setBackground('custom', data, kept);
      } catch (_) {
        throw new Error('Could not save that picture.');
      }
      showRecent(kept);
      toast('Background set.', 'ok');
    }
    pickBtn.addEventListener('click', async () => {
      if (!(host && host.pickBackground)) {
        $('#bgFile').value = '';
        $('#bgFile').click();
        return;
      }
      if (pickBtn.disabled) return;
      pickBtn.disabled = true;
      pickName.textContent = 'Copying...'; // a big video takes a few seconds to copy
      try {
        const r = await host.pickBackground();
        if (!r || r.canceled) return;
        if (!r.ok) throw new Error((r && r.error) || 'Could not use that file.');
        if (r.kind === 'image') {
          if (!/^image\/(png|jpeg|webp)$/.test(String(r.type)) || !r.data) throw new Error('Could not use that picture.');
          await useBgPicture(new File([r.data], 'background', { type: r.type }));
        } else if (r.kind === 'video' && BG.isVideoName(r.name)) {
          setBackground('video', r.name);
          showRecent(r.name);
          toast('Background set.', 'ok');
        } else throw new Error('Could not use that file.');
      } catch (err) {
        toast(err && err.message ? err.message : 'Could not use that file.', 'bad');
      } finally {
        pickBtn.disabled = false;
        pickName.textContent = PICK_LABEL;
      }
    });
    $('#bgFile').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const kind = BG.pickKind(f.name);
      try {
        if (kind === 'video' || kind === 'animated') {
          const check = BG.checkVideoFile(f.name, f.size);
          if (!check.ok) throw new Error(check.error);
          setBackground('none');
          sessionVideo = { url: URL.createObjectURL(f), media: kind };
          renderBackground();
          toast('Background set. In a browser tab it is kept until the tab is closed.', 'ok');
        } else if (kind === 'image' || /^image\//.test(f.type || '')) {
          await useBgPicture(f);
        } else throw new Error('Pick a picture, a video (MP4 or WebM) or an animated GIF.');
      } catch (err) {
        toast(err && err.message ? err.message : 'Could not use that file.', 'bad');
      }
    });
    // A video the browser cannot play (a codec Chromium lacks, a damaged file, a copy that is gone): forget it and say so.
    $('#appBgVideo').addEventListener('error', () => {
      const v = $('#appBgVideo');
      if (v.hidden || !v.getAttribute('src')) return; // the layer is being emptied, not failing
      setBackground('none');
      renderBackground();
      toast('That video could not be played. Try an MP4 (H.264) or a WebM file.', 'bad', 7000);
    });
    // opacity slider: the picture follows the thumb as it moves, and the value is saved when it is let go
    $('#bgOpacity').addEventListener('input', (e) => paintOpacity(BG.clampOpacity(+e.target.value / 100)));
    $('#bgOpacity').addEventListener('change', (e) => {
      try {
        store.setItem(BG_OPACITY_KEY, String(BG.clampOpacity(+e.target.value / 100)));
      } catch (_) {
        /* not saved: it goes back to 50% next time */
      }
    });
    // The tiles: None, a recently used picture or video, or a built-in picture. The tiles are made by renderBgTiles(). The x on a recent
    // tile forgets it. (The + box has its own handler above.)
    bgBox.addEventListener('click', (e) => {
      const x = e.target.closest('.bg-tile-x');
      if (x) {
        forgetRecent(x.dataset.forget);
        return;
      }
      const t = e.target.closest('.bg-tile');
      if (!t || t === pickBtn || t === customTile) return;
      if (t.dataset.recent) {
        chooseRecent(t.dataset.recent);
        return;
      }
      const name = t.dataset.preset;
      if (name && !bgPresets.includes(name)) return;
      setBackground(name ? 'preset' : 'none', name);
      renderBackground();
      toast(name ? 'Background set.' : 'Background removed.', name ? 'ok' : 'info');
    });
    bgBox.addEventListener('keydown', (e) => {
      const tiles = $$('.bg-tile', bgBox).filter((t) => t.tagName === 'BUTTON');
      const i = tiles.indexOf(document.activeElement);
      if (i < 0) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && tiles[i].dataset.recent) {
        e.preventDefault();
        forgetRecent(tiles[i].dataset.recent);
        const left = $$('.bg-tile', bgBox).filter((t) => t.tagName === 'BUTTON');
        if (left.length) left[Math.min(i, left.length - 1)].focus(); // the tile that took its place
        return;
      }
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      tiles[(i + step + tiles.length) % tiles.length].focus();
    });
    renderBgTiles(); // None, the + box and the recently used ones come first; the built-in pictures follow once the folder is listed
    if (host && host.listBackgrounds) {
      host
        .listBackgrounds()
        .then((names) => renderBgPresets(names))
        .catch(() => {});
    }
    adoptCurrentBackground().catch(() => {});
    if (T) T.onChange(() => {
      applyGlowInk();
      renderTheme();
    });
    renderTheme();
    if (G) {
      G.setParams(prefs.glass);
      G.setTransparency(prefs.glassTransparency);
      G.setShape(prefs.glassShape);
      G.set(prefs.style === 'glass'); // glass.js already read the saved choice before the first paint; this keeps the two in step
    }
    renderStyle();
    renderStageBg();
    const brightSel = $('#brightMaxSel');
    for (let n = P.LEVEL_MAX; n <= P.BRIGHT_CAP; n++) brightSel.append(el('option', { value: n, text: `${n} levels` }));
    brightSel.value = session.brightMax;
    brightSel.addEventListener('change', () => session.setBrightMax(+brightSel.value));
    session.on('change', () => {
      if (+brightSel.value !== session.brightMax) brightSel.value = session.brightMax;
    });
    const dimSel = $('#perKeyDimSel');
    dimSel.value = session.perKeyDim;
    dimSel.addEventListener('change', () => {
      session.setPerKeyDim(dimSel.value).then(() => toast(dimSel.value === 'app' ? 'The app now dims the Per-key colours itself.' : 'The keyboard now dims the Per-key colours; its Fn keys and the slider agree.', 'info'));
    });
    session.on('change', () => {
      if (dimSel.value !== session.perKeyDim) dimSel.value = session.perKeyDim;
    });
    // Everything a developer needs to add support for a keyboard this app does not know, and nothing personal.
    const devCustom = $('#devCustom');
    if (devCustom) {
      devCustom.addEventListener('click', async () => {
        if (!host || !host.openCustomDevices) return toast('This needs the desktop app.', 'warn');
        const r = await host.openCustomDevices().catch((err) => ({ ok: false, message: err.message }));
        toast(r.ok ? 'The list of extra keyboards is open. Save it, and the app picks it up within a few seconds.' : `Could not open it: ${r.message || 'unknown error'}${r.file ? ` (${r.file})` : ''}`, r.ok ? 'info' : 'bad', 8000);
      });
    }
    $('#devReport').addEventListener('click', async () => {
      const text = await buildCompatReport();
      const ok = await saveText(`aula-compatibility-report-${new Date().toISOString().slice(0, 10)}.txt`, text);
      if (ok) toast('Report saved. It contains no personal data.', 'ok');
    });
    $('#swKeep').addEventListener('click', () => {
      session.setKeep(!session.keepEnabled);
      toast(session.keepEnabled ? 'Your settings will be put back if the keyboard resets.' : 'The app will leave the keyboard as it finds it.', 'info');
      if (session.keepEnabled && session.ready && !prefs.demo && !session.keepSnapshot()) session.rememberNow();
      render();
    });
    $('#keepNow').addEventListener('click', async () => {
      if (applying || session.restoring) return;
      await withTask('#keepNow', async () => {
        try {
          const r = await session.restoreNow();
          if (r.reason === 'same') toast('The keyboard already has your remembered settings.', 'info');
          else if (r.reason === 'none') toast('Nothing is remembered yet.', 'info');
          else if (r.reason === 'edits') toast('You have unsaved changes. Apply or revert them first.', 'warn');
          if (r.reason === 'edits') return false;
          return r.restored ? !!r.ok : null;
        } catch (err) {
          toast(`Could not restore: ${err.message}`, 'bad');
          return false;
        }
      });
      render();
    });

    // Two clicks: the first arms the button for a few seconds, the second does the reset.
    $('#kbReset').addEventListener('click', async () => {
      const b = $('#kbReset');
      if (b.disabled) return;
      if (!resetArmed) {
        resetArmed = true;
        b.textContent = 'Click again to reset';
        b.classList.remove('ghost');
        b.setAttribute('data-armed', '1');
        resetTimer = setTimeout(disarmReset, 5000);
        return;
      }
      disarmReset();
      await doKeyboardReset();
    });
    $('#kbReset').addEventListener('blur', () => resetArmed && disarmReset());
    if (MXU) {
      for (const sess of MXU.sessions) {
        sess.on('presence', scheduleRender);
        sess.on('busy', scheduleRender);
      }
    }

    $('#bkExport').addEventListener('click', async () => {
      const b = session.exportBackup();
      if (!b) return toast('Connect the keyboard first.', 'warn');
      const ok = await saveText(`aula-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(b, null, 2));
      if (ok) toast('Backup saved.', 'ok');
    });
    $('#bkImport').addEventListener('click', async () => {
      const text = await pickJson();
      if (!text) return;
      let obj = null;
      try {
        obj = JSON.parse(text);
      } catch (_) {
        return toast('That file is not valid JSON.', 'bad');
      }
      const r = session.importBackup(obj);
      if (r.ok) toast('Backup loaded into the preview. Press Apply to write it to the keyboard.', 'ok', 7000);
      else toast(r.error, 'bad');
    });
    $('#bkFirst').addEventListener('click', () => {
      const b = session.firstBackup();
      if (!b) return toast('No original settings were saved yet.', 'warn');
      const r = session.importBackup(b);
      if (r.ok) toast('Original settings loaded into the preview. Press Apply to write them.', 'ok', 7000);
      else toast(r.error, 'bad');
    });

    // apply bar
    $('#btnApply').addEventListener('click', doApply);
    $('#btnRevert').addEventListener('click', () => session.revert());

    // host-only settings
    if (host) {
      $('#cardApp').hidden = false;
      const map = { swTray: 'closeToTray', swLogin: 'openAtLogin', swHidden: 'startMinimized', swUpdate: 'autoUpdate', swBeta: 'betaUpdates' };
      const paint = (st) => {
        for (const [id, key] of Object.entries(map)) $('#' + id).setAttribute('aria-checked', st && st[key] ? 'true' : 'false');
      };
      host.getSettings().then(paint).catch(() => {});
      for (const [id, key] of Object.entries(map)) {
        const btn = $('#' + id); // keep our own reference: e.currentTarget is null once the handler has awaited
        let busy = false;
        btn.addEventListener('click', async () => {
          if (busy) return;
          busy = true;
          const next = btn.getAttribute('aria-checked') !== 'true';
          btn.setAttribute('aria-checked', next ? 'true' : 'false'); // move right away, then confirm with the app
          try {
            const st = await host.setSettings({ [key]: next });
            paint(st); // shows what the app really ended up with
            if (key === 'openAtLogin' && next && !st.openAtLogin) toast('Windows did not accept the startup entry, so it stays off.', 'bad');
            else if (key === 'openAtLogin' && next && st.loginBlocked) toast('Windows has Aula Control switched off under Settings, Apps, Startup. Turn it on there.', 'warn', 8000);
          } catch (_) {
            btn.setAttribute('aria-checked', next ? 'false' : 'true');
            toast('Could not change that setting.', 'bad');
          } finally {
            busy = false;
          }
        });
      }
      host.version().then((v) => {
        $('#verText').textContent = ` ${v}`;
      });

      // Window buttons are drawn by the page (the window has no native title bar).
      if (host.winControl) {
        for (const b of $$('[data-win]')) b.addEventListener('click', () => host.winControl(b.dataset.win));
        const maxBtn = $('#winMax');
        const label = (s) => {
          const t = s && s.maximized ? 'Restore' : 'Maximize';
          maxBtn.title = t;
          maxBtn.setAttribute('aria-label', t);
        };
        host.winState().then(label).catch(() => {});
        host.onWinState(label);
      }
    }

    window.addEventListener('resize', placeTabInd);

    // Live / Picture switch on the keyboard picture
    const stageView = $('#stageView');
    if (stageView) {
      stageView.addEventListener('click', (e) => {
        const b = e.target.closest && e.target.closest('.sv-btn');
        if (!b) return;
        const next = b.dataset.view === 'picture' ? 'picture' : 'live';
        if (next === prefs.view) return;
        prefs.view = next;
        savePrefs();
        syncPicture(); // before the sweep below: a still picture has no sweep, and Live needs its animation back first
        if (next === 'live' && prefs.animate && !keyboardOff()) view.playIntro(true); // the lights sweep back on
        render();
      });
    }

    // keys: Ctrl+S applies, F5 / Ctrl+R refreshes, any key flashes the Reactive preview
    window.addEventListener(
      'keydown',
      () => {
        // The one thing a sleeping keyboard needs is a key press, and this is the moment it has just had one.
        if (!session.ready && !prefs.demo) session.poke();
      },
      true,
    );
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        doApply();
        return;
      }
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        if (!e.repeat) doRefresh();
        return;
      }
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      const led = L.CODE_TO_LED[e.code];
      if (led !== undefined && prefs.animate && tab === 'lighting' && !pictureOnly()) view.press(led);
    });

    // engine events
    let lastStatus = session.status;
    session.on('status', () => {
      if (session.status === 'ready' && lastStatus !== 'ready') {
        view.playIntro();
        syncLowLight(); // a light left red by a closed app is put back, or kept, as the battery says
      }
      lastStatus = session.status;
      scheduleRender();
    });
    session.on('change', scheduleRender);
    session.on('applied', scheduleRender);
    session.on('battery', (b) => {
      // A battery event without a level (the cable was plugged in or out) only needs the screen redrawn.
      if (b.percent !== null) {
        if (host) host.setTray(`Aula Control: keyboard ${b.percent}%`);
        checkLowBattery(b.percent);
      }
      syncLowLight(); // also for a plug event, which comes without a level
      scheduleRender();
    });
    session.on('lowlight', scheduleRender);
    session.on('full', onFullyCharged);
    session.on('keep', scheduleRender);
    session.on('busy', scheduleRender);
    session.on('restored', (r) => {
      if (r && r.retrying && !(r.ok && r.modeOk !== false)) {
        // The keyboard did not keep the settings this time, and the app will write them again in a moment (a keyboard that has only
        // just switched on can ignore writes for a while): say nothing yet. If the last try fails too, that one is reported.
        scheduleRender();
        return;
      }
      if (MO) MO.link(r && r.ok && r.modeOk !== false ? 'ok' : 'warn', r && r.ok && r.modeOk !== false ? 'Restored' : 'Check result');
      if (r && r.ok && r.modeOk !== false) {
        toast('The keyboard had lost your settings. They have been written back.', 'ok', 5000);
      } else if (r && r.error) {
        toast(`Could not write your remembered settings back: ${r.error}`, 'bad', 8000);
      } else {
        toast('The keyboard did not keep every remembered setting. Check that no other keyboard software is running, then try Restore now in Settings.', 'warn', 9000);
      }
      scheduleRender();
    });
    session.on('lost', () => toast('Lost the keyboard. Searching again.', 'warn'));

    // hot-plug
    let plugTimer = null;
    W.onDevicesChanged(() => {
      clearTimeout(plugTimer);
      plugTimer = setTimeout(onPlug, 400);
    });
  }

  async function onPlug() {
    if (prefs.demo) return;
    await session.deviceListChanged();
    refreshIfaces();
  }

  // --------------------------------------------------------------------- boot

  async function boot() {
    // Start looking for the keyboard first thing; the interface below is built while the USB work is under way.
    const firstConnect = session.connectAuto();
    buildEffects();
    buildSegs();
    kickThumb();
    buildQuickSwatches();
    buildGradientPresets();
    syncPaintUI();
    wire();
    tab = 'lighting';
    render();

    setInterval(() => {
      if (windowShown) renderBatteryAge();
    }, 1000);

    // Background watchdog: while there is no working link, keep looking without flicker (it backs off while nothing
    // turns up). Opening the window later, or bringing it back from the tray, looks again at once.
    session.watch({ intervalMs: 3000, firstMs: 1200 });
    const nudge = () => {
      if (document.visibilityState !== 'hidden' && !prefs.demo) session.nudge();
    };
    window.addEventListener('focus', nudge);
    document.addEventListener('visibilitychange', nudge);
    document.addEventListener('visibilitychange', syncBgMedia);
    window.addEventListener('focus', syncBgMedia); // a video or GIF behind the app pauses when another program is in front, and goes on when this window is back
    window.addEventListener('blur', syncBgMedia);
    // The start screen hides the background layer, so nothing plays behind it; an app screen starts it again.
    new MutationObserver(syncBgMedia).observe($('.shell'), { attributes: true, attributeFilter: ['data-screen'] });

    // Hidden in the tray or minimized: stop drawing. Back on screen: draw again and look for the keyboard at once.
    if (host && host.onShown) {
      // Whether the keyboard picture should be running right now, whatever stopped it (this used to be remembered as
      // "was it running when the window was hidden", which went wrong whenever that memory and the real state differed
      // and left the picture without a loop for good).
      const wantLoop = () => prefs.animate && !pictureOnly();
      const setShown = (shown) => {
        if (shown === windowShown) return;
        windowShown = shown;
        syncBgMedia(); // a video behind the app stops while the window is in the tray or minimised, and starts again when it is back
        if (!shown) {
          view.stop();
          return;
        }
        if (wantLoop()) view.start();
        kickThumb();
        scheduleRender();
        if (!prefs.demo) session.nudge();
      };
      host.onShown(setShown);
      if (host.shown) host.shown().then(setShown).catch(() => {});
      // The main process reports the window state once per window event. Windows can report a half finished restore as
      // still hidden, and nothing says otherwise afterwards. The pointer or keys moving over the window prove it is on
      // screen, so take that as "shown again", and make sure the picture is running.
      const proof = () => {
        if (!windowShown) setShown(true);
        else if (!view.running && wantLoop()) view.start();
      };
      for (const ev of ['pointerdown', 'pointermove', 'keydown']) window.addEventListener(ev, proof, { capture: true, passive: true });
    }

    // Back from sleep, or the screen unlocked. The dongle has just come back and the keyboard may still be waking, and a
    // USB link can be dead with no plug event. USB takes a moment to come back, so look several times: poke the wait
    // (1.4.2), and check the link twice, once soon and once when everything has surely re-enumerated (1.4.1).
    if (host && host.onPower) {
      let powerTimers = [];
      host.onPower(() => {
        if (prefs.demo) return;
        powerTimers.forEach(clearTimeout);
        const at = (ms, fn) => powerTimers.push(setTimeout(fn, ms));
        for (const ms of [500, 2000, 5000, 12000]) {
          at(ms, () => {
            if (session.ready) return;
            if (ms === 500) session.restartGrace();
            session.nudge();
            session.poke();
          });
        }
        for (const ms of [2000, 7000]) at(ms, () => session.revive().then(refreshIfaces).catch(() => {}));
      });
    }

    // Bluetooth battery through Windows, only when the keyboard link is not giving us one.
    const pollBluetooth = async () => {
      if (!host || prefs.demo) return;
      const b = session.battery;
      const fresh = b.at && Date.now() - b.at < 3 * 60 * 1000 && b.source !== 'bluetooth';
      if (fresh) return;
      const r = await host.bluetoothBattery(BT_PATTERN).catch(() => null);
      if (r) session.setBattery(r.level, 'bluetooth');
    };
    setInterval(pollBluetooth, 2 * 60 * 1000);
    setTimeout(pollBluetooth, 4000);

    await firstConnect;
    refreshIfaces();
    if (MXU) MXU.watch();
  }

  // A language change redraws what the app composes itself (the battery chart's dates and hours); everything else is translated in place.
  if (window.AulaI18n) {
    window.AulaI18n.onChange(() => {
      chartSig = '';
      try {
        renderBattery();
      } catch (_) {
        /* the battery page is not drawn yet */
      }
    });
  }

  window.aulaApp = { session, view, prefs, setTab, setDemo, startDemo, ownModel, modelFor, toast, keys: KUI, max: MXU, langOwed, langStart, chooseLang, styleOwed, styleStart, chooseStyle, styleOptions, previewBg, theme: () => (T ? T.resolved() : 'dark') };

  // Preview mode (see PV above): follow the page around this one, and say when the picture is worth showing.
  if (PV) {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window.parent || !d || d.aulaPreview !== 'set') return;
      applyStyleOptions(d);
      if (G && (d.style === 'classic' || d.style === 'glass') && d.style !== prefs.style) setStyle(d.style);
      renderStyle();
    });
    let tries = 0;
    const wait = setInterval(() => {
      if (!session.ready && ++tries < 100) return; // up to ten seconds for the demo keyboard; show whatever there is after that
      clearInterval(wait);
      setTimeout(() => window.parent.postMessage({ aulaPreview: 'ready' }, '*'), 1700); // the keyboard's intro and the screen's fade
    }, 100);
  }
  boot();
})();
