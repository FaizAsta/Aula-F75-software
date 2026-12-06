/*
 * "Choose your language": the question asked once, on a first install, after the person presses Start and BEFORE "Which UI do you
 * want to use?". Pure functions, so the page and the tests share them (the same pattern as stylepick.js).
 *
 * Who is asked: somebody who has not been through the first start yet. That means nobody who already answered the UI question
 * (styleAsked: they were through it and can still change the language in Settings, App, Language), nobody who already answered
 * this one (langAsked), and nobody who already picked a language in Settings (a saved language). The answer is stored as
 * `langAsked: true` next to `styleAsked` in the saved settings (app.js owns the saving), and the language itself is saved by
 * js/i18n.js like any other language choice. Closing the window before answering does not count as an answer: the question
 * comes back on the next start.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AulaLangPick = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const DEFAULT = 'en';

  /**
   * Has the person not answered yet? `prefs` is the saved settings object (or nothing at all); `saved` is the language that was
   * explicitly saved before (AulaI18n.saved: a code, or null when nobody ever chose one).
   */
  const owed = (prefs, saved) => {
    if (saved) return false;
    return !(prefs && (prefs.langAsked === true || prefs.styleAsked === true));
  };

  /** Which card is selected when the question opens: the language in use right now, else English. `codes` are the languages the app has. */
  const initial = (codes, current) => (Array.isArray(codes) && codes.includes(current) ? current : DEFAULT);

  /** What to save when the person answers. A language the app does not have counts as English. */
  const answer = (codes, choice) => ({ lang: Array.isArray(codes) && codes.includes(choice) ? choice : DEFAULT, langAsked: true });

  /** The choice next to `current` in `dir` (+1 or -1), wrapping round: for the arrow keys. */
  const step = (codes, current, dir) => {
    const n = codes.length;
    if (!n) return DEFAULT;
    const i = codes.indexOf(current);
    return codes[(((i < 0 ? 0 : i) + (dir < 0 ? -1 : 1)) % n + n) % n];
  };

  return { DEFAULT, owed, initial, answer, step };
});
