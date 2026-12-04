'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = path.join(__dirname, '..', 'src');
const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');
const html = read('index.html');

// Load js/i18n.js and the dictionaries into a bare context (no page, so only the lookup is under test).
function load(saved) {
  const attrs = {};
  const ctx = {
    window: { addEventListener() {}, aulaHost: saved ? { loadMemory: () => ({ 'aula.lang': saved }) } : undefined },
    document: {
      readyState: 'complete',
      body: null,
      documentElement: { setAttribute: (k, v) => (attrs[k] = v), classList: { toggle() {} }, dataset: {} },
    },
    localStorage: { getItem: () => null, setItem() {} },
  };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  for (const f of ['js/i18n.js', 'js/i18n-ru.js', 'js/i18n-ar.js']) vm.runInContext(read(f), ctx, { filename: f });
  return { I: ctx.window.AulaI18n, attrs };
}

test('the page loads the language files before app.js, and has the language picker', () => {
  const at = (s) => html.indexOf(s);
  assert.ok(at('js/i18n.js') > 0 && at('js/i18n.js') < at('js/app.js'), 'i18n.js comes first');
  assert.ok(at('js/i18n-ru.js') > at('js/i18n.js') && at('js/i18n-ar.js') > at('js/i18n.js'), 'dictionaries come after the engine');
  assert.ok(at('css/i18n.css') > 0, 'i18n.css is linked');
  assert.ok(html.includes('id="langSel"'), 'the Language dropdown is in Settings');
  assert.ok(at('js/i18n-ui.js') > at('js/app.js'), 'the dropdown is wired after the page exists');
});

test('English is the default and changes nothing', () => {
  const { I, attrs } = load();
  assert.equal(I.lang, 'en');
  assert.equal(attrs.lang, 'en');
  assert.equal(attrs.dir, 'ltr');
  assert.equal(I.t('Brightness'), 'Brightness');
  assert.ok(Array.isArray(I.locale) && I.locale.length === 0, "English keeps the computer's own date format");
});

test('a saved language is applied before the first paint: lang and dir are set', () => {
  const ar = load('ar');
  assert.equal(ar.I.lang, 'ar');
  assert.equal(ar.attrs.lang, 'ar');
  assert.equal(ar.attrs.dir, 'rtl');
  assert.equal(ar.I.t('Brightness'), 'السطوع');
  const ru = load('ru');
  assert.equal(ru.attrs.dir, 'ltr');
  assert.equal(ru.I.t('Brightness'), 'Яркость');
  assert.equal(load('xx').I.lang, 'en', 'an unknown saved value falls back to English');
});

test('Russian and Arabic have exactly the same entries', () => {
  const keys = (code) => {
    const m = read(`js/i18n-${code}.js`).matchAll(/^ {2}("(?:[^"\\]|\\.)*"):/gm);
    return [...m].map((x) => JSON.parse(x[1]));
  };
  const ru = keys('ru');
  const ar = keys('ar');
  assert.ok(ru.length > 500, `${ru.length} entries`);
  assert.deepEqual([...ru].sort(), [...ar].sort());
  assert.equal(new Set(ru).size, ru.length, 'no key is written twice');
});

test('every text in index.html has a Russian and an Arabic translation', () => {
  const page = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const found = new Set();
  for (const m of page.matchAll(/>([^<>]+)</g)) found.add(m[1].replace(/\s+/g, ' ').trim());
  for (const m of page.matchAll(/\s(?:title|aria-label|placeholder|alt)="([^"]+)"/g)) found.add(m[1].replace(/\s+/g, ' ').trim());
  // Names, symbols and words that are the same in every language.
  const same = new Set(['Aula Control', 'AULA', 'FN1', 'Bluetooth', 'Discord', 'GitHub', '#RRGGBB', 'English', 'Русский', 'العربية', 'F75', 'F87', 'Tab', 'Esc', 'CONTROL', 'github.com/FaizAsta/Aula-F75-software', 'github.com/FaizAsta/Aula-Control']);
  const missing = { ru: [], ar: [] };
  for (const code of ['ru', 'ar']) {
    const { I } = load(code);
    for (const s of found) {
      if (!/\p{L}{2}/u.test(s) || same.has(s) || /^AULA [A-Z0-9]/.test(s) || /^[#A-Za-z0-9 +\-./]{1,6}$/.test(s)) continue;
      if (I.t(s) === s) missing[code].push(s);
    }
  }
  assert.deepEqual(missing.ru, [], 'untranslated in Russian');
  assert.deepEqual(missing.ar, [], 'untranslated in Arabic');
});

test('patterns carry numbers and names, and plurals follow each language', () => {
  const ru = load('ru').I;
  assert.equal(ru.t('Level 4 of 9'), 'Уровень 4 из 9');
  assert.equal(ru.t('1 key selected'), '1 клавиша выбрана');
  assert.equal(ru.t('2 keys selected'), '2 клавиши выбраны');
  assert.equal(ru.t('5 keys selected'), '5 клавиш выбрано');
  assert.equal(ru.t('21 keys selected'), '21 клавиша выбрано'.replace('клавиша выбрано', 'клавиша выбрана'));
  assert.equal(ru.t('Use #ff2d2d'), 'Использовать #ff2d2d');
  assert.equal(ru.t('3 h 33 m left'), 'осталось 3 ч 33 мин', 'a duration inside a sentence');
  const ar = load('ar').I;
  assert.equal(ar.t('2 keys selected'), 'تم تحديد مفتاحين');
  assert.equal(ar.t('5 keys selected'), 'تم تحديد 5 مفاتيح');
  assert.equal(ar.t('12 keys selected'), 'تم تحديد 12 مفتاحًا');
});

test('a message built from several known sentences is translated sentence by sentence', () => {
  const ru = load('ru').I;
  const out = ru.t('Log saved. Background removed.');
  assert.equal(out, 'Журнал сохранён. Фон удалён.');
});

test('text with no entry stays as it is, spacing included', () => {
  const ru = load('ru').I;
  assert.equal(ru.t('  Nothing like this is in the dictionary.  '), '  Nothing like this is in the dictionary.  ');
  assert.equal(ru.t('78%'), '78%');
  assert.equal(ru.t('  Brightness \n '), '  Яркость \n ');
  assert.equal(ru.t('Keyboard sleeping'), 'Keyboard sleeping', 'a short pattern never half-translates unknown text');
});

test('the same English word can read differently where it is marked with data-i18n-ctx', () => {
  const ru = load('ru').I;
  assert.equal(ru.t('Start'), 'Начало');
  assert.equal(ru.t('Start', 'splash'), 'Начать');
  assert.ok(html.includes('data-i18n-ctx="splash"'));
});

test('dates and times follow the chosen language, with Latin digits in Arabic', () => {
  assert.equal(load('ru').I.locale, 'ru');
  assert.equal(load('ar').I.locale, 'ar-u-nu-latn');
  const app = read('js/app.js');
  assert.equal((app.match(/toLocale\w+\(\[\]/g) || []).length, 0, 'no date is formatted with the computer language only');
});

test('Arabic is mirrored, and what must not mirror stays left-to-right', () => {
  const css = read('css/i18n.css');
  assert.match(css, /html\[dir="rtl"\]/);
  for (const part of ['.tabs', '.seg', 'input[type="range"]', '.stage']) assert.ok(css.includes(part), `${part} stays left-to-right`);
});
