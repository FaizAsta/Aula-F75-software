/*
 * The "What's new" window after an update. The main process decides whether it is owed (see prepareWhatsNew in main.js), reads
 * the text written on the GitHub release page of this version and hands over plain blocks (headings, paragraphs, lists); this
 * only draws them, with textContent so nothing in the notes can inject markup.
 */
(() => {
  'use strict';

  const host = window.aulaHost;
  const box = document.querySelector('#wn');
  if (!host || !host.whatsNew || !box) return; // a plain browser tab: nothing was updated

  const list = document.querySelector('#wnList');
  const ok = document.querySelector('#wnOk');
  const RETRY_AFTER = [15000, 60000, 180000]; // GitHub could not be reached: ask again a few times while the app is open

  function close() {
    if (box.hidden) return;
    box.hidden = true;
    host.whatsNewSeen();
  }

  function el(tag, text) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** A line of text with its bold, italic and code pieces. */
  function fill(parent, pieces) {
    for (const p of pieces) {
      if (p.t === 'b') parent.append(el('strong', p.s));
      else if (p.t === 'i') parent.append(el('em', p.s));
      else if (p.t === 'code') parent.append(el('code', p.s));
      else parent.append(document.createTextNode(p.s));
    }
  }

  function draw(info) {
    document.querySelector('#wnSub').textContent = `Now on version ${info.version}.`;
    list.textContent = '';
    list.append(el('h4', `What’s new in ${info.version}`));
    for (const b of info.blocks) {
      if (b.type === 'h') list.append(el('h5', b.text));
      else if (b.type === 'pre') list.append(el('pre', b.text));
      else if (b.type === 'p') {
        const p = el('p');
        fill(p, b.inline);
        list.append(p);
      } else if (b.type === 'ul' || b.type === 'ol') {
        const l = el(b.type);
        for (const item of b.items) {
          const li = el('li');
          if (item.depth) li.className = 'sub';
          fill(li, item.inline);
          l.append(li);
        }
        list.append(l);
      }
    }
  }

  ok.addEventListener('click', close);
  box.addEventListener('click', (e) => {
    if (e.target === box) close();
  });
  document.addEventListener('keydown', (e) => {
    if (!box.hidden && (e.key === 'Escape' || e.key === 'Enter')) {
      e.preventDefault();
      close();
    }
  });

  function ask(attempt) {
    host
      .whatsNew()
      .then((info) => {
        if (info && info.retry) {
          if (attempt < RETRY_AFTER.length) setTimeout(() => ask(attempt + 1), RETRY_AFTER[attempt]);
          return;
        }
        if (!info || !Array.isArray(info.blocks) || !info.blocks.length) return;
        draw(info);
        box.hidden = false;
        ok.focus();
      })
      .catch(() => {});
  }
  ask(0);
})();
