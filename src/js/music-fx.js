/*
 * Music rhythm: a Custom lighting effect (Lighting tab, Stock / Custom switch) that makes the keys follow the music.
 * The effect picture is on the left with the other pictures; its controls (gain, smoothness, colour, Start / Stop) are a card in the right-hand column.
 *
 *   sound  ->  AnalyserNode (FFT)  ->  AulaMusic.Streamer  ->  one picture per frame, straight to the keyboard
 *
 * It works on every model. What a picture is, and how it is sent, depends on the keyboard (target() below):
 *   F75, F75 Pro, F87   one per-key colour block through the keyboard's live command (no sound card of its own, nothing stored on it).
 *   F75 HE              the keyboard has no live command, so the per-key table is written, only the pages that changed (he.js liveStart).
 *   F75 Max             USB-C: the per-key table, without the save step (max.js liveStart). 2.4G: one colour for the whole board, because
 *                       the dongle cannot carry a key table.
 * The F75 HE and F75 Max are drawn by this app, so the first time on a real keyboard the person is told and says go on.
 *
 * Where the sound comes from:
 *   System sound   what the computer is playing (Windows). main.js answers the page's getDisplayMedia() with the screen's loopback
 *                  audio; the picture track is thrown away at once and the sound is never played back (no echo).
 *   An input       any sound input the system lists: a microphone, "Stereo Mix", or on Linux a "Monitor of ..." entry.
 *
 * What it does to the keyboard: the F75 family overlays live frames and, when they stop, falls back to its own effect by itself. The F75 HE
 * and F75 Max are put in their per-key mode, and when it stops the lighting they had is written back (the HE reads it first; the F75 Max
 * cannot be read, so it gets the lighting the Lighting page shows). The rhythm logic itself is in music-core.js and has its own tests.
 */
(() => {
  'use strict';

  const M = window.AulaMusic;
  const CF = window.AulaCustomFx;
  const P = window.AulaProtocol;
  if (!M || !CF || !P || window.AULA_PREVIEW) return; // the small live pictures on the UI cards never listen to the sound

  const host = window.aulaHost;
  const A = () => window.aulaApp || null;
  const KEY = 'aula.music';
  const isWindows = /windows/i.test(navigator.userAgent || '');
  // The colour picker is the one the other effects have: seven swatches you can edit, and the rainbow (ColorFull).
  const HEX = /^#[0-9a-f]{6}$/i;
  const SWATCHES = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#e5c75d'];
  const DEFAULTS = { source: isWindows ? 'system' : 'default', gain: 1, smooth: 4, color: '#00ff00', colorful: true };
  const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

  // ---------------------------------------------------------------- saved choices
  function clean(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
    const palette = Array.isArray(r.palette) && r.palette.length === 7 && r.palette.every((h) => typeof h === 'string' && HEX.test(h)) ? r.palette.map((h) => h.toLowerCase()) : SWATCHES.slice();
    let slot = Number.isInteger(r.slot) && r.slot >= 0 && r.slot < 7 ? r.slot : -1;
    if (slot < 0) {
      // an older save held one colour: find it among the swatches, or keep it in the last one (the one that is not a stock colour)
      const old = HEX.test(r.color) ? r.color.toLowerCase() : DEFAULTS.color;
      slot = palette.indexOf(old);
      if (slot < 0) {
        slot = 6;
        palette[6] = old;
      }
    }
    return {
      // Windows always follows the system sound, as AULA's software does (an older saved microphone is dropped)
      source: !isWindows && typeof r.source === 'string' && r.source && r.source.length < 400 ? r.source : DEFAULTS.source,
      gain: num(r.gain, 0.5, 3, DEFAULTS.gain),
      smooth: num(r.smooth, 0, 10, DEFAULTS.smooth),
      palette,
      slot,
      color: palette[slot], // what the keys use (while ColorFull is off)
      colorful: r.colorful !== false,
    };
  }

  function load() {
    let raw = null;
    try {
      if (host && host.loadMemory) raw = (host.loadMemory() || {})[KEY] ?? null;
    } catch (_) {
      raw = null;
    }
    if (raw == null) {
      try {
        raw = JSON.parse(localStorage.getItem(KEY));
      } catch (_) {
        raw = null;
      }
    }
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch (_) {
        raw = null;
      }
    }
    return clean(raw);
  }

  function save() {
    try {
      if (host && host.setMemory) host.setMemory(KEY, set);
    } catch (_) {
      /* not remembered: the choice still applies for this run */
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(set));
    } catch (_) {
      /* no localStorage */
    }
  }

  const set = load();

  // ---------------------------------------------------------------- state
  const S = {
    picked: false, // the tile was chosen, so the panel shows
    starting: false,
    running: false,
    streamer: null,
    audio: null, // { ctx, stream, analyser, bytes, label }
    unsub: [],
    target: null, // the keyboard the stream is for ({ kind, session, api }), while it runs
    cols: new Map(), // F75 Max / F75 HE: what each key shows in the picture, light number -> [r, g, b]
    sendMap: new Map(), // the same frame in the form the keyboard's table takes
    board: null, // F75 Max over 2.4G: the one colour of the whole board
    paint: null, // the function the Max / HE keyboard picture asks for every key while the stream runs
    message: '', // the line under the buttons
    bad: false, // that line is a problem
    devices: [],
  };

  const el = (tag, attrs = {}, kids = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else n.setAttribute(k, v);
    }
    for (const c of [].concat(kids)) if (c) n.append(c);
    return n;
  };

  const session = () => (A() ? A().session : null);

  /**
   * The keyboard on screen. The F75 family has the app's own session; the F75 Max and the F75 HE have a session each, and the one that is
   * on screen is a.max.family() ('max' or 'he'). `api` is that keyboard's protocol module (its key layout).
   */
  function target() {
    const a = A();
    if (a && a.max && a.max.active && a.max.active()) {
      const kind = (a.max.family && a.max.family()) || 'max';
      const s = (a.max.session && a.max.session(kind)) || a.max.max || null;
      return { kind, session: s, api: kind === 'he' ? window.AulaHe : window.AulaMax };
    }
    return { kind: 'f75', session: a ? a.session : null, api: null };
  }

  const NAMES = { f75: 'F75', max: 'F75 Max', he: 'F75 HE' };
  const layouts = {};
  /** The key layout of a Max / HE keyboard in the form the streamer wants. It does not depend on what the picture on screen is drawing. */
  function layoutOf(t) {
    if (layouts[t.kind]) return layouts[t.kind];
    const grid = t.api.GRID || { w: 16, h: 6 };
    const keys = t.api.keyLayout().map((k) => ({ led: k.led, x: k.x, y: k.y, w: k.w, h: k.h || 1 }));
    return (layouts[t.kind] = { id: `${t.kind}-music`, KEYS: keys, WIDTH: grid.w, HEIGHT: grid.h });
  }

  // ---------------------------------------------------------------- the panel
  // The controls live in the right-hand column of the Lighting tab (next to Brightness, Speed and Colour), as one more card.
  // The left side only holds the effect pictures. While Music rhythm is the chosen custom effect the stock cards (Brightness,
  // Speed, Colour) are tucked away by css, because the keys follow the sound and those three do not apply to it.
  const ui = { panel: null, group: null, home: null, effect: null, hint: null };

  function range(id, label, min, max, value, fmt, onInput) {
    const input = el('input', { class: 'range', id, type: 'range', min: String(min), max: String(max), step: String((max - min) / 25 < 0.2 ? 0.1 : 1), value: String(value), 'aria-label': label });
    const val = el('span', { class: 'val music-val' });
    const sync = () => {
      input.style.setProperty('--pf', String((input.value - min) / (max - min)));
      val.textContent = fmt(Number(input.value));
    };
    input.addEventListener('input', () => {
      sync();
      onInput(Number(input.value));
    });
    sync();
    return { input, val, sync, wrap: el('div', { class: 'range-wrap music-range' }, [input]) };
  }

  /** One control block: a small title line (with its value on the right) and the control under it. */
  const row = (label, forId, body, right) =>
    el('div', { class: 'music-row' }, [
      el('div', { class: 'music-row-head' }, [el('label', { class: 'music-label', for: forId, text: label }), right || null]),
      el('div', { class: 'music-ctl' }, [].concat(body)),
    ]);

  /** The little note icon in the card title, drawn like the other field icons (skipped where svg cannot be made). */
  function noteIcon() {
    if (!document.createElementNS) return null;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'fh-ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M9 18V5.5l10-2V16');
    svg.append(path);
    for (const [cx, cy] of [[6.5, 18], [16.5, 16]]) {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', String(cx));
      c.setAttribute('cy', String(cy));
      c.setAttribute('r', '2.5');
      svg.append(c);
    }
    return svg;
  }

  function build() {
    const grid = document.getElementById('effects');
    const list = grid && grid.nextElementSibling && grid.nextElementSibling.classList.contains('fx-custom-list') ? grid.nextElementSibling : null;
    const card = document.getElementById('cardBright'); // the first card of the right-hand column
    const group = card && card.parentNode && card.parentNode.classList && card.parentNode.classList.contains('group') ? card.parentNode : null;
    if (!list && !group) return false;

    const panel = el('div', { class: 'field music-panel', id: 'musicPanel' });
    panel.hidden = true;

    // sound source
    const source = el('select', { class: 'select', id: 'musicSource', 'aria-label': 'Sound from' });
    source.addEventListener('change', () => {
      set.source = source.value;
      save();
      if (S.running) restartAudio();
    });
    const refresh = el('button', { class: 'btn ghost small music-refresh', type: 'button', title: 'Look for sound inputs again (this also lets the list show their names)', text: 'Refresh' });
    refresh.addEventListener('click', () => refreshDevices(true));

    const gain = range('musicGain', 'Gain factor', 0.5, 3, set.gain, (v) => v.toFixed(1), (v) => {
      set.gain = v;
      save();
    });
    const smooth = range('musicSmooth', 'Smoothness', 0, 10, set.smooth, (v) => String(v), (v) => {
      set.smooth = v;
      save();
    });

    // colour: the same picker as the other effects. Seven swatches (the selected one can be edited) and the rainbow, which is ColorFull.
    const colorVal = el('span', { class: 'val music-val' });
    const box = el('div', { class: 'swatches', id: 'musicSwatches', role: 'radiogroup', 'aria-label': 'Colour' });
    const swatches = set.palette.map((_, j) => {
      const b = el('button', { class: 'swatch', type: 'button', role: 'radio', 'data-j': String(j) });
      b.addEventListener('click', () => {
        set.slot = j;
        set.colorful = false;
        paintColor();
        save();
      });
      return b;
    });
    const rainbow = el('button', { class: 'swatch rainbow', type: 'button', role: 'radio', id: 'musicColorful', 'data-j': '7', 'aria-label': 'ColorFull, the whole rainbow', title: 'ColorFull: the whole rainbow' });
    rainbow.addEventListener('click', () => {
      set.colorful = true;
      paintColor();
      save();
    });
    box.append(...swatches, rainbow);

    const color = el('input', { type: 'color', id: 'musicColor', value: set.color });
    const hexIn = el('input', { class: 'text-in mono', id: 'musicHex', type: 'text', maxlength: '7', spellcheck: 'false', 'aria-label': 'Hex colour of the selected swatch', placeholder: '#RRGGBB' });
    const edit = el('div', { class: 'color-edit', id: 'musicColorEdit' }, [
      el('label', { class: 'color-pick' }, [el('span', { class: 'sr', text: 'Edit the selected swatch' }), color]),
      hexIn,
      el('span', { class: 'hint', text: 'Applies to this effect only.' }),
    ]);
    const setSwatch = (hex) => {
      set.palette[set.slot] = hex.toLowerCase();
      set.colorful = false;
      paintColor();
      save();
    };
    color.addEventListener('input', () => HEX.test(color.value) && setSwatch(color.value));
    hexIn.addEventListener('input', () => {
      const v = hexIn.value.startsWith('#') ? hexIn.value : `#${hexIn.value}`;
      const ok = HEX.test(v);
      hexIn.setAttribute('aria-invalid', ok ? 'false' : 'true');
      if (ok) setSwatch(v);
    });
    hexIn.addEventListener('blur', () => {
      hexIn.setAttribute('aria-invalid', 'false');
      paintColor();
    });
    function paintColor() {
      set.color = set.palette[set.slot];
      swatches.forEach((b, j) => {
        b.style.setProperty('background', set.palette[j]);
        b.title = set.palette[j];
        b.setAttribute('aria-label', `Colour ${j + 1}, ${set.palette[j]}`);
        b.setAttribute('aria-checked', !set.colorful && j === set.slot ? 'true' : 'false');
      });
      rainbow.setAttribute('aria-checked', set.colorful ? 'true' : 'false');
      colorVal.textContent = set.colorful ? 'ColorFull' : `Swatch ${set.slot + 1}`;
      edit.hidden = set.colorful; // the rainbow has nothing to edit
      if (document.activeElement !== hexIn) hexIn.value = set.color;
      if (color.value.toLowerCase() !== set.color) color.value = set.color;
    }
    paintColor();

    const meter = el('canvas', { class: 'music-meter', width: '320', height: '44', 'aria-hidden': 'true' });
    const go = el('button', { class: 'btn primary music-go', type: 'button', id: 'musicGo', text: 'Start' });
    go.addEventListener('click', () => (S.running || S.starting ? stop({ restore: true }) : start()));
    const note = el('p', { class: 'note music-note', id: 'musicNote', 'aria-live': 'polite' });
    const hint = el('p', { class: 'hint music-hint' });
    hint.textContent = isWindows
      ? 'The keys follow the sound the computer is playing. USB-C cable or 2.4G dongle.'
      : 'Pick the input whose name starts with “Monitor of” to follow what the computer plays. USB-C cable or 2.4G dongle.';

    const effect = el('span', { class: 'val music-effect', title: 'The keyboard effect this uses', text: M.EFFECT });
    const head = el('div', { class: 'field-head' }, [el('h3', {}, [noteIcon(), el('span', { text: 'Music rhythm' })]), effect]);

    panel.append(
      head,
      ...(isWindows ? [] : [row('Sound from', 'musicSource', [source, refresh])]),
      row('Gain factor', 'musicGain', gain.wrap, gain.val),
      row('Smoothness', 'musicSmooth', smooth.wrap, smooth.val),
      el('div', { class: 'music-row' }, [
        el('div', { class: 'music-row-head' }, [el('label', { class: 'music-label', for: 'musicColor', text: 'Colour' }), colorVal]),
        box,
        edit,
      ]),
      el('div', { class: 'music-live' }, [meter, go]),
      note,
      hint
    );

    if (group) {
      group.prepend(panel); // the first card of the right-hand column
      ui.group = group;
      ui.home = group;
    } else list.after(panel); // a page without that column keeps the controls under the pictures
    Object.assign(ui, { panel, source: isWindows ? null : source, refresh, meter, go, note, effect, hint });
    return true;
  }

  /**
   * The F75 Max / F75 HE Lighting page (max-ui.js) has a column of its own that is built again every time one of them takes the window.
   * The card moves into it (first card of the column, like on the F75 page) and goes home when that page is taken down.
   */
  function attach(group) {
    if (!ui.panel || !group || ui.group === group) return false;
    if (ui.group && ui.group.classList) ui.group.classList.toggle('is-music', false);
    group.prepend(ui.panel);
    ui.group = group;
    render();
    return true;
  }

  function detach() {
    if (!ui.panel || !ui.home || ui.group === ui.home) return false;
    if (ui.group && ui.group.classList) ui.group.classList.toggle('is-music', false);
    ui.home.prepend(ui.panel);
    ui.group = ui.home;
    render();
    return true;
  }

  // ---------------------------------------------------------------- devices
  async function listInputs() {
    const out = [];
    if (isWindows) out.push({ id: 'system', label: 'System sound (what you hear)' });
    out.push({ id: 'default', label: 'Default input' });
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      let n = 0;
      for (const d of all) {
        if (d.kind !== 'audioinput' || !d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue;
        n++;
        out.push({ id: d.deviceId, label: d.label || `Input ${n}` });
      }
    } catch (_) {
      /* the list stays with the first entries */
    }
    return out;
  }

  /** `unlock`: ask for the sound input once, so the system hands over the names of the inputs, then let it go again. */
  async function refreshDevices(unlock = false) {
    if (unlock) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      } catch (_) {
        /* the names stay hidden; the list still works */
      }
    }
    S.devices = await listInputs();
    if (!ui.source) return;
    ui.source.textContent = '';
    for (const d of S.devices) ui.source.append(el('option', { value: d.id, text: d.label }));
    if (!S.devices.some((d) => d.id === set.source)) {
      // a saved input that is gone (unplugged, or the names were hidden): fall back instead of showing a blank
      ui.source.value = S.devices[0].id;
    } else ui.source.value = set.source;
  }

  // ---------------------------------------------------------------- audio
  const WHY = {
    NotAllowedError: 'The system did not allow the app to listen. Check the sound / microphone privacy settings.',
    SecurityError: 'The system did not allow the app to listen. Check the sound / microphone privacy settings.',
    NotFoundError: 'That sound input is not available. Pick another one in the list.',
    OverconstrainedError: 'That sound input is not available. Pick another one in the list.',
    NotReadableError: 'Another program is using that sound input.',
    AbortError: 'Listening was cancelled.',
  };
  const why = (err) => WHY[err && err.name] || `Could not listen: ${(err && err.message) || 'unknown error'}`;

  async function openAudio(id) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !navigator.mediaDevices) throw new Error('This window cannot listen to sound.');
    const plain = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }; // music, not speech: leave it untouched
    let stream;
    let label;
    if (id === 'system') {
      stream = await navigator.mediaDevices.getDisplayMedia({ audio: plain, video: true });
      for (const t of stream.getVideoTracks()) {
        t.stop();
        stream.removeTrack(t);
      }
      if (!stream.getAudioTracks().length) throw new Error('No system sound came with it. Pick a sound input instead.');
      label = 'System sound';
    } else {
      const audio = id && id !== 'default' ? { ...plain, deviceId: { exact: id } } : plain;
      stream = await navigator.mediaDevices.getUserMedia({ audio });
      label = (stream.getAudioTracks()[0] && stream.getAudioTracks()[0].label) || 'Input';
    }
    const ctx = new AC({ latencyHint: 'interactive' });
    if (ctx.state === 'suspended') await ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.5;
    analyser.minDecibels = -85;
    analyser.maxDecibels = -20;
    ctx.createMediaStreamSource(stream).connect(analyser); // not connected to the speakers: the sound is only listened to
    const audio = { ctx, stream, analyser, bytes: new Uint8Array(analyser.frequencyBinCount), label };
    for (const t of stream.getAudioTracks()) {
      t.addEventListener('ended', () => {
        if (S.audio === audio && S.running) stop({ restore: true, note: 'The sound input went away, so Music rhythm stopped.', bad: true });
      });
    }
    return audio;
  }

  function closeAudio(a) {
    if (!a) return;
    try {
      a.stream.getTracks().forEach((t) => t.stop());
    } catch (_) {
      /* already stopped */
    }
    try {
      a.ctx.close();
    } catch (_) {
      /* already closed */
    }
  }

  /** The person picked another input while it runs: listen to the new one, keep the keyboard as it is. */
  async function restartAudio() {
    if (!S.running || S.starting) return;
    const old = S.audio;
    try {
      const next = await openAudio(set.source);
      S.audio = next;
      closeAudio(old);
      say(`Listening to ${next.label}.`);
    } catch (err) {
      say(why(err), true);
    }
  }

  // ---------------------------------------------------------------- start and stop
  function say(text, bad = false) {
    S.message = text;
    S.bad = !!bad;
    render();
  }

  function listen(t) {
    const s = t.session;
    const off = [];
    if (t.kind === 'f75') {
      off.push(
        s.on('status', () => {
          if (S.running && !s.ready) stop({ restore: false, note: 'The keyboard went away, so Music rhythm stopped.', bad: true });
          else render();
        }),
        s.on('lost', () => {
          if (S.running) stop({ restore: false, note: 'The keyboard went away, so Music rhythm stopped.', bad: true });
        })
      );
    } else {
      off.push(
        s.on('presence', () => {
          if (S.running && !s.present) stop({ restore: false, note: 'The keyboard went away, so Music rhythm stopped.', bad: true });
          else render();
        }),
        // The session ends its stream when the person applies something else (Apply on a page, a reset): then it is not ours any more.
        s.on('animation', () => {
          if (S.running && !s.liveKind) stop({ restore: false, note: 'Another lighting was applied, so Music rhythm stopped.' });
        })
      );
    }
    S.unsub = off;
  }

  /** The first time on a real F75 Max / F75 HE: the person is told what a stream does to the keyboard and says go on. Remembered. */
  function agree(t) {
    const s = t.session;
    if (s.demo || s.liveAck || typeof window.confirm !== 'function') return true;
    const name = NAMES[t.kind];
    const ok = window.confirm(
      `Music rhythm on the ${name} is drawn by this app, not by the keyboard. While it runs, the app sends the keyboard new key colours many times a second and puts it in its per-key mode. When you stop it, the lighting the keyboard had is written back. If the app is closed while it runs, the keyboard keeps its last picture until you apply a lighting from the app.\n\nThis has not been tried on a real ${name} yet, and it is not known whether the keyboard keeps every update in its permanent memory. Start it?`
    );
    if (ok && s.ackSoft) s.ackSoft();
    return ok;
  }

  async function start() {
    if (S.running || S.starting) return false;
    const a = A();
    const t = target();
    if (!a || !t.session) return false;
    if (t.kind !== 'f75') return startKeyed(t);
    const s = t.session;
    const block = M.whyNot(s);
    if (block) {
      say(block, true);
      return false;
    }
    S.starting = true;
    say('Starting…');
    let audio = null;
    try {
      audio = await openAudio(set.source); // sound first: if it fails, the keyboard has not been touched
    } catch (err) {
      S.starting = false;
      say(why(err), true);
      return false;
    }

    S.audio = audio;
    S.target = t;
    S.streamer = new M.Streamer({
      session: s,
      layout: window.AulaLayout,
      spectrum: spectrum,
      settings: settings,
      onFrame: (frame, an) => showFrame(frame, an),
      onFatal: () => stop({ restore: false, note: 'The keyboard stopped taking colours, so Music rhythm stopped.', bad: true }),
    });
    S.starting = false;
    S.running = true;
    listen(t);
    S.streamer.start();
    say(`Listening to ${audio.label}. Play something.`);
    refreshDevices(false); // the names may be known now
    return true;
  }

  const spectrum = () => {
    const au = S.audio;
    if (!au) return null;
    au.analyser.getByteFrequencyData(au.bytes);
    return { bytes: au.bytes, sampleRate: au.ctx.sampleRate };
  };
  const settings = () => ({ gain: set.gain, smooth: set.smooth, color: rgbOf(set.color), colorful: set.colorful });

  /** What a frame does for a keyboard that is written key by key. The write itself is the pace: the next frame is drawn once it is done. */
  function makeSink(t) {
    const s = t.session;
    const check = (r) => {
      if (r && !r.ok && !r.skipped) throw new Error(r.error || 'The keyboard did not take the picture.');
    };
    if (t.kind === 'he') {
      return {
        fps: 30,
        step: 8, // a frame that changes in small steps writes fewer pages of the table
        send: async ({ geo, rgb }) => check(await s.liveFrame(M.ledMap(geo, rgb, S.sendMap))),
      };
    }
    return {
      get fps() {
        return s.liveKind === 'board' ? 12 : 30;
      },
      step: 8,
      send: async ({ geo, rgb, analyzer, set: o }) => {
        if (s.liveKind === 'board') check(await s.liveFrame({ rgb: M.boardLook(analyzer, o).rgb }));
        else check(await s.liveFrame({ colors: M.ledMap(geo, rgb, S.sendMap) }));
      },
    };
  }

  /** F75 Max and F75 HE: sound first, then the keyboard is switched over (and its lighting kept), then the frames. */
  async function startKeyed(t) {
    const s = t.session;
    const block = M.whyNotKeyed(s);
    if (block) {
      say(block, true);
      return false;
    }
    if (!agree(t)) {
      say('Not started.');
      return false;
    }
    S.starting = true;
    say('Starting…');
    let audio = null;
    try {
      audio = await openAudio(set.source); // sound first: if it fails, the keyboard has not been touched
    } catch (err) {
      S.starting = false;
      say(why(err), true);
      return false;
    }
    S.audio = audio;
    const res = await s.liveStart();
    if (!S.starting) {
      // Stop was pressed while the keyboard was being switched over: put it back
      await s.liveStop({ restore: res.ok });
      return false;
    }
    if (!res.ok) {
      S.starting = false;
      closeAudio(S.audio);
      S.audio = null;
      say(res.error || 'The keyboard did not take it.', true);
      return false;
    }
    S.target = t;
    S.cols.clear();
    S.board = null;
    S.paint = (k) => (S.board ? S.board.rgb : S.cols.get(k.led) || null);
    S.streamer = new M.Streamer({
      layout: layoutOf(t),
      sink: makeSink(t),
      spectrum,
      settings,
      onFrame: (rgb, an, geo) => showKeyedFrame(t, rgb, an, geo),
      onFatal: () => stop({ restore: true, note: 'The keyboard stopped taking colours, so Music rhythm stopped.', bad: true }),
    });
    S.starting = false;
    S.running = true;
    listen(t);
    S.streamer.start();
    say(`${s.liveKind === 'board' ? 'The whole board follows the sound. ' : ''}Listening to ${audio.label}. Play something.`);
    refreshDevices(false);
    return true;
  }

  let stopping = null;
  /** Stops the stream. `restore`: put the effect that was running before back (not when the keyboard is gone or someone changed it). */
  function stop(o = {}) {
    if (stopping) return stopping;
    if (!S.running && !S.starting) return Promise.resolve();
    stopping = (async () => {
      const st = S.streamer;
      S.running = false;
      S.starting = false;
      S.unsub.forEach((f) => f());
      S.unsub = [];
      const t = S.target;
      if (st) await st.stop();
      closeAudio(S.audio);
      S.audio = null;
      S.streamer = null;
      S.target = null;
      let note = o.note;
      let bad = !!o.bad;
      if (t && t.kind !== 'f75') {
        // the lighting the keyboard had goes back (the write that was in flight has finished: stop() waited for it)
        S.paint = null;
        S.board = null;
        const r = await t.session.liveStop({ restore: o.restore !== false });
        if (r && !r.ok) {
          note = `${note ? `${note} ` : ''}The keyboard's lighting could not be put back: ${r.error}`;
          bad = true;
        }
        const a = A();
        if (a && a.max && a.max.render) a.max.render(); // the picture shows the keyboard's own lighting again
      }
      const a = A();
      if (a && a.view && a.view.setState && (!t || t.kind === 'f75') && a.session && a.session.cur) a.view.setState({ colors: a.session.cur.colors }); // the picture goes back to the keyboard's own colours
      say(note || 'Stopped.', bad);
    })().finally(() => {
      stopping = null;
    });
    return stopping;
  }

  // ---------------------------------------------------------------- what is shown
  let lastDraw = 0;

  /** Every painted frame: the keyboard picture on the page takes the colours, and the small meter shows the bands. */
  function showFrame(frame, an) {
    const a = A();
    if (a && a.view && a.view.setState) a.view.setState({ colors: frame });
    drawMeter(an);
  }

  function drawMeter(an) {
    const now = performance.now();
    if (now - lastDraw < 45 || !ui.meter || ui.panel.hidden) return;
    lastDraw = now;
    const c = ui.meter.getContext('2d');
    const w = ui.meter.width;
    const h = ui.meter.height;
    c.clearRect(0, 0, w, h);
    const gap = 4;
    const bw = (w - gap * (M.BANDS - 1)) / M.BANDS;
    const o = { colorful: set.colorful, color: rgbOf(set.color) };
    for (let b = 0; b < M.BANDS; b++) {
      const bh = Math.max(3, an.levels[b] * h);
      const rgb = M.colorAt(b / M.BANDS, an.t, o);
      c.fillStyle = `rgb(${rgb[0] | 0} ${rgb[1] | 0} ${rgb[2] | 0})`;
      c.fillRect(b * (bw + gap), h - bh, bw, bh);
    }
  }

  /** F75 Max / F75 HE: the picture takes what the keyboard was just given (the keyboard's own picture is drawn from `paint`, see max-ui.js). */
  function showKeyedFrame(t, rgb, an, geo) {
    if (t.kind === 'max' && t.session.liveKind === 'board') S.board = M.boardLook(an, settings());
    else {
      S.board = null;
      M.ledMap(geo, rgb, S.cols);
    }
    const a = A();
    if (a && a.view && a.view.setState) a.view.setState({ paint: S.paint, dim: false });
    drawMeter(an);
  }

  function hintFor(t) {
    if (t.kind === 'max') return 'Every key follows the sound on the USB-C cable. On the 2.4G dongle the whole board does, because the dongle cannot carry a key table.';
    if (t.kind === 'he') return 'The keys follow the sound the computer is playing. USB-C cable or 2.4G dongle. Drawn by this app: the keyboard keeps its last picture if the app closes.';
    return isWindows
      ? 'The keys follow the sound the computer is playing. USB-C cable or 2.4G dongle.'
      : 'Pick the input whose name starts with “Monitor of” to follow what the computer plays. USB-C cable or 2.4G dongle.';
  }

  function render() {
    if (!ui.panel) return;
    hook();
    hookKeyed();
    const t = target();
    const s = t.session;
    const busy = S.running || S.starting;
    const custom = !CF.source || CF.source() === 'custom';
    const show = busy || (S.picked && custom); // while it runs the controls stay, so Stop is always in reach
    ui.panel.hidden = !show;
    if (ui.group) ui.group.classList.toggle('is-music', show && custom); // the stock cards give way (css)
    ui.panel.classList.toggle('is-running', S.running);
    ui.go.textContent = S.starting ? 'Starting…' : S.running ? 'Stop' : 'Start';
    ui.go.disabled = S.starting;
    const block = busy ? '' : t.kind === 'f75' ? M.whyNot(s) : M.whyNotKeyed(s);
    if (ui.effect) {
      ui.effect.textContent = t.kind === 'f75' ? M.EFFECT : 'Drawn by this app';
      ui.effect.title = t.kind === 'f75' ? 'The keyboard effect this uses' : 'The keyboard has no music effect of its own: the app sends it the colours';
    }
    if (ui.hint) ui.hint.textContent = hintFor(t);
    ui.note.textContent = S.message && (busy || !block) ? S.message : block || 'Ready. Press Start, then play some music.';
    ui.note.dataset.bad = S.bad || (!busy && !!block) ? 'true' : 'false';
    if (!busy && ui.meter) ui.meter.getContext('2d').clearRect(0, 0, ui.meter.width, ui.meter.height);
  }

  // ---------------------------------------------------------------- the picture on the tile, and the registration
  function draw(canvas) {
    const c = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const n = 18;
    const gap = 4;
    const bw = (w - 24 - gap * (n - 1)) / n;
    const heights = [0.45, 0.7, 0.55, 0.9, 0.65, 0.35, 0.8, 0.95, 0.6, 0.75, 0.5, 0.85, 0.4, 0.7, 0.9, 0.55, 0.3, 0.6];
    c.clearRect(0, 0, w, h);
    for (let i = 0; i < n; i++) {
      const rgb = M.hue((i / n) * 0.9);
      c.fillStyle = `rgb(${rgb[0] | 0} ${rgb[1] | 0} ${rgb[2] | 0})`;
      const bh = heights[i] * (h - 16);
      c.fillRect(12 + i * (bw + gap), h - 8 - bh, bw, bh);
    }
  }

  // The page's session exists once app.js has run. It is looked for again whenever the panel redraws, so a late start is fine too.
  let hooked = false;
  function hook() {
    if (hooked) return;
    const s = session();
    if (!s || !s.on) return;
    hooked = true;
    s.on('status', render);
    s.on('change', render);
  }

  // The F75 Max and F75 HE sessions exist once max-ui.js has run (a.max.sessions); the card follows their keyboard coming and going.
  let hookedKeyed = false;
  function hookKeyed() {
    if (hookedKeyed) return;
    const a = A();
    const list = a && a.max && a.max.sessions;
    if (!list || !list.length) return;
    hookedKeyed = true;
    for (const s of list) if (s && s.on) s.on('presence', render);
  }

  build.ok = build();
  if (build.ok) {
    refreshDevices(false).then(render);
    hook();
    render();
    if (CF.onSource) CF.onSource(render); // Stock / Custom: the card shows with Custom and goes with Stock
    window.addEventListener('beforeunload', () => {
      if (S.running) {
        // the window is closing: let go of the sound and the timer. The keyboard goes back to its own effect by itself.
        if (S.streamer) S.streamer.running = false;
        closeAudio(S.audio);
      }
    });
  }

  CF.add({
    id: 'music-rhythm',
    name: 'Music rhythm',
    tag: 'Follows the sound',
    info: 'Makes the keys dance to the music playing on the computer. Works on every model, on the USB-C cable and the 2.4G dongle.',
    draw,
    select() {
      S.picked = true;
      render();
      start();
    },
  });

  // The F75 Max / F75 HE page may have been built before this script ran: its column is looked for once, so the card is not left behind.
  if (build.ok) {
    const early = document.querySelector ? document.querySelector('#mxLighting .group') : null;
    if (early) attach(early);
  }

  window.AulaMusicFx = {
    start,
    stop,
    running: () => S.running,
    settings: () => ({ ...set }),
    state: S,
    attach,
    detach,
    /** While a stream runs on an F75 Max / F75 HE: what each key of its picture shows (max-ui.js draws the picture from this), else null. */
    paint: () => (S.running && S.paint && S.target && S.target.kind !== 'f75' ? S.paint : null),
  };
})();
