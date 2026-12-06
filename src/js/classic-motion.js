// Classic motion (v1.5.7): the behaviour behind css/classic-motion.css. It only runs while the Classic UI is on (html has no "glass"
// class) and the system has not asked for reduced motion; it puts class "cm-fx" on <html> for as long as it is running. It is the
// Classic twin of js/glass-motion.js and js/glass-ios27.js, and it stands on its own: the helpers it needs are repeated below (and the
// tests check that they give the same numbers as the glass ones), so neither UI depends on the other's scripts.
//
//   press       A button, tab, tile or card is pressed in under the pointer on a spring and, on release, springs back past its size
//               and settles. (The ink ripple of motion.js keeps playing: it is the Classic look of a press.)
//   liquid      The tab pill and the highlight of a selector stretch along the way and squash across while they travel (the droplet
//               of the glass UI): the script measures how fast the highlight is really moving and hands CSS that pace as --lv.
//   menus       The dropdown and the Support menu grow out of their button, position, size and corner radius together, and fold
//               back into it.
//   toasts      The toast stack flows into the room a toast leaves.
//   pages       The four pages of Settings turn like the tab pages: the page you go to slides in from the side it lies on.
//   dialog      The Software update dialog grows out of the button that opened it, and folds back into it.
//
// Everything is made of transform-like properties (translate, scale) and opacity, never layout, so Classic stays light: nothing here
// blurs, filters or loops, and nothing runs while the app is idle. The pure helpers at the top are what the tests exercise.
(() => {
  'use strict';

  // ------------------------------------------------------------------------------------------ pure helpers

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // How far a control is pressed in. About 5 px along the long side, so a small button gives way visibly (down to 90 %) and a wide
  // tile barely (at most 1.5 %).
  function pressFor(w, h) {
    return clamp(1 - 5 / Math.max(w, h, 1), 0.9, 0.985);
  }

  // A computed `translate` along x as pixels. Chrome keeps percentages in it ("calc(124.9% + 5px)", "50%"), so they are
  // resolved against the width of the box. "none" is 0.
  function translateX(value, basis) {
    if (!value || value === 'none') return 0;
    const s = String(value).trim();
    let x = s;
    if (s.startsWith('calc(')) {
      let depth = 0;
      let i = 0;
      for (; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')' && --depth === 0) {
          i++;
          break;
        }
      }
      x = s.slice(0, i);
    } else {
      x = s.split(/\s+/)[0];
    }
    const re = /([+-]?)\s*(\d*\.?\d+(?:e[-+]?\d+)?)(%|px)/gi;
    let sum = 0;
    let m;
    while ((m = re.exec(x))) {
      const n = parseFloat(m[2]) * (m[1] === '-' ? -1 : 1);
      sum += m[3] === '%' ? (n * basis) / 100 : n;
    }
    return sum;
  }

  // One frame of the highlight's pace (px per 60 Hz frame), smoothed so a single odd frame does not twitch the stretch.
  const easePace = (prev, raw, frames) => prev + (raw - prev) * (1 - Math.pow(0.6, frames));
  // The pace as -1..1, what CSS reads as --lv (the stretch uses its size, so direction does not matter there).
  const stretchOf = (pace, norm) => clamp(pace / norm, -1, 1);

  // What it takes to make a box at `to` look like the box `from` (both { left, top, width, height }): a transform, and a
  // corner radius written as an ellipse so that the corners still look round once the box is squeezed.
  function flip(from, to, fromRadius, toRadius) {
    const sx = clamp(from.width / (to.width || 1), 0.05, 1.5);
    const sy = clamp(from.height / (to.height || 1), 0.05, 1.5);
    const rx = Math.min(fromRadius / sx, to.width / 2);
    const ry = Math.min(fromRadius / sy, to.height / 2);
    return {
      transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${sx}, ${sy})`,
      radius: `${rx}px / ${ry}px`,
      toRadius: `${toRadius}px`,
    };
  }

  // Which way a page turn goes: 1 forward (the new page lies after the old), -1 back, 0 when there is nothing to turn
  // (the same page, or a page that is not one of the pages: index -1).
  function turnDir(from, to) {
    if (from < 0 || to < 0 || from === to) return 0;
    return to > from ? 1 : -1;
  }

  // Where the centre of the button (src) lies inside the card, in px from the card's top left corner. Both are { left, top,
  // width, height }. Limited to a card's size beyond each side, so a button far away cannot fling the card in from nowhere.
  function originOf(src, card) {
    const x = src.left + src.width / 2 - card.left;
    const y = src.top + src.height / 2 - card.top;
    return {
      x: clamp(x, -card.width, card.width * 2),
      y: clamp(y, -card.height, card.height * 2),
    };
  }

  const api = { pressFor, translateX, easePace, stretchOf, flip, turnDir, originOf, clamp };
  if (typeof window !== 'undefined') window.AulaClassicMotion = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  // ------------------------------------------------------------------------------------------------- setup

  const doc = document;
  const root = doc.documentElement;
  const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const canAnimate = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

  // The spring curves live in the stylesheet (--cm-spring-*, --cm-t-*); the script reads them from there so that there is one set of
  // numbers.
  const FALLBACK_EASE = {
    bouncy: 'cubic-bezier(0.3, 1.4, 0.5, 1)',
    snappy: 'cubic-bezier(0.3, 1.2, 0.5, 1)',
    smooth: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
    press: 'cubic-bezier(0.2, 0.9, 0.3, 1.1)',
    rebound: 'cubic-bezier(0.3, 1.7, 0.5, 1)',
  };
  const FALLBACK_MS = { bouncy: 650, snappy: 560, smooth: 600, press: 200, rebound: 800 };
  const easeCache = {};
  const msCache = {};

  function ease(name) {
    if (easeCache[name]) return easeCache[name];
    let v = '';
    try {
      v = getComputedStyle(root).getPropertyValue(`--cm-spring-${name}`).trim();
    } catch (_) {
      /* fall back below */
    }
    if (!v || !(window.CSS && CSS.supports && CSS.supports('animation-timing-function', v))) v = FALLBACK_EASE[name];
    return (easeCache[name] = v);
  }

  function ms(name) {
    if (msCache[name]) return msCache[name];
    let v = 0;
    try {
      const t = getComputedStyle(root).getPropertyValue(`--cm-t-${name}`).trim();
      v = t.endsWith('ms') ? parseFloat(t) : parseFloat(t) * 1000;
    } catch (_) {
      /* fall back below */
    }
    return (msCache[name] = v > 0 ? v : FALLBACK_MS[name]);
  }

  // --------------------------------------------------------------------------------------------------- press

  function pressModule() {
    // The controls that are pressed in (the same list as the :active rules that step aside in classic-motion.css, section 2).
    const SEL = '.btn, .pill-btn, .icon-btn, .win-btn, .tab-btn, .seg-btn, .effect, .hm-dev, .sp-card, .lp-card, .start-btn, .swatch, .ka-key, .pk-preset';
    const held = new Map(); // element -> { anim }
    const rebound = new Map(); // element -> the rebound animation that is still playing

    const scaleOf = (el) => {
      const s = getComputedStyle(el).scale;
      return s === 'none' ? 1 : parseFloat(s) || 1;
    };

    const hostOf = (target) => {
      const el = target instanceof Element ? target.closest(SEL) : null;
      if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return null;
      return el.offsetWidth > 0 ? el : null;
    };

    function down(el) {
      if (held.has(el)) return;
      const prev = rebound.get(el);
      const from = scaleOf(el);
      if (prev) {
        prev.cancel();
        rebound.delete(el);
      }
      const anim = el.animate([{ scale: from }, { scale: pressFor(el.offsetWidth, el.offsetHeight) }], {
        duration: ms('press'),
        easing: ease('press'),
        fill: 'forwards',
      });
      held.set(el, { anim });
    }

    function up(el) {
      const st = held.get(el);
      if (!st) return;
      held.delete(el);
      const from = scaleOf(el);
      st.anim.cancel();
      const back = el.animate([{ scale: from }, { scale: 1 }], { duration: ms('rebound'), easing: ease('rebound') });
      rebound.set(el, back);
      const done = () => {
        if (rebound.get(el) === back) rebound.delete(el);
      };
      back.onfinish = done;
      back.oncancel = done;
    }

    const onDown = (e) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      const el = hostOf(e.target);
      if (el) down(el);
    };
    const releaseAll = () => {
      for (const el of Array.from(held.keys())) up(el);
    };
    const onKeyDown = (e) => {
      if (e.repeat || (e.key !== ' ' && e.key !== 'Enter')) return;
      const el = hostOf(e.target);
      if (el) down(el);
    };
    const onKeyUp = (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      const el = e.target instanceof Element ? e.target.closest(SEL) : null;
      if (el) up(el);
    };

    doc.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', releaseAll, true);
    window.addEventListener('pointercancel', releaseAll, true);
    window.addEventListener('blur', releaseAll);
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('keyup', onKeyUp, true);

    return () => {
      doc.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', releaseAll, true);
      window.removeEventListener('pointercancel', releaseAll, true);
      window.removeEventListener('blur', releaseAll);
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('keyup', onKeyUp, true);
      for (const st of held.values()) st.anim.cancel();
      held.clear();
      for (const a of rebound.values()) a.cancel();
      rebound.clear();
    };
  }

  // -------------------------------------------------------------------------------------------------- liquid

  function liquidModule() {
    const NORM = 6; // px per frame that counts as full speed
    const live = new Map(); // element -> tracker

    function readX(el, pseudo) {
      const cs = getComputedStyle(el, pseudo);
      return translateX(cs.translate, parseFloat(cs.width) || el.offsetWidth || 0);
    }

    function track(el, pseudo) {
      if (!el || live.has(el)) return;
      const now0 = performance.now();
      const st = { x: readX(el, pseudo), pace: 0, t: now0, begun: now0, idle: 0, raf: 0 };
      live.set(el, st);
      const tick = (now) => {
        if (!el.isConnected) {
          live.delete(el);
          return;
        }
        const frames = clamp((now - st.t) / 16.7, 0.25, 6);
        const x = readX(el, pseudo);
        const raw = (x - st.x) / frames;
        st.pace = easePace(st.pace, raw, frames);
        st.x = x;
        st.t = now;
        el.style.setProperty('--lv', stretchOf(st.pace, NORM).toFixed(3));
        st.idle = Math.abs(st.pace) < 0.05 && Math.abs(raw) < 0.05 ? st.idle + 1 : 0;
        if (st.idle >= 4 && now - st.begun > 120) {
          el.style.removeProperty('--lv');
          live.delete(el);
          return;
        }
        st.raf = requestAnimationFrame(tick);
      };
      st.raf = requestAnimationFrame(tick);
    }

    // A transition of the highlight starts (a click, a key, the code moving the selection).
    const onRun = (e) => {
      const t = e.target;
      if (!(t instanceof Element) || e.propertyName !== 'translate') return;
      if (!e.pseudoElement && t.matches('.tab-ind')) track(t, null);
      else if (e.pseudoElement === '::before' && t.matches('.seg')) track(t, '::before');
    };
    // The highlight follows a finger with no transition at all; the moves tell that it is travelling.
    const onMove = (e) => {
      const host = e.target instanceof Element ? e.target.closest('.tabs.is-dragging, .seg.is-dragging') : null;
      if (!host) return;
      if (host.classList.contains('tabs')) track(doc.getElementById('tabInd'), null);
      else track(host, '::before');
    };
    doc.addEventListener('transitionrun', onRun, true);
    doc.addEventListener('pointermove', onMove, true);

    return () => {
      doc.removeEventListener('transitionrun', onRun, true);
      doc.removeEventListener('pointermove', onMove, true);
      for (const [el, st] of live) {
        cancelAnimationFrame(st.raf);
        el.style.removeProperty('--lv');
      }
      live.clear();
    };
  }

  // ---------------------------------------------------------------------------------------------------- menus

  function menuModule() {
    const pops = ['selPop', 'supPop'].map((id) => doc.getElementById(id)).filter(Boolean);
    if (!pops.length) return () => {};
    const open = new Map(); // menu -> { trigger, rect, radius } while it is open

    const triggerOf = (pop) =>
      pop.id === 'selPop'
        ? doc.querySelector('[aria-controls="selPop"][aria-expanded="true"]')
        : doc.querySelector('[data-support][aria-expanded="true"]');
    const radiusOf = (el, fallback, max) => {
      const r = parseFloat(getComputedStyle(el).borderTopLeftRadius);
      return Math.min(Number.isFinite(r) ? r : fallback, max);
    };
    const plain = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height });

    function onOpen(pop) {
      const trigger = triggerOf(pop);
      let i = 0;
      for (const row of pop.querySelectorAll('.sel-item, .sup-head, .sup-item')) row.style.setProperty('--i', String(i++));
      if (!trigger) return;
      const to = plain(pop.getBoundingClientRect());
      const from = plain(trigger.getBoundingClientRect());
      if (!to.width || !to.height) return;
      const toRadius = radiusOf(pop, 14, 1e4);
      open.set(pop, { trigger, rect: to, radius: toRadius });
      const f = flip(from, to, radiusOf(trigger, 11, from.height / 2), toRadius);
      pop.animate(
        [
          { transformOrigin: '0 0', transform: f.transform, borderRadius: f.radius },
          { transformOrigin: '0 0', transform: 'none', borderRadius: f.toRadius },
        ],
        { duration: ms('bouncy'), easing: ease('bouncy') },
      );
    }

    // The menu is hidden the moment it closes, so a copy of it folds back into the button.
    function onClose(pop) {
      const st = open.get(pop);
      if (!st || !pop.parentNode) return;
      open.delete(pop);
      const from = plain(st.trigger.getBoundingClientRect());
      if (!from.width) return;
      const ghost = pop.cloneNode(true);
      ghost.hidden = false;
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      ghost.classList.add('cm-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      pop.parentNode.append(ghost);
      const f = flip(from, st.rect, radiusOf(st.trigger, 11, from.height / 2), st.radius);
      const gone = () => ghost.remove();
      const a = ghost.animate(
        [
          { transformOrigin: '0 0', transform: 'none', borderRadius: f.toRadius, opacity: 1 },
          { transformOrigin: '0 0', transform: 'none', borderRadius: f.toRadius, opacity: 1, offset: 0.35 },
          { transformOrigin: '0 0', transform: f.transform, borderRadius: f.radius, opacity: 0 },
        ],
        { duration: 300, easing: ease('smooth'), fill: 'forwards' },
      );
      for (const c of Array.from(ghost.children)) c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: 'forwards' });
      a.onfinish = gone;
      a.oncancel = gone;
      setTimeout(gone, 700);
    }

    const mo = new MutationObserver((list) => {
      for (const pop of new Set(list.map((r) => r.target))) (pop.hidden ? onClose : onOpen)(pop);
    });
    for (const pop of pops) mo.observe(pop, { attributes: true, attributeFilter: ['hidden'] });
    return () => {
      mo.disconnect();
      open.clear();
      doc.querySelectorAll('.cm-ghost').forEach((g) => g.remove());
    };
  }

  // --------------------------------------------------------------------------------------------------- toasts

  function toastModule() {
    const box = doc.getElementById('toasts');
    if (!box) return () => {};
    let tops = new Map(); // toast -> where it sat, in the box
    const snap = () => {
      tops = new Map(Array.from(box.children).map((c) => [c, c.offsetTop]));
    };
    snap();
    const mo = new MutationObserver(() => {
      for (const c of Array.from(box.children)) {
        if (!tops.has(c)) continue; // a new toast comes in with its own entrance
        const dy = tops.get(c) - c.offsetTop;
        if (Math.abs(dy) < 1) continue;
        c.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: ms('bouncy'), easing: ease('bouncy') });
      }
      snap();
    });
    mo.observe(box, { childList: true });
    return () => mo.disconnect();
  }

  // --------------------------------------------------------------------------------------------------- pages

  function pagesModule() {
    const pages = Array.from(doc.querySelectorAll('.set-page'));
    if (pages.length < 2) return () => {};
    const shown = () => pages.findIndex((p) => !p.hidden);
    let cur = shown();
    // The turn is over. A page that finished its turn goes from .cm-turn to .cm-turned in one step, so it never has a moment with no
    // animation rule of this layer: without the swap the page would pick up the entrance of the Settings boxes (lite.css, frostRise)
    // and start it from 14 px lower, a jump right after the page has settled. A turn that was cut short (the whole tab went away:
    // animationcancel) only drops .cm-turn: the page is not shown, so nothing can start, and it keeps the entrance of its tab when
    // it comes back instead of turning a second time.
    const over = (e) => {
      if (e.target !== e.currentTarget || !/^cmPage/.test(e.animationName)) return; // the page's own turn, not the rise of its tab
      const page = e.currentTarget;
      page.classList.remove('cm-turn');
      if (e.type === 'animationend') page.classList.add('cm-turned');
    };
    // .cm-turned only ever goes while the page is not on screen (hidden itself, or inside a hidden tab): taking it off a page that is
    // shown would start the entrance on it. Nothing starts on a page that is not rendered.
    const settle = () => {
      for (const p of pages) if (p.hidden) p.classList.remove('cm-turn', 'cm-turned');
    };
    const mo = new MutationObserver(() => {
      settle();
      const next = shown();
      const dir = turnDir(cur, next);
      cur = next;
      if (!dir) return;
      const page = pages[next];
      page.classList.remove('cm-turned');
      page.style.setProperty('--dx', `${dir * 22}px`);
      page.classList.add('cm-turn');
    });
    for (const p of pages) {
      p.addEventListener('animationend', over);
      p.addEventListener('animationcancel', over);
      mo.observe(p, { attributes: true, attributeFilter: ['hidden'] });
    }
    // Leaving the Settings tab: the pages are not rendered any more, so the mark can go, and the page arrives with its tab (the tab's
    // own slide and the rise of the boxes) the next time, as it always did.
    const tabPanel = pages[0].closest('.panel');
    const tabMo = new MutationObserver(() => {
      if (!tabPanel.hidden) return;
      for (const p of pages) p.classList.remove('cm-turn', 'cm-turned');
    });
    if (tabPanel) tabMo.observe(tabPanel, { attributes: true, attributeFilter: ['hidden'] });
    return () => {
      mo.disconnect();
      tabMo.disconnect();
      for (const p of pages) {
        p.removeEventListener('animationend', over);
        p.removeEventListener('animationcancel', over);
        p.classList.remove('cm-turn', 'cm-turned');
        p.style.removeProperty('--dx');
      }
    };
  }

  // -------------------------------------------------------------------------------------------------- dialog

  function dialogModule() {
    const box = doc.getElementById('upd');
    const card = box && box.querySelector('.upd-card');
    if (!box || !card) return () => {};
    let src = null; // the button that was pressed last, and when
    let at = 0;
    const onClick = (e) => {
      const b = e.target instanceof Element ? e.target.closest('button') : null;
      if (!b) return;
      src = b;
      at = performance.now();
    };
    const clear = () => {
      box.style.removeProperty('--cm-ox');
      box.style.removeProperty('--cm-oy');
    };
    const mo = new MutationObserver(() => {
      if (box.hidden) return; // closing: the card folds back to where it grew from
      const fresh = src && src.isConnected && !box.contains(src) && performance.now() - at < 600;
      if (!fresh) {
        clear(); // opened by itself (a new version was found): it grows from its own centre
        return;
      }
      // offsetLeft / offsetTop and the sizes do not change with the card's own scale, so they are right while it is still small at
      // the start of its entrance (getBoundingClientRect of the card would not be).
      const b = box.getBoundingClientRect();
      const o = originOf(src.getBoundingClientRect(), {
        left: b.left + card.offsetLeft,
        top: b.top + card.offsetTop,
        width: card.offsetWidth,
        height: card.offsetHeight,
      });
      box.style.setProperty('--cm-ox', `${Math.round(o.x)}px`);
      box.style.setProperty('--cm-oy', `${Math.round(o.y)}px`);
      src = null;
    });
    mo.observe(box, { attributes: true, attributeFilter: ['hidden'] });
    doc.addEventListener('click', onClick, true);
    return () => {
      mo.disconnect();
      doc.removeEventListener('click', onClick, true);
      clear();
    };
  }

  // ------------------------------------------------------------------------------------------- on and off

  let stop = null;

  function sync() {
    const want = !root.classList.contains('glass') && canAnimate && !(motionQuery && motionQuery.matches);
    if (want && !stop) {
      root.classList.add('cm-fx');
      const parts = [pressModule, liquidModule, menuModule, toastModule, pagesModule, dialogModule].map((make) => {
        try {
          return make();
        } catch (err) {
          if (window.console) console.warn('classic motion:', err); // one part failing must not take the others down
          return () => {};
        }
      });
      stop = () => parts.forEach((fn) => {
        try {
          fn();
        } catch (_) {
          /* already gone */
        }
      });
    } else if (!want && stop) {
      stop();
      stop = null;
      root.classList.remove('cm-fx');
    }
  }

  api.active = () => !!stop;

  function init() {
    sync();
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['class'] });
    if (motionQuery) {
      if (motionQuery.addEventListener) motionQuery.addEventListener('change', sync);
      else if (motionQuery.addListener) motionQuery.addListener(sync);
    }
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})();
