/*
 * Languages: English, Russian (Русский), Arabic (العربية).
 *
 * How it works. The app is written in English, and every piece of text in it (the page, the toasts, the labels the code draws)
 * is English. This file translates what is on screen instead of rewriting every place that makes text:
 *
 *   - Each language has a dictionary in js/i18n-ru.js and js/i18n-ar.js: { 'English text': 'Translation' }.
 *     A key with {name} holes is a pattern for text that has a number or a name inside it:
 *     '{#n} levels' matches '12 levels' ({#n} only takes a number, {%c} only a #rrggbb colour, {name} any text). A value can be a function (vars) => string, for plurals.
 *   - Every text node and every title / aria-label / placeholder / alt on the page is looked up. A MutationObserver does the same for
 *     anything the app draws later, so toasts, status lines and menus are covered without touching the code that makes them.
 *   - The English original of each node is remembered, so switching language (or back to English) always starts from it.
 *   - Text that has no entry stays English. Nothing is ever hidden or broken by a missing translation.
 *
 * The choice is saved under "aula.lang" in the same place as the other settings (the desktop app's data file, or localStorage in a
 * browser tab) and applied before the first paint: <html lang> and <html dir> are set here, and Arabic switches the page to
 * right-to-left (css/i18n.css keeps the keyboard picture, sliders and tab bars left-to-right).
 *
 * To add a language: add it to LANGS, add js/i18n-<code>.js that calls AulaI18n.add('<code>', {...}), and load it in index.html.
 */
(() => {
  'use strict';

  const KEY = 'aula.lang';
  const LANGS = [
    { code: 'en', name: 'English', dir: 'ltr' },
    { code: 'ru', name: 'Русский', dir: 'ltr' },
    { code: 'ar', name: 'العربية', dir: 'rtl' },
  ];
  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];
  const SKIP = new Set(['script', 'style', 'textarea', 'code', 'pre', 'noscript']);

  const host = window.aulaHost;
  const preview = window.AULA_PREVIEW || null;
  const known = (c) => LANGS.some((l) => l.code === c);
  const info = (c) => LANGS.find((l) => l.code === c) || LANGS[0];

  // ---------------------------------------------------------------- saved choice
  let explicit = null; // the language somebody chose and saved (null when nobody ever did: the first-start question asks, js/langpick.js)
  function readSaved() {
    // The small live pictures on the "Which UI do you want to use?" cards are this app in an iframe: they show the language they were given.
    if (preview) return known(preview.lang) ? preview.lang : 'en';
    let raw = null;
    try {
      if (host && host.loadMemory) raw = (host.loadMemory() || {})[KEY] ?? null;
    } catch (_) {
      raw = null;
    }
    if (raw == null) {
      try {
        raw = localStorage.getItem(KEY);
      } catch (_) {
        raw = null;
      }
    }
    explicit = known(raw) ? raw : null;
    return known(raw) ? raw : 'en';
  }

  function save(code) {
    if (preview) return;
    explicit = code;
    try {
      if (host && host.setMemory) host.setMemory(KEY, code);
    } catch (_) {
      /* not remembered: the choice still applies for this run */
    }
    try {
      localStorage.setItem(KEY, code);
    } catch (_) {
      /* no localStorage */
    }
  }

  // ---------------------------------------------------------------- dictionaries
  const raw = {}; // code -> the dictionary object as registered
  const compiled = {}; // code -> { exact: Map, pats: [{ re, names, value, weight }] }

  function compile(dict) {
    const exact = new Map();
    const pats = [];
    for (const [k, v] of Object.entries(dict)) {
      if (/\{[#%]?\w+\}/.test(k)) {
        const names = [];
        const src = k
          .replace(/[.*+?^$()|[\]\\]/g, '\\$&')
          .replace(/\{([#%]?)(\w+)\}/g, (_, kind, n) => {
            names.push(n);
            return kind === '#' ? '(\\d+(?:[.,]\\d+)?)' : kind === '%' ? '(#[0-9a-fA-F]{6})' : '(.+?)';
          });
        pats.push({ re: new RegExp(`^${src}$`, 's'), names, value: v, weight: k.replace(/\{[#%]?\w+\}/g, '').length });
      } else {
        exact.set(k, v);
      }
    }
    pats.sort((a, b) => b.weight - a.weight); // the most specific pattern first
    return { exact, pats };
  }

  // Plural helpers for the dictionaries. ru: one / few / many. ar: one / two / few (3 to 10) / many (11 and up).
  const plural = {
    ru(n, one, few, many) {
      const a = Math.abs(n) % 100;
      const b = a % 10;
      if (a > 10 && a < 20) return many;
      if (b === 1) return one;
      if (b >= 2 && b <= 4) return few;
      return many;
    },
    ar(n, one, two, few, many) {
      const a = Math.abs(n);
      if (a === 1) return one;
      if (a === 2) return two;
      const r = a % 100;
      if (r >= 3 && r <= 10) return few;
      return many;
    },
  };

  let lang = readSaved();
  let cache = new Map();

  function table() {
    if (lang === 'en') return null;
    if (!compiled[lang] && raw[lang]) compiled[lang] = compile(raw[lang]);
    return compiled[lang] || null;
  }

  function fill(value, vars, rawVars) {
    if (typeof value === 'function') {
      const r = value(vars, rawVars);
      return r == null ? null : String(r); // a function can decline, and the next pattern is tried
    }
    return value.replace(/\{(\w+)\}/g, (_, n) => (n in vars ? vars[n] : `{${n}}`));
  }

  // The translation of one trimmed, single-spaced piece of text, or undefined.
  function lookup(core, tb, sentences) {
    const hit = tb.exact.get(core);
    if (hit !== undefined) return typeof hit === 'function' ? String(hit({}, {})) : hit;
    for (const p of tb.pats) {
      const m = p.re.exec(core);
      if (!m) continue;
      const vars = {};
      const rawVars = {};
      p.names.forEach((n, i) => {
        rawVars[n] = m[i + 1];
        const inner = m[i + 1].length < core.length ? lookup(m[i + 1], tb, false) : undefined;
        vars[n] = inner === undefined ? m[i + 1] : inner;
      });
      const r = fill(p.value, vars, rawVars);
      if (r !== null) return r;
    }
    if (sentences) {
      // A message the code built from several known sentences: translate each one that has an entry.
      const parts = core.split(/(?<=[.!?])\s+/);
      if (parts.length > 1) {
        let any = false;
        const out = parts.map((s) => {
          const r = lookup(s, tb, false);
          if (r !== undefined) any = true;
          return r === undefined ? s : r;
        });
        if (any) return out.join(' ');
      }
    }
    return undefined;
  }

  /**
   * The current language's text for an English string; the string itself when there is no entry.
   * `ctx` (from a data-i18n-ctx attribute on the element or an ancestor) picks a different translation for the same English word:
   * the entry 'splash:Start' wins over 'Start' inside an element marked data-i18n-ctx="splash".
   */
  function t(str, ctx) {
    if (typeof str !== 'string' || lang === 'en') return str;
    const tb = table();
    if (!tb) return str;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(str);
    const core = m[2].replace(/\s+/g, ' ');
    if (!core || !/\p{L}/u.test(core)) return str;
    const ck = ctx ? `${ctx}\u0000${core}` : core;
    let out = cache.get(ck);
    if (out === undefined) {
      let r = ctx ? tb.exact.get(`${ctx}:${core}`) : undefined;
      if (r === undefined) r = lookup(core, tb, true);
      out = r === undefined ? null : r;
      if (cache.size > 4000) cache.clear();
      cache.set(ck, out);
    }
    return out === null ? str : m[1] + out + m[3];
  }

  const ctxOf = (node) => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    const host = el && el.closest ? el.closest('[data-i18n-ctx]') : null;
    return host ? host.getAttribute('data-i18n-ctx') : undefined;
  };

  // ---------------------------------------------------------------- the page
  const textRec = new WeakMap(); // Text -> { src: English, out: what is shown now }
  const attrRec = new WeakMap(); // Element -> { name: { src, out } }
  let observer = null;
  let rooted = false;

  function doText(node, relang) {
    const rec = textRec.get(node);
    if (rec && !relang && node.data === rec.out) return; // our own write, or unchanged
    const src = rec && relang ? rec.src : node.data;
    const out = t(src, ctxOf(node));
    textRec.set(node, { src, out });
    if (node.data !== out) node.data = out;
  }

  function doAttrs(el, relang) {
    for (const name of ATTRS) {
      if (!el.hasAttribute(name)) continue;
      let recs = attrRec.get(el);
      const cur = el.getAttribute(name);
      const rec = recs && recs[name];
      if (rec && !relang && cur === rec.out) continue;
      const src = rec && relang ? rec.src : cur;
      const out = t(src, ctxOf(el));
      if (!recs) attrRec.set(el, (recs = {}));
      recs[name] = { src, out };
      if (cur !== out) el.setAttribute(name, out);
    }
  }

  function walk(root, relang) {
    if (root.nodeType === 3) return doText(root, relang);
    if (root.nodeType !== 1 || SKIP.has(root.localName)) return;
    doAttrs(root, relang);
    const w = document.createTreeWalker(root, 5, {
      acceptNode: (n) => (n.nodeType === 1 && SKIP.has(n.localName) ? 2 : 1),
    });
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 3) doText(n, relang);
      else doAttrs(n, relang);
    }
  }

  function translatePage(relang) {
    if (observer) observer.disconnect();
    try {
      if (document.title !== undefined) {
        const tt = document.querySelector('title');
        if (tt && tt.firstChild) doText(tt.firstChild, relang);
      }
      if (document.body) walk(document.body, relang);
    } finally {
      if (observer) observeNow();
    }
  }

  function observeNow() {
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  function onMutations(list) {
    if (lang === 'en' && !hasRecs) return;
    observer.disconnect();
    try {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach((n) => walk(n, false));
        else if (m.type === 'characterData') doText(m.target, false);
        else if (m.type === 'attributes') doAttrs(m.target, false);
      }
    } finally {
      observeNow();
    }
  }

  let hasRecs = false; // true once any node was looked at in a non-English language (so English can still be restored)

  function startObserving() {
    if (rooted || !document.body) return;
    rooted = true;
    observer = new MutationObserver(onMutations);
    observeNow();
  }

  // ---------------------------------------------------------------- html lang / dir
  function applyRoot() {
    const l = info(lang);
    const root = document.documentElement;
    root.setAttribute('lang', l.code);
    root.setAttribute('dir', l.dir);
    root.classList.toggle('rtl', l.dir === 'rtl');
    root.dataset.lang = l.code;
  }

  const listeners = [];

  function set(code, opts) {
    if (!known(code)) code = 'en';
    const changed = code !== lang;
    lang = code;
    cache = new Map();
    if (!(opts && opts.silent)) save(code);
    applyRoot();
    hasRecs = true;
    translatePage(true);
    if (changed) for (const fn of listeners.slice()) {
      try {
        fn(lang);
      } catch (_) {
        /* a listener must not break the others */
      }
    }
  }

  function add(code, dict) {
    raw[code] = Object.assign(raw[code] || {}, dict);
    delete compiled[code];
    cache = new Map();
    // A dictionary that arrives after the page was translated: translate again with it.
    if (code === lang && rooted) translatePage(true);
  }

  window.AulaI18n = {
    LANGS,
    plural,
    add,
    t,
    set,
    get lang() {
      return lang;
    },
    /** The language somebody chose and saved (Settings, or the first-start question), or null when nobody ever did. `set(code, { silent: true })` only tries one on. */
    get saved() {
      return explicit;
    },
    get dir() {
      return info(lang).dir;
    },
    /** For toLocaleDateString and friends: [] (the computer's own format) in English, else the language, with Latin digits. */
    get locale() {
      return lang === 'en' ? [] : lang === 'ar' ? 'ar-u-nu-latn' : lang;
    },
    onChange(fn) {
      listeners.push(fn);
    },
  };

  // Before the first paint: the direction and language of the page.
  applyRoot();

  // The dictionaries are loaded by the scripts after this one; the page is translated once it is all there.
  const start = () => {
    startObserving();
    if (lang !== 'en') {
      hasRecs = true;
      translatePage(true);
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
  // Late scripts (app.js draws most of the screen when it starts) are caught by the observer; one more pass at load covers the rest.
  window.addEventListener('load', () => {
    if (lang !== 'en') translatePage(false);
  });
})();
