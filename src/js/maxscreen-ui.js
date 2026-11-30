/*
 * The F75 Max's "Screen cover" card (Keyboard section). One switch turns the whole thing on or off:
 *   - Off (the default): nothing is read from the computer, nothing is sent to the keyboard, its screen is left alone.
 *   - On: it reads what the computer is playing, shows the cover exactly as it will look on the keyboard's 128 x 128 screen, and
 *     sends it by itself when the cover changes (plus a "Send now" button for when waiting is not wanted).
 * The choice is remembered between runs.
 *
 * The picture reaches the keyboard through MaxSession.uploadScreen (max.js). Every upload rewrites the screen's flash and makes the
 * keyboard show its own progress bar for a couple of seconds, so the automatic mode is deliberately slow: see CoverGate in
 * maxscreen.js (the cover must stay for a few seconds, at most one upload a minute, and a picture already on the screen is not sent
 * again).
 */
(function () {
  'use strict';

  const MS = window.AulaMaxScreen;
  if (!MS) return;

  const STORE_KEY = 'aula.max.screen.v1';
  const SETTLE_MS = 6000;
  const MIN_GAP_MS = 60000;

  /** base64 of a picture file -> 128 x 128 RGB565, the cover filled and centred on black. Resolves { px, rgba }. */
  async function coverToFrame(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([bytes]));
    try {
      const size = MS.WIDTH;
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
      const out = document.createElement('canvas');
      out.width = size;
      out.height = size;
      const g = out.getContext('2d', { willReadFrequently: true });
      g.fillStyle = '#000';
      g.fillRect(0, 0, size, size);
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, (size - dw) / 2, (size - dh) / 2, dw, dh);
      const px = MS.rgbaToRgb565(g.getImageData(0, 0, size, size).data);
      return { px, print: MS.fingerprint(px) };
    } finally {
      if (bmp.close) bmp.close();
    }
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
      supported: !!np, // becomes false when the main process says this is not Windows
      track: null, // { key, title, artist, album, app, playing, cover, coverWhy }
      frame: null, // { key, px, print } of the current cover
      converting: false, // a cover is being turned into the screen's picture
      sending: null, // { done, total } while an upload is on the wire
      note: '',
    };
    const gate = new MS.CoverGate({ settleMs: SETTLE_MS, minGapMs: MIN_GAP_MS, lastPrint: typeof saved.lastPrint === 'string' ? saved.lastPrint : '' });
    let timer = 0;
    let off = null;
    let alive = false; // the card is on screen (the family is open)
    let reading = false; // the media reader is running: only while it is on
    let convertSeq = 0;
    let real = null; // what the computer's media session says is playing
    const shown = () => real || (max.demo ? demoInfo() : null); // the demo keyboard plays its sample when nothing real does
    const canShow = () => state.supported || !!max.demo;

    const save = () => {
      try {
        if (storage) storage.setItem(STORE_KEY, JSON.stringify({ on: state.on, lastPrint: gate.lastPrint }));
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
    const body = el('div', { class: 'field', id: 'mxCoverBody' },
      el('div', { class: 'mx-cover-row' }, preview, el('div', { class: 'mx-cover-text' }, nowLine, noteLine)),
      el('div', { class: 'btn-row' }, sendBtn));

    const node = el('div', { class: 'group', id: 'mxCoverCard' },
      el('div', { class: 'field' },
        el('div', { class: 'field-head' }, el('h3', { text: 'Screen cover' }), el('span', { class: 'exp-badge', text: 'Experimental' })),
        el('div', { class: 'row' }, el('span', { class: 'grow fh-label', text: 'Show the cover of what’s playing' }), onBtn),
        hint),
      body);

    const HINT_OFF = 'Off: the keyboard’s screen works as it normally does. Nothing is read from this computer and nothing is sent to the keyboard.';
    const HINT_ON = 'On: when a song’s cover changes it is sent to the keyboard’s screen. Every upload rewrites the screen’s memory and the keyboard shows its own progress bar for a couple of seconds, so this waits until a song has played for a few seconds, sends at most one cover a minute, and skips a cover that is already on the screen. Needs the USB-C cable and Windows. Close AULA’s own software first. Turning this off stops sending; the last cover stays on the keyboard.';

    // ---- drawing
    function drawPreview() {
      const g = preview.getContext('2d');
      g.fillStyle = '#000';
      g.fillRect(0, 0, MS.WIDTH, MS.HEIGHT);
      if (!state.frame) return;
      g.putImageData(new ImageData(MS.rgb565ToRgba(state.frame.px), MS.WIDTH, MS.HEIGHT), 0, 0); // the picture after the screen's colour depth, as the keyboard will show it
    }

    const hasScreenLink = () => !!(max.demo || (max.cable && max.display));

    function render() {
      onBtn.setAttribute('aria-checked', state.on ? 'true' : 'false');
      onBtn.disabled = !canShow() && !state.on; // where nothing can be read, it cannot be turned on
      body.hidden = !state.on;
      hint.textContent = !canShow() && !state.on ? 'Reading what is playing works on Windows only.' : state.on ? HINT_ON : HINT_OFF;
      if (!state.on) return;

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
      if (state.frame && state.frame.key === info.key && state.frame.cover === info.cover) return render();
      state.converting = true;
      render();
      try {
        const f = await coverToFrame(info.cover);
        if (seq !== convertSeq || !state.on) return; // a newer song arrived (or it was turned off) while this one was being read
        state.frame = { key: info.key, cover: info.cover, ...f };
        gate.offer(f.print, Date.now());
      } catch (err) {
        if (seq !== convertSeq || !state.on) return;
        state.frame = null;
        gate.clear();
        state.note = `Windows gave a cover, but it is not a picture this app can read (${String((err && err.message) || err).slice(0, 100)}).`;
      }
      state.converting = false;
      render();
    }

    // ---- sending
    async function send(manual) {
      const f = state.frame;
      if (!state.on || !f || state.sending || !hasScreenLink() || max.busy) return;
      state.sending = { done: 0, total: 9 };
      render();
      const r = await max.uploadScreen(f.px, {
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
    }

    function tick() {
      if (!state.on || state.sending || max.busy) return render();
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

    // ---- life: the card is on screen between start() and stop()
    async function start() {
      if (alive) return;
      alive = true;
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
      stopReading();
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
      node,
      start,
      stop() {
        stop();
        unsub.forEach((u) => u());
      },
      setOn,
      render,
      state,
      gate,
    };
  }

  window.AulaMaxScreenUI = { create, coverToFrame };
})();
