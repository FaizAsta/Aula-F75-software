'use strict';

/*
 * "What's new" after an update: the window shows the text written on the GitHub release page of the version that runs now
 * (nothing is written inside the app), only when the app really was updated (not on a first install), and only as plain text.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../src/js/whatsnew.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const plain = (pieces) => pieces.map((p) => p.s).join('');

test('versions compare by number, not by text', () => {
  assert.equal(W.compare('1.4.10', '1.4.9'), 1);
  assert.equal(W.compare('1.4.4', '1.4.4'), 0);
  assert.equal(W.compare('v1.4.4', '1.4.5'), -1);
  assert.equal(W.compare('1.10.0', '1.9.9'), 1);
});

test('the release header written by the workflow is dropped, what is written under it stays', () => {
  assert.equal(W.stripTitle("## What's new in 1.5.5\n\nFixed the knob.", '1.5.5'), 'Fixed the knob.');
  assert.equal(W.stripTitle('## What’s new in v1.5.5\r\n\r\n- one', '1.5.5'), '- one');
  assert.equal(W.stripTitle("## What's new in 1.5.5\n", '1.5.5'), '', 'only the header: nothing was written');
  assert.equal(W.stripTitle('', '1.5.5'), '');
  assert.equal(W.stripTitle(null, '1.5.5'), '');
  assert.equal(W.stripTitle('## Fixes\n- one', '1.5.5'), '## Fixes\n- one', 'another heading is not the header');
  assert.equal(W.stripTitle("## What's new in 1.5.4\n- one", '1.5.5'), "## What's new in 1.5.4\n- one", 'the header of another version is kept');
});

test('a release text gives headings, paragraphs and lists, with bold, italic and code kept', () => {
  const md = [
    '<!-- a comment that must not show -->',
    'Intro with **bold**, *italic*, `code` and a [link](https://example.com).',
    '',
    '### Fixes',
    '- **The knob stays:** it no longer jumps',
    '  back to lighting.',
    '- Second item',
    '   - nested item',
    '',
    '1. first',
    '2. second',
  ].join('\n');
  const b = W.blocks(md);
  assert.deepEqual(b.map((x) => x.type), ['p', 'h', 'ul', 'ol']);
  assert.deepEqual(b[0].inline.map((x) => x.t), ['text', 'b', 'text', 'i', 'text', 'code', 'text']);
  assert.equal(plain(b[0].inline), 'Intro with bold, italic, code and a link.', 'a link keeps its words only');
  assert.equal(b[1].text, 'Fixes');
  assert.equal(plain(b[2].items[0].inline), 'The knob stays: it no longer jumps back to lighting.', 'a wrapped line joins its bullet');
  assert.equal(b[2].items[0].inline[0].t, 'b', 'the bold title survives the join');
  assert.deepEqual(b[2].items.map((i) => i.depth), [0, 0, 1]);
  assert.deepEqual(b[3].items.map((i) => plain(i.inline)), ['first', 'second']);
  assert.ok(!JSON.stringify(b).includes('comment'));
});

test('images, HTML tags, empty bullets, rules and tables never reach the window', () => {
  const b = W.blocks('![shot](https://example.com/a.png)\n\n<img src=x onerror=alert(1)>text <b>here</b>\n\n- \n---\n| a | b |\n|---|---|\n\n```\nraw <b>code</b>\n```');
  assert.deepEqual(b.map((x) => x.type), ['p', 'pre']);
  assert.equal(plain(b[0].inline), 'text here');
  assert.equal(b[1].text, 'raw <b>code</b>', 'code is text, drawn with textContent');
});

test('a release with nothing written on it has no blocks', () => {
  assert.deepEqual(W.blocks(W.stripTitle("## What's new in 1.5.5\n\n", '1.5.5')), []);
  assert.deepEqual(W.blocks(''), []);
  assert.deepEqual(W.blocks(undefined), []);
});

test('a very long release text is cut to a sane number of blocks', () => {
  const md = Array.from({ length: 500 }, (_, i) => `- item ${i}\n\npara ${i}`).join('\n');
  assert.ok(W.blocks(md).length <= 200);
});

test('the dialog is owed after an update, not on a first install, a restart or a downgrade', () => {
  assert.deepEqual(W.decide('1.4.4', '1.4.5', true), { show: true, from: '1.4.4', record: false });
  assert.deepEqual(W.decide(null, '1.4.5', true), { show: true, from: null, record: false }, 'updated from a version that did not record itself');
  assert.deepEqual(W.decide(null, '1.4.5', false), { show: false, from: null, record: true }, 'first install');
  assert.deepEqual(W.decide('1.4.5', '1.4.5', true), { show: false, from: null, record: false });
  assert.deepEqual(W.decide('1.4.6', '1.4.5', true), { show: false, from: null, record: true });
});

test('the text comes from the GitHub release page, not from a file inside the app', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(!fs.existsSync(path.join(root, 'RELEASE_NOTES.md')), 'nothing about a release is written in the project');
  assert.ok(!pkg.build.files.includes('RELEASE_NOTES.md'));
  assert.ok(pkg.build.files.includes('src/**/*'), 'whatsnew.js and the page script live under src');
  const main = read('main.js');
  assert.doesNotMatch(main, /RELEASE_NOTES/);
  assert.match(main, /host:whats-new'/);
  assert.match(main, /host:whats-new-seen/);
  assert.match(main, /updater\.fetchReleaseNotes\(/);
  const html = read('src/index.html');
  assert.match(html, /id="wn"/);
  assert.match(html, /js\/whatsnew-ui\.js/);
  const ui = read('src/js/whatsnew-ui.js');
  assert.doesNotMatch(ui, /innerHTML|insertAdjacentHTML/, 'the notes are drawn as text only');
});

// ---- the window script, run against a tiny fake page ----
const vm = require('node:vm');

function fakePage(answers) {
  const made = [];
  const mk = (tag) => {
    const e = { tag, children: [], _text: '', className: '', hidden: false, handlers: {} };
    Object.defineProperty(e, 'textContent', {
      get: () => e._text + e.children.map((c) => c.textContent).join(''),
      set: (v) => { e._text = String(v); e.children = []; },
    });
    e.append = (...kids) => { for (const k of kids) e.children.push(k); };
    e.addEventListener = (n, f) => { e.handlers[n] = f; };
    e.focus = () => { e.focused = true; };
    made.push(e);
    return e;
  };
  const els = { '#wn': mk('div'), '#wnList': mk('div'), '#wnOk': mk('button'), '#wnSub': mk('p') };
  els['#wn'].hidden = true;
  const timers = [];
  const calls = { seen: 0, asked: 0 };
  const win = {
    aulaHost: {
      whatsNew: () => Promise.resolve(answers[Math.min(calls.asked++, answers.length - 1)]),
      whatsNewSeen: () => { calls.seen++; },
    },
  };
  const doc = {
    querySelector: (s) => els[s],
    createElement: mk,
    createTextNode: (t) => ({ tag: '#text', children: [], textContent: t }),
    addEventListener: () => {},
  };
  const ctx = vm.createContext({ window: win, document: doc, setTimeout: (f, ms) => timers.push({ f, ms }) });
  vm.runInContext(read('src/js/whatsnew-ui.js'), ctx);
  const tick = () => new Promise((r) => setImmediate(r));
  return { els, timers, calls, tick };
}

test('the window draws the release text as elements and text, and closing it records that it was seen', async () => {
  const blocks = W.blocks('Intro **bold**.\n\n### Fixes\n- one\n   - nested');
  const p = fakePage([{ version: '1.5.5', blocks }]);
  await p.tick();
  assert.equal(p.els['#wn'].hidden, false);
  assert.equal(p.els['#wnSub'].textContent, 'Now on version 1.5.5.');
  const tags = p.els['#wnList'].children.map((c) => c.tag);
  assert.deepEqual(tags, ['h4', 'p', 'h5', 'ul']);
  assert.equal(p.els['#wnList'].children[0].textContent, 'What’s new in 1.5.5');
  assert.equal(p.els['#wnList'].children[1].children[1].tag, 'strong');
  assert.equal(p.els['#wnList'].children[3].children[1].className, 'sub');
  p.els['#wnOk'].handlers.click();
  assert.equal(p.els['#wn'].hidden, true);
  assert.equal(p.calls.seen, 1);
});

test('nothing is shown when there is nothing to show, and a GitHub that could not be reached is asked again later', async () => {
  const none = fakePage([null]);
  await none.tick();
  assert.equal(none.els['#wn'].hidden, true);

  const p = fakePage([{ retry: true }, { retry: true }, { version: '1.5.5', blocks: W.blocks('- fixed') }]);
  await p.tick();
  assert.equal(p.els['#wn'].hidden, true, 'not shown yet');
  assert.equal(p.timers.length, 1, 'one retry is waiting');
  p.timers.shift().f();
  await p.tick();
  assert.equal(p.timers.length, 1);
  p.timers.shift().f();
  await p.tick();
  assert.equal(p.els['#wn'].hidden, false, 'shown once GitHub answers');

  const dead = fakePage([{ retry: true }]);
  for (let i = 0; i < 6; i++) {
    await dead.tick();
    const t = dead.timers.shift();
    if (t) t.f();
  }
  assert.equal(dead.els['#wn'].hidden, true);
  assert.equal(dead.calls.asked, 4, 'the first ask and three retries, then it gives up until the next start');
  assert.equal(dead.calls.seen, 0, 'never recorded as seen, so the next start asks again');
});
