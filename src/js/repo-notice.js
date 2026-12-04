/*
 * The notice about the repository rename: a button beside the app name in the header opens a small dialog that says the
 * github.com repository is going to be renamed to aula-control, so automatic updates may break once and that one version has to
 * be downloaded by hand. It shows and hides the dialog written in index.html and opens its two links (by id, see support-links.js);
 * nothing is saved and nothing is sent.
 */
(() => {
  'use strict';

  const btn = document.querySelector('#repoWarnBtn');
  const box = document.querySelector('#repoWarn');
  const ok = document.querySelector('#repoWarnOk');
  if (!btn || !box || !ok) return;

  function open() {
    box.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    ok.focus();
  }

  function close() {
    if (box.hidden) return;
    box.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    btn.focus();
  }

  /** Opens one of the two repository links in the browser. The page only sends an id; the address comes from support-links.js. */
  async function openLink(id) {
    const host = window.aulaHost;
    let done = false;
    if (host && typeof host.openSupport === 'function') {
      try {
        done = await host.openSupport(id);
      } catch (_) {
        done = false;
      }
    } else {
      // A plain browser tab (no desktop app around the page): let the browser open it.
      const Links = window.AulaSupportLinks;
      const l = Links && Links.find(id);
      if (l) {
        const w = window.open(l.url, '_blank'); // not the 'noopener' feature: it makes window.open answer null even when the tab opened
        if (w) w.opener = null;
        done = !!w;
      }
    }
    if (!done) {
      const toast = window.aulaApp && window.aulaApp.toast;
      if (toast) toast('Could not open that link. Check that a browser or mail app is set up on this computer.', 'warn');
    }
  }

  btn.addEventListener('click', open);
  ok.addEventListener('click', close);
  box.addEventListener('click', (e) => {
    if (e.target === box) {
      close(); // a click on the dim area round the card
      return;
    }
    const link = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-link]') : null;
    if (link) openLink(link.dataset.link);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !box.hidden) {
      e.preventDefault();
      close();
    }
  });
})();
