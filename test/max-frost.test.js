'use strict';

/*
 * The F75 Max / F75 HE screen has the same frosted blur as the F75's pages (lite.css 4c): on the tiles, the cards (Brightness / Speed /
 * Colour, Screen cover, Per-key, Keyboard) and the Experimental note, on all three pages. What kept them flat was #maxRoot, the page they
 * sit in: it faded in with an opacity animation (max.css), and an opacity animation that is in effect makes its element a backdrop root, so the
 * blur inside it saw nothing. These tests pin the rules that fix it; it was also checked in a real browser (the boxes blur a striped picture).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'css', f), 'utf8');
const lite = css('lite.css');
const max = css('max.css');

test('max.css still fades #maxRoot in, and lite.css turns that into a move for Classic without Windows\' own frost', () => {
  assert.match(max, /#maxRoot:not\(\[hidden\]\) \{[^}]*animation: fadeIn 0\.2s both;/, 'the fade is what makes it a backdrop root');
  assert.match(lite, /@keyframes frostMax \{ from \{ transform: translateY\(8px\); \} \}/, 'the replacement only moves');
  assert.doesNotMatch(lite.match(/@keyframes frostMax[^\n]*/)[0], /opacity/, 'and has no opacity in it');
  assert.match(lite, /:root:not\(\.glass\):not\(\.frost\) \.shell\[data-family="max"\] #maxRoot:not\(\[hidden\]\) \{ animation-name: frostMax; \}/);
});

test('the Experimental note of the Max / HE screen is frosted like the cards', () => {
  assert.match(lite, /:root:not\(\.glass\):not\(\.frost\) #maxRoot \.ka-exp \{\s*-webkit-backdrop-filter: blur\(var\(--frost-blur\)\) saturate\(1\.45\) !important;\s*backdrop-filter: blur\(var\(--frost-blur\)\) saturate\(1\.45\) !important;\s*\}/);
});

test('Blur off and "Reduce transparency" switch the note\'s blur off with the others', () => {
  assert.match(lite, /:root\.no-blur:not\(\.glass\) #maxRoot \.ka-exp \{ -webkit-backdrop-filter: none !important; backdrop-filter: none !important; \}/);
  const reduced = lite.match(/@media \(prefers-reduced-transparency: reduce\) \{[\s\S]*?\n\}/g).join('\n');
  assert.match(reduced, /:root:not\(\.glass\) #maxRoot \.ka-exp \{ -webkit-backdrop-filter: none !important; backdrop-filter: none !important; \}/);
});

test('Liquid glass is left alone: nothing of this is on for it', () => {
  const block = lite.slice(lite.indexOf('@keyframes frostMax'), lite.indexOf('/* Blur off (Settings'));
  for (const line of block.split('\n').filter((l) => /^:root/.test(l))) assert.match(line, /^:root:not\(\.glass\)/, line);
});
