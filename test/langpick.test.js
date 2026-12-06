'use strict';

/*
 * "Choose your language": the question asked once, on a first install, after Start and before "Which UI do you want to use?".
 *
 * The rules are pure (src/js/langpick.js) and tested here directly. The screen itself is wired in index.html, home.js, app.js,
 * i18n.js and the style sheets; those are checked in the source, like the other screens' tests, because the page needs a browser.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const LP = require('../src/js/langpick.js');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const html = read('src', 'index.html');
const home = read('src', 'js', 'home.js');
const app = read('src', 'js', 'app.js');
const homeCss = read('src', 'css', 'home.css');
const CODES = ['en', 'ru', 'ar'];

// ------------------------------------------------------------------------------------------------ the rules

test('a first install is asked: no saved settings, no saved language', () => {
  assert.equal(LP.owed(undefined, null), true);
  assert.equal(LP.owed({}, null), true);
  assert.equal(LP.owed({ style: 'classic', theme: 'dark' }, undefined), true);
  assert.equal(LP.owed({ langAsked: false, styleAsked: false }, null), true);
  assert.equal(LP.owed({ langAsked: 'true' }, null), true, 'only a real true counts as an answer');
});

test('nobody is asked twice, and nobody who is already past the first start', () => {
  assert.equal(LP.owed({ langAsked: true }, null), false, 'answered');
  assert.equal(LP.owed({ styleAsked: true }, null), false, 'was already through the UI question: it is an update, not a first install');
  assert.equal(LP.owed({}, 'ru'), false, 'a language picked in Settings is kept, not asked about');
  assert.equal(LP.owed({}, 'en'), false, 'English picked on purpose counts too');
  const saved = { ...LP.answer(CODES, 'ru') };
  assert.equal(LP.owed(saved, null), false);
});

test('the question opens on the language in use, otherwise on English', () => {
  assert.equal(LP.initial(CODES, 'en'), 'en');
  assert.equal(LP.initial(CODES, 'ar'), 'ar');
  assert.equal(LP.initial(CODES, 'xx'), 'en');
  assert.equal(LP.initial(CODES, undefined), 'en');
});

test('an answer is a language the app has plus the "asked" mark; anything else counts as English', () => {
  assert.deepEqual(LP.answer(CODES, 'ru'), { lang: 'ru', langAsked: true });
  assert.deepEqual(LP.answer(CODES, 'ar'), { lang: 'ar', langAsked: true });
  assert.deepEqual(LP.answer(CODES, 'de'), { lang: 'en', langAsked: true });
  assert.deepEqual(LP.answer(CODES, undefined), { lang: 'en', langAsked: true });
});

test('the arrow keys move between the languages and wrap round', () => {
  assert.equal(LP.step(CODES, 'en', 1), 'ru');
  assert.equal(LP.step(CODES, 'ar', 1), 'en');
  assert.equal(LP.step(CODES, 'en', -1), 'ar');
  assert.equal(LP.step(CODES, 'ru', -1), 'en');
  assert.equal(LP.step(CODES, 'unknown', 1), 'ru');
  assert.equal(LP.step([], 'en', 1), 'en');
});

// ------------------------------------------------------------------------------------------------ i18n.js knows what was saved

function loadI18n(saved, preview) {
  const ctx = {
    window: { addEventListener() {}, aulaHost: saved ? { loadMemory: () => ({ 'aula.lang': saved }), setMemory() {} } : undefined, AULA_PREVIEW: preview },
    document: { readyState: 'complete', body: null, documentElement: { setAttribute() {}, classList: { toggle() {} }, dataset: {} } },
    localStorage: { getItem: () => null, setItem() {} },
  };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(read('src', 'js', 'i18n.js'), ctx, { filename: 'i18n.js' });
  return ctx.window.AulaI18n;
}

test('AulaI18n.saved is null until a language was chosen on purpose', () => {
  assert.equal(loadI18n().saved, null);
  assert.equal(loadI18n('xx').saved, null, 'an unknown saved value is no choice');
  assert.equal(loadI18n('ru').saved, 'ru');
});

test('trying a language on (silent) does not save it; choosing it does', () => {
  const I = loadI18n();
  I.set('ru', { silent: true });
  assert.equal(I.lang, 'ru');
  assert.equal(I.saved, null, 'closing the window now would ask again next start');
  I.set('ru');
  assert.equal(I.saved, 'ru');
});

test('the live pictures on the UI cards never count as a saved language', () => {
  assert.equal(loadI18n(undefined, { lang: 'xx' }).saved, null);
});

// ------------------------------------------------------------------------------------------------ the page

test('the page has the question: a title, a radio group made from the languages, and Continue', () => {
  assert.match(html, /class="scr scr-lang"/);
  assert.match(html, /<h2 class="lp-title" id="lpTitle">Choose your language<\/h2>/);
  assert.match(html, /<div class="lp-cards" id="lpCards" role="radiogroup"/);
  assert.match(html, /id="lpGo"/, 'a Continue button');
  assert.match(home, /for \(const l of I18\.LANGS\)/, 'one card for each language the app has');
  assert.match(home, /textContent = l\.name/, 'each is named in its own language');
});

test('the language question sits between the start screen and the UI question', () => {
  const start = html.indexOf('class="scr scr-start"');
  const lang = html.indexOf('class="scr scr-lang"');
  const style = html.indexOf('class="scr scr-style"');
  assert.ok(start > 0 && lang > start && style > lang);
});

test('langpick.js is loaded before app.js, and its style sheet is linked after the UI question\'s', () => {
  const script = (f) => html.indexOf(`<script src="js/${f}"></script>`);
  const sheet = (f) => html.indexOf(`<link rel="stylesheet" href="css/${f}">`);
  assert.ok(script('langpick.js') > 0 && script('langpick.js') < script('app.js'));
  assert.ok(sheet('langpick.css') > sheet('stylepick.css'));
  assert.ok(sheet('langpick.css') < sheet('glass.css'), 'glass.css must still be last');
});

// ------------------------------------------------------------------------------------------------ the flow

test('Start asks the language first when it is owed, then the UI, then goes to the devices', () => {
  assert.match(home, /go\(A\.langOwed && A\.langOwed\(\) \? 'language' : A\.styleOwed && A\.styleOwed\(\) \? 'style' : 'devices'\)/);
  assert.match(home, /if \(name === 'language'\) openLang\(\)/);
});

test('Continue saves the language first, then goes to the UI question (or the devices), and cannot answer twice', () => {
  const fn = home.slice(home.indexOf('function confirmLang()'));
  const body = fn.slice(0, fn.indexOf('\n  }\n'));
  assert.match(body, /A\.chooseLang\(lpPick\)/);
  assert.ok(body.indexOf('A.chooseLang') < body.indexOf("go(A.styleOwed && A.styleOwed() ? 'style' : 'devices')"));
  assert.match(body, /lpDone/);
  assert.match(home, /\$\('#lpGo'\)\.addEventListener\('click', confirmLang\)/);
});

test('picking a card tries the language on but does not save it until Continue', () => {
  const mark = home.slice(home.indexOf('function markLang'), home.indexOf('function openLang'));
  assert.match(mark, /I18\.set\(code, \{ silent: true \}\)/);
  assert.doesNotMatch(mark, /chooseLang|savePrefs|I18\.set\(code\)/);
});

test('Escape goes back to Start and is not an answer; the arrows and Enter work from the question only', () => {
  const k = home.slice(home.indexOf("screen === 'language' && !document.querySelector"));
  const body = k.slice(0, k.indexOf("screen === 'style'"));
  assert.match(body, /e\.key === 'Escape'\)\s*\{\s*go\('home'\)/);
  assert.match(body, /markLang\(LP\.step\(langCodes\(\), lpPick/);
  assert.match(body, /e\.key === 'Enter'/);
  assert.match(body, /closest\('\.scr-lang'\)/, 'Enter on Back, Support or Update does not answer');
  assert.match(body, /\.upd:not\(\[hidden\]\)/, 'nothing happens behind an open dialog');
});

test('app.js keeps the answer next to styleAsked and exposes the three calls home.js needs', () => {
  assert.match(app, /prefs\.langAsked = prefs\.langAsked === true/);
  assert.match(app, /const langOwed = \(\) => !!\(LP && I18 && I18\.LANGS\.length > 1 && LP\.owed\(prefs, I18\.saved\)\)/);
  const fn = app.slice(app.indexOf('function chooseLang'), app.indexOf('const styleOptions'));
  assert.match(fn, /LP\.answer\(/);
  assert.match(fn, /I18\.set\(a\.lang\)/, 'applied and saved by i18n.js, the same saved choice as Settings');
  assert.match(fn, /prefs\.langAsked = a\.langAsked/);
  assert.match(fn, /savePrefs\(\)/);
  assert.match(app, /window\.aulaApp = \{[^}]*langOwed, langStart, chooseLang, styleOwed/);
});

test('the live picture on a UI card never asks the language question', () => {
  assert.match(app, /styleAsked: true, theme: PV\.theme/, 'its settings say the first start is done, and langpick.js skips those');
});

// ------------------------------------------------------------------------------------------------ the look

test('the style sheets know the screen, keep Back on it, and pause its animations when it is away', () => {
  assert.match(homeCss, /\.home:not\(\[data-screen="language"\]\) \.scr-lang,/);
  assert.match(homeCss, /:not\(\[data-screen="language"\]\) \.hm-back/);
  assert.match(homeCss, /\.home:not\(\[data-screen="language"\]\) \.scr-lang \*/);
});

test('the cards get Liquid glass, and the press feedback of the other cards', () => {
  assert.match(read('src', 'js', 'glass.js'), /TARGETS = \[[\s\S]*?\.lp-card/);
  assert.match(read('src', 'css', 'glass.css'), /html\.glass :is\(\.sp-card, \.lp-card\)\.ag/);
  assert.match(read('src', 'js', 'motion.js'), /const RIPPLE = '[^']*\.lp-card/);
  assert.match(read('src', 'js', 'glass-motion.js'), /const SEL = '[^']*\.lp-card/);
  assert.match(read('src', 'css', 'classic-motion.css'), /\.lp-card/);
});

test('the selected card is marked by more than colour (a tick), and has a focus ring', () => {
  const css = read('src', 'css', 'langpick.css');
  assert.match(css, /\.lp-card\[aria-checked="true"\] \.lp-tick \{ opacity: 1/);
  assert.match(css, /\.lp-card:focus-visible/);
});

test('Arabic works here too: the tick sits at the end of the card, whatever the direction', () => {
  assert.match(read('src', 'css', 'langpick.css'), /\.lp-tick \{[^}]*inset-inline-end/);
});
