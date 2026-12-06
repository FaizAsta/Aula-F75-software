/*
 * Settings, debugging, "Traffic recorder": the switches, the official AULA driver window, the capture files and a look at the last lines.
 * The recording itself is capture.js (loaded before the app) and the main process; this file is only the screen for it.
 *
 * While the official driver window is open this app lets go of the keyboard (the F75 session and the Max / HE sessions stop
 * looking and disconnect) and takes it back when the window is closed. Two programs talking to the same keyboard would each
 * receive the other's answers, which the official driver does not expect and which would also muddy the recording.
 */
(() => {
  'use strict';
  const C = window.AulaCapture;
  const $ = (s) => document.querySelector(s);
  if (!C || window.AULA_PREVIEW || !$('#capSection')) return;

  const A = () => window.aulaApp || null;
  const toast = (m, kind, ms) => {
    const a = A();
    if (a && a.toast) a.toast(m, kind, ms);
  };

  const sw = $('#swCap');
  const swPassive = $('#swCapPassive');
  const btnOfficial = $('#capOfficial');
  const info = $('#capInfo');
  const live = $('#capLive');
  const tailBox = $('#capTail');
  const tailInfo = $('#capTailInfo');
  const OPEN_TEXT = 'Open official driver and record';
  const CLOSE_TEXT = 'Close official driver';

  const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n || 0} B`);

  // ---------------------------------------------------------------- the screen follows the recorder

  function paint() {
    const s = C.state;
    sw.setAttribute('aria-checked', s.on ? 'true' : 'false');
    swPassive.setAttribute('aria-checked', s.passive ? 'true' : 'false');
    swPassive.disabled = !s.on || !C.hasHost;
    btnOfficial.textContent = s.official ? CLOSE_TEXT : OPEN_TEXT;
    btnOfficial.disabled = !C.hasHost;
    for (const id of ['#capFolder', '#capCopy', '#capClear']) $(id).disabled = !C.hasHost;
    info.textContent = '';
    const line = (text, cls) => {
      const e = document.createElement('span');
      e.textContent = text;
      if (cls) e.className = cls;
      info.append(e);
      info.append(document.createElement('br'));
    };
    if (!C.hasHost) {
      line('The desktop app writes the recording to a file. In a browser tab only the last records are kept in memory, and the official driver window is not available.');
      return;
    }
    line(s.on ? 'Recording is on' : 'Recording is off', s.on ? 'cap-on' : 'cap-off');
    if (s.official) line('The official driver is open');
    if (s.file) {
      const f = document.createElement('span');
      f.className = 'cap-file';
      f.textContent = `${String(s.file).split(/[\\/]/).pop()}  ${size(s.bytes)}${s.files > 1 ? `  (${s.files} files, ${size(s.total)})` : ''}`;
      f.title = s.folder || '';
      info.append(f);
    }
    if (s.error) {
      info.append(document.createElement('br'));
      line('Could not write the recording:', 'cap-bad');
      const e = document.createElement('span');
      e.className = 'cap-file';
      e.textContent = String(s.error);
      info.append(e);
    }
  }
  C.onChange(paint);

  // ---------------------------------------------------------------- buttons

  sw.addEventListener('click', async () => {
    await C.set({ on: !C.state.on });
    toast(C.state.on ? 'Recording is on' : 'Recording is off', 'info');
  });
  swPassive.addEventListener('click', () => C.set({ passive: !C.state.passive }));

  $('#capFolder').addEventListener('click', async () => {
    if (!(await C.openFolder())) toast('Could not open the folder.', 'warn');
  });
  $('#capCopy').addEventListener('click', async () => {
    if (await C.saveCopy()) toast('Copy saved.', 'ok');
  });
  $('#capClear').addEventListener('click', async () => {
    const n = await C.clearOld();
    toast(n ? 'Older captures deleted.' : 'There are no older captures to delete.', 'info');
    C.refresh();
  });

  // ---------------------------------------------------------------- the last lines

  let tailBusy = false;
  async function showTail() {
    if (tailBusy) return;
    tailBusy = true;
    try {
      const text = await C.tail(300);
      const stick = tailBox.scrollTop + tailBox.clientHeight >= tailBox.scrollHeight - 24;
      tailBox.textContent = text || '';
      tailInfo.textContent = text ? '' : 'Nothing recorded yet.';
      if (stick) tailBox.scrollTop = tailBox.scrollHeight;
    } finally {
      tailBusy = false;
    }
  }
  $('#capRefresh').addEventListener('click', showTail);
  let tailTimer = null;
  live.addEventListener('toggle', () => {
    clearInterval(tailTimer);
    tailTimer = null;
    if (!live.open) return;
    showTail().then(() => {
      tailBox.scrollTop = tailBox.scrollHeight;
    });
    tailTimer = setInterval(() => {
      if (document.visibilityState === 'visible') showTail();
    }, 2000); // only while the lines are on screen
  });

  // ---------------------------------------------------------------- the official driver window

  let paused = false;

  /** This app lets go of the keyboard while the official driver uses it, and takes it back afterwards. */
  function pauseOwnLink() {
    const a = A();
    if (!a || paused) return;
    paused = true;
    try {
      a.session.unwatch();
      a.session.disconnect('Paused while the official AULA driver is open');
    } catch (_) {
      /* nothing to let go of */
    }
    try {
      if (a.max) {
        a.max.stop();
        a.max.leave();
      }
    } catch (_) {
      /* same */
    }
    C.note('Aula Control let go of the keyboard while the official driver window is open', 'host');
  }

  function resumeOwnLink() {
    const a = A();
    if (!a || !paused) return;
    paused = false;
    try {
      a.session.watch({ intervalMs: 3000, firstMs: 600 });
      a.session.nudge();
    } catch (_) {
      /* the next focus brings it back */
    }
    try {
      if (a.max) a.max.watch();
    } catch (_) {
      /* same */
    }
    C.note('Aula Control is looking for the keyboard again', 'host');
  }

  let lastOfficial = C.state.official;
  C.onChange(() => {
    const now = !!C.state.official;
    if (now === lastOfficial) return;
    lastOfficial = now;
    if (now) {
      pauseOwnLink();
      toast('The official driver is open. Aula Control let go of the keyboard until you close it.', 'info', 7000);
    } else {
      resumeOwnLink();
      toast('The official driver is closed. Aula Control is back on the keyboard.', 'info');
    }
  });

  btnOfficial.addEventListener('click', async () => {
    if (C.state.official) {
      C.closeOfficial();
      return;
    }
    const a = A();
    if (a && a.prefs && a.prefs.demo) return toast('Turn the demo keyboard off first.', 'warn');
    const r = await C.openOfficial();
    if (!r || !r.ok) toast('Could not open the official driver window.', 'bad');
  });

  // ---------------------------------------------------------------- the engine's remarks go into the capture

  function attach() {
    const a = A();
    if (!a) return false;
    C.attachSession(a.session, 'F75 session');
    if (a.max && a.max.sessions) a.max.sessions.forEach((s, i) => C.attachSession(s, `${(a.max.families && a.max.families[i]) || 'max'} session`));
    return true;
  }
  if (!attach()) window.addEventListener('load', attach, { once: true });

  // What this screen adds to the compatibility report: where the recording is and its last lines.
  C.reportText = async (n = 200) => {
    const s = C.state;
    const lines = ['', 'Traffic recorder:', `  recording: ${s.on ? 'on' : 'off'}${s.passive ? ', listening on the other AULA interfaces' : ''}`];
    if (s.file) lines.push(`  file: ${s.file}`);
    const text = await C.tail(n).catch(() => '');
    lines.push(text ? `  last ${n} lines:` : '  (nothing recorded yet)');
    if (text) lines.push(...text.split('\n').map((l) => `    ${l}`));
    return lines.join('\n');
  };

  C.refresh().then(paint);
  paint();
})();
