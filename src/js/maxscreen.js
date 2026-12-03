/*
 * AULA F75 Max screen: picture conversion, the upload stream and the rules for when a new cover may be sent.
 *
 * What is known about the screen (docs/PROTOCOL.md of rexdotsh/aula-f75-max-screen, confirmed on a real keyboard there; the same
 * flow is used by AULA Studio, VitalyArt/Aula-F75-Max-Driver, w33ble/aula-f75-max-control and the F75 Max web drivers):
 *
 *   - The screen is 128 x 128, RGB565 little-endian, and only the USB-C cable reaches it (not 2.4G, not Bluetooth).
 *   - An upload is: begin (04 18), the upload header (04 72, byte 2 the slot, bytes 8..9 the number of 4096-byte chunks as u16
 *     little-endian), the stream as 4096-byte OUTPUT reports on the display interface (usage page 0xff68), each answered by one
 *     input report that starts 01 5a 02, then commit (04 02). The screen only changes on commit.
 *   - The stream is 256 bytes of header (byte 0 the number of frames, then one delay byte per frame in 2 ms ticks), then every
 *     frame as 32768 bytes, then zero padding up to a whole chunk. A still picture is one frame: 9 chunks.
 *   - The keyboard shows its own progress screen for the whole upload (about 1.5 s for a still picture). There is no way around it.
 *   - The picture is kept in the keyboard's flash. It survives unplugging and shows in wireless mode. There is one slot: the
 *     newest upload is the one shown. Every upload rewrites that flash, which is why nothing here uploads in a loop (see CoverGate).
 *
 * The slot byte is 1: the one driver that documents it accepts 1 to 255, and the firmware has a single slot. It is not guessed
 * further, because a wrong write to flash is not something to experiment with.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AulaMaxScreen = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const WIDTH = 128;
  const HEIGHT = 128;
  const FRAME_BYTES = WIDTH * HEIGHT * 2; // 32768
  const CHUNK = 4096; // one output report on the display interface
  const STREAM_HEADER = 256;
  const SLOT = 1;
  const MAX_FRAMES = 255; // the firmware's limit; data past it can overwrite the keyboard's own graphics
  const DISPLAY_PAGE = 0xff68;
  const ACK = [0x01, 0x5a, 0x02]; // what every chunk is answered with
  // A custom GIF is sent the same way, as a loop. The firmware takes up to MAX_FRAMES, but every frame costs 8 chunks of upload time, so
  // a longer GIF is thinned out to this many (see planGifFrames) instead of keeping the keyboard on its progress bar for minutes.
  const GIF_MAX_FRAMES = 48;
  const MIN_DELAY_MS = 20; // the screen's delay byte is in 2 ms ticks (2 to 510 ms); under 20 ms is faster than is worth asking for
  const MAX_DELAY_MS = 510;
  const SECONDS_PER_CHUNK = 1.5 / 9; // from the stated "about 1.5 s for a still picture" (9 chunks): an estimate, not a measurement

  // The spinning-vinyl style: the disc is drawn as a loop of pictures and the keyboard plays the loop by itself (the header's
  // frame count and per-frame delays above), so nothing is sent while it spins. Every frame is 8 more chunks on the wire, so the
  // frame count is the knob for "smoother" against "slower to send", and it stays at 16: the SPEED is only the delay of each frame.
  //
  // The speed is a percentage of the speed the disc first had: 16 frames of 112 ms, one turn in 1.8 s, which is 100% (a record at
  // 33 1/3 rpm). The disc now starts at half of that (50%: 16 frames of 224 ms, one turn in 3.6 s, about 16 2/3 rpm) and the Screen
  // cover card has a slider for it. The slowest the screen can play 16 frames is 510 ms each, so the range is 25% (7.2 s a turn) to
  // 200% (0.9 s a turn). A changed speed is a changed upload (the delays are in the stream's header), which fingerprintFrames knows.
  const VINYL_FRAMES = 16;
  const VINYL_BASE_TURN_MS = 1792; // 16 frames of 112 ms: one turn at 100%
  const VINYL_SPEED_MIN = 25;
  const VINYL_SPEED_MAX = 200;
  const VINYL_SPEED_DEFAULT = 50;

  /** A speed from the slider or from what was saved, as a whole percentage inside the range (the default for anything that is not a number). */
  function vinylSpeed(v) {
    const n = Math.round(Number(v));
    if (v === null || v === '' || !Number.isFinite(n)) return VINYL_SPEED_DEFAULT;
    return Math.min(VINYL_SPEED_MAX, Math.max(VINYL_SPEED_MIN, n));
  }

  /** How long each of the disc's frames is shown at this speed (%), in ms, in the 2 ms ticks the screen counts in and inside what it allows. */
  function vinylDelay(speed = VINYL_SPEED_DEFAULT, frames = VINYL_FRAMES) {
    const ms = VINYL_BASE_TURN_MS / (vinylSpeed(speed) / 100) / frames;
    return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Math.round(ms / 2) * 2));
  }

  const VINYL_MS = vinylDelay(VINYL_SPEED_DEFAULT); // the delay of a frame at the speed the disc starts with (224 ms)

  /**
   * The same loop at another speed: `loop` is { frames: [{ px, ms }], ...whatever else it carries }, the result has the same pictures
   * with every frame shown for `ms`, and its own fingerprint (the pictures are not drawn again, which is the slow part).
   */
  function retimeLoop(loop, ms) {
    const frames = loop.frames.map((f) => ({ px: f.px, ms }));
    return { ...loop, frames, print: fingerprintFrames(frames) };
  }

  /**
   * RGBA pixels (canvas ImageData order) to the screen's format: 5 bits red, 6 green, 5 blue, low byte first. Alpha is
   * ignored, so draw on black before reading the pixels.
   */
  function rgbaToRgb565(rgba, w = WIDTH, h = HEIGHT) {
    if (w !== WIDTH || h !== HEIGHT) throw new Error(`The screen is ${WIDTH} x ${HEIGHT}, not ${w} x ${h}.`);
    if (!rgba || rgba.length < w * h * 4) throw new Error('The picture has fewer pixels than the screen.');
    const out = new Uint8Array(FRAME_BYTES);
    for (let i = 0, o = 0; i < w * h; i++, o += 2) {
      const r = rgba[i * 4];
      const g = rgba[i * 4 + 1];
      const b = rgba[i * 4 + 2];
      const v = ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);
      out[o] = v & 0xff;
      out[o + 1] = v >> 8;
    }
    return out;
  }

  /** The other way, for the preview in the app and for the tests. Returns RGBA with full alpha. */
  function rgb565ToRgba(px) {
    const out = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    for (let i = 0; i < WIDTH * HEIGHT; i++) {
      const v = px[i * 2] | (px[i * 2 + 1] << 8);
      const r = (v >> 11) & 0x1f;
      const g = (v >> 5) & 0x3f;
      const b = v & 0x1f;
      out[i * 4] = (r << 3) | (r >> 2);
      out[i * 4 + 1] = (g << 2) | (g >> 4);
      out[i * 4 + 2] = (b << 3) | (b >> 2);
      out[i * 4 + 3] = 255;
    }
    return out;
  }

  /**
   * The upload stream for frames [{ px, ms }]: header, frames, zero padding to a whole chunk. Refuses anything the screen
   * cannot take, rather than sending it.
   */
  function buildStream(frames) {
    if (!Array.isArray(frames) || frames.length < 1 || frames.length > MAX_FRAMES) throw new Error(`A screen upload has 1 to ${MAX_FRAMES} frames.`);
    const used = STREAM_HEADER + frames.length * FRAME_BYTES;
    const total = Math.ceil(used / CHUNK) * CHUNK;
    const s = new Uint8Array(total);
    s[0] = frames.length;
    frames.forEach((f, i) => {
      if (!f || !f.px || f.px.length !== FRAME_BYTES) throw new Error(`Frame ${i + 1} is not ${FRAME_BYTES} bytes of RGB565.`);
      const ms = Number.isFinite(f.ms) ? f.ms : 100;
      s[1 + i] = Math.min(255, Math.max(1, Math.round(ms / 2))); // 2 ms ticks, 1..255
      s.set(f.px, STREAM_HEADER + i * FRAME_BYTES);
    });
    return s;
  }

  /** One still picture: the 9-chunk stream. */
  const buildStill = (px) => buildStream([{ px, ms: 100 }]);

  const chunkCount = (stream) => stream.length / CHUNK;

  /** How many chunks an upload of this many frames is (a still is 9), known before the stream is built, for the progress. */
  const chunksFor = (frameCount) => Math.ceil((STREAM_HEADER + frameCount * FRAME_BYTES) / CHUNK);

  /** About how long an upload of this many frames keeps the keyboard on its progress bar, in seconds. An estimate scaled from a still. */
  const estimateSeconds = (frameCount) => chunksFor(frameCount) * SECONDS_PER_CHUNK;

  /**
   * A GIF frame's delay as the keyboard will play it. Browsers show a delay of 10 ms or less (and a missing one) as 100 ms, because
   * that is how GIFs made for old browsers are meant to look; the rest is held inside what the screen can do.
   */
  function gifDelay(ms) {
    if (!Number.isFinite(ms) || ms <= 10) return 100;
    return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Math.round(ms)));
  }

  /**
   * Which of a GIF's frames go to the keyboard, and for how long each is shown: [{ index, ms }] from the delays of every frame
   * (in ms, as the file has them). A GIF within `maxFrames` goes whole. A longer one is thinned out over TIME, not by dropping every
   * n-th frame: the loop is cut into `maxFrames` equal slots and each slot shows the frame that was on screen when it began, so the
   * speed and the length of the loop stay as they were, and a frame the GIF holds for a long time is not shown twice (the slots it
   * covers merge into one longer frame, up to what the screen allows).
   */
  function planGifFrames(delaysMs, maxFrames = GIF_MAX_FRAMES) {
    const d = delaysMs.map(gifDelay);
    const n = d.length;
    const cap = Math.max(1, Math.min(maxFrames, MAX_FRAMES));
    if (n <= cap) return d.map((ms, index) => ({ index, ms }));
    const total = d.reduce((a, b) => a + b, 0);
    const slot = total / cap;
    const out = [];
    let i = 0;
    let start = 0; // when source frame i begins
    for (let j = 0; j < cap; j++) {
      const t = j * slot;
      while (i < n - 1 && start + d[i] <= t) {
        start += d[i];
        i++;
      }
      const last = out[out.length - 1];
      if (last && last.index === i) last.ms += slot;
      else out.push({ index: i, ms: slot });
    }
    return out.map((f) => ({ index: f.index, ms: Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Math.round(f.ms))) }));
  }

  /** Is this input report the keyboard's answer to one chunk? (Some stacks keep the report id in front.) */
  function isChunkAck(d) {
    if (!d || d.length < 3) return false;
    for (const o of [0, 1]) if (d[o] === ACK[0] && d[o + 1] === ACK[1] && d[o + 2] === ACK[2]) return true;
    return false;
  }

  /** A cheap fingerprint of a frame, to know that the picture on the screen is already this one. FNV-1a, 32 bits. */
  function fingerprint(px) {
    let h = 0x811c9dc5;
    for (let i = 0; i < px.length; i++) {
      h ^= px[i];
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * The same for a loop of frames [{ px }]: every frame goes into the hash, and the result starts with "v" and the frame count, so a
   * loop can never be taken for a still (8 hex digits) and the screen is re-sent when the style is switched.
   */
  function fingerprintFrames(frames) {
    let h = 0x811c9dc5;
    for (const f of frames) {
      for (let i = 0; i < f.px.length; i++) {
        h ^= f.px[i];
        h = Math.imul(h, 0x01000193);
      }
      const ms = Number.isFinite(f.ms) ? Math.round(f.ms) : 0; // the same pictures at another speed are another upload
      h = Math.imul(h ^ (ms & 0xff), 0x01000193);
      h = Math.imul(h ^ ((ms >> 8) & 0xff), 0x01000193);
    }
    return `v${frames.length}-${(h >>> 0).toString(16).padStart(8, '0')}`;
  }

  /**
   * Decides when a cover may go to the keyboard. Every upload rewrites the screen's flash and shows the keyboard's progress screen for
   * a couple of seconds, so a cover is sent only when
   *   - it has stayed the current one for `settleMs` (skipping through songs sends nothing),
   *   - `minGapMs` have passed since the last upload (the newest cover waits its turn; after a FAILED upload the longer
   *     `failGapMs` applies instead, so a keyboard that refuses is not retried every few seconds), and
   *   - it is not the picture that is already on the screen (the next song of the same album costs nothing).
   * `now` is passed in so the rules can be tested without waiting.
   */
  class CoverGate {
    constructor({ settleMs = 5000, minGapMs = 5000, failGapMs = 60000, lastPrint = '' } = {}) {
      this.settleMs = settleMs;
      this.minGapMs = minGapMs;
      this.failGapMs = failGapMs;
      this.lastOk = true; // did the last upload work
      this.lastPrint = lastPrint; // fingerprint of what the screen shows
      this.lastAt = 0; // when the last upload was tried
      this.pending = null; // { print, since }
    }

    /** A cover (as its fingerprint) became the current one. The same cover offered again does not restart the wait. */
    offer(print, now) {
      if (!print) {
        this.pending = null;
        return;
      }
      if (this.pending && this.pending.print === print) return;
      this.pending = { print, since: now };
    }

    /** Nothing is playing, or the song has no cover: there is nothing to send. */
    clear() {
      this.pending = null;
    }

    /** The fingerprint to send now, or null. */
    due(now) {
      const p = this.pending;
      if (!p) return null;
      if (p.print === this.lastPrint) return null;
      if (now - p.since < this.settleMs) return null;
      if (this.lastAt && now - this.lastAt < this.gapMs()) return null;
      return p.print;
    }

    /** The wait after the last upload: the short one after a success, the long one after a failure. */
    gapMs() {
      return this.lastOk ? this.minGapMs : Math.max(this.minGapMs, this.failGapMs);
    }

    /** An upload was tried. A failure counts too, so a keyboard that refuses is not hammered. */
    tried(now, ok, print) {
      this.lastAt = now;
      this.lastOk = !!ok;
      if (ok) {
        this.lastPrint = print;
        if (this.pending && this.pending.print === print) this.pending = null;
      }
    }

    /** Milliseconds until `due` can say yes for the pending cover (0 when it can now, null when nothing is pending). */
    waitMs(now) {
      const p = this.pending;
      if (!p || p.print === this.lastPrint) return null;
      const settle = Math.max(0, this.settleMs - (now - p.since));
      const gap = this.lastAt ? Math.max(0, this.gapMs() - (now - this.lastAt)) : 0;
      return Math.max(settle, gap);
    }
  }

  return { WIDTH, HEIGHT, FRAME_BYTES, CHUNK, STREAM_HEADER, SLOT, MAX_FRAMES, DISPLAY_PAGE, ACK, VINYL_FRAMES, VINYL_MS, VINYL_BASE_TURN_MS, VINYL_SPEED_MIN, VINYL_SPEED_MAX, VINYL_SPEED_DEFAULT, vinylSpeed, vinylDelay, retimeLoop, GIF_MAX_FRAMES, MIN_DELAY_MS, MAX_DELAY_MS, rgbaToRgb565, rgb565ToRgba, buildStream, buildStill, chunkCount, chunksFor, estimateSeconds, gifDelay, planGifFrames, isChunkAck, fingerprint, fingerprintFrames, CoverGate };
});
