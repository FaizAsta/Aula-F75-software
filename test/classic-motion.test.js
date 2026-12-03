'use strict';

/*
 * The Classic motion layer (css/classic-motion.css, js/classic-motion.js): the spring-driven movement of the Liquid glass UI (press
 * and rebound, the stretching tab pill, menus and the update dialog growing out of their button, page slides, toasts) brought to
 * the Classic UI.
 *
 * The pure helpers are tested directly. The stylesheet and the script are checked as text, like the other UI tests, because they need
 * a real browser to run (scripts in /scripts drive one). What matters here: Liquid glass is untouched, Classic keeps its lite rules
 * (no blur, no filter, nothing that loops, nothing that fades a frosted box), motion is switched off for reduced motion, and nothing
 * in the page can be left half-done.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');
const html = read('index.html');
const css = read('css', 'classic-motion.css');
const js = read('js', 'classic-motion.js');
const glassCss = read('css', 'glass-motion.css');
const M = require('../src/js/classic-motion.js');
const GM = require('../src/js/glass-motion.js');
const GI = require('../src/js/glass-ios27.js');

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const bare = (s) => stripComments(s);

// ---------------------------------------------------------------------------------------------------- wiring

test('index.html loads the stylesheet after glass-ios27.css and before glide.css, and the script after the glass scripts', () => {
  assert.ok(html.includes('<link rel="stylesheet" href="css/classic-motion.css">'));
  assert.ok(html.indexOf('css/classic-motion.css') > html.indexOf('css/glass-ios27.css'));
  assert.ok(html.indexOf('css/classic-motion.css') > html.indexOf('css/motion.css'), 'after motion.css and lite.css, whose rules it replaces');
  assert.ok(html.indexOf('css/classic-motion.css') < html.indexOf('css/glide.css'), 'glide.css stays last');
  assert.ok(html.includes('<script src="js/classic-motion.js"></script>'));
  assert.ok(html.indexOf('js/classic-motion.js') > html.indexOf('js/select.js'), 'after the menus it animates');
  assert.ok(html.indexOf('js/classic-motion.js') > html.indexOf('js/support.js'));
  assert.ok(html.indexOf('js/classic-motion.js') > html.indexOf('js/update.js'), 'after the update dialog');
});

test('classic-motion.css: every rule belongs to Classic, so Liquid glass is untouched', () => {
  const body = bare(css)
    .replace(/@property[^{]+\{[^{}]*\}/g, '')
    .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  let rules = 0;
  for (const m of body.matchAll(/([^{}]+)\{/g)) {
    const prelude = m[1].trim();
    if (prelude.startsWith('@')) continue;
    for (const sel of prelude.split(/,(?![^(]*\))/)) {
      rules++;
      // html:not(.glass) / :root:not(.glass) / :root.frost:not(.glass), or html.cm-fx (which only the Classic script ever sets)
      assert.match(sel.trim(), /^(html:not\(\.glass\)|:root(?:\.frost)?:not\(\.glass\)|html\.cm-fx)(?![\w-])/, `selector outside Classic: ${sel.trim()}`);
    }
  }
  assert.ok(rules > 30, `only ${rules} rules`);
});

test('the script only runs while html has no glass class, and tags the page with cm-fx while it does', () => {
  assert.match(js, /!root\.classList\.contains\('glass'\)/);
  assert.match(js, /root\.classList\.add\('cm-fx'\)/);
  assert.match(js, /root\.classList\.remove\('cm-fx'\)/);
  assert.match(js, /new MutationObserver\(sync\)\.observe\(root/, 'follows the switch between the two looks');
  // the rules that replace the old CSS behaviour are gated on cm-fx, so a page where the script cannot run keeps the old behaviour
  assert.match(css, /html\.cm-fx :is\(\.btn, [^)]*\):active:not\(:disabled\)\s*\{\s*transform:\s*none/);
  assert.match(css, /html\.cm-fx :is\(\.sel-pop, \.sup-pop\)\s*\{\s*animation:\s*none/);
  assert.match(css, /html\.cm-fx \.upd\s*\{\s*animation:\s*none/);
});

test('the script stands on its own: it does not need the glass scripts, and the glass ones do not need it', () => {
  assert.doesNotMatch(js.replace(/\/\/.*$/gm, ''), /AulaGlass|require\(|import /);
  assert.doesNotMatch(read('js', 'glass-motion.js'), /AulaClassic|cm-fx/);
  assert.doesNotMatch(read('js', 'glass-ios27.js'), /AulaClassic|cm-fx/);
  assert.doesNotMatch(glassCss, /cm-fx|--cm-/);
});

// ----------------------------------------------------------------------------------------------- accessibility

test('reduced motion: every movement is inside no-preference, and the script stays off', () => {
  const start = css.indexOf('@media (prefers-reduced-motion: no-preference)');
  assert.ok(start > 0);
  const block = css.slice(start);
  for (const needle of ['@keyframes cmLaunch', '@keyframes cmPage', 'html:not(.glass) .tab-ind', 'html:not(.glass) .seg::before', 'html.cm-fx .upd-card', ':root:not(.glass) .shell', ':root:not(.glass) .switch i']) {
    assert.ok(block.includes(needle), `${needle} is inside the no-preference block`);
  }
  // only the springs (custom properties) and the registered property sit outside it
  const outside = bare(css.slice(0, start)).replace(/@property[^{]+\{[^{}]*\}/g, '').replace(/@supports[^{]+\{[\s\S]*?\}\s*\}/, '');
  assert.doesNotMatch(outside.replace(/html:not\(\.glass\)\s*\{[^}]*\}/, ''), /(?:animation|transition|transform|translate|scale)\s*:/, 'no movement outside the media block');
  assert.match(js, /prefers-reduced-motion: reduce/);
  assert.match(js, /!\(motionQuery && motionQuery\.matches\)/);
  assert.match(js, /motionQuery\.addEventListener\('change', sync\)/, 'follows the setting live');
});

// -------------------------------------------------------------------------------------------- lite rules hold

test('Classic stays light: no blur, no filter, no mask, and nothing that loops', () => {
  const code = bare(css);
  assert.doesNotMatch(code, /backdrop-filter|filter\s*:|blur\(|drop-shadow|mask|clip-path/, 'no blur or filter of any kind');
  assert.doesNotMatch(code, /infinite|animation-iteration-count/, 'nothing repeats while the app is idle');
  const script = js.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(script, /setInterval|iterations\s*:\s*Infinity/, 'no timer that keeps running');
});

test('nothing that holds a frosted box is faded: the page and window keyframes only move', () => {
  for (const name of ['cmLaunch', 'cmPage']) {
    const m = css.match(new RegExp(`@keyframes ${name}\\s*\\{([^}]*\\{[^}]*\\}[^}]*|[^}]*)\\}`));
    assert.ok(m, name);
    assert.doesNotMatch(m[1], /opacity|filter|clip-path|mask/, `${name} must only move`);
  }
  // the fading version is for Windows' own frosted window only, whose boxes have no blur of their own
  const fadeUses = [...css.matchAll(/([^{}]*)\{[^{}]*animation:\s*cmPageFade/g)].map((x) => x[1].trim());
  assert.ok(fadeUses.length >= 2);
  for (const sel of fadeUses) assert.match(sel, /^:root\.frost:not\(\.glass\)/, `cmPageFade only under .frost: ${sel}`);
  // the page entrances (the boxes, rows and tiles) keep their own keyframes: only their curve changes
  assert.match(css, /:is\(\.split > \*, \.settings > \*, \.entering \.main\)\s*\{\s*animation-timing-function:\s*var\(--cm-spring-smooth\)/);
  assert.doesNotMatch(css, /:is\(\.split > \*[^{]*\{[^}]*animation-name/);
  // the dialog's card has no frosted box inside it, so it may fade; its dimming fades by colour
  assert.match(css, /html\.cm-fx \.upd\[hidden\]\s*\{\s*background-color:\s*transparent/);
});

// -------------------------------------------------------------------------------------------------- springs

test('springs are CSS linear() curves with a cubic-bezier fallback', () => {
  for (const name of ['bouncy', 'snappy', 'smooth', 'press', 'wobble', 'rebound']) {
    assert.match(css, new RegExp(`--cm-spring-${name}:\\s*linear\\(`), `--cm-spring-${name}`);
    assert.match(css, new RegExp(`--cm-t-${name}:\\s*[\\d.]+m?s`), `--cm-t-${name}`);
  }
  assert.match(css, /@supports not \(transition-timing-function: linear\(0, ?1\)\)/);
  assert.match(css, /cubic-bezier\(/);
});

const curve = (source, name, prefix) => {
  const m = source.match(new RegExp(`--${prefix}-spring-${name}:\\s*linear\\(([^)]*)\\)`));
  assert.ok(m, `${prefix}/${name}`);
  return m[1].split(',').map((s) => parseFloat(s));
};

test('a spring sample list starts at 0, ends at 1 and overshoots only for the bouncy ones', () => {
  for (const name of ['bouncy', 'snappy', 'smooth', 'press', 'wobble', 'rebound']) {
    const v = curve(css, name, 'cm');
    assert.equal(v[0], 0, `${name} starts at 0`);
    assert.equal(v[v.length - 1], 1, `${name} ends at 1`);
    assert.ok(v.every((n) => Number.isFinite(n)));
  }
  assert.ok(Math.max(...curve(css, 'bouncy', 'cm')) > 1.02, 'bouncy overshoots');
  assert.ok(Math.max(...curve(css, 'rebound', 'cm')) > 1.2, 'the rebound is lively: even a small control visibly overshoots');
  assert.ok(Math.max(...curve(css, 'smooth', 'cm')) <= 1.005, 'smooth does not: a page that overshot would show its edge');
});

test('the springs are the ones Liquid glass uses, so the two looks move alike', () => {
  for (const name of ['bouncy', 'snappy', 'smooth', 'press', 'wobble']) {
    assert.deepEqual(curve(css, name, 'cm'), curve(glassCss, name, 'ag'), name);
    const t = (src, p) => src.match(new RegExp(`--${p}-t-${name}:\\s*([\\d.]+s)`))[1];
    assert.equal(t(css, 'cm'), t(glassCss, 'ag'), `${name} lasts as long`);
  }
});

// ------------------------------------------------------------------------------------------------- helpers

test('pressFor: small controls give way most, wide tiles least, always within 90 % .. 98.5 %', () => {
  assert.equal(M.pressFor(28, 28), 0.9);
  assert.ok(Math.abs(M.pressFor(93, 32) - (1 - 5 / 93)) < 1e-9);
  assert.equal(M.pressFor(560, 78), 0.985);
  assert.ok(M.pressFor(40, 40) < M.pressFor(120, 120));
  assert.ok(M.pressFor(0, 0) >= 0.9, 'a zero size does not blow up');
  assert.ok(M.pressFor(10, 10) <= 1);
});

test('the helpers give the same numbers as the Liquid glass ones', () => {
  for (const v of ['none', '', '4px', '-12.5px 0px', '100%', '50% 0px', 'calc(124.987% + 4.99946px)', 'calc(100% - 4px)', 'calc(20px + 10%) 5px']) {
    assert.equal(M.translateX(v, 80), GM.translateX(v, 80), v);
  }
  for (const [p, r, f] of [[0, 10, 1], [4, -3, 2.5], [-2, 0, 0], [1, 1, 6]]) assert.equal(M.easePace(p, r, f), GM.easePace(p, r, f));
  for (const [p, n] of [[0, 6], [3, 6], [-9, 6], [100, 6]]) assert.equal(M.stretchOf(p, n), GM.stretchOf(p, n));
  const a = { left: 10, top: 20, width: 80, height: 30 };
  const b = { left: 40, top: 60, width: 300, height: 220 };
  assert.deepEqual(M.flip(a, b, 11, 14), GM.flip(a, b, 11, 14));
  for (const [x, y] of [[0, 1], [2, 1], [1, 1], [-1, 2], [3, -1]]) assert.equal(M.turnDir(x, y), GI.turnDir(x, y));
  assert.deepEqual(M.originOf(a, b), GI.originOf(a, b));
  assert.deepEqual(M.originOf({ left: 5000, top: -900, width: 10, height: 10 }, b), GI.originOf({ left: 5000, top: -900, width: 10, height: 10 }, b));
});

test('translateX reads what Chrome reports for the translate property', () => {
  assert.equal(M.translateX('4px', 50), 4);
  assert.equal(M.translateX('calc(200% + 8px)', 80), 168);
  assert.equal(M.translateX('none', 50), 0);
});

test('easePace / stretchOf: the pace follows the highlight, the stretch is limited to -1..1', () => {
  assert.equal(M.easePace(0, 10, 0), 0, 'no time, no change');
  assert.ok(M.easePace(0, 10, 1) > 0 && M.easePace(0, 10, 1) < 10);
  assert.ok(M.easePace(0, 10, 6) > 9.5, 'long frames catch up');
  assert.equal(M.stretchOf(100, 6), 1);
  assert.equal(M.stretchOf(-100, 6), -1);
  assert.equal(M.stretchOf(3, 6), 0.5);
});

test('turnDir: forward, back, and nothing to turn', () => {
  assert.equal(M.turnDir(0, 2), 1);
  assert.equal(M.turnDir(3, 1), -1);
  assert.equal(M.turnDir(1, 1), 0);
  assert.equal(M.turnDir(-1, 1), 0);
  assert.equal(M.turnDir(1, -1), 0);
});

// ------------------------------------------------------------------------------------------------- behaviour

test('the controls that are pressed in are the ones whose :active squeeze steps aside', () => {
  const list = (src) => src.split(',').map((s) => s.trim()).filter(Boolean);
  const fromJs = list(js.match(/const SEL = '([^']+)'/)[1]);
  const fromCss = list(css.match(/html\.cm-fx :is\(([^)]*)\):active:not\(:disabled\)/)[1]);
  assert.deepEqual(fromCss, fromJs, 'the script presses exactly what the stylesheet stops squeezing');
  for (const sel of ['.btn', '.tab-btn', '.seg-btn', '.effect', '.icon-btn', '.pill-btn']) assert.ok(fromJs.includes(sel), sel);
});

test('press: on the press spring down, on the rebound spring up; keys and a lost pointer let go too', () => {
  assert.match(js, /\{ scale: from \}, \{ scale: pressFor\(el\.offsetWidth, el\.offsetHeight\) \}/);
  assert.match(js, /duration: ms\('press'\)[\s\S]*?easing: ease\('press'\)[\s\S]*?fill: 'forwards'/);
  assert.match(js, /\{ scale: from \}, \{ scale: 1 \}[\s\S]*?ms\('rebound'\)[\s\S]*?ease\('rebound'\)/);
  for (const ev of ['pointerup', 'pointercancel', 'blur']) assert.match(js, new RegExp(`addEventListener\\('${ev}', releaseAll`));
  assert.match(js, /e\.key !== ' ' && e\.key !== 'Enter'/);
  assert.match(js, /e\.isPrimary === false/, 'a second finger does not press');
  assert.match(js, /disabled \|\| el\.getAttribute\('aria-disabled'\) === 'true'/, 'a disabled control is not pressed');
});

test('tab pill and selectors are placed with translate and stretch with --lv; dragging keeps working', () => {
  assert.match(css, /html:not\(\.glass\) \.tab-ind\s*\{[^}]*transform:\s*none;[^}]*translate:\s*var\(--x, 0px\) 0;[^}]*scale:/);
  assert.match(css, /html:not\(\.glass\) \.seg::before\s*\{[^}]*transform:\s*none;[^}]*translate:\s*calc\(var\(--i\) \* \(100% \+ 4px\)\) 0;/);
  // held and dragged (dragseg.js writes --di): no spring of its own, and the old transform of app.css never doubles the distance
  assert.match(css, /html:not\(\.glass\) \.seg\.is-dragging::before\s*\{\s*transform:\s*none;\s*translate:\s*calc\(var\(--di, var\(--i\)\) \* \(100% \+ 4px\)\) 0;\s*transition:\s*none/);
  assert.match(css, /html:not\(\.glass\) \.tabs\.is-dragging\.is-grab \.tab-ind\s*\{\s*transition:\s*translate 0\.12s/);
  // the script follows `translate`, and cleans up after itself
  assert.match(js, /e\.propertyName !== 'translate'/);
  assert.match(js, /el\.style\.removeProperty\('--lv'\)/);
  assert.match(js, /cancelAnimationFrame\(st\.raf\)/);
});

test('the Settings page turn swaps cm-turn for cm-turned, so a page never jumps after it has settled', () => {
  assert.match(css, /\.set-page\.cm-turn:not\(\[hidden\]\)\s*\{\s*animation:\s*cmPage/);
  assert.match(css, /\.set-page\.cm-turned:not\(\[hidden\]\)\s*\{\s*animation:\s*none/);
  assert.match(js, /classList\.add\('cm-turned'\)/);
  assert.match(js, /e\.type === 'animationend'/, 'a cut-short turn is not marked as turned');
  assert.match(js, /\/\^cmPage\/\.test\(e\.animationName\)/, 'covers both cmPage and cmPageFade');
  assert.match(js, /`\$\{dir \* 22\}px`/, 'the same 22 px as the tab pages (app.js)');
});

test('menus grow out of their button and fold back into a copy; the copy and every listener are cleaned up', () => {
  assert.match(js, /\['selPop', 'supPop'\]/);
  assert.match(js, /pop\.animate\(/);
  assert.match(js, /ghost\.classList\.add\('cm-ghost'\)/);
  assert.match(js, /ghost\.removeAttribute\('id'\)/, 'a copy never duplicates an id');
  assert.match(js, /ghost\.inert = true/);
  assert.match(js, /setTimeout\(gone, 700\)/, 'a copy goes even when the page is not painting');
  assert.match(js, /querySelectorAll\('\.cm-ghost'\)\.forEach\(\(g\) => g\.remove\(\)\)/);
  assert.match(css, /html\.cm-fx \.cm-ghost\s*\{\s*pointer-events:\s*none/);
});

test('the update dialog grows from the button that opened it, only when that button is fresh and outside the dialog', () => {
  assert.match(js, /performance\.now\(\) - at < 600/);
  assert.match(js, /!box\.contains\(src\)/);
  assert.match(js, /--cm-ox/);
  assert.match(css, /transform-origin:\s*var\(--cm-ox, 50%\) var\(--cm-oy, 50%\)/);
  assert.match(css, /transition:\s*display 0\.34s allow-discrete/);
  assert.match(css, /@starting-style/);
});

test('one part failing does not take the others down', () => {
  assert.match(js, /\[pressModule, liquidModule, menuModule, toastModule, pagesModule, dialogModule\]\.map\(\(make\) => \{\s*try \{/);
  assert.match(js, /console\.warn\('classic motion:'/);
});

test('the specificity of the page rules matches the ones in lite.css that they replace', () => {
  const lite = read('css', 'lite.css');
  assert.match(lite, /:root:not\(\.glass\):not\(\.frost\) \.panel:not\(\[hidden\]\) \{ animation-name: frostPanel; \}/);
  assert.match(css, /:root:not\(\.glass\):not\(\.frost\) \.panel:not\(\[hidden\]\)\s*\{\s*animation:\s*cmPage/);
  assert.ok(html.indexOf('css/classic-motion.css') > html.indexOf('css/lite.css'), 'and it comes later, so it wins the tie');
});
