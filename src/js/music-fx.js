/*
 * Music rhythm: a Custom lighting effect (Lighting tab, Stock / Custom switch) that makes the keys follow the music.
 * The effect picture is on the left with the other pictures; its controls (gain, smoothness, colour, Start / Stop) are a card in the right-hand column.
 *
 *   sound  ->  AnalyserNode (FFT)  ->  AulaMusic.Streamer  ->  one per-key colour block per frame, straight to the keyboard
 *
 * Where the sound comes from:
 *   System sound   what the computer is playing (Windows). main.js answers the page's getDisplayMedia() with the screen's loopback
 *                  audio; the picture track is thrown away at once and the sound is never played back (no echo).
 *   An input       any sound input the system lists: a microphone, "Stereo Mix", or on Linux a "Monitor of ..." entry.
 *
 * What it does to the keyboard: it is switched to the Per-key effect once (a normal apply that is not remembered as a setting),
 * frames are streamed, and when it stops the effect that was running before is put back. It only runs on the USB-C cable
 * (see music-core.js, whyNot). The rhythm logic itself is in music-core.js and has its own tests.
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

  // ---------------------------------------------------------------- the panel
  // The controls live in the right-hand column of the Lighting tab (next to Brightness, Speed and Colour), as one more card.
  // The left side only holds the effect pictures. While Music rhythm is the chosen custom effect the stock cards (Brightness,
  // Speed, Colour) are tucked away by css, because the keys follow the sound and those three do not apply to it.
  const ui = { panel: null, group: null };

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

    const head = el('div', { class: 'field-head' }, [
      el('h3', {}, [noteIcon(), el('span', { text: 'Music rhythm' })]),
      el('span', { class: 'val music-effect', title: 'The keyboard effect this uses', text: M.EFFECT }),
    ]);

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
    } else list.after(panel); // a page without that column keeps the controls under the pictures
    Object.assign(ui, { panel, source: isWindows ? null : source, refresh, meter, go, note });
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

  function listen() {
    const s = session();
    const off = [];
    off.push(
      s.on('status', () => {
        if (S.running && !s.ready) stop({ restore: false, note: 'The keyboard went away, so Music rhythm stopped.', bad: true });
        else render();
      }),
      s.on('lost', () => {
        if (S.running) stop({ restore: false, note: 'The keyboard went away, so Music rhythm stopped.', bad: true });
      })
    );
    S.unsub = off;
  }

  async function start() {
    if (S.running || S.starting) return false;
    const a = A();
    const s = session();
    if (!a || !s) return false;
    if (a.max && a.max.active && a.max.active()) {
      say('Music rhythm is for the F75, F75 Pro and F87 for now. The F75 Max and F75 HE are not supported yet.', true);
      if (a.toast) a.toast('Music rhythm is not available on this keyboard yet.', 'warn');
      return false;
    }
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
    S.streamer = new M.Streamer({
      session: s,
      layout: window.AulaLayout,
      spectrum: () => {
        const au = S.audio;
        if (!au) return null;
        au.analyser.getByteFrequencyData(au.bytes);
        return { bytes: au.bytes, sampleRate: au.ctx.sampleRate };
      },
      settings: () => ({ gain: set.gain, smooth: set.smooth, color: rgbOf(set.color), colorful: set.colorful }),
      onFrame: (frame, an) => showFrame(frame, an),
      onFatal: () => stop({ restore: false, note: 'The keyboard stopped taking colours, so Music rhythm stopped.', bad: true }),
    });
    S.starting = false;
    S.running = true;
    listen();
    S.streamer.start();
    say(`Listening to ${audio.label}. Play something.`);
    refreshDevices(false); // the names may be known now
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
      if (st) await st.stop();
      closeAudio(S.audio);
      S.audio = null;
      S.streamer = null;
      const a = A();
      if (a && a.view && a.view.setState && a.session && a.session.cur) a.view.setState({ colors: a.session.cur.colors }); // the picture goes back to the keyboard's own colours
      say(o.note || 'Stopped.', !!o.bad);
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

  function render() {
    if (!ui.panel) return;
    hook();
    const s = session();
    const busy = S.running || S.starting;
    const custom = !CF.source || CF.source() === 'custom';
    const show = busy || (S.picked && custom); // while it runs the controls stay, so Stop is always in reach
    ui.panel.hidden = !show;
    if (ui.group) ui.group.classList.toggle('is-music', show && custom); // the stock cards give way (css)
    ui.panel.classList.toggle('is-running', S.running);
    ui.go.textContent = S.starting ? 'Starting…' : S.running ? 'Stop' : 'Start';
    ui.go.disabled = S.starting;
    const block = busy ? '' : M.whyNot(s);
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

  if (build()) {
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
    info: 'Makes the keys dance to the music playing on the computer. Works on the USB-C cable and the 2.4G dongle.',
    draw,
    select() {
      const a = A();
      if (a && a.max && a.max.active && a.max.active()) {
        if (a.toast) a.toast('Music rhythm is for the F75, F75 Pro and F87 for now.', 'warn');
        return;
      }
      S.picked = true;
      render();
      start();
    },
  });

  window.AulaMusicFx = { start, stop, running: () => S.running, settings: () => ({ ...set }), state: S };
})();
