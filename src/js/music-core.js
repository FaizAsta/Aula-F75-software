/*
 * Music rhythm: the part that needs no page and no sound card, so it can be tested on its own.
 *
 *   Analyzer   turns one frame of the sound's spectrum into band levels, a beat flag and a beat pulse.
 *   render     paints those onto the keys of the current layout (a planar per-key colour block, see protocol.js).
 *   Streamer   every frame: asks for the spectrum, renders, and sends the colour block to the keyboard.
 *
 * Both links have a live command that stores nothing: 0x08 on the USB-C cable, 0x88 on the 2.4G dongle (about 14 frames a second).
 *
 * The frames are written straight to the transport, not through Session.apply(): apply() reads blocks back, makes backups and
 * remembers settings, none of which belongs in a stream. The page switches the keyboard to Per-key once before the first frame and puts
 * the old effect back after the last one (music-fx.js).
 */
(function (root, factory) {
  const api = factory(root.AulaProtocol || (typeof require === 'function' ? require('./protocol.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AulaMusic = api;
})(typeof self !== 'undefined' ? self : globalThis, function (P) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const clamp01 = (v) => clamp(v, 0, 1);
  const fract = (v) => v - Math.floor(v);

  const BANDS = 16;
  const EFFECT = 'Audio dance - soft';

  /** Fully saturated colour for a hue in turns (0..1). */
  function hue(h) {
    const f = (n) => 255 * (1 - clamp01(Math.min((n + h * 6) % 6, 4 - ((n + h * 6) % 6))));
    return [f(5), f(3), f(1)];
  }
  /** ColorFull: a rainbow across the board that drifts to the right. Otherwise the one chosen colour. */
  const colorAt = (x, t, o) => (o.colorful === false ? o.color || [0, 255, 0] : hue(fract(x * 0.9 - t / 6000)));

  // ------------------------------------------------------------------ analysis

  /**
   * Log-spaced bin edges for `bands` bands between fmin and fmax. Every band owns at least one bin and the edges only go up,
   * so a short FFT never produces an empty band.
   */
  function bandEdges(bands, bins, sampleRate, fmin = 45, fmax = 14000) {
    const nyq = sampleRate / 2;
    const hz = Math.min(fmax, nyq * 0.95);
    const binOf = (f) => clamp(Math.round((f / nyq) * bins), 1, bins);
    const edges = [];
    for (let b = 0; b <= bands; b++) edges.push(binOf(fmin * Math.pow(hz / fmin, b / bands)));
    for (let b = 1; b <= bands; b++) if (edges[b] <= edges[b - 1]) edges[b] = Math.min(bins, edges[b - 1] + 1);
    if (edges[bands] > bins) edges[bands] = bins;
    return edges;
  }

  class Analyzer {
    /**
     * @param opts { bands, bins (the analyser's frequencyBinCount), sampleRate }
     */
    constructor(opts = {}) {
      this.bands = opts.bands || BANDS;
      this.bins = opts.bins || 1024;
      this.sampleRate = opts.sampleRate || 48000;
      this.edges = bandEdges(this.bands, this.bins, this.sampleRate);
      this.gain = 1; // the Gain factor slider
      this.release = 220; // ms a bar takes to fall, from the Smoothness slider
      this.reset();
    }

    reset() {
      this.levels = new Float32Array(this.bands); // smoothed, 0..1, what the keys show
      this.raw = new Float32Array(this.bands); // this frame, before smoothing
      this.peak = 0.25; // automatic gain: the loudest recent level, so a quiet song and a loud one both fill the keyboard
      this.bassAvg = 0;
      this.lastBass = 0;
      this.t = 0; // ms of sound analysed
      this.lastBeat = -1e9;
      this.pulse = 0;
      this.beat = false;
      this.beats = 0;
      this.level = 0;
      this.bass = 0;
    }

    /** Re-reads the band layout after the sound card's sample rate or the FFT size changed. */
    configure(bins, sampleRate) {
      this.bins = bins;
      this.sampleRate = sampleRate;
      this.edges = bandEdges(this.bands, bins, sampleRate);
    }

    /**
     * @param freq Uint8Array from AnalyserNode.getByteFrequencyData (0..255 per bin)
     * @param dt   ms since the previous frame
     */
    process(freq, dt) {
      const n = this.bands;
      dt = clamp(dt || 0, 1, 250);
      this.t += dt;

      // 1. band energy, with a gentle tilt: highs carry far less energy than lows in real music
      let top = 0;
      for (let b = 0; b < n; b++) {
        const a = this.edges[b];
        const z = Math.max(a + 1, this.edges[b + 1]);
        let sum = 0;
        for (let i = a; i < z && i < freq.length; i++) sum += freq[i];
        const v = (sum / Math.max(1, z - a) / 255) * (0.8 + 0.7 * (b / Math.max(1, n - 1)));
        this.raw[b] = v;
        if (v > top) top = v;
      }

      // 2. automatic gain: follow the loudest band up at once, let go slowly, and never amplify near-silence
      this.peak = Math.max(0.18, top, this.peak * Math.exp(-dt / 6000));
      const gain = this.gain / this.peak;
      const silent = top < 0.02;

      // 3. contrast, then attack / release per band
      const up = 1 - Math.exp(-dt / 30);
      const down = 1 - Math.exp(-dt / this.release);
      let sum = 0;
      for (let b = 0; b < n; b++) {
        const target = silent ? 0 : Math.pow(clamp01(this.raw[b] * gain), 1.35);
        const cur = this.levels[b];
        this.levels[b] = cur + (target - cur) * (target > cur ? up : down);
        sum += this.levels[b];
      }
      this.level = sum / n;

      // 4. beat: the bass jumps above its own recent average, not more often than every 190 ms
      let bass = 0;
      const nb = Math.max(1, Math.round(n / 6));
      for (let b = 0; b < nb; b++) bass += silent ? 0 : Math.pow(clamp01(this.raw[b] * gain), 1.35);
      bass /= nb;
      this.beat = false;
      const rising = bass > this.lastBass;
      if (bass > 0.28 && bass > this.bassAvg * 1.28 + 0.06 && rising && this.t - this.lastBeat > 190) {
        this.beat = true;
        this.lastBeat = this.t;
        this.beats++;
        this.pulse = 1;
      } else {
        this.pulse *= Math.exp(-dt / 230);
      }
      this.bassAvg += (bass - this.bassAvg) * (1 - Math.exp(-dt / 700));
      this.lastBass = bass;
      this.bass = bass;
      return this;
    }

    get sinceBeat() {
      return this.t - this.lastBeat;
    }
  }

  // ------------------------------------------------------------------ painting the keys

  /**
   * The geometry of a layout, worked out once: for every key its LED index, centre (in 0..1 of the board), the band under it and
   * its distance from the middle of the board (0 = middle, 1 = the far corner).
   * @param keys [{ led, x, y, w, h }] in key units (layout.js)
   */
  function makeGeometry(keys, width, height, bands = BANDS) {
    const W = Math.max(1, width);
    const H = Math.max(1, height);
    const R = Math.hypot(W / 2, H / 2) || 1;
    const out = [];
    for (const k of keys) {
      if (!k || !Number.isFinite(k.led) || k.led < 0) continue;
      const cx = (k.x + (k.w || 1) / 2) / W;
      const cy = (k.y + (k.h || 1) / 2) / H;
      out.push({
        led: k.led,
        cx: clamp01(cx),
        cy: clamp01(cy),
        height: clamp01(1 - cy), // 0 at the bottom edge, 1 at the top
        band: Math.min(bands - 1, Math.max(0, Math.floor(cx * bands))),
        dist: clamp01(Math.hypot((k.x + (k.w || 1) / 2) - W / 2, (k.y + (k.h || 1) / 2) - H / 2) / R),
      });
    }
    return { keys: out, rows: H, bands };
  }

  /** How lit a key is (0..1): bars rise from the bottom row, one per column of keys, and the bottom row stays lit. */
  function lit(k, geo, st) {
    const row = Math.floor(k.height * geo.rows); // 0 = bottom row
    return row === 0 ? 1 : clamp01(st.levels[k.band] * (geo.rows - 1) - (row - 1));
  }

  /** The dongle's frame: groups of [R G B count key...], keys left out are dark. Eight colour bands keep it within 9 packets. */
  function dongleFrame(geo, st, opts = {}) {
    const groups = Array.from({ length: 8 }, () => []);
    for (const k of geo.keys) if (lit(k, geo, st) >= 0.5) groups[Math.min(7, Math.floor(k.cx * 8))].push(k.led);
    const out = [];
    groups.forEach((leds, i) => {
      if (leds.length) out.push(...colorAt((i + 0.5) / 8, st.t, opts).map(Math.round), leds.length, ...leds);
    });
    return Uint8Array.from(out);
  }

  function render(colors, geo, st, opts = {}) {
    for (const k of geo.keys) {
      const v = lit(k, geo, st);
      const c = colorAt(k.cx, st.t, opts);
      P.setKeyColor(colors, k.led, [c[0] * v, c[1] * v, c[2] * v]);
    }
    return colors;
  }

  /** The app keeps colours as three planes (all red, all green, all blue); a live frame wants R G B per LED. */
  function interleave(planar) {
    const n = planar.length / 3;
    const out = new Uint8Array(planar.length);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = planar[c * n + i];
    return out;
  }

  // ------------------------------------------------------------------ keyboards that are written key by key (F75 Max, F75 HE)

  /**
   * The same picture as render(), as one R G B triple per key of `geo` (in geo.keys order) instead of a planar block. The F75 Max and
   * the F75 HE have no live command: their frames are written into the per-key table, which is indexed by light number, so a frame
   * here is just a colour per key and the keyboard's own module (max.js, he.js) turns it into its table.
   * `step` rounds every channel to a multiple of it (0 = no rounding): a frame that changes in small steps writes fewer table pages.
   */
  function renderLeds(out, geo, st, opts = {}, step = 0) {
    const n = geo.keys.length;
    for (let i = 0; i < n; i++) {
      const k = geo.keys[i];
      const v = lit(k, geo, st);
      const c = colorAt(k.cx, st.t, opts);
      for (let j = 0; j < 3; j++) {
        const x = c[j] * v;
        out[i * 3 + j] = step > 1 ? Math.min(255, Math.round(x / step) * step) : Math.round(x);
      }
    }
    return out;
  }

  /** A frame from renderLeds as light number -> [r, g, b], the form the key tables take. Reuses `into` when it is given. */
  function ledMap(geo, rgb, into = new Map()) {
    for (let i = 0; i < geo.keys.length; i++) {
      const led = geo.keys[i].led;
      let c = into.get(led);
      if (!c) into.set(led, (c = [0, 0, 0]));
      c[0] = rgb[i * 3];
      c[1] = rgb[i * 3 + 1];
      c[2] = rgb[i * 3 + 2];
    }
    return into;
  }

  /**
   * The whole board in one colour, for a keyboard that can only be told one colour at a time (the F75 Max on its 2.4G dongle, which
   * carries a lighting report and no key table): the colour follows the chosen colour or the drifting rainbow, the strength follows the
   * loudness and jumps with every beat. `rgb` is already scaled by the strength, `k` is that strength (0..1).
   */
  function boardLook(st, opts = {}) {
    const k = clamp01(Math.max(st.level * 1.7, st.pulse * 0.95));
    const c = opts.colorful === false ? opts.color || [0, 255, 0] : hue(fract(st.t / 6000 + st.beats * 0.11));
    const q = (v) => Math.round((v * k) / 4) * 4; // steps of 4: a tiny change is not worth a report on a slow link
    return { k, rgb: [q(c[0]), q(c[1]), q(c[2])].map((v) => Math.min(255, v)) };
  }

  // ------------------------------------------------------------------ talking to the keyboard

  /** Why the keyboard in `session` cannot show a live stream, or '' when it can. Never touches the keyboard. */
  function whyNot(session) {
    if (!session || session.status !== 'ready' || !session.cur || !session.transport) return 'Connect the keyboard first.';
    if (session.mode === 'demo') return '';
    if (session.mode === 'wired' && session.transport.kind === 'feature') return '';
    if (session.mode === 'dongle' && session.transport.writeLive) return '';
    return 'Music rhythm needs the keyboard on the USB-C cable or the 2.4G dongle.';
  }

  /**
   * The same check for the F75 Max and F75 HE sessions (max.js, he.js). Both can be written over the USB-C cable and the 2.4G dongle,
   * so the only reason is that no keyboard is there.
   */
  function whyNotKeyed(session) {
    if (!session || !session.present || typeof session.liveStart !== 'function') return 'Connect the keyboard first.';
    return '';
  }

  class Streamer {
    /**
     * @param o {
     *   session,                       the engine Session (transport, cur, mode, perKeyDim, brightMax)
     *   layout,                        { KEYS, WIDTH, HEIGHT } (layout.js)
     *   spectrum(): { bytes, sampleRate } | null     one frame of the sound (null: nothing to read yet)
     *   settings(): { style, scheme, bright, sens, fps }
     *   onFrame(master, level),        every painted frame at full strength, for the picture on screen
     *   onFatal(error),                the keyboard stopped taking frames
     *   now(), setTimer(fn, ms), clearTimer(id)   injectable for tests
     *
     *   sink                           for a keyboard that is written key by key (F75 Max, F75 HE) instead of the F75's live command. With a
     *                                  sink there is no `session`: the layout is that keyboard's own ({ id, KEYS, WIDTH, HEIGHT }), the
     *                                  frame is one R G B per key (renderLeds), and the sink says what to do with it:
     *                                    sink.fps            the pace to aim for (the writes themselves set the real pace)
     *                                    sink.step           round every channel to a multiple of this (see renderLeds)
     *                                    sink.send(frame)    writes it; frame = { geo, rgb, analyzer, set }. Throws when the keyboard
     *                                                        took nothing, resolves when the frame is written (or was not needed).
     *                                  onFrame(rgb, analyzer, geo) gets the same frame for the picture on screen.
     * }
     */
    constructor(o) {
      this.o = o;
      this.sink = o.sink || null;
      this.rgb = null;
      this.now = o.now || (() => Date.now());
      this.setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
      this.clearTimer = o.clearTimer || ((id) => clearTimeout(id));
      this.analyzer = new Analyzer({});
      this.running = false;
      this.busy = false;
      this.timer = null;
      this.geo = null;
      this.geoFor = null;
      this.block = null;
      this.lastAt = 0;
      this.fails = 0;
      this.stats = { frames: 0, sent: 0, skipped: 0, dropped: 0, errors: 0 };
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.analyzer.reset();
      this.lastAt = this.now();
      this.fails = 0;
      this._schedule(0);
    }

    /** Stops the loop and waits for the write in flight, so nothing lands after the caller puts the old lighting back. */
    async stop() {
      this.running = false;
      if (this.timer != null) this.clearTimer(this.timer);
      this.timer = null;
      while (this.busy) await new Promise((r) => this.setTimer(r, 5));
    }

    _schedule(ms) {
      if (!this.running) return;
      this.timer = this.setTimer(() => this._tick(), ms);
    }

    _geometry() {
      const L = this.o.layout;
      // The layout object keeps the same KEYS array for life and replaces its contents, so it is rebuilt when the board changes.
      const stamp = `${L.id || ''}|${L.KEYS.length}|${L.WIDTH}|${L.HEIGHT}`;
      if (this.geo && this.geoFor === stamp) return this.geo;
      this.geoFor = stamp;
      this.geo = makeGeometry(L.KEYS, L.WIDTH, L.HEIGHT, this.analyzer.bands);
      return this.geo;
    }

    async _tick() {
      if (!this.running) return;
      const set = (this.o.settings && this.o.settings()) || {};
      const fps = (this.sink && this.sink.fps) || 30;
      const t0 = this.now();
      try {
        const sp = this.o.spectrum();
        const dt = clamp(t0 - this.lastAt, 1, 250);
        this.lastAt = t0;
        if (sp && sp.bytes) {
          if (sp.bytes.length !== this.analyzer.bins || sp.sampleRate !== this.analyzer.sampleRate) this.analyzer.configure(sp.bytes.length, sp.sampleRate);
          this.analyzer.gain = clamp(Number(set.gain) || 1, 0.5, 3);
          this.analyzer.release = 40 + clamp(Number.isFinite(set.smooth) ? set.smooth : 4, 0, 10) * 45;
          this.analyzer.process(sp.bytes, dt);
        }
        if (this.sink) {
          const geo = this._geometry();
          if (!this.rgb || this.rgb.length !== geo.keys.length * 3) this.rgb = new Uint8Array(geo.keys.length * 3);
          renderLeds(this.rgb, geo, this.analyzer, set, this.sink.step || 0);
          this.stats.frames++;
          if (this.o.onFrame) this.o.onFrame(this.rgb, this.analyzer, geo);
          await this._sendSink(geo, set);
        } else {
          const s = this.o.session;
          const want = s && s.cur && s.cur.colors ? s.cur.colors.length : 0;
          if (want) {
            if (!this.block || this.block.length !== want) this.block = new Uint8Array(want);
            render(this.block, this._geometry(), this.analyzer, set);
            this.stats.frames++;
            if (this.o.onFrame) this.o.onFrame(this.block, this.analyzer);
            await this._send(this.block, set);
          }
        }
      } catch (err) {
        this.stats.errors++;
        if (++this.fails >= 4) {
          this.running = false;
          if (this.o.onFatal) this.o.onFatal(err);
          return;
        }
      }
      this._schedule(Math.max(0, 1000 / fps - (this.now() - t0)));
    }

    /** One frame to a keyboard that is written key by key. The sink's own write is the pace: the next frame is only drawn once it is done. */
    async _sendSink(geo, set) {
      if (this.busy) {
        this.stats.dropped++;
        return;
      }
      this.busy = true;
      try {
        await this.sink.send({ geo, rgb: this.rgb, analyzer: this.analyzer, set });
        this.stats.sent++;
        this.fails = 0;
      } finally {
        this.busy = false;
      }
    }

    /** Every frame goes out, changed or not: the keyboard leaves live mode when frames stop. */
    async _send(planar, set) {
      const t = this.o.session && this.o.session.transport;
      if (!t || (!t.writeDirect && !t.writeLive)) return; // demo: the picture on screen only
      if (this.busy) {
        this.stats.dropped++;
        return;
      }
      this.busy = true;
      try {
        if (t.writeLive) await t.writeLive(dongleFrame(this._geometry(), this.analyzer, set));
        else await t.writeDirect(interleave(planar));
        this.stats.sent++;
        this.fails = 0;
      } finally {
        this.busy = false;
      }
    }
  }

  return { BANDS, EFFECT, hue, colorAt, bandEdges, Analyzer, makeGeometry, render, renderLeds, ledMap, boardLook, interleave, dongleFrame, whyNot, whyNotKeyed, Streamer };
});
