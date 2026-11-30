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
   * Decides when a cover may go to the keyboard. Every upload rewrites the screen's flash and shows the keyboard's progress screen for
   * a couple of seconds, so a cover is sent only when
   *   - it has stayed the current one for `settleMs` (skipping through songs sends nothing),
   *   - `minGapMs` have passed since the last upload (the newest cover waits its turn), and
   *   - it is not the picture that is already on the screen (the next song of the same album costs nothing).
   * `now` is passed in so the rules can be tested without waiting.
   */
  class CoverGate {
    constructor({ settleMs = 6000, minGapMs = 60000, lastPrint = '' } = {}) {
      this.settleMs = settleMs;
      this.minGapMs = minGapMs;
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
      if (this.lastAt && now - this.lastAt < this.minGapMs) return null;
      return p.print;
    }

    /** An upload was tried. A failure counts too, so a keyboard that refuses is not hammered. */
    tried(now, ok, print) {
      this.lastAt = now;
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
      const gap = this.lastAt ? Math.max(0, this.minGapMs - (now - this.lastAt)) : 0;
      return Math.max(settle, gap);
    }
  }

  return { WIDTH, HEIGHT, FRAME_BYTES, CHUNK, STREAM_HEADER, SLOT, MAX_FRAMES, DISPLAY_PAGE, ACK, rgbaToRgb565, rgb565ToRgba, buildStream, buildStill, chunkCount, isChunkAck, fingerprint, CoverGate };
});
