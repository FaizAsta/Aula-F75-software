/*
 * Image paint: the part that needs no page, so it can be tested on its own.
 *
 * Per-key > Colour > Image colours the keyboard from a picture. A frame in the shape of the keyboard sits on the picture; every key
 * takes the average colour of the part of the picture under it (what AULA's own driver does with "Upload GIF").
 *
 *   frame        { x, y, w, h }: the frame as shares (0..1) of the picture, so it does not depend on how big the picture is drawn.
 *   fitFrame     the biggest frame with the keyboard's shape that fits the picture.
 *   moveFrame / resizeFrame   what dragging the frame or one of its handles does.
 *   sampleKeys   the colour of every key for a frame.
 *
 * The page (image-paint-ui.js) loads the picture, shrinks it, and draws the frame; none of that is here.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AulaImagePaint = Object.assign(root.AulaImagePaint || {}, api);
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const MIN = 0.05; // the smallest side a frame can be shrunk to, as a share of the picture
  const INSET = 0.18; // each side of a key that is left out when its colour is taken, so the gap between keys does not bleed in

  /** The biggest frame with the keyboard's shape that fits the picture, in the middle of it. */
  function fitFrame(imgW, imgH, boardW, boardH) {
    if (!(imgW > 0 && imgH > 0 && boardW > 0 && boardH > 0)) return { x: 0, y: 0, w: 1, h: 1 };
    const ia = imgW / imgH;
    const ba = boardW / boardH;
    const w = ia > ba ? ba / ia : 1;
    const h = ia > ba ? 1 : ia / ba;
    return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  }

  /** The frame kept inside the picture and at least MIN wide and high. */
  function clampFrame(f) {
    const w = clamp(Number.isFinite(f.w) ? f.w : 1, MIN, 1);
    const h = clamp(Number.isFinite(f.h) ? f.h : 1, MIN, 1);
    return { x: clamp(Number.isFinite(f.x) ? f.x : 0, 0, 1 - w), y: clamp(Number.isFinite(f.y) ? f.y : 0, 0, 1 - h), w, h };
  }

  /** Slides the frame by (dx, dy), shares of the picture; it stops at the picture's edge. */
  function moveFrame(f, dx, dy) {
    return clampFrame({ x: f.x + dx, y: f.y + dy, w: f.w, h: f.h });
  }

  /**
   * Drags one handle of the frame by (dx, dy). handle is a compass point: 'n' 's' 'e' 'w' for a side, 'ne' 'nw' 'se' 'sw' for a corner.
   * The opposite side stays where it is.
   */
  function resizeFrame(f, handle, dx, dy) {
    let left = f.x;
    let top = f.y;
    let right = f.x + f.w;
    let bottom = f.y + f.h;
    if (handle.includes('w')) left = clamp(left + dx, 0, right - MIN);
    if (handle.includes('e')) right = clamp(right + dx, left + MIN, 1);
    if (handle.includes('n')) top = clamp(top + dy, 0, bottom - MIN);
    if (handle.includes('s')) bottom = clamp(bottom + dy, top + MIN, 1);
    return clampFrame({ x: left, y: top, w: right - left, h: bottom - top });
  }

  /** Moves a colour towards grey (sat < 1) or away from it (sat > 1). sat 1 leaves it alone. */
  function saturate(rgb, sat) {
    if (sat === 1) return rgb;
    const l = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    return rgb.map((c) => clamp(Math.round(l + (c - l) * sat), 0, 255));
  }

  /** The average colour of the pixels in a box (picture pixels, may be fractional). Always looks at one pixel at least. */
  function averageBox(px, x0, y0, x1, y1) {
    const { data, width, height } = px;
    const ax = clamp(Math.floor(x0), 0, width - 1);
    const ay = clamp(Math.floor(y0), 0, height - 1);
    const bx = clamp(Math.max(Math.ceil(x1), ax + 1), ax + 1, width);
    const by = clamp(Math.max(Math.ceil(y1), ay + 1), ay + 1, height);
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let y = ay; y < by; y++) {
      let i = (y * width + ax) * 4;
      for (let x = ax; x < bx; x++, i += 4) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n++;
      }
    }
    return [r / n, g / n, b / n];
  }

  /**
   * The colour of every key.
   *   px      { data, width, height }: the picture's RGBA pixels (a transparent picture is laid on black before this).
   *   frame   the frame, as shares of the picture.
   *   keys    [{ led, x, y, w, h }] in key units, as the layouts have them.
   *   boardW, boardH   the size of the whole layout in key units (so the frame covers exactly the keyboard).
   *   opts    { saturation } 1 = as the picture is.
   * Returns a Map: led -> [r, g, b] (whole numbers, 0..255).
   */
  function sampleKeys(px, frame, keys, boardW, boardH, opts = {}) {
    const out = new Map();
    if (!px || !px.data || !(px.width > 0) || !(px.height > 0) || !(boardW > 0) || !(boardH > 0)) return out;
    const f = clampFrame(frame);
    const sat = Number.isFinite(opts.saturation) ? clamp(opts.saturation, 0, 3) : 1;
    const fx = f.x * px.width;
    const fy = f.y * px.height;
    const fw = f.w * px.width;
    const fh = f.h * px.height;
    for (const k of keys) {
      const x0 = fx + ((k.x + k.w * INSET) / boardW) * fw;
      const x1 = fx + ((k.x + k.w * (1 - INSET)) / boardW) * fw;
      const y0 = fy + ((k.y + k.h * INSET) / boardH) * fh;
      const y1 = fy + ((k.y + k.h * (1 - INSET)) / boardH) * fh;
      const avg = averageBox(px, x0, y0, x1, y1).map((c) => clamp(Math.round(c), 0, 255));
      out.set(k.led, saturate(avg, sat));
    }
    return out;
  }

  return { MIN, fitFrame, clampFrame, moveFrame, resizeFrame, saturate, averageBox, sampleKeys };
});
