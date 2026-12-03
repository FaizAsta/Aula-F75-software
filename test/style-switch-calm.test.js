'use strict';

/*
 * Switching between Classic and Liquid glass used to bump the whole page: the two styles give the window, pages, boxes and tiles
 * different animation names and sizes, so every entrance animation started over (a bouncy zoom of the window, every box rising
 * again) and the boxes slid to their new sizes. setStyle now finishes what the switch itself started (calmSwitch in app.js) and,
 * from the Settings buttons, dissolves the old look into the new one with a slow fade and a little blur (css/switch.css).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'app.js'), 'utf8');

/** calmSwitch() out of app.js, run against a fake document whose animations are the given list (a function, so it can change). */
function load(getAnimations) {
  const m = app.match(/function calmSwitch\(\) \{[\s\S]*?\n  \}\n/);
  assert.ok(m, 'app.js has calmSwitch');
  const src = m[0];
  return new Function('document', `${src}\nreturn calmSwitch;`)({ getAnimations });
}

function fake(props = {}, target = null) {
  const a = {
    finished: false,
    effect: { getComputedTiming: () => ({ iterations: 1 }), target },
    finish() {
      this.finished = true;
    },
    ...props,
  };
  return a;
}
const css = (props, target) => fake({ animationName: 'agLaunch', ...props }, target);
const transition = (props, target) => fake({ transitionProperty: 'width', ...props }, target);

test('setStyle takes the snapshot before it switches and finishes what the switch started afterwards', () => {
  const body = app.match(/function setStyle\(style, \{ smooth = false \} = \{\}\) \{[\s\S]*?\n  \}\n/)[0];
  assert.ok(body.indexOf('calmSwitch()') > -1 && body.indexOf('calmSwitch()') < body.indexOf('G.set('), 'the snapshot is taken before G.set');
  assert.ok(body.indexOf('calm();') > body.indexOf('renderBackground()'), 'and finished after the page is rendered again');
  assert.match(body, /requestAnimationFrame/, 'and once more before the next paints');
});

test('the Settings buttons dissolve the look; the other callers (the style picker, the live preview) change it at once', () => {
  assert.match(app, /#segStyle \.seg-btn'\)\) b\.addEventListener\('click', \(\) => setStyle\(b\.dataset\.stylePref, \{ smooth: true \}\)\)/);
  assert.equal((app.match(/\{ smooth: true \}/g) || []).length, 1, 'only that one asks for it');
  const body = app.match(/function setStyle\(style, \{ smooth = false \} = \{\}\) \{[\s\S]*?\n  \}\n/)[0];
  assert.match(body, /document\.startViewTransition\(apply\)/, 'the change is made inside the view transition');
  assert.match(body, /smooth && style !== prefs\.style && canDissolve\(\)/, 'only for a real change, and only when allowed');
  const can = app.match(/const canDissolve = [^\n]*/)[0];
  assert.match(can, /reduceMotion/, 'reduced motion gets no dissolve');
  assert.match(can, /prefs\.animate/, 'nor does a person who turned animation off');
  assert.match(can, /typeof document\.startViewTransition === 'function'/, 'nor a window that cannot do it');
});

test('the dissolve is a fade with a little blur on an ease-out curve that never overshoots (no bounce)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'css', 'switch.css'), 'utf8');
  assert.match(css, /::view-transition-old\(root\)\s*\{\s*animation: agStyleOut/);
  assert.match(css, /::view-transition-new\(root\)\s*\{\s*animation: agStyleIn/);
  assert.match(css, /@keyframes agStyleOut \{[^}]*opacity: 1[^}]*\}[^}]*opacity: 0[^}]*blur\(10px\)/);
  assert.match(css, /@keyframes agStyleIn \{[^}]*opacity: 0[^}]*blur\(10px\)[^}]*\}[^}]*opacity: 1/);
  const curves = [...css.matchAll(/cubic-bezier\(([^)]*)\)/g)].map((m) => m[1].split(',').map(Number));
  assert.ok(curves.length >= 2);
  for (const [, y1, , y2] of curves) assert.ok(y1 >= 0 && y1 <= 1 && y2 >= 0 && y2 <= 1, 'y stays inside 0..1: the curve does not overshoot');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /linear\(|spring|bounce|scale\(/, 'no spring and no scaling (the comments may say so)');
  assert.match(css, /prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none !important/);
  assert.match(css, /html::view-transition \{ pointer-events: none; \}/);
});

test('index.html loads switch.css, before glide.css which stays last', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
  assert.ok(html.includes('css/switch.css'));
  assert.ok(html.indexOf('css/switch.css') < html.indexOf('css/glide.css'));
});

test('animations and transitions that the switch started are finished; the ones that were already playing are not', () => {
  const before = css();
  const entrance = css();
  const slide = transition();
  let list = [before];
  const calm = load(() => list)();
  list = [before, entrance, slide];
  calm();
  assert.equal(entrance.finished, true, 'the restarted entrance animation is finished');
  assert.equal(slide.finished, true, 'the box that would slide to its new size is finished');
  assert.equal(before.finished, false, 'an animation that was already playing is left alone');
});

test('endless animations, script animations and a segmented control highlight are left to play', () => {
  const calm0 = load(() => list);
  let list = [];
  const calm = calm0();
  const endless = css();
  endless.effect.getComputedTiming = () => ({ iterations: Infinity });
  endless.finish = () => {
    throw new Error('finish() throws on an endless animation');
  };
  const script = fake(); // a Web Animations one from the glass scripts: neither a CSS animation nor a transition
  const seg = transition({}, { closest: (sel) => (sel === '.seg' ? {} : null) });
  list = [endless, script, seg];
  assert.doesNotThrow(() => calm());
  assert.equal(script.finished, false);
  assert.equal(seg.finished, false);
});

test('the dissolve\'s own animations are not finished by calmSwitch', () => {
  let list = [];
  const calm = load(() => list)();
  const out = css({ animationName: 'agStyleOut' });
  out.effect.pseudoElement = '::view-transition-old(root)';
  const inn = css({ animationName: 'agStyleIn' });
  inn.effect.pseudoElement = '::view-transition-new(root)';
  const entrance = css();
  list = [out, inn, entrance];
  calm();
  assert.equal(out.finished, false);
  assert.equal(inn.finished, false);
  assert.equal(entrance.finished, true, 'while the entrance animation the switch restarted still is');
});

test('a browser without getAnimations does nothing and does not throw', () => {
  const calm = load(undefined)();
  assert.doesNotThrow(() => calm());
});
