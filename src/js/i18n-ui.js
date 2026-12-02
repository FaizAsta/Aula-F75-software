// Settings > App > Language: the dropdown that picks the language (see js/i18n.js for how the translating works).
(() => {
  'use strict';
  const I = window.AulaI18n;
  const sel = document.getElementById('langSel');
  if (!I || !sel) return;

  // The names are written in their own language and are never translated, so a person can always find theirs.
  for (const l of I.LANGS) {
    const o = document.createElement('option');
    o.value = l.code;
    o.textContent = l.name;
    sel.append(o);
  }
  sel.value = I.lang;
  sel.addEventListener('change', () => I.set(sel.value));
  I.onChange((code) => {
    if (sel.value !== code) sel.value = code;
  });
})();
