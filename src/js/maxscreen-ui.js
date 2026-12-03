/*
 * The F75 Max's "Screen cover" card (Lighting section, under the lighting controls). One switch turns the whole thing on or off:
 *   - Off (the default): nothing is read from the computer, nothing is sent to the keyboard, its screen is left alone.
 *   - On: it reads what the computer is playing, shows the cover exactly as it will look on the keyboard's 128 x 128 screen, and
 *     sends it by itself when the cover changes (plus a "Send now" button for when waiting is not wanted).
 * The choice is remembered between runs.
 *
 * The cover can be shown in two styles, switched in the card and remembered too:
 *   - Square (the default): the cover as one still picture.
 *   - Vinyl: the cover is cut into a record (grooves, a sheen, a spindle hole) that turns by itself. The turn is a loop of
 *     16 pictures that the keyboard plays by itself from its own memory (see VINYL_FRAMES in maxscreen.js), so nothing is sent while it
 *     spins. The loop is 16 times the data of a still, so a vinyl upload keeps the keyboard on its progress bar for much longer and
 *     the automatic mode leaves more time between uploads.
 *     A "Disc speed" slider (only shown for this style) sets how fast it turns, 25% to 200% of the speed it first had, 50% to start
 *     with (one turn in 3.6 s; see vinylDelay in maxscreen.js). The speed is the delay of each frame in the loop's header, so a new
 *     speed is a new upload: the preview follows the slider at once, and the loop is sent again SPEED_SETTLE_MS after the last
 *     movement (and not while the thumb is still held down), so dragging the slider does not start an upload (a flash write) on
 *     every step, or while someone holds it still and thinks. The speed is remembered.
 *
 * There is a second card, "Custom GIF" (Lighting section, under the effects), that does not depend on the switch or on what is playing: choose (or drop)
 * a GIF file and it is shown exactly as the screen will play it, then sent with a button. It goes as a loop like the vinyl one (see
 * planGifFrames in maxscreen.js: a long GIF is thinned out over time to GIF_MAX_FRAMES, keeping its speed). The browser's own
 * ImageDecoder reads the file, so nothing is added to the app. A GIF and the covers cannot both be on the screen, so sending a GIF
 * turns the cover switch off (and says so), otherwise the next song would replace it. The GIF itself is not remembered by the app
 * (the keyboard keeps what it was sent); only the Fill/Fit choice is.
 *
 * The picture reaches the keyboard through MaxSession.uploadScreen (max.js). Every upload rewrites the screen's flash and makes the
 * keyboard show its own progress bar for a couple of seconds. The automatic mode sends a new cover as soon as it is ready, so skipping
 * through songs shows each cover: see CoverGate in maxscreen.js (no wait before a cover is sent, one upload at a time with the newest
 * cover going next, a longer wait only after a FAILED upload, and a picture already on the screen is not sent again).
 */
(function () {
  'use strict';

  const MS = window.AulaMaxScreen;
  if (!MS) return;

  const STORE_KEY = 'aula.max.screen.v1';
  const SETTLE_MS = 0; // a cover is sent as soon as it is ready (no wait to see whether the song stays)
  const MIN_GAP_MS = 0; // no pause between uploads: they go one at a time, and the newest cover goes next
  const FAIL_GAP_MS = 60000; // after an upload that failed, wait longer before trying again
  const VINYL_MIN_GAP_MS = 0; // same for the vinyl style (its upload is longer, so a newer cover simply waits for it to finish)
  const SPEED_SETTLE_MS = 900; // the disc's new speed is sent this long after the slider last moved (a drag or a run of key presses is one change)
  const STYLES = [
    { id: 'square', label: 'Square' },
    { id: 'vinyl', label: 'Vinyl disc' },
  ];
  const gapFor = (style) => (style === 'vinyl' ? VINYL_MIN_GAP_MS : MIN_GAP_MS);
  const GIF_MAX_BYTES = 25 * 1024 * 1024; // a bigger file is refused rather than read
  const GIF_FITS = [
    { id: 'fill', label: 'Fill' },
    { id: 'fit', label: 'Fit' },
  ];

  /** base64 of a picture file -> ImageBitmap. The caller closes it. */
  async function decodeCover(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return createImageBitmap(new Blob([bytes]));
  }

  /** The picture filled and centred on black in a size x size canvas (like background-size: cover). Resolves { canvas, g }. */
  function fillSquare(bmp, size) {
    const scale = Math.max(size / bmp.width, size / bmp.height);
    let w = bmp.width;
    let h = bmp.height;
    let src = bmp;
    // Halve in steps while it is more than twice too big: one big jump down leaves a harsh, aliased picture.
    while (w * scale < w / 2 && w > size * 2 && h > size * 2) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.floor(w / 2));
      c.height = Math.max(1, Math.floor(h / 2));
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, c.width, c.height);
      src = c;
      w = c.width;
      h = c.height;
    }
    const s = Math.max(size / w, size / h);
    const dw = w * s;
    const dh = h * s;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#000';
    g.fillRect(0, 0, size, size);
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, (size - dw) / 2, (size - dh) / 2, dw, dh);
    return { canvas, g };
  }

  /** base64 of a picture file -> 128 x 128 RGB565, the cover filled and centred on black. Resolves { px, print }. */
  async function coverToFrame(b64) {
    const bmp = await decodeCover(b64);
    try {
      const size = MS.WIDTH;
      const { g } = fillSquare(bmp, size);
      const px = MS.rgbaToRgb565(g.getImageData(0, 0, size, size).data);
      return { px, print: MS.fingerprint(px) };
    } finally {
      if (bmp.close) bmp.close();
    }
  }

  /**
   * The parts of a record that do not turn with the cover, drawn once on a transparent canvas of `size`: the grooves, a sheen (two
   * bright wedges that stay where the light is while the record turns under them), the dark edge, the ring round the label and the
   * spindle hole. Everything is a fraction of the record's radius `r`, so the look holds at any size.
   */
  function vinylOverlay(size, r) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    const c = size / 2;
    const ring = (rad, width, style) => {
      g.beginPath();
      g.arc(c, c, rad, 0, Math.PI * 2);
      g.lineWidth = width;
      g.strokeStyle = style;
      g.stroke();
    };
    const label = r * 0.3; // inside this the cover is left clean, like a record's label
    const rim = r * 0.05;
    // grooves
    const step = r * 0.056;
    for (let rad = label + step; rad < r - rim * 2; rad += step) ring(rad, r * 0.012, 'rgba(0,0,0,0.16)');
    // sheen
    if (g.createConicGradient) {
      const cg = g.createConicGradient(Math.PI * 0.25, c, c);
      cg.addColorStop(0, 'rgba(255,255,255,0)');
      cg.addColorStop(0.07, 'rgba(255,255,255,0.3)');
      cg.addColorStop(0.14, 'rgba(255,255,255,0)');
      cg.addColorStop(0.5, 'rgba(255,255,255,0)');
      cg.addColorStop(0.57, 'rgba(255,255,255,0.22)');
      cg.addColorStop(0.64, 'rgba(255,255,255,0)');
      cg.addColorStop(1, 'rgba(255,255,255,0)');
      g.beginPath();
      g.arc(c, c, r - rim, 0, Math.PI * 2);
      g.arc(c, c, label, 0, Math.PI * 2, true);
      g.fillStyle = cg;
      g.fill();
    }
    ring(r - rim / 2, rim, 'rgba(0,0,0,0.55)'); // the record's edge
    ring(label, r * 0.014, 'rgba(0,0,0,0.5)'); // where the label ends and the grooves begin
    // spindle hole: really see-through, so it shows the screen's black
    g.beginPath();
    g.arc(c, c, r * 0.056, 0, Math.PI * 2);
    g.fillStyle = '#000';
    g.fill();
    ring(r * 0.062, r * 0.012, 'rgba(255,255,255,0.3)');
    return canvas;
  }

  /**
   * base64 of a picture file -> the loop of a record turning: `frames` pictures, the cover cut to a circle and turned a whole
   * circle over the loop (clockwise, like a record seen from above). Drawn at twice the screen's size and shrunk, so the edge of the
   * disc and the turning picture are smooth. Resolves { frames: [{ px, ms }], px (the first frame), print }.
   */
  async function coverToVinylFrames(b64, { frames = MS.VINYL_FRAMES, ms = MS.VINYL_MS } = {}) {
    const bmp = await decodeCover(b64);
    try {
      const size = MS.WIDTH;
      const big = size * 2;
      const c = big / 2;
      const r = c - big * 0.008; // a hair of black round the record
      const art = fillSquare(bmp, big).canvas;
      const overlay = vinylOverlay(big, r);
      const work = document.createElement('canvas');
      work.width = big;
      work.height = big;
      const gw = work.getContext('2d');
      gw.imageSmoothingQuality = 'high';
      const small = document.createElement('canvas');
      small.width = size;
      small.height = size;
      const gs = small.getContext('2d', { willReadFrequently: true });
      gs.imageSmoothingQuality = 'high';
      const out = [];
      for (let i = 0; i < frames; i++) {
        gw.setTransform(1, 0, 0, 1, 0, 0);
        gw.fillStyle = '#000';
        gw.fillRect(0, 0, big, big);
        gw.save();
        gw.beginPath();
        gw.arc(c, c, r, 0, Math.PI * 2);
        gw.clip();
        gw.translate(c, c);
        gw.rotate((i / frames) * Math.PI * 2);
        gw.drawImage(art, -r - 2, -r - 2, r * 2 + 4, r * 2 + 4); // a little over the record, so no turn leaves a gap at the rim
        gw.restore();
        gw.drawImage(overlay, 0, 0);
        gs.fillStyle = '#000';
        gs.fillRect(0, 0, size, size);
        gs.drawImage(work, 0, 0, size, size);
        out.push({ px: MS.rgbaToRgb565(gs.getImageData(0, 0, size, size).data), ms });
      }
      return { frames: out, px: out[0].px, print: MS.fingerprintFrames(out) };
    } finally {
      if (bmp.close) bmp.close();
    }
  }

  /**
   * The bytes of a GIF file -> the loop the keyboard will play: { frames: [{ px, ms }], px (the first), print, sourceFrames, width,
   * height, loopMs }. Every frame is the GIF's picture put on the 128 x 128 screen: "fill" fills it and crops what sticks out (like
   * the cover), "fit" shows the whole picture with black bars. Frames come out of the browser's ImageDecoder (which does the GIF's own
   * transparency and disposal), and which of them go is MS.planGifFrames' decision. A GIF with one picture is a still: one frame.
   */
  async function gifToFrames(buf, { fit = 'fill', maxFrames = MS.GIF_MAX_FRAMES } = {}) {
    const head = new Uint8Array(buf, 0, Math.min(6, buf.byteLength));
    if (head.length < 6 || String.fromCharCode(...head.slice(0, 4)) !== 'GIF8') throw new Error('this is not a GIF file');
    if (typeof ImageDecoder === 'undefined') throw new Error('this version of the app cannot read GIFs');
    const dec = new ImageDecoder({ data: buf, type: 'image/gif' });
    try {
      await dec.tracks.ready;
      await dec.completed;
      const track = dec.tracks.selectedTrack;
      const n = track ? track.frameCount : 0;
      if (!n) throw new Error('there is no picture in this file');
      // first the delay of every frame (only a decoded frame knows its own), then only the frames that are going to be used
      const delays = [];
      let width = 0;
      let height = 0;
      for (let i = 0; i < n; i++) {
        const { image } = await dec.decode({ frameIndex: i });
        delays.push(image.duration / 1000); // microseconds -> ms
        width = image.displayWidth;
        height = image.displayHeight;
        image.close();
      }
      const plan = n === 1 ? [{ index: 0, ms: 100 }] : MS.planGifFrames(delays, maxFrames);
      const size = MS.WIDTH;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingQuality = 'high';
      const frames = [];
      for (const { index, ms } of plan) {
        const { image } = await dec.decode({ frameIndex: index });
        const iw = image.displayWidth;
        const ih = image.displayHeight;
        const k = fit === 'fit' ? Math.min(size / iw, size / ih) : Math.max(size / iw, size / ih);
        g.fillStyle = '#000';
        g.fillRect(0, 0, size, size);
        g.drawImage(image, (size - iw * k) / 2, (size - ih * k) / 2, iw * k, ih * k);
        image.close();
        frames.push({ px: MS.rgbaToRgb565(g.getImageData(0, 0, size, size).data), ms });
      }
      return {
        frames,
        px: frames[0].px,
        print: MS.fingerprintFrames(frames),
        sourceFrames: n,
        width,
        height,
        loopMs: frames.reduce((a, f) => a + f.ms, 0),
      };
    } finally {
      dec.close();
    }
  }

  /**
   * Plays frames [{ px, ms }] on a 128 x 128 canvas the way the screen will (each frame for its own delay, the colours after the
   * screen's colour depth). play() with the same key again is a no-op, so it can be called on every render.
   */
  function loopPlayer(canvas) {
    let timer = 0;
    let key = '';
    let list = null;
    let imgs = [];
    let i = 0;
    const draw = () => {
      const g = canvas.getContext('2d');
      if (!list) {
        g.fillStyle = '#000';
        g.fillRect(0, 0, MS.WIDTH, MS.HEIGHT);
        return;
      }
      if (!imgs[i]) imgs[i] = new ImageData(MS.rgb565ToRgba(list[i].px), MS.WIDTH, MS.HEIGHT);
      g.putImageData(imgs[i], 0, 0);
    };
    const step = () => {
      timer = setTimeout(() => {
        if (!document.hidden) {
          i = (i + 1) % list.length;
          draw();
        }
        step();
      }, list[i].ms);
    };
    const stop = () => {
      clearTimeout(timer);
      timer = 0;
    };
    return {
      play(frames, k) {
        if (key === k && list && (timer || list.length < 2)) return;
        stop();
        list = frames;
        key = k;
        imgs = [];
        i = 0;
        draw();
        if (frames.length > 1) step();
      },
      stop,
      clear() {
        stop();
        list = null;
        key = '';
        imgs = [];
        draw();
      },
    };
  }

  /**
   * The demo F75 Max has no player behind it, so it "plays" a sample song with a drawn cover (nothing is read from the computer and nothing
   * leaves it). A real song playing on the computer wins over it for as long as one is playing.
   */
  let demoMemo = null;
  function demoInfo() {
    if (demoMemo) return demoMemo;
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, 512, 512);
    bg.addColorStop(0, '#7cd6ff');
    bg.addColorStop(0.55, '#6e7bff');
    bg.addColorStop(1, '#ff2fa0');
    g.fillStyle = bg;
    g.fillRect(0, 0, 512, 512);
    g.lineWidth = 14;
    for (let i = 0; i < 4; i++) {
      g.strokeStyle = `rgba(255,255,255,${0.9 - i * 0.2})`;
      g.beginPath();
      g.arc(256, 256, 60 + i * 52, 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(256, 256, 30, 0, Math.PI * 2);
    g.fill();
    demoMemo = { key: 'demo|sample', title: 'Demo song', artist: 'Demo artist', album: 'Demo album', app: 'Demo', playing: true, cover: c.toDataURL('image/png').split(',')[1] };
    return demoMemo;
  }

  /**
   * @param ctx.max      the MaxSession
   * @param ctx.el       the app's element helper
   * @param ctx.storage  { getItem, setItem } or null
   * @param ctx.toast    (text, kind, ms)
   * @param ctx.host     window.aulaHost (the media session reader lives in the main process)
   */
  function create({ max, el, storage, toast = () => {}, host = window.aulaHost }) {
    const np = host && host.nowPlaying ? host.nowPlaying : null;

    let saved = {};
    try {
      saved = storage ? JSON.parse(storage.getItem(STORE_KEY) || '{}') || {} : {};
    } catch (_) {
      saved = {};
    }
    const state = {
      on: saved.on === true || (saved.on === undefined && saved.auto === true), // (an earlier build called the switch "auto")
      style: saved.style === 'vinyl' ? 'vinyl' : 'square', // how the cover is shown: a still square, or a record that spins
      speed: MS.vinylSpeed(saved.speed), // how fast the record turns, in % of the speed it first had (the slider; half of it to start with)
      gifFit: saved.gifFit === 'fit' ? 'fit' : 'fill', // how a custom GIF is put on the square screen: crop to fill it, or fit whole with bars
      gif: null, // the chosen GIF as the screen will play it: { frames, px, print, sourceFrames, width, height, loopMs } (not remembered)
      gifBusy: false, // a GIF is being read
      gifNote: '',
      supported: !!np, // becomes false when the main process says this is not Windows
      track: null, // { key, title, artist, album, app, playing, cover, coverWhy }
      frame: null, // { key, px, print } of the current cover
      converting: false, // a cover is being turned into the screen's picture
      sending: null, // { done, total } while an upload is on the wire
      note: '',
    };
    const gate = new MS.CoverGate({ settleMs: SETTLE_MS, minGapMs: gapFor(state.style), failGapMs: FAIL_GAP_MS, lastPrint: typeof saved.lastPrint === 'string' ? saved.lastPrint : '' });
    let timer = 0;
    let off = null;
    let alive = false; // the card is on screen (the family is open)
    let reading = false; // the media reader is running: only while it is on
    let convertSeq = 0;
    let spinTimer = 0; // steps the preview through the loop while the vinyl style is showing
    let spinIdx = 0;
    let spinFor = ''; // the print of the loop the timer is stepping
    let spinMs = 0; // how long the timer holds each picture
    let speedTimer = 0; // set from the slider's last movement until the new speed is put on the loop (see commitSpeed)
    let speedHeld = false; // the slider's thumb is held (a mouse button or a finger is down on it): the speed is not final until it is let go
    let gifBuf = null; // the bytes of the chosen GIF, kept so Fill / Fit can redraw it
    let gifName = '';
    let gifSeq = 0;
    let real = null; // what the computer's media session says is playing
    const shown = () => real || (max.demo ? demoInfo() : null); // the demo keyboard plays its sample when nothing real does
    const canShow = () => state.supported || !!max.demo;

    const save = () => {
      try {
        if (storage) storage.setItem(STORE_KEY, JSON.stringify({ on: state.on, style: state.style, speed: state.speed, gifFit: state.gifFit, lastPrint: gate.lastPrint }));
      } catch (_) {
        /* not remembered */
      }
    };

    // ---- elements
    const preview = el('canvas', { class: 'mx-cover', id: 'mxCoverPreview', width: MS.WIDTH, height: MS.HEIGHT, 'aria-label': 'The cover as the keyboard’s screen will show it', role: 'img' });
    const nowLine = el('span', { class: 'grow fh-label', id: 'mxCoverNow', text: '' });
    const noteLine = el('p', { class: 'hint', id: 'mxCoverNote' });
    const sendBtn = el('button', { class: 'btn', type: 'button', id: 'mxCoverSend', title: 'Send this cover now, without waiting', onclick: () => send(true) }, el('span', { class: 'lbl', text: 'Send now' }));
    const onBtn = el('button', { class: 'switch', id: 'mxCoverOn', role: 'switch', 'aria-checked': 'false', 'aria-label': 'Show the cover of what is playing on the keyboard’s screen', type: 'button', onclick: () => setOn(!state.on) }, el('i'));
    const hint = el('p', { class: 'hint', id: 'mxCoverHint' });
    // Square or Vinyl: the same hold-and-drag pill as the other selectors.
    const styleSeg = el('div', { class: 'seg seg-2 seg-cover', id: 'mxCoverStyle', role: 'radiogroup', 'aria-label': 'How the cover is shown on the keyboard’s screen', style: '--n:2' });
    STYLES.forEach((o) => styleSeg.append(el('button', { class: 'seg-btn', role: 'radio', 'aria-checked': 'false', type: 'button', 'data-cover-style': o.id, text: o.label, onclick: () => setStyle(o.id) })));
    if (window.AulaDragSeg) window.AulaDragSeg.attach(styleSeg, { pick: (i) => setStyle(STYLES[i].id) });
    const styleHint = el('p', { class: 'hint', id: 'mxCoverStyleHint' });
    // The disc's speed (Vinyl only). A native slider like the other ones, so the Classic and the Liquid glass look both come with it
    // (the glass lens is added to every input.range). --pf, how far along the track the thumb is, is what Classic fills the track to.
    const speedRange = el('input', { class: 'range', id: 'mxCoverSpeed', type: 'range', min: MS.VINYL_SPEED_MIN, max: MS.VINYL_SPEED_MAX, step: 1, value: state.speed, 'aria-label': 'Disc speed' });
    speedRange.addEventListener('input', () => setSpeed(Number(speedRange.value)));
    speedRange.addEventListener('pointerdown', () => {
      speedHeld = true;
    });
    // Let go anywhere (the pointer can leave the slider while it is held), so these are on the window, and only while the card is on screen (start/stop).
    const letGoSpeed = () => {
      if (!speedHeld) return;
      speedHeld = false;
      if (speedTimer) armSpeed(); // the count to "still for a moment" starts now
    };
    const speedVal = el('span', { class: 'val', id: 'mxCoverSpeedVal' });
    const speedField = el('div', { class: 'mx-cover-speed', id: 'mxCoverSpeedField' },
      el('div', { class: 'row' }, el('span', { class: 'grow fh-label', text: 'Disc speed' }), speedVal),
      el('div', { class: 'range-wrap' }, speedRange, el('div', { class: 'range-ends', 'aria-hidden': 'true' }, el('span', { text: 'Slower' }), el('span', { text: 'Faster' }))),
      el('p', { class: 'hint', text: `A new speed is sent to the keyboard again a moment after you let go. 100% is the speed the disc first had, one turn in ${(MS.VINYL_BASE_TURN_MS / 1000).toFixed(1)} s.` }));
    const body = el('div', { class: 'field', id: 'mxCoverBody' },
      el('div', { class: 'row' }, el('span', { class: 'grow fh-label', text: 'Cover style' }), styleSeg),
      styleHint,
      speedField,
      el('div', { class: 'mx-cover-row' }, preview, el('div', { class: 'mx-cover-text' }, nowLine, noteLine)),
      el('div', { class: 'btn-row' }, sendBtn));

    // ---- the custom GIF part: its own preview, its own buttons, independent of the switch above
    const gifPreview = el('canvas', { class: 'mx-cover', id: 'mxGifPreview', width: MS.WIDTH, height: MS.HEIGHT, 'aria-label': 'The GIF as the keyboard’s screen will play it', role: 'img' });
    const gifPlayer = loopPlayer(gifPreview);
    const gifInput = el('input', { type: 'file', accept: 'image/gif,.gif', id: 'mxGifFile', hidden: true, 'aria-label': 'Choose a GIF file', onchange: () => {
      const f = gifInput.files && gifInput.files[0];
      gifInput.value = ''; // the same file can be chosen again
      if (f) loadGif(f);
    } });
    const gifPick = el('button', { class: 'btn', type: 'button', id: 'mxGifPick', title: 'Choose a GIF file (or drop one here)', onclick: () => gifInput.click() }, el('span', { class: 'lbl', text: 'Choose GIF…' }));
    const gifSend = el('button', { class: 'btn', type: 'button', id: 'mxGifSend', title: 'Send this GIF to the keyboard’s screen', onclick: () => sendGif() }, el('span', { class: 'lbl', text: 'Send GIF to keyboard' }));
    const gifNameLine = el('span', { class: 'grow fh-label', id: 'mxGifName', text: '' });
    const gifInfoLine = el('p', { class: 'hint', id: 'mxGifInfo' });
    const gifNoteLine = el('p', { class: 'hint', id: 'mxGifNote' });
    const gifFitSeg = el('div', { class: 'seg seg-2 seg-cover', id: 'mxGifFit', role: 'radiogroup', 'aria-label': 'How the GIF is put on the keyboard’s square screen', style: '--n:2' });
    GIF_FITS.forEach((o) => gifFitSeg.append(el('button', { class: 'seg-btn', role: 'radio', 'aria-checked': 'false', type: 'button', 'data-gif-fit': o.id, text: o.label, onclick: () => setGifFit(o.id) })));
    if (window.AulaDragSeg) window.AulaDragSeg.attach(gifFitSeg, { pick: (i) => setGifFit(GIF_FITS[i].id) });
    const gifBody = el('div', { class: 'field', id: 'mxGifBody' },
      el('div', { class: 'field-head' }, el('h3', { text: 'Custom GIF' }), el('span', { class: 'exp-badge', text: 'Experimental' })),
      el('div', { class: 'row' }, el('span', { class: 'grow fh-label', text: 'Picture' }), gifFitSeg),
      el('p', { class: 'hint', text: 'Fill crops the GIF to fill the square screen; Fit shows all of it with black bars.' }),
      el('div', { class: 'mx-cover-row' }, gifPreview, el('div', { class: 'mx-cover-text' }, gifNameLine, gifInfoLine, gifNoteLine)),
      el('div', { class: 'btn-row' }, gifPick, gifSend),
      gifInput);
    gifBody.addEventListener('dragover', (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
    });
    gifBody.addEventListener('drop', (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      e.preventDefault();
      loadGif(f);
    });

    // Two cards that share one state: "Screen cover" (what is playing) and "Custom GIF". They are separate boxes so the page that holds
    // them can put each where it belongs: the Lighting page puts the cover under the lighting controls and the GIF under the effects.
    const coverNode = el('div', { class: 'group', id: 'mxCoverCard' },
      el('div', { class: 'field' },
        el('div', { class: 'field-head' }, el('h3', { text: 'Screen cover' }), el('span', { class: 'exp-badge', text: 'Experimental' })),
        el('div', { class: 'row' }, el('span', { class: 'grow fh-label', text: 'Show the cover of what’s playing' }), onBtn),
        hint),
      body);
    const gifNode = el('div', { class: 'group', id: 'mxGifCard' }, gifBody);

    const HINT_SQUARE = 'The cover as one still picture. Quick to send.';
    const HINT_VINYL = `The cover is cut into a record that turns by itself on the keyboard. The keyboard plays the turn from its own memory, so nothing is sent while it spins. But the upload is ${MS.VINYL_FRAMES} pictures instead of one: the keyboard shows its progress bar for much longer (roughly ${Math.round(MS.estimateSeconds(MS.VINYL_FRAMES) / 5) * 5} seconds, an estimate; nobody has timed it on a real screen yet), and a newer cover waits until the upload that is running is done.`;

    // ---- drawing
    function drawPreview() {
      const g = preview.getContext('2d');
      g.fillStyle = '#000';
      g.fillRect(0, 0, MS.WIDTH, MS.HEIGHT);
      const f = state.frame;
      if (!f) return;
      const list = f.frames || [{ px: f.px }];
      const i = f.frames ? spinIdx % list.length : 0;
      f.imgs = f.imgs || [];
      if (!f.imgs[i]) f.imgs[i] = new ImageData(MS.rgb565ToRgba(list[i].px), MS.WIDTH, MS.HEIGHT);
      g.putImageData(f.imgs[i], 0, 0); // the picture after the screen's colour depth, as the keyboard will show it
    }

    function stopSpin() {
      clearInterval(spinTimer);
      spinTimer = 0;
      spinFor = '';
      spinMs = 0;
    }

    /**
     * The vinyl style's preview turns, at the keyboard's own pace; a still has nothing to step. Safe to call as often as render does.
     * The pace is the slider's, so the preview follows it while it is dragged (the keyboard gets the new speed a moment later, see
     * commitSpeed). A new speed on the same loop carries on from the picture it is at, instead of starting the turn again.
     */
    function syncSpin() {
      const f = state.frame;
      if (!(state.on && alive && f && f.frames && f.frames.length > 1)) return stopSpin();
      const ms = MS.vinylDelay(state.speed);
      if (spinTimer && spinFor === f.print && spinMs === ms) return;
      const sameLoop = !!spinTimer && spinFor === f.print;
      clearInterval(spinTimer);
      spinFor = f.print;
      spinMs = ms;
      if (!sameLoop) spinIdx = 0;
      spinTimer = setInterval(() => {
        const cur = state.frame;
        if (document.hidden || !cur || !cur.frames || cur.print !== spinFor) return; // nobody is looking, or a newer cover took over
        spinIdx = (spinIdx + 1) % cur.frames.length;
        drawPreview();
      }, ms);
    }

    /** The slider's line: the speed in %, and how long one turn takes at it. */
    function renderSpeed() {
      const turn = ((MS.VINYL_FRAMES * MS.vinylDelay(state.speed)) / 1000).toFixed(1);
      speedField.hidden = state.style !== 'vinyl'; // a still square has nothing to turn
      if (Number(speedRange.value) !== state.speed) speedRange.value = String(state.speed);
      speedRange.style.setProperty('--pf', (state.speed - MS.VINYL_SPEED_MIN) / (MS.VINYL_SPEED_MAX - MS.VINYL_SPEED_MIN));
      speedRange.setAttribute('aria-valuetext', `${state.speed}%, one turn in ${turn} s`);
      speedVal.textContent = `${state.speed}% · one turn in ${turn} s`;
    }

    /** The slider moved. The label and the preview follow at once; the keyboard gets the new speed when the slider has been still for a moment. */
    function setSpeed(v) {
      const s = MS.vinylSpeed(v);
      if (s === state.speed) return;
      state.speed = s;
      save();
      armSpeed();
      renderSpeed();
      syncSpin();
    }

    function armSpeed() {
      clearTimeout(speedTimer);
      speedTimer = setTimeout(settleSpeed, SPEED_SETTLE_MS);
    }

    /** The slider has not moved for SPEED_SETTLE_MS. A thumb that is still held (a person thinking with the button down) is not final: wait for it to be let go. */
    function settleSpeed() {
      if (speedHeld) {
        speedTimer = setTimeout(settleSpeed, SPEED_SETTLE_MS);
        return;
      }
      commitSpeed();
    }

    /**
     * The slider has been still for SPEED_SETTLE_MS: the loop that is current gets the new speed (the same pictures, shown for a
     * different time, so a new fingerprint) and goes through the usual gate. Nothing is sent before this (see tick), so a drag is one
     * upload at the end and not one for every step; a speed put back to what the keyboard already shows sends nothing.
     */
    function commitSpeed() {
      clearTimeout(speedTimer);
      speedTimer = 0;
      const f = state.frame;
      const ms = MS.vinylDelay(state.speed);
      if (f && f.frames && f.frames[0].ms !== ms) {
        const re = MS.retimeLoop(f, ms);
        if (spinFor === f.print) spinFor = re.print; // the same loop, so the preview does not start the turn again
        state.frame = re;
        gate.offer(re.print, Date.now());
      }
      tick();
    }

    /** The cover as the keyboard will show it, in the style and at the speed that are set now (the slider may have moved while it was drawn). */
    async function buildFrame(style, cover) {
      if (style !== 'vinyl') return coverToFrame(cover);
      const f = await coverToVinylFrames(cover, { ms: MS.vinylDelay(state.speed) });
      const ms = MS.vinylDelay(state.speed);
      return f.frames[0].ms === ms ? f : MS.retimeLoop(f, ms);
    }

    const hasScreenLink = () => !!(max.demo || (max.cable && max.display));

    /** The GIF part. It does not depend on the switch, so it is drawn on every render, switch on or off. */
    function renderGif() {
      for (const b of gifFitSeg.children) b.setAttribute('aria-checked', b.dataset.gifFit === state.gifFit ? 'true' : 'false');
      gifFitSeg.style.setProperty('--i', Math.max(0, GIF_FITS.findIndex((o) => o.id === state.gifFit)));
      const g = state.gif;
      gifNameLine.textContent = state.gifBusy ? 'Reading the GIF…' : g ? gifName : 'No GIF chosen yet.';
      let info = '';
      let note = '';
      if (g && !state.gifBusy) {
        const n = g.frames.length;
        if (n === 1) info = `${g.width} × ${g.height}, one picture (not animated)`;
        else {
          info = `${n} frames, a ${(g.loopMs / 1000).toFixed(1)} s loop`;
          if (g.sourceFrames > n) info += `, thinned out from ${g.sourceFrames} frames`;
        }
      }
      if (state.sending) note = `Sending to the keyboard… ${state.sending.done} of ${state.sending.total}`;
      else if (state.gifNote) note = state.gifNote;
      else if (g && !state.gifBusy) {
        if (!hasScreenLink()) {
          if (max.cable) note = 'The keyboard’s screen interface was not found. Close AULA’s own software, then unplug and plug in the cable again.';
          else if (max.dongle) note = 'Wireless: the screen can only be reached over the USB-C cable.';
          else note = 'Plug in the USB-C cable to send it.';
        } else if (g.print === gate.lastPrint) note = 'This GIF is already on the keyboard’s screen.';
        else note = `Sending takes roughly ${Math.round(MS.estimateSeconds(g.frames.length))} seconds (an estimate), during which the keyboard shows its progress bar.`;
      }
      if (max.demo && !state.sending) note = note ? `${note} (Demo keyboard: sending is simulated.)` : 'Demo keyboard: sending is simulated, nothing reaches a keyboard.';
      gifInfoLine.textContent = info;
      gifNoteLine.textContent = note;
      gifSend.disabled = !g || state.gifBusy || !hasScreenLink() || !!state.sending || max.busy;
      gifPick.disabled = state.gifBusy || !!state.sending;
      if (g && alive) gifPlayer.play(g.frames, g.print);
      else if (!g) gifPlayer.clear();
      else gifPlayer.stop();
    }

    function render() {
      renderGif();
      onBtn.setAttribute('aria-checked', state.on ? 'true' : 'false');
      onBtn.disabled = !canShow() && !state.on; // where nothing can be read, it cannot be turned on
      body.hidden = !state.on;
      hint.textContent = !canShow() && !state.on ? 'Reading what is playing works on Windows only.' : ''; // no description: the line is only there to say why the switch is off-limits (an empty one takes no room)
      const idx = Math.max(0, STYLES.findIndex((o) => o.id === state.style));
      for (const b of styleSeg.children) b.setAttribute('aria-checked', b.dataset.coverStyle === state.style ? 'true' : 'false');
      styleSeg.style.setProperty('--i', idx);
      styleHint.textContent = state.style === 'vinyl' ? HINT_VINYL : HINT_SQUARE;
      renderSpeed();
      if (!state.on) return syncSpin();

      const t = state.track;
      let now;
      if (!canShow()) now = 'Reading what is playing works on Windows only.';
      else if (!t) now = 'Nothing is playing.';
      else now = `${t.title || 'Unknown title'}${t.artist ? ` · ${t.artist}` : ''}`;
      nowLine.textContent = now;

      let note = '';
      if (state.sending) note = `Sending to the keyboard… ${state.sending.done} of ${state.sending.total}`;
      else if (!canShow()) note = '';
      else if (!hasScreenLink()) {
        if (max.cable) note = 'The keyboard’s screen interface was not found. Close AULA’s own software, then unplug and plug in the cable again.';
        else if (max.dongle) note = 'Wireless: the screen can only be reached over the USB-C cable. The newest cover is sent when you plug it in; the screen keeps its picture while you are wireless.';
        else note = 'Plug in the USB-C cable to use the screen.';
      }
      else if (t && !t.cover) {
        const why = String(t.coverWhy || '');
        note = !why || why === 'none' ? 'Windows has no cover for this song (yet). Some players add it a few seconds late.' : `Windows has a cover for this song but it could not be read: ${why.slice(0, 160)}`;
      }
      else if (t && state.converting) note = 'Reading the cover…';
      else if (t && !state.frame && state.note) note = state.note;
      else if (gate.pending && gate.pending.print !== gate.lastPrint) {
        const w = gate.waitMs(Date.now());
        note = w > 1500 ? `The cover goes to the keyboard in about ${Math.ceil(w / 1000)} s.` : 'Sending next.';
      } else if (state.frame && state.frame.print === gate.lastPrint) note = 'This cover is already on the keyboard’s screen.';
      else if (state.note) note = state.note;
      if (max.demo && !state.sending) note = note ? `${note} (Demo keyboard: sending is simulated.)` : 'Demo keyboard: sending is simulated, nothing reaches a keyboard.';
      noteLine.textContent = note;

      sendBtn.disabled = !canShow() || !state.frame || !hasScreenLink() || !!state.sending || max.busy;
      drawPreview();
      syncSpin();
    }

    // ---- what is playing
    function onTrack(info) {
      real = info || null;
      return show(shown());
    }

    async function show(info) {
      if (!state.on) return;
      state.track = info || null;
      state.note = '';
      const seq = ++convertSeq;
      if (!info || !info.cover) {
        state.frame = null;
        gate.clear();
        render();
        return;
      }
      const style = state.style;
      if (state.frame && state.frame.key === info.key && state.frame.cover === info.cover && state.frame.style === style) return render();
      state.converting = true;
      render();
      try {
        const f = await buildFrame(style, info.cover);
        if (seq !== convertSeq || !state.on) return; // a newer song arrived (or it was turned off) while this one was being read
        state.frame = { key: info.key, cover: info.cover, style, ...f };
        gate.offer(f.print, Date.now());
      } catch (err) {
        if (seq !== convertSeq || !state.on) return;
        state.frame = null;
        gate.clear();
        state.note = `Windows gave a cover, but it is not a picture this app can read (${String((err && err.message) || err).slice(0, 100)}).`;
      }
      state.converting = false;
      render();
      tick(); // no waiting for the next second: a ready cover goes out now
    }

    // ---- sending
    async function send(manual) {
      if (speedTimer) commitSpeed(); // "Send now" while the slider has only just moved: the new speed goes with it
      const f = state.frame;
      if (!state.on || !f || state.sending || !hasScreenLink() || max.busy) return;
      const loop = f.frames || null; // the vinyl style goes as a loop of pictures, the square as one still
      state.sending = { done: 0, total: MS.chunksFor(loop ? loop.length : 1) };
      render();
      const r = await max.uploadScreen(loop || f.px, {
        onProgress: (done, total) => {
          state.sending = { done, total };
          render();
        },
      });
      state.sending = null;
      gate.tried(Date.now(), !!r.ok, f.print);
      if (r.ok) {
        if (!max.demo) save(); // what a real screen shows is remembered; the demo's sample is not
        if (manual) toast(max.demo ? 'Demo: the cover was “sent” (nothing reached a keyboard).' : 'Cover sent to the keyboard’s screen.', 'ok');
      } else {
        toast(r.error, 'bad', 8000);
      }
      render();
      tick(); // a newer cover may have arrived while this one was uploading: it goes next (after a failure the long wait holds it back)
    }

    function tick() {
      if (!state.on || state.sending || max.busy || speedTimer) return render(); // (while the slider is moving, the loop is not sent: it would go at the old speed)
      const print = gate.due(Date.now());
      if (print && state.frame && state.frame.print === print && hasScreenLink()) send(false);
      else render();
    }

    // ---- reading what is playing: only while the switch is on
    async function startReading() {
      if (reading || !alive || !state.on) return;
      reading = true;
      if (np) {
        off = np.onTrack(onTrack);
        try {
          const r = await np.start();
          state.supported = !!(r && r.supported);
          if (r && r.current) real = r.current;
        } catch (_) {
          state.supported = false;
        }
        if (!reading) return; // turned off while it was starting
      }
      timer = setInterval(tick, 1000);
      await show(shown()); // the demo keyboard's sample, or what is already playing
    }

    function stopReading() {
      const was = reading;
      reading = false;
      clearInterval(timer);
      timer = 0;
      if (off) off();
      off = null;
      convertSeq++;
      real = null;
      state.track = null;
      state.frame = null;
      state.converting = false;
      state.note = '';
      gate.clear();
      stopSpin();
      clearTimeout(speedTimer); // a speed that was waiting to be sent has nothing to go on (it is remembered; the next cover is drawn at it)
      speedTimer = 0;
      if (was && np) {
        try {
          np.stop();
        } catch (_) {
          /* already stopped */
        }
      }
    }

    function setOn(on) {
      state.on = !!on;
      save();
      if (state.on) startReading();
      else stopReading();
      render();
    }

    // ---- the custom GIF
    async function loadGif(file) {
      if (!file) return;
      state.gifNote = '';
      if (file.size > GIF_MAX_BYTES) {
        state.gifNote = `That file is ${(file.size / 1048576).toFixed(0)} MB; the most this reads is ${GIF_MAX_BYTES / 1048576} MB.`;
        return render();
      }
      try {
        gifBuf = await file.arrayBuffer();
      } catch (err) {
        state.gifNote = `The file could not be read (${String((err && err.message) || err).slice(0, 100)}).`;
        return render();
      }
      gifName = file.name || 'GIF';
      await buildGif();
    }

    /** Draws the chosen GIF for the screen (again, when Fill / Fit changed). */
    async function buildGif() {
      if (!gifBuf) return render();
      const seq = ++gifSeq;
      state.gifBusy = true;
      state.gifNote = '';
      render();
      try {
        const g = await gifToFrames(gifBuf, { fit: state.gifFit });
        if (seq !== gifSeq) return;
        state.gif = g;
      } catch (err) {
        if (seq !== gifSeq) return;
        state.gif = null;
        gifBuf = null;
        gifName = '';
        state.gifNote = `That file could not be used as a GIF: ${String((err && err.message) || err).slice(0, 120)}.`;
      }
      state.gifBusy = false;
      render();
    }

    function setGifFit(id) {
      if (!GIF_FITS.some((o) => o.id === id) || id === state.gifFit) return;
      state.gifFit = id;
      save();
      if (gifBuf) buildGif();
      else render();
    }

    async function sendGif() {
      const g = state.gif;
      if (!g || state.gifBusy || state.sending || !hasScreenLink() || max.busy) return;
      const loop = g.frames.length > 1 ? g.frames : null; // a GIF with one picture goes as a still
      state.sending = { done: 0, total: MS.chunksFor(g.frames.length) };
      render();
      const r = await max.uploadScreen(loop || g.frames[0].px, {
        onProgress: (done, total) => {
          state.sending = { done, total };
          render();
        },
      });
      state.sending = null;
      gate.tried(Date.now(), !!r.ok, g.print); // so the covers know this is on the screen, and keep their waits
      if (r.ok) {
        if (!max.demo) save();
        const hadCovers = state.on;
        if (hadCovers) setOn(false); // the next song's cover would replace the GIF
        const done = max.demo ? 'Demo: the GIF was “sent” (nothing reached a keyboard).' : 'GIF sent to the keyboard’s screen.';
        toast(hadCovers ? `${done} “Show the cover of what’s playing” was turned off, so the next song does not replace it.` : done, 'ok', hadCovers ? 7000 : undefined);
      } else {
        toast(r.error, 'bad', 8000);
      }
      render();
    }

    /** Square <-> Vinyl. The cover that is playing is redrawn in the new style and goes through the usual waits before it is sent. */
    function setStyle(id) {
      if (!STYLES.some((o) => o.id === id) || id === state.style) return;
      state.style = id;
      gate.minGapMs = gapFor(id);
      clearTimeout(speedTimer); // the new style's picture is drawn at the slider's speed anyway
      speedTimer = 0;
      save();
      if (reading && state.track) {
        state.frame = null; // the old style's picture must not be sent while the new one is being drawn
        gate.clear();
        show(state.track);
      } else render();
    }

    // ---- life: the card is on screen between start() and stop()
    async function start() {
      if (alive) return;
      alive = true;
      window.addEventListener('pointerup', letGoSpeed, true);
      window.addEventListener('pointercancel', letGoSpeed, true);
      if (np && np.current) {
        try {
          const r = await np.current(); // whether this computer can say what is playing, without starting to read it
          state.supported = !!(r && r.supported);
        } catch (_) {
          state.supported = false;
        }
      }
      render();
      if (state.on) await startReading();
    }

    function stop() {
      alive = false;
      window.removeEventListener('pointerup', letGoSpeed, true);
      window.removeEventListener('pointercancel', letGoSpeed, true);
      speedHeld = false;
      stopReading();
      gifPlayer.stop();
    }

    const unsub = [
      max.on('presence', () => {
        const want = shown();
        if (reading && (want ? want.key : '') !== (state.track ? state.track.key : '')) show(want);
        else render();
      }),
      max.on('busy', render),
    ];
    render();
    return {
      node: coverNode, // the "Screen cover" card
      coverNode,
      gifNode, // the "Custom GIF" card
      start,
      stop() {
        stop();
        unsub.forEach((u) => u());
      },
      setOn,
      setStyle,
      setSpeed,
      loadGif,
      setGifFit,
      sendGif,
      remember: save, // what the screen shows is kept for the next run (the screen editor calls it after its own upload)
      render,
      state,
      gate,
    };
  }

  window.AulaMaxScreenUI = { create, coverToFrame, coverToVinylFrames, gifToFrames };
})();
