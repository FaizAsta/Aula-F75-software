/*
 * A small GIF89a writer for the F75 Max screen editor's "Export GIF" button. No dependencies: frames in (RGBA pixels and a delay each),
 * the bytes of a looping GIF out.
 *
 *   - One colour table for the whole GIF. When the frames use 256 colours or fewer (drawings and text almost always do) the table holds
 *     exactly those colours, so nothing is changed. Otherwise the colours are reduced to 256 with median cut over a 15-bit colour histogram.
 *   - The picture data is GIF's variable-width LZW (the encoder follows the widely used omggif one: the code width grows when the next
 *     table entry needs it, and the table is cleared when it is full).
 *   - Delays are in hundredths of a second, as the format has them (at least 2: browsers show shorter ones as 100 ms).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AulaGif = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  /**
   * frames [{ rgba }] -> { palette: Uint8Array (3 bytes a colour, padded to a power of two), size (colours in it, 2..256), lut, exact }.
   * `index(r, g, b)` on the result gives a pixel's colour number.
   */
  function buildPalette(frames) {
    // 1. Is every colour of every frame one of at most 256? Then they are the table.
    const seen = new Map();
    let over = false;
    for (const f of frames) {
      const d = f.rgba;
      for (let i = 0; i < d.length && !over; i += 4) {
        const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
        if (!seen.has(key)) {
          if (seen.size >= 256) over = true;
          else seen.set(key, seen.size);
        }
      }
      if (over) break;
    }
    if (!over) {
      const n = Math.max(2, seen.size);
      const palette = new Uint8Array(pow2(n) * 3);
      for (const [key, i] of seen) palette.set([(key >> 16) & 255, (key >> 8) & 255, key & 255], i * 3);
      return { palette, size: pow2(n), exact: true, index: (r, g, b) => seen.get((r << 16) | (g << 8) | b) };
    }

    // 2. Too many colours: a 15-bit histogram, split by median cut.
    const count = new Float64Array(32768);
    const sr = new Float64Array(32768);
    const sg = new Float64Array(32768);
    const sb = new Float64Array(32768);
    for (const f of frames) {
      const d = f.rgba;
      for (let i = 0; i < d.length; i += 4) {
        const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
        count[k]++;
        sr[k] += d[i];
        sg[k] += d[i + 1];
        sb[k] += d[i + 2];
      }
    }
    const used = [];
    for (let k = 0; k < 32768; k++) if (count[k]) used.push(k);
    const chan = (k, c) => (c === 0 ? (k >> 10) & 31 : c === 1 ? (k >> 5) & 31 : k & 31);
    const boxes = [{ bins: used, n: used.reduce((a, k) => a + count[k], 0) }];
    while (boxes.length < 256) {
      // the box with the most pixels that can still be cut
      let bi = -1;
      for (let i = 0; i < boxes.length; i++) if (boxes[i].bins.length > 1 && (bi < 0 || boxes[i].n > boxes[bi].n)) bi = i;
      if (bi < 0) break;
      const box = boxes[bi];
      let best = 0;
      let bestRange = -1;
      for (let c = 0; c < 3; c++) {
        let lo = 31;
        let hi = 0;
        for (const k of box.bins) {
          const v = chan(k, c);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (hi - lo > bestRange) {
          bestRange = hi - lo;
          best = c;
        }
      }
      box.bins.sort((a, b) => chan(a, best) - chan(b, best) || a - b);
      let acc = 0;
      let cut = 1;
      for (let i = 0; i < box.bins.length - 1; i++) {
        acc += count[box.bins[i]];
        cut = i + 1;
        if (acc >= box.n / 2) break;
      }
      const a = box.bins.slice(0, cut);
      const b = box.bins.slice(cut);
      boxes.splice(bi, 1, { bins: a, n: a.reduce((s, k) => s + count[k], 0) }, { bins: b, n: b.reduce((s, k) => s + count[k], 0) });
    }
    const palette = new Uint8Array(256 * 3);
    boxes.forEach((box, i) => {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (const k of box.bins) {
        r += sr[k];
        g += sg[k];
        b += sb[k];
        n += count[k];
      }
      palette.set([Math.round(r / n), Math.round(g / n), Math.round(b / n)], i * 3);
    });
    const cols = boxes.length;
    // every colour that occurs -> the nearest table colour
    const lut = new Int16Array(32768).fill(-1);
    for (const k of used) {
      const r = sr[k] / count[k];
      const g = sg[k] / count[k];
      const b = sb[k] / count[k];
      let best = 0;
      let bd = Infinity;
      for (let p = 0; p < cols; p++) {
        const dr = r - palette[p * 3];
        const dg = g - palette[p * 3 + 1];
        const db = b - palette[p * 3 + 2];
        const dist = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
        if (dist < bd) {
          bd = dist;
          best = p;
        }
      }
      lut[k] = best;
    }
    return { palette, size: 256, exact: false, index: (r, g, b) => lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)] };
  }

  function pow2(n) {
    let p = 2;
    while (p < n) p <<= 1;
    return p;
  }

  /** GIF's LZW for colour numbers `idx` (one byte each), with `minCode` bits for the smallest code. Returns the bytes, not yet cut into blocks. */
  function lzw(idx, minCode) {
    const clear = 1 << minCode;
    const eoi = clear + 1;
    const out = [];
    let cur = 0;
    let shift = 0;
    let size = minCode + 1;
    let next = eoi + 1;
    let table = new Map();
    const emit = (code) => {
      cur |= code << shift;
      shift += size;
      while (shift >= 8) {
        out.push(cur & 255);
        cur >>>= 8;
        shift -= 8;
      }
    };
    emit(clear);
    let prefix = idx[0];
    for (let i = 1; i < idx.length; i++) {
      const k = idx[i];
      const key = (prefix << 8) | k;
      const hit = table.get(key);
      if (hit !== undefined) {
        prefix = hit;
        continue;
      }
      emit(prefix);
      if (next === 4096) {
        emit(clear);
        next = eoi + 1;
        size = minCode + 1;
        table = new Map();
      } else {
        if (next >= 1 << size) size++;
        table.set(key, next++);
      }
      prefix = k;
    }
    emit(prefix);
    // the reader has added one more table entry by now, which can widen the code that ends the data
    if (next < 4096 && next >= 1 << size && size < 12) size++;
    emit(eoi);
    if (shift > 0) out.push(cur & 255);
    return out;
  }

  /**
   * frames [{ rgba, ms }] (all width x height) -> Uint8Array, a GIF that loops forever (loop = 0) or `loop` times.
   */
  function encode(frames, { width, height, loop = 0 } = {}) {
    if (!Array.isArray(frames) || !frames.length) throw new Error('A GIF needs at least one frame.');
    if (!(width > 0 && height > 0 && width < 65536 && height < 65536)) throw new Error('A GIF needs a size.');
    for (const f of frames) if (!f.rgba || f.rgba.length < width * height * 4) throw new Error('A frame has fewer pixels than the GIF size.');
    const pal = buildPalette(frames);
    const bits = Math.log2(pal.size);
    const minCode = Math.max(2, bits);
    const bytes = [];
    const u16 = (v) => bytes.push(v & 255, (v >> 8) & 255);
    const str = (s) => {
      for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
    };
    str('GIF89a');
    u16(width);
    u16(height);
    bytes.push(0x80 | 0x70 | (bits - 1), 0, 0); // global table, 8 bits of colour, its size; background colour 0; square pixels
    for (let i = 0; i < pal.palette.length; i++) bytes.push(pal.palette[i]);
    if (frames.length > 1) {
      bytes.push(0x21, 0xff, 11);
      str('NETSCAPE2.0');
      bytes.push(3, 1);
      u16(loop);
      bytes.push(0);
    }
    for (const f of frames) {
      const cs = Math.max(2, Math.round((Number.isFinite(f.ms) ? f.ms : 100) / 10));
      bytes.push(0x21, 0xf9, 4, 0x04, cs & 255, (cs >> 8) & 255, 0, 0); // graphic control: leave the frame in place, then its delay
      bytes.push(0x2c);
      u16(0);
      u16(0);
      u16(width);
      u16(height);
      bytes.push(0);
      const idx = new Uint8Array(width * height);
      const d = f.rgba;
      for (let i = 0, p = 0; p < idx.length; i += 4, p++) idx[p] = pal.index(d[i], d[i + 1], d[i + 2]);
      bytes.push(minCode);
      const data = lzw(idx, minCode);
      for (let i = 0; i < data.length; i += 255) {
        const n = Math.min(255, data.length - i);
        bytes.push(n);
        for (let j = 0; j < n; j++) bytes.push(data[i + j]);
      }
      bytes.push(0);
    }
    bytes.push(0x3b);
    return Uint8Array.from(bytes);
  }

  return { encode, buildPalette, lzw };
});
