/*
 * "What's new" after an update. The text is the description written on the GitHub release page of the version that is really
 * installed (release v<version>), fetched by the main process (see fetchReleaseNotes in updater.js), so nothing about a release is
 * written inside the app. This file turns that Markdown into plain blocks the page draws with textContent, so nothing in the
 * notes can inject markup. Pure functions, so the main process and the tests share them.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AulaWhatsNew = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  /** [major, minor, patch] of "1.4.5" (a leading "v" and anything after a "-" are ignored). Missing parts are 0. */
  const parts = (v) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0)
      .concat([0, 0, 0])
      .slice(0, 3);

  /** 1 when a is newer than b, -1 when older, 0 when the same. */
  function compare(a, b) {
    const x = parts(a);
    const y = parts(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
    return 0;
  }

  /**
   * The release body without its own first line "## What's new in <version>" (the workflow writes that line, and the window draws
   * its own title), so only what was written under it is left.
   */
  function stripTitle(md, version) {
    const lines = String(md || '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
    let i = 0;
    while (i < lines.length && !lines[i].trim()) i++;
    const m = i < lines.length && /^#{1,6}\s+(.*)$/.exec(lines[i].trim());
    if (m && /what['\u2019]?s\s+new/i.test(m[1]) && (!version || m[1].includes(String(version).replace(/^v/i, '')))) i++;
    return lines.slice(i).join('\n').trim();
  }

  /** Inline Markdown as pieces: [{ t: 'text' | 'b' | 'i' | 'code', s }]. Links keep their words, images and HTML tags are dropped. */
  function inline(text) {
    const clean = String(text || '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<\/?[A-Za-z][^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const out = [];
    const re = /\*\*([^*]+?)\*\*|`([^`]+)`|\*([^*\s](?:[^*]*[^*\s])?)\*/g;
    let last = 0;
    let m;
    while ((m = re.exec(clean))) {
      if (m.index > last) out.push({ t: 'text', s: clean.slice(last, m.index) });
      if (m[1] !== undefined) out.push({ t: 'b', s: m[1] });
      else if (m[2] !== undefined) out.push({ t: 'code', s: m[2] });
      else out.push({ t: 'i', s: m[3] });
      last = re.lastIndex;
    }
    if (last < clean.length) out.push({ t: 'text', s: clean.slice(last) });
    return out;
  }

  const MAX_BLOCKS = 200;

  /**
   * Release notes (Markdown) as blocks the page can draw:
   *   { type: 'h', text }                  a heading of any level
   *   { type: 'p', inline: [...] }         a paragraph
   *   { type: 'ul' | 'ol', items: [{ depth, inline }] }   a list (depth 0, or 1 for an indented item)
   *   { type: 'pre', text }                a fenced code block
   * Tables, rules and anything else that is not text are left out; HTML comments are ignored.
   */
  function blocks(md) {
    const text = String(md || '').replace(/<!--[\s\S]*?-->/g, '');
    const out = [];
    let para = [];
    let list = null;
    let fence = null;
    const endPara = () => {
      if (para.length) {
        const pieces = inline(para.join(' '));
        if (pieces.length) out.push({ type: 'p', inline: pieces });
      }
      para = [];
    };
    const endList = () => {
      list = null;
    };
    for (const raw of text.split(/\r?\n/)) {
      if (fence) {
        if (/^\s*```/.test(raw)) {
          if (fence.lines.length) out.push({ type: 'pre', text: fence.lines.join('\n') });
          fence = null;
        } else fence.lines.push(raw);
        continue;
      }
      const line = raw.replace(/\s+$/, '');
      if (/^\s*```/.test(line)) {
        endPara();
        endList();
        fence = { lines: [] };
        continue;
      }
      if (!line.trim()) {
        endPara();
        endList();
        continue;
      }
      const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) {
        endPara();
        endList();
        const t = inline(h[2]).map((x) => x.s).join('');
        if (t) out.push({ type: 'h', text: t });
        continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line) || /^\s*\|/.test(line)) {
        endPara();
        endList();
        continue; // a rule or a table row
      }
      if (/^\s*([-*+]|\d+[.)])$/.test(line)) continue; // an empty bullet
      const b = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (b) {
        endPara();
        const type = /\d/.test(b[2]) ? 'ol' : 'ul';
        if (!list || list.type !== type) {
          list = { type, items: [] };
          out.push(list);
        }
        const raw = b[3].replace(/^\[[ xX]\]\s+/, '').trim();
        if (raw) list.items.push({ depth: b[1].replace(/\t/g, '  ').length >= 2 ? 1 : 0, raw });
        continue;
      }
      if (list && /^\s+\S/.test(line) && list.items.length) {
        // the next line of the same bullet
        list.items[list.items.length - 1].raw += ' ' + line.trim().replace(/^>\s?/, '');
        continue;
      }
      endList();
      para.push(line.trim().replace(/^>\s?/, ''));
    }
    if (fence && fence.lines.length) out.push({ type: 'pre', text: fence.lines.join('\n') });
    endPara();
    for (const x of out) if (x.items) x.items = x.items.map((it) => ({ depth: it.depth, inline: inline(it.raw) })).filter((it) => it.inline.length);
    return out.filter((x) => !x.items || x.items.length).slice(0, MAX_BLOCKS);
  }

  /**
   * What to do at start-up. `prev` is the version that last ran (null if never recorded), `current` the running one, and
   * `hadData` whether the app already has saved data (so a null `prev` is an update from a version that did not record it,
   * not a first install).
   * Returns { show, from, record }: show the dialog, from which version, and whether to record `current` right now.
   */
  function decide(prev, current, hadData) {
    if (prev && compare(prev, current) === 0) return { show: false, from: null, record: false };
    if (!prev) return hadData ? { show: true, from: null, record: false } : { show: false, from: null, record: true };
    if (compare(current, prev) > 0) return { show: true, from: prev, record: false };
    return { show: false, from: null, record: true }; // an older version than the last one that ran: nothing to announce
  }

  return { compare, stripTitle, inline, blocks, decide };
});
