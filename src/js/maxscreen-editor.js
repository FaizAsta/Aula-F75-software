/*
 * The F75 Max's screen editor card: the page of the "TFT Editor" tab in the header, full width. It is the app's version of
 * the maker's TFT screen editor: a 128 x 128 canvas to draw on, text and pictures to place, and a strip of frames that make an animation.
 *
 *   - Tools: Draw and Text, an eraser button at the end of the quick colours, and a colour picker. An Add image button at the right end of the
 *     colour row opens the file picker. Text and pictures are first a floating piece that is dragged to where
 *     it belongs (and resized) and put on the frame with Place, so nothing has to be right the first time.
 *   - Frames: add, duplicate, delete, move, and a delay for each one. Onion skin shows the frame before faintly, so the next one can be
 *     drawn from it. Preview plays the loop the way the screen will (its colour depth, each frame for its own delay).
 *   - Import: a picture (placed as a floating piece) or a GIF (its frames replace the ones here).
 *   - Export GIF saves the animation as a GIF file (gifenc.js). Upload to keyboard sends it over the USB-C cable the same way the Custom
 *     GIF card does (MaxSession.uploadScreen): one frame goes as a still, more as a loop that the keyboard plays by itself.
 *   - The work is remembered between runs (the frames as small PNG pictures in the app's storage), so closing the app loses nothing; a
 *     project too big for that (photographs in many frames) is not kept, and the card says so.
 *
 * Sending a picture replaces whatever the screen shows, so after a successful upload the "Show the cover of what's playing" switch is
 * turned off (and says so), the same as the Custom GIF card does, otherwise the next song's cover would replace the picture.
 */
(function () {
  'use strict';

  const MS = window.AulaMaxScreen;
  if (!MS) return;

  const STORE_KEY = 'aula.max.editor.v1';
  const W = MS.WIDTH;
  const H = MS.HEIGHT;
  const SCALE = 3; // the stage is drawn at 3 x the screen: every screen pixel is a 3 x 3 square
  const MAX_FRAMES = MS.GIF_MAX_FRAMES; // the same cap as a GIF: every frame is 8 more chunks on the wire
  const UNDO_MAX = 40;
  const MIN_MS = 20;
  const MAX_MS = 500;
  const DEFAULT_MS = 100;
  const FILE_MAX_BYTES = 100 * 1024 * 1024;
  // The app keeps what it remembers in one small file that is read when it starts and rewritten whole on every change, and it refuses any
  // single value over 2 MB. Drawings are a few KB a frame; a project of photographs can be much more, so past this it is not kept.
  const SAVE_MAX_CHARS = 1000000;
  const SAVE_AFTER_MS = 1500;
  const GRID_STEP = 8; // the grid is every 8 screen pixels (a grid of every pixel would be a wall of lines at 3 x)
  const HEX6 = /^#[0-9a-f]{6}$/i;
  const SWATCHES = ['#ffffff', '#ff2d2d', '#ff7a00', '#ffd400', '#00d26a', '#00e5ff', '#2f5bff', '#8a2be2', '#ff2fa0', '#000000'];
  const FONTS = [
    { id: 'sans', label: 'Sans', css: '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif' },
    { id: 'aula', label: 'Aula', css: '"Aula Legend", "Segoe UI", system-ui, sans-serif' },
    { id: 'mono', label: 'Mono', css: 'Consolas, "SF Mono", Menlo, "Courier New", monospace' },
    { id: 'serif', label: 'Serif', css: 'Georgia, "Times New Roman", serif' },
  ];
  const TOOLS = [
    { id: 'draw', label: 'Draw' },
    { id: 'text', label: 'Text' },
  ];

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fontCss = (id) => (FONTS.find((f) => f.id === id) || FONTS[0]).css;

  function makeCanvas() {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    return c;
  }
  const ctxOf = (frame) => frame.canvas.getContext('2d', { willReadFrequently: true });

  let uid = 1;
  function blankFrame(ms = DEFAULT_MS) {
    const canvas = makeCanvas();
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    return { id: uid++, canvas, ms, url: null };
  }

  /** What a floating piece looks like on a frame. Used for the preview and for placing it, so what is seen is what is put down. */
  function paintFloat(g, f) {
    g.save();
    if (f.kind === 'text') {
      g.font = `${f.bold ? 700 : 400} ${f.size}px ${fontCss(f.font)}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = f.colour;
      g.fillText(f.text, f.x, f.y);
    } else if (f.kind === 'image') {
      const w = f.img.width * f.scale;
      const h = f.img.height * f.scale;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(f.img, f.x - w / 2, f.y - h / 2, w, h);
    }
    g.restore();
  }

  const measure = makeCanvas().getContext('2d');
  /** The box a floating piece fills: { x, y, w, h } in screen pixels. */
  function floatBox(f) {
    if (f.kind === 'text') {
      measure.font = `${f.bold ? 700 : 400} ${f.size}px ${fontCss(f.font)}`;
      const w = Math.max(f.size * 0.6, measure.measureText(f.text).width);
      const h = f.size * 1.25;
      return { x: f.x - w / 2, y: f.y - h / 2, w, h };
    }
    const w = f.img.width * f.scale;
    const h = f.img.height * f.scale;
    return { x: f.x - w / 2, y: f.y - h / 2, w, h };
  }

  /** A canvas holding a File's picture, whatever the browser can decode (a GIF gives its first picture). Resolves a canvas. */
  async function pictureOf(file) {
    const bmp = await createImageBitmap(file);
    try {
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      return c;
    } finally {
      if (bmp.close) bmp.close();
    }
  }

  /** A data: URL of a PNG -> an HTMLImageElement, decoded. */
  function imageFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('picture could not be read'));
      img.src = url;
    });
  }

  /**
   * @param ctx.max      the MaxSession
   * @param ctx.el       the app's element helper
   * @param ctx.storage  { getItem, setItem } or null
   * @param ctx.host     window.aulaHost: saveFile(name, data, { base64 }) opens the system's Save dialog (without it, the browser downloads)
   * @param ctx.toast    (text, kind, ms)
   * @param ctx.cover    the "Screen cover" part (maxscreen-ui.js), so a cover that is playing does not replace what is sent here
   */
  function create({ max, el, storage, toast = () => {}, host = null, cover = null }) {
    let saved = {};
    try {
      saved = storage ? JSON.parse(storage.getItem(STORE_KEY) || '{}') || {} : {};
    } catch (_) {
      saved = {};
    }
    const p = saved.prefs || {};
    const state = {
      frames: [blankFrame()],
      cur: 0,
      tool: TOOLS.some((t) => t.id === p.tool) ? p.tool : 'draw',
      eraser: p.eraser === true || p.tool === 'erase', // the eraser button in the colour row (Erase used to be a tool of its own)
      colour: HEX6.test(p.colour) ? p.colour.toLowerCase() : '#00e5ff',
      size: clamp(Number(p.size) || 3, 1, 24),
      grid: p.grid === true,
      onion: p.onion !== false,
      text: typeof p.text === 'string' ? p.text.slice(0, 60) : '',
      textSize: clamp(Number(p.textSize) || 28, 8, 96),
      bold: p.bold !== false,
      font: FONTS.some((f) => f.id === p.font) ? p.font : 'sans',
      float: null, // the piece being placed: { kind: 'text' | 'image', x, y, ... }
      picking: false, // the next click on the picture takes a colour
      playing: false,
      tooBig: false, // what is here is more than the app keeps between runs (SAVE_MAX_CHARS)
      sending: null, // { done, total } while an upload is on the wire
      busy: false, // a file is being read
    };
    const undo = [];
    let alive = true;
    let touched = false; // the person has changed something, so a slow restore must not overwrite it
    let playIdx = 0;
    let playTimer = 0;
    let saveTimer = 0;
    let drawQueued = false;
    let stroke = null; // the stroke in progress: { frame, g, last, before }
    let dragFloat = null; // the move of a floating piece in progress: { sx, sy, ox, oy }
    const thumbs = new Map(); // frame id -> its small canvas in the strip

    const cur = () => state.frames[state.cur];
    const hasScreenLink = () => !!(max.demo || (max.cable && max.display));

    // ------------------------------------------------------------------ elements

    const stage = el('canvas', { class: 'mx-ed-stage', id: 'mxEdStage', width: W * SCALE, height: H * SCALE, tabindex: '0', role: 'img', 'aria-label': 'The picture for the keyboard’s screen. Draw on it, or drag the piece you are placing.' });
    const work = makeCanvas();
    const wg = work.getContext('2d', { willReadFrequently: true });

    const sw = (id, label, key, onChange) => {
      const b = el('button', { class: 'switch', id, role: 'switch', 'aria-checked': 'false', 'aria-label': label, type: 'button', onclick: () => {
        state[key] = !state[key];
        onChange();
        persist();
        render();
      } }, el('i'));
      return b;
    };
    const gridSw = sw('mxEdGrid', 'Show a grid', 'grid', requestDraw);
    const onionSw = sw('mxEdOnion', 'Onion skin: show the frame before, faintly', 'onion', requestDraw);
    const playBtn = el('button', { class: 'btn small', type: 'button', id: 'mxEdPlay', onclick: () => togglePlay() });
    const infoLine = el('p', { class: 'hint', id: 'mxEdInfo' });

    // tools
    const toolSeg = el('div', { class: 'seg', id: 'mxEdTools', role: 'radiogroup', 'aria-label': 'Tool', style: `--n:${TOOLS.length}` });
    TOOLS.forEach((t) => toolSeg.append(el('button', { class: 'seg-btn', role: 'radio', 'aria-checked': 'false', type: 'button', 'data-tool': t.id, text: t.label, onclick: () => setTool(t.id) })));
    if (window.AulaDragSeg) window.AulaDragSeg.attach(toolSeg, { pick: (i) => setTool(TOOLS[i].id) });

    const range = (id, label, min, max_, step, onInput) => {
      const r = el('input', { class: 'range', id, type: 'range', min, max: max_, step, 'aria-label': label });
      r.addEventListener('input', () => {
        r.style.setProperty('--pf', (Number(r.value) - min) / (max_ - min));
        onInput(Number(r.value));
      });
      return r;
    };
    const setRange = (r, v) => {
      r.value = v;
      r.style.setProperty('--pf', (v - Number(r.min)) / (Number(r.max) - Number(r.min)));
    };

    // draw / erase
    const sizeRange = range('mxEdSize', 'Brush size', 1, 24, 1, (v) => {
      state.size = v;
      persist();
      render();
    });
    const sizeVal = el('span', { class: 'val', id: 'mxEdSizeVal' });
    const drawPanel = el('div', { class: 'mx-ed-panel', id: 'mxEdDrawPanel' },
      el('div', { class: 'field-head' }, el('h3', { text: 'Brush size' }), sizeVal),
      el('div', { class: 'range-wrap' }, sizeRange));

    // text
    const textIn = el('input', { class: 'text-in', id: 'mxEdText', type: 'text', maxlength: 60, spellcheck: 'false', placeholder: 'Type something…', 'aria-label': 'Text to put on the screen' });
    textIn.addEventListener('input', () => {
      state.text = textIn.value;
      if (state.float && state.float.kind === 'text') {
        if (state.text) state.float.text = state.text;
      }
      persist();
      render();
    });
    textIn.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (state.float) commitFloat();
      else addText();
    });
    const textSizeRange = range('mxEdTextSize', 'Text size', 8, 96, 1, (v) => {
      state.textSize = v;
      if (state.float && state.float.kind === 'text') state.float.size = v;
      persist();
      render();
    });
    const textSizeVal = el('span', { class: 'val', id: 'mxEdTextSizeVal' });
    const fontSel = el('select', { class: 'select', id: 'mxEdFont', 'aria-label': 'Font' });
    for (const f of FONTS) fontSel.append(el('option', { value: f.id, text: f.label }));
    fontSel.addEventListener('change', () => {
      state.font = fontSel.value;
      if (state.float && state.float.kind === 'text') state.float.font = state.font;
      persist();
      render();
    });
    const boldSw = el('button', { class: 'switch', id: 'mxEdBold', role: 'switch', 'aria-checked': 'false', 'aria-label': 'Bold', type: 'button', onclick: () => {
      state.bold = !state.bold;
      if (state.float && state.float.kind === 'text') state.float.bold = state.bold;
      persist();
      render();
    } }, el('i'));
    const addTextBtn = el('button', { class: 'btn', type: 'button', id: 'mxEdAddText', onclick: () => addText() }, el('span', { class: 'lbl', text: 'Add text' }));
    const textPanel = el('div', { class: 'mx-ed-panel', id: 'mxEdTextPanel' },
      el('div', { class: 'field-head' }, el('h3', { text: 'Text' })),
      textIn,
      el('div', { class: 'field-head mx-ed-gap' }, el('h3', { text: 'Size' }), textSizeVal),
      el('div', { class: 'range-wrap' }, textSizeRange),
      el('div', { class: 'row mx-ed-gap' }, el('label', { class: 'grow fh-label', for: 'mxEdFont', text: 'Font' }), fontSel),
      el('div', { class: 'row mx-ed-gap' }, el('span', { class: 'grow fh-label', text: 'Bold' }), boldSw),
      el('div', { class: 'btn-row' }, addTextBtn));

    // picture
    const fileIn = el('input', { type: 'file', id: 'mxEdFile', hidden: true, accept: 'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif', 'aria-label': 'Choose a picture or a GIF', onchange: () => {
      const f = fileIn.files && fileIn.files[0];
      fileIn.value = '';
      if (f) importFile(f);
    } });
    // The Add image button (in the colour row) opens the file picker; the picture then floats on the frame, and these controls size it.
    const addImgBtn = el('button', { class: 'btn small', type: 'button', id: 'mxEdAddImage', title: 'PNG, JPEG, WebP or GIF. It is placed on the frame as a piece you can drag and resize. A GIF with several pictures replaces the frames instead.', onclick: () => fileIn.click() });
    addImgBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.2"/><circle cx="9" cy="10.2" r="1.6"/><path d="M4.5 17l4.6-4.6 3.4 3.4 2.6-2.6 4.4 4.4"/></svg><span class="lbl">Add image</span>';
    const picScale = range('mxEdPicScale', 'Picture size', 10, 400, 1, (v) => {
      const f = state.float;
      if (f && f.kind === 'image') f.scale = (f.fit * v) / 100;
      render();
    });
    const picVal = el('span', { class: 'val', id: 'mxEdPicVal' });
    const picFit = el('button', { class: 'btn ghost small', type: 'button', id: 'mxEdPicFit', onclick: () => sizePicture('fit') }, el('span', { class: 'lbl', text: 'Fit' }));
    const picFill = el('button', { class: 'btn ghost small', type: 'button', id: 'mxEdPicFill', onclick: () => sizePicture('fill') }, el('span', { class: 'lbl', text: 'Fill' }));
    const picPanel = el('div', { class: 'mx-ed-panel', id: 'mxEdPicPanel' },
      el('div', { class: 'field-head' }, el('h3', { text: 'Picture size' }), picVal),
      el('div', { class: 'range-wrap' }, picScale),
      el('div', { class: 'btn-row' }, picFit, picFill));

    // placing
    const placeBtn = el('button', { class: 'btn primary', type: 'button', id: 'mxEdPlace', onclick: () => commitFloat() }, el('span', { class: 'lbl', text: 'Place on frame' }));
    const cancelBtn = el('button', { class: 'btn ghost', type: 'button', id: 'mxEdCancel', onclick: () => cancelFloat() }, el('span', { class: 'lbl', text: 'Cancel' }));
    const placeRow = el('div', { class: 'mx-ed-place', id: 'mxEdPlaceRow' },
      el('p', { class: 'hint first', text: 'Drag it on the picture to move it.' }),
      el('div', { class: 'btn-row' }, placeBtn, cancelBtn));

    // colour
    const colourIn = el('input', { type: 'color', id: 'mxEdColour', value: state.colour });
    colourIn.addEventListener('input', () => setColour(colourIn.value));
    const hexIn = el('input', { class: 'text-in mono', id: 'mxEdHex', type: 'text', maxlength: 7, spellcheck: 'false', 'aria-label': 'Hex colour', placeholder: '#RRGGBB', value: state.colour });
    hexIn.addEventListener('input', () => {
      const v = hexIn.value.startsWith('#') ? hexIn.value : `#${hexIn.value}`;
      const ok = HEX6.test(v);
      hexIn.setAttribute('aria-invalid', ok ? 'false' : 'true');
      if (ok) setColour(v.toLowerCase());
    });
    const eyeBtn = el('button', { class: 'btn ghost small', type: 'button', id: 'mxEdEye', title: 'Click the picture to take a colour from it', 'aria-pressed': 'false', onclick: () => {
      state.picking = !state.picking;
      render();
    } });
    eyeBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4l5 5M13 6l5 5-8 8H5v-5l8-8z"/></svg><span class="lbl">Pick</span>';
    const swatchBox = el('div', { class: 'swatches small', id: 'mxEdSwatches', role: 'radiogroup', 'aria-label': 'Quick colours' });
    for (const q of SWATCHES) swatchBox.append(el('button', { class: 'swatch', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-hex': q, title: q, 'aria-label': `Use ${q}`, style: `background:${q}`, onclick: () => setColour(q) }));
    // The eraser sits at the end of the quick colours: one round button like the colour dots, and it is picked or let go like them
    // (the row is one radio group: a colour or the eraser). It paints black, which the screen shows as off.
    const eraserBtn = el('button', { class: 'swatch eraser', type: 'button', role: 'radio', 'aria-checked': 'false', id: 'mxEdEraser', title: 'Eraser', 'aria-label': 'Eraser', onclick: () => setEraser(!state.eraser) });
    eraserBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="7.5" width="14" height="7" rx="1.6" transform="rotate(-45 12 11)"/><line x1="11" y1="7.5" x2="11" y2="14.5" transform="rotate(-45 12 11)"/><path d="M4 20.5h16"/></svg>';
    swatchBox.append(eraserBtn);
    const colourBlock = el('div', { class: 'mx-ed-colour' },
      el('div', { class: 'field-head' }, el('h3', { text: 'Colour' })),
      el('div', { class: 'color-edit' }, el('label', { class: 'color-pick' }, el('span', { class: 'sr', text: 'Colour' }), colourIn), hexIn, eyeBtn, addImgBtn),
      swatchBox);

    // frames
    const strip = el('div', { class: 'mx-ed-strip', id: 'mxEdStrip', role: 'group', 'aria-label': 'Frames' });
    const delayRange = range('mxEdDelay', 'How long this frame is shown', MIN_MS, MAX_MS, 10, (v) => {
      cur().ms = v;
      touched = true;
      persist();
      render();
    });
    const delayVal = el('span', { class: 'val', id: 'mxEdDelayVal' });
    const allBtn = el('button', { class: 'btn ghost small', type: 'button', id: 'mxEdDelayAll', title: 'Give every frame this delay', onclick: () => {
      const ms = cur().ms;
      for (const f of state.frames) f.ms = ms;
      touched = true;
      persist();
      render();
    } }, el('span', { class: 'lbl', text: 'Same for all' }));
    const fbtn = (id, text, title, onclick, cls = 'btn small') => el('button', { class: cls, type: 'button', id, title, 'aria-label': title, onclick }, el('span', { class: 'lbl', text }));
    const addFrameBtn = fbtn('mxEdAdd', 'Add', 'Add a blank frame after this one', () => addFrame(false));
    const dupFrameBtn = fbtn('mxEdDup', 'Duplicate', 'Copy this frame', () => addFrame(true));
    const delFrameBtn = fbtn('mxEdDel', 'Delete', 'Delete this frame', () => deleteFrame(), 'btn ghost small');
    const leftBtn = fbtn('mxEdLeft', '◀', 'Move this frame earlier', () => moveFrame(-1), 'btn ghost small');
    const rightBtn = fbtn('mxEdRight', '▶', 'Move this frame later', () => moveFrame(1), 'btn ghost small');

    // actions
    const undoBtn = fbtn('mxEdUndo', 'Undo', 'Undo the last change (Ctrl+Z)', () => doUndo(), 'btn ghost');
    const clearBtn = fbtn('mxEdClear', 'Clear frame', 'Make this frame black', () => fillFrame('#000000'), 'btn ghost');
    const fillBtn = fbtn('mxEdFill', 'Fill frame', 'Fill this frame with the colour', () => fillFrame(state.colour), 'btn ghost');
    const newBtn = fbtn('mxEdNew', 'New', 'Start again with one blank frame', () => newProject(), 'btn ghost');
    const importBtn = fbtn('mxEdImport', 'Import…', 'Add a picture, or load a GIF', () => fileIn.click(), 'btn ghost');
    const exportBtn = fbtn('mxEdExport', 'Export GIF', 'Save this as a GIF file', () => exportGif(), 'btn ghost');
    const sendBtn = el('button', { class: 'btn primary', type: 'button', id: 'mxEdSend', onclick: () => upload() }, el('span', { class: 'lbl', text: 'Upload to keyboard' }));
    const noteLine = el('p', { class: 'hint', id: 'mxEdNote' });

    const node = el('div', { class: 'group mx-ed', id: 'mxEditorCard' },
      el('div', { class: 'field' },
        el('div', { class: 'field-head' }, el('h3', { text: 'TFT Editor' }), el('span', { class: 'exp-badge', text: 'Experimental' })),
        el('p', { class: 'hint first', text: 'Draw, add text or pictures, and make your own animation for the keyboard’s 128 × 128 screen. Add frames to make it move.' })),
      el('div', { class: 'field mx-ed-main' },
        el('div', { class: 'mx-ed-left' },
          el('div', { class: 'mx-ed-stagewrap' }, stage),
          el('div', { class: 'mx-ed-opts' },
            el('label', { class: 'mx-ed-opt' }, el('span', { text: 'Grid' }), gridSw),
            el('label', { class: 'mx-ed-opt' }, el('span', { text: 'Onion skin' }), onionSw),
            playBtn),
          infoLine),
        el('div', { class: 'mx-ed-right' },
          el('div', { class: 'row mx-ed-toolrow' }, toolSeg),
          drawPanel, textPanel, picPanel, placeRow,
          colourBlock)),
      el('div', { class: 'field mx-ed-frames' },
        el('div', { class: 'field-head' }, el('h3', { text: 'Frames' }), delayVal),
        strip,
        el('div', { class: 'btn-row mx-ed-framebtns' }, addFrameBtn, dupFrameBtn, delFrameBtn, leftBtn, rightBtn),
        el('div', { class: 'mx-ed-delay' },
          el('span', { class: 'fh-label', text: 'Frame delay' }),
          el('div', { class: 'range-wrap grow' }, delayRange),
          allBtn)),
      el('div', { class: 'field' },
        el('div', { class: 'btn-row first mx-ed-actions' }, undoBtn, clearBtn, fillBtn, newBtn, importBtn, exportBtn, sendBtn),
        noteLine,
        fileIn));

    // ------------------------------------------------------------------ drawing the stage

    function requestDraw() {
      if (drawQueued) return;
      drawQueued = true;
      requestAnimationFrame(() => {
        drawQueued = false;
        if (alive) drawStage();
      });
    }

    function drawStage() {
      const g = stage.getContext('2d');
      g.imageSmoothingEnabled = false;
      wg.save();
      wg.globalCompositeOperation = 'source-over';
      wg.globalAlpha = 1;
      if (state.playing) {
        wg.drawImage(state.frames[playIdx % state.frames.length].canvas, 0, 0);
        // as the screen will show it: 5 bits of red, 6 of green, 5 of blue
        const d = wg.getImageData(0, 0, W, H);
        wg.putImageData(new ImageData(MS.rgb565ToRgba(MS.rgbaToRgb565(d.data)), W, H), 0, 0);
      } else {
        wg.drawImage(cur().canvas, 0, 0);
        if (state.float) paintFloat(wg, state.float);
        if (state.onion && state.cur > 0) {
          wg.globalCompositeOperation = 'lighter';
          wg.globalAlpha = 0.22;
          wg.drawImage(state.frames[state.cur - 1].canvas, 0, 0);
        }
      }
      wg.restore();
      g.drawImage(work, 0, 0, W * SCALE, H * SCALE);
      if (state.playing) return;
      if (state.grid) {
        g.save();
        g.strokeStyle = 'rgba(255,255,255,0.14)';
        g.lineWidth = 1;
        g.beginPath();
        for (let i = GRID_STEP; i < W; i += GRID_STEP) {
          const q = i * SCALE + 0.5;
          g.moveTo(q, 0);
          g.lineTo(q, H * SCALE);
          g.moveTo(0, q);
          g.lineTo(W * SCALE, q);
        }
        g.stroke();
        g.restore();
      }
      if (state.float) {
        const b = floatBox(state.float);
        g.save();
        g.setLineDash([6, 4]);
        g.lineWidth = 1.5;
        g.strokeStyle = 'rgba(255,255,255,0.8)';
        g.strokeRect(b.x * SCALE, b.y * SCALE, b.w * SCALE, b.h * SCALE);
        g.restore();
      }
    }

    function drawThumb(canvas, frame) {
      const g = canvas.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(frame.canvas, 0, 0, canvas.width, canvas.height);
    }

    // ------------------------------------------------------------------ rendering the controls

    function render() {
      const f = cur();
      const fl = state.float;
      const busy = !!state.sending || state.busy;
      const playing = state.playing;
      node.dataset.playing = playing ? '1' : '';
      node.dataset.tool = state.picking ? 'pick' : fl ? 'move' : state.tool === 'draw' && state.eraser ? 'erase' : state.tool;
      gridSw.setAttribute('aria-checked', state.grid ? 'true' : 'false');
      onionSw.setAttribute('aria-checked', state.onion ? 'true' : 'false');
      boldSw.setAttribute('aria-checked', state.bold ? 'true' : 'false');
      playBtn.innerHTML = playing
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="6" width="3.6" height="12" rx="1"/><rect x="13.4" y="6" width="3.6" height="12" rx="1"/></svg><span class="lbl">Stop</span>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg><span class="lbl">Preview</span>';
      playBtn.disabled = state.frames.length < 2 && !playing;
      playBtn.title = state.frames.length < 2 ? 'Add a second frame to preview the animation' : 'Play the animation as the screen will show it';

      const idx = Math.max(0, TOOLS.findIndex((t) => t.id === state.tool));
      for (const b of toolSeg.children) {
        b.setAttribute('aria-checked', b.dataset.tool === state.tool ? 'true' : 'false');
        b.disabled = playing;
      }
      toolSeg.style.setProperty('--i', idx);

      drawPanel.hidden = !(state.tool === 'draw' && !fl);
      textPanel.hidden = state.tool !== 'text' || !!(fl && fl.kind === 'image'); // a picture being placed has its own size controls
      picPanel.hidden = !(fl && fl.kind === 'image');
      placeRow.hidden = !fl;
      addTextBtn.hidden = !!fl;
      sizeVal.textContent = `${state.size} px`;
      setRange(sizeRange, state.size);
      textSizeVal.textContent = `${state.textSize} px`;
      setRange(textSizeRange, state.textSize);
      if (document.activeElement !== textIn) textIn.value = state.text;
      fontSel.value = state.font;
      addTextBtn.disabled = !state.text.trim() || playing;
      addImgBtn.disabled = busy || playing;
      if (fl && fl.kind === 'image') {
        const pct = Math.round((fl.scale / fl.fit) * 100);
        picVal.textContent = `${pct}%`;
        setRange(picScale, clamp(pct, 10, 400));
      }

      if (document.activeElement !== colourIn) colourIn.value = state.colour;
      if (document.activeElement !== hexIn) {
        hexIn.value = state.colour;
        hexIn.setAttribute('aria-invalid', 'false');
      }
      const erasing = state.tool === 'draw' && state.eraser; // the eraser only does something with the brush
      for (const b of swatchBox.children) if (b !== eraserBtn) b.setAttribute('aria-checked', !erasing && b.dataset.hex === state.colour ? 'true' : 'false');
      eraserBtn.setAttribute('aria-checked', erasing ? 'true' : 'false');
      eraserBtn.hidden = state.tool !== 'draw';
      eraserBtn.disabled = playing;
      eyeBtn.setAttribute('aria-pressed', state.picking ? 'true' : 'false');
      eyeBtn.dataset.on = state.picking ? '1' : '';
      eyeBtn.disabled = playing;

      // frames
      state.frames.forEach((fr, i) => {
        const b = strip.children[i];
        if (b) b.setAttribute('aria-pressed', i === state.cur ? 'true' : 'false');
      });
      delayVal.textContent = `Frame ${state.cur + 1} of ${state.frames.length} · ${f.ms} ms`;
      setRange(delayRange, f.ms);
      delayRange.disabled = playing;
      allBtn.disabled = playing || state.frames.length < 2;
      addFrameBtn.disabled = playing || state.frames.length >= MAX_FRAMES;
      dupFrameBtn.disabled = playing || state.frames.length >= MAX_FRAMES;
      delFrameBtn.disabled = playing || state.frames.length < 2;
      leftBtn.disabled = playing || state.cur === 0;
      rightBtn.disabled = playing || state.cur === state.frames.length - 1;

      undoBtn.disabled = playing || (!undo.length && !fl);
      clearBtn.disabled = playing;
      fillBtn.disabled = playing;
      newBtn.disabled = playing || busy;
      importBtn.disabled = playing || busy;
      exportBtn.disabled = playing || busy;

      const n = state.frames.length;
      const loopMs = state.frames.reduce((a, x) => a + x.ms, 0);
      infoLine.textContent = (n === 1 ? 'One frame: it goes to the keyboard as a still picture.' : `${n} frames · a ${(loopMs / 1000).toFixed(1)} s loop. The keyboard plays it by itself.`) + (state.tooBig ? ' This is too big to keep between runs: export it as a GIF to keep it.' : '');

      sendBtn.disabled = playing || busy || !hasScreenLink() || max.busy;
      let note = '';
      if (state.sending) note = `Sending to the keyboard… ${state.sending.done} of ${state.sending.total}`;
      else if (!hasScreenLink()) {
        if (max.cable) note = 'The keyboard’s screen interface was not found. Close AULA’s own software, then unplug and plug in the cable again.';
        else if (max.dongle) note = 'Wireless: the screen can only be reached over the USB-C cable.';
        else note = 'Plug in the USB-C cable to send it.';
      } else note = `Sending takes roughly ${Math.round(MS.estimateSeconds(n))} seconds (an estimate), during which the keyboard shows its progress bar. The screen has 65 thousand colours, so a shade can change a little.`;
      if (max.demo && !state.sending) note = `${note ? `${note} ` : ''}(Demo keyboard: sending is simulated.)`.trim();
      noteLine.textContent = note;
      requestDraw();
    }

    function renderStrip() {
      strip.textContent = '';
      thumbs.clear();
      state.frames.forEach((fr, i) => {
        const th = el('canvas', { width: 64, height: 64, 'aria-hidden': 'true' });
        drawThumb(th, fr);
        thumbs.set(fr.id, th);
        strip.append(el('button', { class: 'mx-ed-frame', type: 'button', 'aria-pressed': i === state.cur ? 'true' : 'false', 'aria-label': `Frame ${i + 1}`, title: `Frame ${i + 1}`, onclick: () => selectFrame(i) },
          th, el('span', { class: 'mx-ed-fn', text: String(i + 1) })));
      });
      const b = strip.children[state.cur];
      if (b && b.scrollIntoView) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    function renderAll() {
      renderStrip();
      render();
    }

    // ------------------------------------------------------------------ remembering

    function persist() {
      touched = true;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, SAVE_AFTER_MS);
    }

    function saveNow() {
      clearTimeout(saveTimer);
      saveTimer = 0;
      if (!storage) return;
      const prefs = { tool: state.tool, eraser: state.eraser, colour: state.colour, size: state.size, grid: state.grid, onion: state.onion, text: state.text, textSize: state.textSize, bold: state.bold, font: state.font };
      try {
        const frames = state.frames.map((f) => {
          if (!f.url) f.url = f.canvas.toDataURL('image/png');
          return { png: f.url, ms: f.ms };
        });
        let json = JSON.stringify({ v: 1, cur: state.cur, frames, prefs });
        state.tooBig = json.length > SAVE_MAX_CHARS;
        // too big to keep: only the settings are kept, so the next run does not bring back an older version of the frames
        if (state.tooBig) json = JSON.stringify({ v: 1, frames: [], prefs });
        storage.setItem(STORE_KEY, json);
      } catch (_) {
        /* no room: not remembered */
      }
      render();
    }

    /** The frames saved last time, put back (unless something has been done meanwhile). */
    async function restore() {
      const list = Array.isArray(saved.frames) ? saved.frames.slice(0, MAX_FRAMES) : [];
      if (!list.length) return;
      const frames = [];
      for (const s of list) {
        if (!s || typeof s.png !== 'string' || !s.png.startsWith('data:image/png;base64,')) continue;
        try {
          const img = await imageFromUrl(s.png);
          const f = blankFrame(clamp(Number(s.ms) || DEFAULT_MS, MIN_MS, MAX_MS));
          ctxOf(f).drawImage(img, 0, 0, W, H);
          f.url = s.png;
          frames.push(f);
        } catch (_) {
          /* a picture that cannot be read is skipped */
        }
      }
      if (!alive || touched || !frames.length) return;
      state.frames = frames;
      state.cur = clamp(Number(saved.cur) || 0, 0, frames.length - 1);
      renderAll();
    }

    // ------------------------------------------------------------------ changing frames

    function touch(frame) {
      frame.url = null;
      const th = thumbs.get(frame.id);
      if (th) drawThumb(th, frame);
      persist();
    }

    function pushUndo(entry) {
      undo.push(entry);
      if (undo.length > UNDO_MAX) undo.shift();
    }

    const snapshotList = () => ({ t: 'list', frames: state.frames.slice(), cur: state.cur });

    function doUndo() {
      if (state.playing) return;
      if (state.float) return cancelFloat(); // Undo while placing takes the piece back
      let e = undo.pop();
      while (e && e.t === 'px' && !state.frames.includes(e.frame)) e = undo.pop(); // a change to a frame that was deleted since
      if (!e) return render();
      if (e.t === 'px') {
        ctxOf(e.frame).putImageData(e.before, 0, 0);
        state.cur = state.frames.indexOf(e.frame);
        touch(e.frame);
        render();
      } else {
        state.frames = e.frames;
        state.cur = clamp(e.cur, 0, state.frames.length - 1);
        persist();
        renderAll();
      }
    }

    function selectFrame(i) {
      settle();
      if (i === state.cur || i < 0 || i >= state.frames.length) return;
      if (state.playing) stopPlay();
      state.cur = i;
      render();
    }

    function addFrame(copy) {
      settle();
      if (state.frames.length >= MAX_FRAMES) return toast(`The most is ${MAX_FRAMES} frames: every frame makes the upload longer.`, 'info');
      pushUndo(snapshotList());
      const f = blankFrame(cur().ms);
      if (copy) ctxOf(f).drawImage(cur().canvas, 0, 0);
      state.frames.splice(state.cur + 1, 0, f);
      state.cur++;
      persist();
      renderAll();
    }

    function deleteFrame() {
      settle();
      if (state.frames.length < 2) return;
      pushUndo(snapshotList());
      state.frames.splice(state.cur, 1);
      state.cur = Math.min(state.cur, state.frames.length - 1);
      persist();
      renderAll();
    }

    function moveFrame(d) {
      settle();
      const j = state.cur + d;
      if (j < 0 || j >= state.frames.length) return;
      pushUndo(snapshotList());
      const [f] = state.frames.splice(state.cur, 1);
      state.frames.splice(j, 0, f);
      state.cur = j;
      persist();
      renderAll();
    }

    function fillFrame(colour) {
      settle();
      const f = cur();
      const g = ctxOf(f);
      pushUndo({ t: 'px', frame: f, before: g.getImageData(0, 0, W, H) });
      g.fillStyle = colour;
      g.fillRect(0, 0, W, H);
      touch(f);
      render();
    }

    function blank() {
      return state.frames.length === 1 && !ctxOf(state.frames[0]).getImageData(0, 0, W, H).data.some((v, i) => i % 4 !== 3 && v !== 0);
    }

    function newProject() {
      settle();
      if (!blank() && !window.confirm('Start again with one blank frame? What is here now is thrown away.')) return;
      if (state.playing) stopPlay();
      undo.length = 0;
      state.frames = [blankFrame()];
      state.cur = 0;
      persist();
      renderAll();
    }

    // ------------------------------------------------------------------ tools

    function setTool(id) {
      if (!TOOLS.some((t) => t.id === id) || state.playing) return;
      settle();
      state.tool = id;
      state.picking = false;
      persist();
      render();
    }

    function setEraser(on) {
      if (state.playing || state.tool !== 'draw') return;
      state.eraser = !!on;
      state.picking = false;
      persist();
      render();
    }

    function setColour(hex) {
      state.colour = hex;
      state.eraser = false; // choosing a colour puts the eraser down
      if (state.float && state.float.kind === 'text') state.float.colour = hex;
      state.picking = false;
      persist();
      render();
    }

    function addText() {
      const t = state.text.trim();
      if (!t || state.playing) return;
      state.float = { kind: 'text', text: t, size: state.textSize, bold: state.bold, font: state.font, colour: state.colour, x: W / 2, y: H / 2 };
      state.picking = false;
      render();
    }

    function sizePicture(mode) {
      const f = state.float;
      if (!f || f.kind !== 'image') return;
      f.scale = mode === 'fill' ? Math.max(W / f.img.width, H / f.img.height) : f.fit;
      f.x = W / 2;
      f.y = H / 2;
      render();
    }

    function addPicture(canvas) {
      settle();
      const fit = Math.min(W / canvas.width, H / canvas.height);
      state.float = { kind: 'image', img: canvas, fit, scale: fit, x: W / 2, y: H / 2 };
      state.picking = false;
      persist();
      render();
    }

    /** Puts the floating piece down on the frame (one step to undo). */
    function commitFloat() {
      const fl = state.float;
      if (!fl) return;
      state.float = null;
      dragFloat = null;
      const f = cur();
      const g = ctxOf(f);
      pushUndo({ t: 'px', frame: f, before: g.getImageData(0, 0, W, H) });
      paintFloat(g, fl);
      touch(f);
      render();
    }

    function cancelFloat() {
      if (!state.float) return;
      state.float = null;
      dragFloat = null;
      render();
    }

    /** Whatever is being placed goes on the frame before anything else happens (another frame, another tool, a preview, an upload). */
    function settle() {
      if (state.float) commitFloat();
    }

    // ------------------------------------------------------------------ the pointer on the stage

    function pointAt(e) {
      const r = stage.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
    }
    // a thin line looks best when it sits on whole pixels
    const crisp = () => state.tool === 'draw' && !state.eraser && state.size <= 2;
    const snap = (pt) => (crisp() ? { x: Math.floor(pt.x) + 0.5, y: Math.floor(pt.y) + 0.5 } : pt);

    function takeColour(pt) {
      const x = clamp(Math.floor(pt.x), 0, W - 1);
      const y = clamp(Math.floor(pt.y), 0, H - 1);
      const d = ctxOf(cur()).getImageData(x, y, 1, 1).data;
      state.picking = false;
      setColour(`#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
    }

    stage.addEventListener('pointerdown', (e) => {
      if (state.playing || e.button !== 0) return;
      e.preventDefault();
      stage.focus({ preventScroll: true }); // so Ctrl+Z and Esc reach the card after a click on the picture
      const pt = pointAt(e);
      if (state.picking) return takeColour(pt);
      try {
        stage.setPointerCapture(e.pointerId);
      } catch (_) {
        /* the pointer is gone */
      }
      if (state.float) {
        dragFloat = { sx: pt.x, sy: pt.y, ox: state.float.x, oy: state.float.y };
        return;
      }
      if (state.tool !== 'draw') return;
      const f = cur();
      const g = ctxOf(f);
      const erase = state.eraser;
      const colour = erase ? '#000000' : state.colour;
      const size = erase ? Math.max(4, state.size * 2) : state.size;
      const q = snap(pt);
      stroke = { frame: f, g, last: q, before: g.getImageData(0, 0, W, H) };
      g.save();
      g.fillStyle = colour;
      g.strokeStyle = colour;
      g.lineWidth = size;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      g.arc(q.x, q.y, size / 2, 0, Math.PI * 2);
      g.fill();
      requestDraw();
    });

    stage.addEventListener('pointermove', (e) => {
      if (dragFloat && state.float) {
        const pt = pointAt(e);
        state.float.x = clamp(dragFloat.ox + (pt.x - dragFloat.sx), -W / 2, W * 1.5);
        state.float.y = clamp(dragFloat.oy + (pt.y - dragFloat.sy), -H / 2, H * 1.5);
        requestDraw();
        return;
      }
      if (!stroke) return;
      const q = snap(pointAt(e));
      stroke.g.beginPath();
      stroke.g.moveTo(stroke.last.x, stroke.last.y);
      stroke.g.lineTo(q.x, q.y);
      stroke.g.stroke();
      stroke.last = q;
      requestDraw();
    });

    const endPointer = () => {
      dragFloat = null;
      if (!stroke) return;
      const s = stroke;
      stroke = null;
      s.g.restore();
      pushUndo({ t: 'px', frame: s.frame, before: s.before });
      touch(s.frame);
      render();
    };
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);

    node.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z') && e.target !== textIn && e.target !== hexIn) {
        e.preventDefault();
        doUndo();
      } else if (e.key === 'Escape' && state.float) {
        e.preventDefault();
        cancelFloat();
      }
    });

    // ------------------------------------------------------------------ preview

    function stopPlay() {
      state.playing = false;
      clearTimeout(playTimer);
      playTimer = 0;
      render();
    }

    function togglePlay() {
      if (state.playing) return stopPlay();
      settle();
      if (state.frames.length < 2) return render();
      state.playing = true;
      playIdx = state.cur;
      const step = () => {
        drawStage();
        const f = state.frames[playIdx % state.frames.length];
        playTimer = setTimeout(() => {
          if (!state.playing) return;
          if (!document.hidden) playIdx = (playIdx + 1) % state.frames.length;
          step();
        }, f.ms);
      };
      render();
      step();
    }

    // ------------------------------------------------------------------ files

    /** Hands the GIF to the person: through the app's Save dialog, or (in a browser tab) as a download. */
    async function saveGif(bytes, name) {
      if (host && host.saveFile) {
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        try {
          if (await host.saveFile(name, btoa(bin), { base64: true })) toast('GIF saved.', 'ok');
        } catch (_) {
          toast('Could not save the file. Check that the folder can be written to.', 'bad');
        }
        return;
      }
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/gif' }));
      const a = el('a', { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('GIF saved.', 'ok');
    }

    async function exportGif() {
      settle();
      if (!window.AulaGif) return toast('This version of the app cannot write GIF files.', 'bad');
      let bytes;
      try {
        const frames = state.frames.map((f) => ({ rgba: ctxOf(f).getImageData(0, 0, W, H).data, ms: f.ms }));
        bytes = window.AulaGif.encode(frames, { width: W, height: H });
      } catch (err) {
        return toast(`The GIF could not be made: ${String((err && err.message) || err).slice(0, 120)}`, 'bad');
      }
      await saveGif(bytes, 'aula-screen.gif');
    }

    async function importFile(file) {
      if (!file || state.playing) return;
      if (file.size > FILE_MAX_BYTES) return toast(`That file is ${(file.size / 1048576).toFixed(0)} MB; the most this reads is ${FILE_MAX_BYTES / 1048576} MB.`, 'bad');
      state.busy = true;
      render();
      try {
        const isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name || '');
        const ui = window.AulaMaxScreenUI;
        if (isGif && ui && ui.gifToFrames && typeof ImageDecoder !== 'undefined') {
          const r = await ui.gifToFrames(await file.arrayBuffer(), { fit: 'fill', maxFrames: MAX_FRAMES });
          if (r.frames.length > 1) {
            settle();
            if (!blank() && !window.confirm(`Replace what is here with the ${r.frames.length} frames of this GIF?`)) return;
            pushUndo(snapshotList());
            state.frames = r.frames.map((fr) => {
              const f = blankFrame(clamp(fr.ms, MIN_MS, MAX_MS));
              ctxOf(f).putImageData(new ImageData(MS.rgb565ToRgba(fr.px), W, H), 0, 0);
              return f;
            });
            state.cur = 0;
            persist();
            renderAll();
            toast(`${r.frames.length} frames loaded.`, 'ok');
            return;
          }
        }
        addPicture(await pictureOf(file));
      } catch (err) {
        toast(`That file could not be used: ${String((err && err.message) || err).slice(0, 120)}`, 'bad');
      } finally {
        state.busy = false;
        render();
      }
    }

    node.addEventListener('dragover', (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
    });
    node.addEventListener('drop', (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      e.preventDefault();
      importFile(f);
    });

    // ------------------------------------------------------------------ sending

    async function upload() {
      settle();
      if (state.sending || state.playing || !hasScreenLink() || max.busy) return;
      const list = state.frames.map((f) => ({ px: MS.rgbaToRgb565(ctxOf(f).getImageData(0, 0, W, H).data), ms: f.ms }));
      const loop = list.length > 1 ? list : null; // one frame goes as a still, more as a loop the keyboard plays by itself
      state.sending = { done: 0, total: MS.chunksFor(list.length) };
      render();
      const r = await max.uploadScreen(loop || list[0].px, {
        onProgress: (done, total) => {
          state.sending = { done, total };
          render();
        },
      });
      state.sending = null;
      const print = loop ? MS.fingerprintFrames(list) : MS.fingerprint(list[0].px);
      if (cover && cover.gate) cover.gate.tried(Date.now(), !!r.ok, print); // so the covers know what is on the screen, and keep their waits
      if (r.ok) {
        let hadCovers = false;
        if (cover) {
          hadCovers = !!(cover.state && cover.state.on);
          if (hadCovers) cover.setOn(false); // the next song's cover would replace this
          else if (!max.demo && cover.remember) cover.remember();
        }
        const done = max.demo ? 'Demo: the picture was “sent” (nothing reached a keyboard).' : 'Picture sent to the keyboard’s screen.';
        toast(hadCovers ? `${done} “Show the cover of what’s playing” was turned off, so the next song does not replace it.` : done, 'ok', hadCovers ? 7000 : undefined);
      } else {
        toast(r.error, 'bad', 8000);
      }
      render();
    }

    // ------------------------------------------------------------------ life

    const unsub = [max.on('presence', render), max.on('busy', render)];
    if (document.fonts && document.fonts.load) document.fonts.load('700 24px "Aula Legend"').then(() => requestDraw(), () => {});
    setRange(delayRange, DEFAULT_MS);
    renderAll();
    restore();

    return {
      node,
      state,
      stop() {
        alive = false;
        clearTimeout(playTimer);
        state.playing = false;
        if (touched) saveNow();
        unsub.forEach((u) => u());
      },
      // for the tests
      select: selectFrame,
      addFrame,
      deleteFrame,
      moveFrame,
      undo: doUndo,
      addText,
      commitFloat,
      cancelFloat,
      setTool,
      setEraser,
      setColour,
      importFile,
      exportGif,
      upload,
      togglePlay,
      save: saveNow,
      render,
    };
  }

  window.AulaMaxScreenEditor = { create, paintFloat, floatBox, MAX_FRAMES };
})();
