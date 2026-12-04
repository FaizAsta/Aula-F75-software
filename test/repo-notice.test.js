'use strict';
// The header notice about the repository rename: a button beside the app name that opens a dialog and a "Got it" that closes it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('index.html has the notice button next to the brand, the dialog, and loads the script', () => {
  const html = read('src/index.html');
  assert.match(html, /<div class="brand-wrap">[\s\S]*id="brand"[\s\S]*id="repoWarnBtn"[\s\S]*<\/div>\s*\n\s*<nav class="tabs"/, 'the button sits beside the brand, before the tabs');
  assert.match(html, /id="repoWarn" hidden role="dialog" aria-modal="true"/);
  assert.match(html, /We are going to rename the github\.com repository from Aula-F75-software to Aula-Control\./);
  assert.match(html, /For now the repository keeps its old link\. In a few days it will change to the new one\./);
  assert.match(html, /data-link="repo-current">github\.com\/FaizAsta\/Aula-F75-software</);
  assert.match(html, /data-link="repo-new">github\.com\/FaizAsta\/Aula-Control</);
  assert.match(html, /js\/repo-notice\.js/);
  assert.doesNotMatch(read('src/js/repo-notice.js'), /innerHTML|insertAdjacentHTML/);
});

function fakePage(win = {}) {
  const mk = () => {
    const e = { hidden: false, attrs: {}, handlers: {}, focused: 0 };
    e.addEventListener = (n, f) => { e.handlers[n] = f; };
    e.setAttribute = (k, v) => { e.attrs[k] = v; };
    e.focus = () => { e.focused++; };
    return e;
  };
  const els = { '#repoWarnBtn': mk(), '#repoWarn': mk(), '#repoWarnOk': mk() };
  els['#repoWarn'].hidden = true;
  const doc = { querySelector: (q) => els[q] || null, addEventListener: (n, f) => { doc.handlers[n] = f; }, handlers: {} };
  vm.runInContext(read('src/js/repo-notice.js'), vm.createContext({ document: doc, window: win }));
  return { els, doc };
}

test('the button opens the dialog, Got it, Escape and a click on the dim area close it', () => {
  const { els, doc } = fakePage();
  const box = els['#repoWarn'];
  assert.equal(box.hidden, true);
  els['#repoWarnBtn'].handlers.click();
  assert.equal(box.hidden, false);
  assert.equal(els['#repoWarnBtn'].attrs['aria-expanded'], 'true');
  assert.equal(els['#repoWarnOk'].focused, 1, 'focus moves to Got it');
  els['#repoWarnOk'].handlers.click();
  assert.equal(box.hidden, true);
  assert.equal(els['#repoWarnBtn'].focused, 1, 'focus goes back to the button');

  els['#repoWarnBtn'].handlers.click();
  doc.handlers.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(box.hidden, true, 'Escape closes it');

  els['#repoWarnBtn'].handlers.click();
  box.handlers.click({ target: {} });
  assert.equal(box.hidden, false, 'a click inside the card does not close it');
  box.handlers.click({ target: box });
  assert.equal(box.hidden, true, 'a click on the dim area closes it');
});

const Links = require('../src/js/support-links.js');
const tick = () => new Promise((r) => setImmediate(r));
const linkClick = (box, id) => box.handlers.click({ target: { closest: (sel) => (sel === '[data-link]' ? { dataset: { link: id } } : null) } });

test('the two repository links open by id through the desktop app, and a failure shows a message', async () => {
  const opened = [];
  const toasts = [];
  const { els } = fakePage({ aulaHost: { openSupport: async (id) => { opened.push(id); return id !== 'repo-new'; } }, aulaApp: { toast: (m, k) => toasts.push([m, k]) } });
  linkClick(els['#repoWarn'], 'repo-current');
  await tick();
  assert.deepEqual(opened, ['repo-current']);
  assert.deepEqual(toasts, []);
  linkClick(els['#repoWarn'], 'repo-new');
  await tick();
  assert.deepEqual(opened, ['repo-current', 'repo-new']);
  assert.equal(toasts.length, 1, 'a link that could not be opened says so');
  assert.equal(els['#repoWarn'].hidden, true, 'a click on a link leaves the dialog as it was');
});

test('in a plain browser tab the links open with window.open, from the shared list', async () => {
  const opened = [];
  const toasts = [];
  const tab = {};
  const { els } = fakePage({ AulaSupportLinks: Links, aulaApp: { toast: (m) => toasts.push(m) }, open: (url, target) => { opened.push([url, target]); return tab; } });
  linkClick(els['#repoWarn'], 'repo-new');
  await tick();
  assert.deepEqual(opened, [['https://github.com/FaizAsta/Aula-Control', '_blank']]);
  assert.equal(tab.opener, null, 'the new tab cannot reach back to the app');
  assert.deepEqual(toasts, [], 'no warning when the tab opened');
});

test('the two links are known to the safe list but are not in the Support menu', () => {
  assert.equal(Links.find('repo-current').url, 'https://github.com/FaizAsta/Aula-F75-software');
  assert.equal(Links.find('repo-new').url, 'https://github.com/FaizAsta/Aula-Control');
  assert.ok(!Links.list().some((l) => l.id.startsWith('repo-')), 'not shown in the menu');
  assert.equal(Links.find('repo-other'), null, 'only these ids open');
});
