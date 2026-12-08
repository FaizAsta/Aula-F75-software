/*
 * Image paint, the page part: the picture, the frame on it and the few controls around it.
 * The maths (frame, colour of each key) is in image-paint.js and has its own tests.
 *
 *   const ed = AulaImagePaint.createEditor({
 *     keys:     () => [{ led, x, y, w, h }],   // the keys of the layout on screen, in key units
 *     size:     () => ({ w, h }),              // the size of that layout in key units
 *     onChange: (colors) => {},                // a Map led -> [r, g, b]: the picture, frame or saturation changed, paint the keys
 *     toast:    (text, kind) => {},            // a picture that cannot be used
 *     onState:  () => {},                      // a picture was chosen or removed (the page redraws its hints and buttons)
 *   });
 *   ed.controls   the buttons and the saturation slider (a column of the Per-key card)
 *   ed.stage      the picture with the frame on it (the wide row under the columns)
 *   ed.hasImage() / ed.colorFor(led) / ed.colors()   what Brush, Paint selected and Fill all keys use
 *   ed.refresh()  call after the layout may have changed (another model)
 *   ed.setEnabled(on)
 *
 * The picture is only kept in memory (a copy shrunk to 960 px on its long side); nothing is saved and nothing is sent anywhere.
 * An animated GIF is read as its first picture.
 */
(() => {
  'use strict';

  const IP = window.AulaImagePaint;
  if (!IP || !IP.sampleKeys) return;

  const NS = 'http://www.w3.org/2000/svg';
  const WORK = 960; // long side of the working copy, in pixels
  const MAX_BYTES = 100 * 1024 * 1024;
  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  const h = (tag, attrs = {}, ...kids) => {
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
  const svg = (tag, attrs = {}) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };

  /** The picture as an ImageBitmap (or an <img> where the browser cannot make one). Null when it cannot be read. */
  async function decode(file) {
    try {
      if (typeof createImageBitmap === 'function') return await createImageBitmap(file);
    } catch (_) {
      /* fall through to <img> */
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } catch (_) {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function createEditor(opts) {
    const keysOf = typeof opts.keys === 'function' ? opts.keys : () => [];
    const sizeOf = typeof opts.size === 'function' ? opts.size : () => ({ w: 1, h: 1 });
    const say = typeof opts.toast === 'function' ? opts.toast : () => {};
    const state = { has: false, name: '', px: null, frame: { x: 0, y: 0, w: 1, h: 1 }, sat: 1, enabled: true };
    let cache = null;
    let raf = 0;
    let sig = '';
    let drag = null;
    let loadId = 0;

    // ---------------------------------------------------------------- the picture and the frame
    const canvas = h('canvas', { class: 'pk-img-canvas', 'aria-hidden': 'true', width: 4, height: 4 });
    const keysSvg = svg('svg', { class: 'pk-img-keys', 'aria-hidden': 'true', preserveAspectRatio: 'none' });
    const frame = h(
      'div',
      { class: 'pk-img-frame', tabindex: '0', role: 'group', 'aria-label': 'Keyboard frame on the picture. Arrow keys move it, Shift makes the steps bigger.' },
      keysSvg,
      HANDLES.map((d) => h('span', { class: 'pk-img-h', 'data-h': d, 'aria-hidden': 'true' })),
    );
    const box = h('div', { class: 'pk-img-box' }, canvas, frame);
    const empty = h('p', { class: 'pk-img-empty', text: 'Choose a picture, or drop one here.' });
    const stage = h('div', { class: 'pk-img-stage', 'data-has': 'false' }, box, empty);

    // ---------------------------------------------------------------- the controls
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif', hidden: true });
    const pick = h('button', { class: 'btn', type: 'button', text: 'Choose picture', onclick: () => file.click() });
    const name = h('p', { class: 'hint pk-img-name', text: 'No picture yet.' });
    const fit = h('button', { class: 'btn ghost', type: 'button', text: 'Fit frame', title: 'Put the frame back on the biggest area of the picture that has the keyboard’s shape', onclick: () => refit(true) });
    const remove = h('button', { class: 'btn ghost', type: 'button', text: 'Remove', title: 'Forget the picture (the keys keep the colours they have now)', onclick: () => clear() });
    const sat = h('input', { class: 'range', type: 'range', min: '0', max: '200', step: '5', value: '100', 'aria-label': 'Saturation' });
    const satVal = h('span', { class: 'val', text: '100%' });
    const note = h('p', { class: 'hint', text: 'Drag the frame over the picture: each key takes the colour under it. An animated GIF uses its first picture.' });
    const controls = h(
      'div',
      { class: 'pk-img-ctl' },
      file,
      pick,
      name,
      h('div', { class: 'btn-row pk-img-row' }, fit, remove),
      h('div', { class: 'pk-img-sat' }, h('div', { class: 'field-head' }, h('h3', { text: 'Saturation' }), satVal), h('div', { class: 'range-wrap' }, sat)),
      note,
    );

    // ---------------------------------------------------------------- state
    function layoutSig() {
      const s = sizeOf();
      return `${s.w}x${s.h}:${keysOf().map((k) => `${k.led},${k.x},${k.y},${k.w},${k.h}`).join(';')}`;
    }

    /** Draws the outline of every key inside the frame (the keyboard's shape on the picture). */
    function drawKeys() {
      const s = sizeOf();
      keysSvg.textContent = '';
      keysSvg.setAttribute('viewBox', `0 0 ${s.w || 1} ${s.h || 1}`);
      for (const k of keysOf()) {
        keysSvg.append(svg('rect', { x: k.x + 0.05, y: k.y + 0.05, width: Math.max(0.1, k.w - 0.1), height: Math.max(0.1, k.h - 0.1), rx: 0.14, 'vector-effect': 'non-scaling-stroke' }));
      }
    }

    function place() {
      const f = state.frame;
      frame.style.left = `${f.x * 100}%`;
      frame.style.top = `${f.y * 100}%`;
      frame.style.width = `${f.w * 100}%`;
      frame.style.height = `${f.h * 100}%`;
    }

    function show() {
      stage.dataset.has = state.has ? 'true' : 'false';
      name.textContent = state.has ? state.name : 'No picture yet.';
      fit.disabled = remove.disabled = !state.has || !state.enabled;
      pick.disabled = sat.disabled = !state.enabled;
      sat.style.setProperty('--pf', String(sat.value / 200));
      satVal.textContent = `${sat.value}%`;
      place();
    }

    function colors() {
      if (!state.has) return new Map();
      if (!cache) {
        const s = sizeOf();
        cache = IP.sampleKeys(state.px, state.frame, keysOf(), s.w, s.h, { saturation: state.sat });
      }
      return cache;
    }

    /** The picture, frame or saturation changed: paint the keys (once per screen frame, however fast the pointer moves). */
    function changed() {
      cache = null;
      place();
      if (raf || !state.has) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (state.has && state.enabled && typeof opts.onChange === 'function') opts.onChange(colors());
      });
    }

    function refit(paint) {
      if (!state.has) return;
      const s = sizeOf();
      state.frame = IP.fitFrame(state.px.width, state.px.height, s.w, s.h);
      if (paint) changed();
      else {
        cache = null;
        place();
      }
    }

    function clear() {
      loadId++;
      state.has = false;
      state.px = null;
      state.name = '';
      cache = null;
      show();
      if (typeof opts.onState === 'function') opts.onState();
    }

    async function load(f) {
      if (!f) return;
      if (f.type && !f.type.startsWith('image/')) {
        say('That file is not a picture. Choose a PNG, JPEG, WebP, GIF or BMP.', 'bad');
        return;
      }
      if (f.size > MAX_BYTES) {
        say('That picture is over 100 MB. Choose a smaller one.', 'bad');
        return;
      }
      const id = ++loadId;
      const src = await decode(f);
      if (id !== loadId) return; // another picture was chosen (or this one removed) while this one was being read
      const sw = src && (src.naturalWidth || src.width);
      const sh = src && (src.naturalHeight || src.height);
      if (!sw || !sh) {
        say('That picture could not be read.', 'bad');
        return;
      }
      const k = Math.min(1, WORK / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * k));
      const hh = Math.max(1, Math.round(sh * k));
      canvas.width = w;
      canvas.height = hh;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#000'; // a see-through picture is laid on black, which is how the keys would show it
      ctx.fillRect(0, 0, w, hh);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, w, hh);
      if (src.close) src.close();
      state.px = ctx.getImageData(0, 0, w, hh);
      state.name = f.name || 'Picture';
      state.has = true;
      canvas.style.aspectRatio = `${w} / ${hh}`;
      sig = layoutSig();
      drawKeys();
      refit(false);
      show();
      changed();
      if (typeof opts.onState === 'function') opts.onState();
    }

    // ---------------------------------------------------------------- pointer and keys
    frame.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !state.has || !state.enabled) return;
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, w: r.width, h: r.height, handle: (e.target.dataset && e.target.dataset.h) || null, f: { ...state.frame } };
      try {
        frame.setPointerCapture(e.pointerId);
      } catch (_) {
        /* the pointer is gone already */
      }
      stage.classList.add('dragging');
      e.preventDefault();
    });
    frame.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = (e.clientX - drag.x) / drag.w;
      const dy = (e.clientY - drag.y) / drag.h;
      state.frame = drag.handle ? IP.resizeFrame(drag.f, drag.handle, dx, dy) : IP.moveFrame(drag.f, dx, dy);
      changed();
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      stage.classList.remove('dragging');
    };
    frame.addEventListener('pointerup', end);
    frame.addEventListener('pointercancel', end);
    frame.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!d || !state.has || !state.enabled) return;
      const step = e.shiftKey ? 0.05 : 0.01;
      state.frame = IP.moveFrame(state.frame, d[0] * step, d[1] * step);
      changed();
      e.preventDefault();
    });

    file.addEventListener('change', () => {
      const f = file.files && file.files[0];
      file.value = ''; // so the same picture can be chosen again
      load(f);
    });
    sat.addEventListener('input', () => {
      state.sat = sat.value / 100;
      show();
      changed();
    });
    stage.addEventListener('click', () => {
      if (!state.has && state.enabled) file.click(); // the empty box is a button too
    });
    stage.addEventListener('dragover', (e) => {
      if (!state.enabled) return;
      e.preventDefault();
      stage.classList.add('over');
    });
    stage.addEventListener('dragleave', () => stage.classList.remove('over'));
    stage.addEventListener('drop', (e) => {
      e.preventDefault();
      stage.classList.remove('over');
      if (state.enabled && e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
    });

    drawKeys();
    show();

    return {
      controls,
      stage,
      hasImage: () => state.has,
      colors,
      colorFor: (led) => (state.has ? colors().get(led) || null : null),
      /** Call after the layout may have changed (another keyboard model): redraws the key outlines and puts the frame back in shape. */
      refresh() {
        const now = layoutSig();
        if (now === sig) return;
        sig = now;
        drawKeys();
        refit(false);
      },
      setEnabled(on) {
        on = !!on;
        if (state.enabled === on) return;
        state.enabled = on;
        show();
      },
      load,
      clear,
    };
  }

  window.AulaImagePaint = Object.assign(window.AulaImagePaint, { createEditor });
})();
