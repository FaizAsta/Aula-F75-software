#!/usr/bin/env node
/*
 * Regenerates every picture in docs/screenshots from the REAL app UI (src/index.html and every script), so the README
 * always shows what the app looks like now.
 *
 *   npm install --no-save playwright sharp    (once; sharp is optional and makes the files about 4x smaller)
 *   npx playwright install chromium           (once; the browser)
 *   npm run screenshots                       (all pictures, about two minutes)
 *   npm run screenshots -- lighting battery   (only the ones named; see the SHOTS list below)
 *   npm run screenshots -- --list             (the names)
 *
 * WHEN TO RUN IT: whenever the UI changes (layout, colours, text, a new tab, setting, dialog or screen), run it and
 * commit the new pictures with the change. If you add a screen, add a scene for it below and a line for it in README.md.
 *
 * How it works: the page is served from a tiny local web server and opened in headless Chromium at the app's default
 * window size (1200 x 800). Inside the desktop app the page talks to Electron through `window.aulaHost`; here a stand-in
 * for it is installed before the page starts (settings, window buttons, updates). Keyboards are simulated:
 *   - the built-in Demo keyboard,
 *   - the 2.4G dongle, the USB-C cable and a sleeping keyboard, built from the same fakes the tests use (test/fake-*.js),
 *   - an F75 Max (fake-max.js),
 *   - an F75 HE on its 2.4G dongle (the simulated keyboard in src/js/he.js, behind the same HID surface a real one has).
 * No keyboard, no Electron and no Windows are needed. The pictures show a simulated keyboard, never real hardware.
 *
 * Environment: CHROMIUM_PATH = a Chromium / Chrome executable to use instead of Playwright's own browser.
 *              SHOT_SCALE    = device pixel ratio (default 2, so the text stays sharp on high-resolution screens).
 *              SHOT_NO_OPTIMIZE = 1 keeps the pictures exactly as the browser made them (needs no sharp, files are bigger).
 *              SHOT_NO_PRESET   = 1 leaves the preset background picture out of the Settings > Theme picture.
 */
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

let chromium;
let sharp = null; // optional: shrinks the pictures (see finish())
try {
  sharp = require('sharp');
} catch (_) {
  /* the pictures are then saved as the browser made them: bigger files, same look */
}
for (const name of ['playwright', 'playwright-core']) {
  try {
    ({ chromium } = require(name));
    break;
  } catch (_) {
    /* try the next one */
  }
}

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'screenshots');
const PKG = require(path.join(ROOT, 'package.json'));
const W = 1200; // the app's default window size (main.js)
const H = 800;
const SCALE = Number(process.env.SHOT_SCALE) || 2;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------ local web server

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.normalize(path.join(ROOT, decodeURIComponent(req.url.split('?')[0])));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}/src/index.html` })));
}

// ----------------------------------------------------------------------------------- the stand-in for the Electron side

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const FAKES = { 'fake-hid': read('test', 'fake-hid.js'), 'fake-cable': read('test', 'fake-cable.js'), 'fake-max': read('test', 'fake-max.js') };
const BACKGROUNDS = fs.existsSync(path.join(ROOT, 'src', 'img', 'backgrounds')) ? fs.readdirSync(path.join(ROOT, 'src', 'img', 'backgrounds')).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)) : [];

const previousVersion = (v) => {
  const [a, b, c] = v.split('.').map(Number);
  return c > 0 ? `${a}.${b}.${c - 1}` : b > 0 ? `${a}.${b - 1}.0` : `${a}.0.0`;
};

/**
 * Runs inside the page before any of its own scripts (it must not use anything from this file except its two arguments).
 * `fakes` holds the test doubles as functions: the page's security policy forbids building code from text at run time.
 */
function pageSetup(cfg, fakes) {
  const memory = { 'aula.prefs': JSON.stringify(cfg.prefs), ...(cfg.memory || {}) };
  const winCbs = [];
  const upd = {};
  window.__upd = upd;
  window.__setMaximized = (m) => winCbs.forEach((cb) => cb({ maximized: !!m }));
  const keep = { closeToTray: true, openAtLogin: false, startMinimized: false, autoUpdate: true };
  const none = () => {};
  // The media session reader of the desktop app (nowplaying.js): a stand-in the scene below feeds with a cover.
  window.__npHs = new Set();
  window.__npEmit = (info) => window.__npHs.forEach((h) => h(info));
  window.aulaHost = {
    nowPlaying: { onTrack: (cb) => (window.__npHs.add(cb), () => window.__npHs.delete(cb)), start: async () => ({ supported: true, current: null }), stop: async () => true },
    getSettings: async () => ({ ...keep }),
    setSettings: async (patch) => Object.assign(keep, patch),
    version: async () => cfg.version,
    openSupport: async () => true, // the Support menu: the real app opens the link in the browser
    listBackgrounds: async () => cfg.backgrounds,
    loadMemory: () => memory,
    setMemory: (k, v) => {
      memory[k] = v;
    },
    removeMemory: (k) => {
      delete memory[k];
    },
    winControl: none,
    setTheme: none,
    winState: async () => ({ maximized: false }),
    onWinState: (cb) => {
      winCbs.push(cb);
      return none;
    },
    frost: { supported: false, set: none },
    onPower: () => none,
    bluetoothBattery: async () => null,
    setTray: none,
    notify: none,
    saveFile: async () => true,
    openFile: async () => null,
    update: {
      info: async () => ({ enabled: true, current: cfg.version }),
      pending: async () => null,
      latest: async () => null,
      check: async () => ({ status: 'current', current: cfg.version }),
      start: async () => ({ ok: true }),
      install: async () => ({ ok: true }),
      cancel: none,
      dismiss: none,
      onBadge: (cb) => (upd.badge = cb),
      onAvailable: (cb) => (upd.available = cb),
      onProgress: (cb) => (upd.progress = cb),
      onState: (cb) => (upd.state = cb),
    },
  };
  window.confirm = () => true;

  // Simulated keyboards. They are built on first use, which is after protocol.js, layout.js and mock.js have loaded.
  if (!cfg.scenario || cfg.scenario === 'demo') {
    Object.defineProperty(navigator, 'hid', { value: undefined, configurable: true });
    return;
  }
  let hid = null;
  const mods = {};
  const assert = { equal: (a, b, m) => { if (a !== b) throw new Error(m || `${a} !== ${b}`); } };
  const req = (p) => {
    const f = p.split('/').pop().replace(/\.js$/, '');
    if (f === 'protocol') return window.AulaProtocol;
    if (f === 'keys') return window.AulaKeys;
    if (f === 'layout') return window.AulaLayout;
    if (f === 'strict') return assert;
    return load(f);
  };
  const load = (name) => {
    if (!mods[name]) {
      mods[name] = { exports: {} };
      fakes[name](mods[name], mods[name].exports, req);
    }
    return mods[name].exports;
  };
  const build = () => {
    const L = window.AulaLayout;
    const mock = (opts) => new window.AulaMock.MockKeyboard({ latency: 14, battery: 78, ledCount: L.requiredLeds() > 96 ? 126 : 96, layoutKeys: L.KEYS.slice(), ...opts });
    if (cfg.scenario === 'max' || cfg.scenario === 'maxscreen') {
      const { FakeCable, FakeDongle, FakeDisplay } = load('fake-max');
      const list = [new FakeCable(), new FakeDongle({ percent: 77 })];
      if (cfg.scenario === 'maxscreen') list.push(new FakeDisplay()); // the screen interface of the USB-C connection
      return { getDevices: async () => list.slice(), addEventListener() {}, removeEventListener() {}, requestDevice: async () => [] };
    }
    if (cfg.scenario === 'he') {
      const list = [new window.AulaHe.SimKeyboard({ frame: 32, percent: 64 })];
      return { getDevices: async () => list.slice(), addEventListener() {}, removeEventListener() {}, requestDevice: async () => [] };
    }
    const { FakeHid, SilentBackend, DONGLE, CABLE } = load('fake-hid');
    const { CableKeyboard } = load('fake-cable');
    const h = new FakeHid();
    if (cfg.scenario === 'charging') {
      h.add(DONGLE, mock({}));
      h.add(CABLE, new CableKeyboard({ layoutKeys: L.KEYS.slice() }));
    } else if (cfg.scenario === 'cable') {
      h.add(CABLE, new CableKeyboard({ layoutKeys: L.KEYS.slice() }));
    } else if (cfg.scenario === 'asleep') {
      h.add(DONGLE, mock({ online: false })); // answers "not online": the keyboard is asleep
    } else if (cfg.scenario === 'silent') {
      h.add(DONGLE, new SilentBackend()); // never answers: the app keeps trying to wake it
    }
    return h;
  };
  const get = () => hid || (hid = build());
  Object.defineProperty(navigator, 'hid', {
    configurable: true,
    value: {
      getDevices: () => get().getDevices(),
      requestDevice: () => get().requestDevice(),
      addEventListener: (t, fn) => get().addEventListener(t, fn),
      removeEventListener: (t, fn) => get().removeEventListener(t, fn),
    },
  });
}

// ----------------------------------------------------------------------------------------------------- page helpers

// Segoe UI is what Windows uses; where it is missing (Linux, macOS) Inter is the closest. Windows corners are 8 px.
const LOOK = `
  :root { --font: "Segoe UI Variable Text", "Segoe UI", "Inter", system-ui, sans-serif; --font-display: "Segoe UI Variable Display", "Segoe UI", "Inter Display", "Inter", system-ui, sans-serif; }
  html, body { background: transparent !important; }
  .shell { border-radius: 8px; overflow: hidden; }
  * { caret-color: transparent !important; }
`;

// pageSetup plus the fake keyboards, as one script for addInitScript (which is not held to the page's security policy).
function initScript(cfg) {
  const fakes = Object.entries(FAKES)
    .map(([name, src]) => `${JSON.stringify(name)}: function (module, exports, require) {\n${src}\n}`)
    .join(',\n');
  return `(${pageSetup.toString()})(${JSON.stringify(cfg)}, {\n${fakes}\n});`;
}

/** Shrinks a finished picture to a 256-colour PNG (transparent corners kept) when sharp is installed. */
async function finish(file) {
  if (!sharp || process.env.SHOT_NO_OPTIMIZE) return;
  const buf = await sharp(file).png({ palette: true, quality: 90, effort: 8, dither: 1, compressionLevel: 9 }).toBuffer();
  fs.writeFileSync(file, buf);
}

const state = { browser: null, base: '' };

async function open(scenario = 'demo', { theme = 'dark', model = 'f75', demo, extra = {}, memory = {} } = {}) {
  const ctx = await state.browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: SCALE, reducedMotion: 'no-preference', colorScheme: theme === 'light' ? 'light' : 'dark' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => m.type() === 'error' && errors.push('console.error: ' + m.text()));
  // styleAsked: the "Which UI do you want to use?" question after Start has been answered, so Start goes straight to the devices
  const prefs = { demo: demo !== undefined ? demo : scenario === 'demo', model, modelSet: true, theme, styleAsked: true, ...extra };
  await page.addInitScript({ content: initScript({ prefs, scenario, version: PKG.version, backgrounds: BACKGROUNDS, memory }) });
  await page.goto(state.base);
  await page.waitForFunction(() => window.aulaApp && document.querySelector('#hmStart'));
  await page.addStyleTag({ content: LOOK });
  page.errors = errors;
  page.ctx = ctx;
  await wait(900); // the start screen's entrance
  return page;
}

/** The device screen shows one keyboard at a time (the big box): brings the one whose text matches to the front. */
async function showDevice(page, card) {
  const src = card instanceof RegExp ? { re: card.source, flags: card.flags } : { text: String(card) };
  const ok = await page.evaluate((c) => window.AulaDevices.show(c.re ? new RegExp(c.re, c.flags) : c.text), src);
  if (!ok) throw new Error(`no keyboard on the device screen matches ${card}`);
  await wait(500); // the slide
}

/** Start -> device list -> pick the card whose text matches -> the main screen. */
async function enter(page, card = /Demo AULA F75(?! Pro)/, { ready = true } = {}) {
  await page.click('#hmStart');
  const wantsDemo = /demo/i.test(card instanceof RegExp ? card.source : String(card));
  await page.waitForSelector(wantsDemo ? '#hmDemos' : '#hmList .hm-dev');
  await wait(500);
  // The simulated keyboards sit behind the small "Demo keyboards" button beside Search again: it is pressed first.
  if (wantsDemo) {
    await page.click('#hmDemos');
    await page.waitForFunction(() => document.getElementById('hmTitle').textContent === 'Demo keyboards');
    await wait(400);
  }
  await showDevice(page, card);
  await page.locator('#hmList .hm-dev[data-pos="cur"]').first().click();
  await page.waitForFunction(() => document.querySelector('.shell').dataset.screen === 'app');
  if (ready) await page.waitForFunction(() => window.aulaApp.session.ready || (window.aulaApp.max && window.aulaApp.max.active()), null, { timeout: 15000 });
  await wait(2200); // the keyboard's intro animation and the screen's fade
}

const tab = async (page, name, ms = 500) => {
  await page.evaluate((n) => window.aulaApp.setTab(n), name);
  await wait(ms);
};

// The F75 Max / F75 HE pages share one scrolling box (#maxRoot): a picture is taken from the top of the page, as a person opens it.
const toTop = async (page) => {
  await page.evaluate(() => {
    const box = document.getElementById('maxRoot');
    if (box) box.scrollTop = 0;
  });
  await wait(300);
};

const settingsPage = async (page, name) => {
  await page.click(`#segSetPage [data-set-page="${name}"]`);
  await wait(400);
};

async function snap(page, name, opts = {}) {
  await page.mouse.move(W - 3, H - 3); // park the pointer where it hovers nothing
  await wait(250);
  const file = path.join(OUT, name + '.png');
  await page.screenshot({ path: file, omitBackground: true, ...opts });
  await finish(file);
  console.log('  wrote', path.relative(ROOT, file));
  return file;
}

/** The F75 Max's Screen cover card, switched on, with a cover "playing": turns the feature on (it is off until then) and feeds the media reader a song. */
async function playDemoSong(page) {
  await page.click('#mxCoverOn');
  await wait(400);
  await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 640;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 640, 640);
    grad.addColorStop(0, '#ff5f6d');
    grad.addColorStop(1, '#2b1055');
    g.fillStyle = grad;
    g.fillRect(0, 0, 640, 640);
    g.fillStyle = '#ffd166';
    g.beginPath();
    g.arc(320, 300, 170, 0, 7);
    g.fill();
    window.__npEmit({ key: 'demo', title: 'Midnight City', artist: 'M83', album: 'Hurry Up, We’re Dreaming', app: 'Spotify.exe', playing: true, cover: c.toDataURL('image/png').split(',')[1] });
  });
  await wait(900);
}

const check = (page, what, ignore) => {
  const errs = page.errors.filter((e) => !(ignore && ignore.test(e)));
  if (errs.length) throw new Error(`${what}: the page reported errors:\n  ${errs.slice(0, 3).join('\n  ')}`);
};

// A page of HTML made here (for the sheets that put several pictures together), photographed the same way.
async function sheet(name, html, width) {
  const ctx = await state.browser.newContext({ viewport: { width, height: 100 }, deviceScaleFactor: SCALE });
  const page = await ctx.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>${SHEET_CSS}</style>${html}`);
  await wait(300);
  const file = path.join(OUT, name + '.png');
  await page.screenshot({ path: file, fullPage: true, omitBackground: true });
  await finish(file);
  console.log('  wrote', path.relative(ROOT, file));
  await ctx.close();
}

const SHEET_CSS = `
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b0e15; color: #e8ecf5; font: 15px/1.45 "Segoe UI", "Inter", system-ui, sans-serif; }
  .wrap { padding: 28px 32px 32px; }
  h1 { margin: 0 0 4px; font-size: 24px; font-weight: 650; }
  p.sub { margin: 0 0 22px; color: #98a2b8; }
  .grid { display: grid; gap: 22px 18px; }
  .cell { text-align: center; }
  .cell img { max-width: 100%; display: block; margin: 0 auto 8px; }
  .cell b { font-weight: 600; font-size: 14px; }
  .stack { display: grid; gap: 10px; justify-items: center; }
  .stack img { display: block; max-width: 100%; }
  figure { margin: 0; text-align: center; } figcaption { margin: 8px 0 6px; color: #98a2b8; font-size: 14px; }
`;

// ------------------------------------------------------------------------------------------------------------ scenes
// Each scene opens a fresh page, drives the real UI into the state worth showing and saves one or more pictures.

const SHOTS = {
  async start() {
    const page = await open();
    await wait(900);
    await snap(page, 'start');
    check(page, 'start');
    await page.ctx.close();
  },

  // The small Demo keyboards button beside Search again opens a list of the simulated keyboards.
  async 'demo-keyboards'() {
    const page = await open('charging');
    await page.click('#hmStart');
    await page.waitForSelector('#hmDemos');
    await wait(500);
    await page.click('#hmDemos');
    await page.waitForFunction(() => document.querySelectorAll('#hmList .hm-dev').length === 5 && document.getElementById('hmTitle').textContent === 'Demo keyboards');
    await wait(1800);
    await snap(page, 'demo-keyboards');
    check(page, 'demo-keyboards');
    await page.ctx.close();
  },

  // The two pictures on the cards of the "Which UI do you want to use?" question (src/img/ui/classic.webp and glass.webp): the Lighting tab of the real app in
  // each UI, over the same background picture so only the UI differs. They ship inside the app, so re-make them when the UI changes.
  async 'ui-previews'() {
    if (!sharp) throw new Error('sharp is needed to make the UI previews: npm install --no-save sharp');
    const dir = path.join(ROOT, 'src', 'img', 'ui');
    fs.mkdirSync(dir, { recursive: true });
    const preset = BACKGROUNDS[0];
    for (const style of ['classic', 'glass']) {
      const page = await open('demo', { extra: { style }, memory: preset ? { 'aula.bgPreset': preset, 'aula.bgOpacity': '0.5' } : {} });
      await enter(page);
      await tab(page, 'lighting', 1200);
      await wait(800);
      await page.mouse.move(W - 3, H - 3); // park the pointer where it hovers nothing
      await wait(250);
      const file = path.join(dir, style + '.webp');
      await sharp(await page.screenshot({ omitBackground: true })).resize(960, 640).webp({ quality: 82, effort: 6 }).toFile(file);
      console.log('  wrote', path.relative(ROOT, file));
      check(page, 'ui-previews', /status of 404/); // the very first run: the card pictures this scene makes are not there yet
      await page.ctx.close();
    }
  },

  // The Support button in the header, with its menu open.
  // Liquid glass needs a picture to bend, so this one runs over the preset background that ships with the app.
  async 'lighting-glass'() {
    const preset = BACKGROUNDS[0];
    const page = await open('demo', { extra: { style: 'glass' }, memory: preset ? { 'aula.bgPreset': preset, 'aula.bgOpacity': '0.5' } : {} });
    await enter(page);
    await tab(page, 'lighting', 1200);
    await wait(800);
    await snap(page, 'lighting-glass');
    check(page, 'lighting-glass');
    await page.ctx.close();
  },

  // The same Lighting tab with the Realistic type of glass (Settings > Theme > Liquid glass > Glass type): thick glass that bends the picture
  // at its edge, with a colour fringe. Normal glass is the picture above.
  async 'lighting-glass-realistic'() {
    const preset = BACKGROUNDS[0];
    const page = await open('demo', { extra: { style: 'glass', glassType: 'realistic' }, memory: preset ? { 'aula.bgPreset': preset, 'aula.bgOpacity': '0.5' } : {} });
    await enter(page);
    await tab(page, 'lighting', 1200);
    await wait(800);
    await snap(page, 'lighting-glass-realistic');
    check(page, 'lighting-glass-realistic');
    await page.ctx.close();
  },

  async 'light-theme'() {
    const page = await open('demo', { theme: 'light' });
    await enter(page);
    await snap(page, 'light-theme');
    check(page, 'light-theme');
    await page.ctx.close();
  },

  async sending() {
    const page = await open();
    await enter(page);
    // Slow the simulated keyboard down so the transfer can be caught in the middle.
    await page.evaluate(() => {
      const M = window.AulaMock.MockKeyboard.prototype;
      const send = M.send;
      M.send = async function (p) {
        await new Promise((r) => setTimeout(r, 90));
        return send.call(this, p);
      };
    });
    await page.locator('#effects button').nth(5).click(); // Rainbow wheel
    await wait(400);
    await page.click('#btnApply');
    await page.waitForFunction(() => !document.getElementById('progress').hidden, null, { timeout: 5000 });
    await wait(700);
    await snap(page, 'sending');
    await page.waitForFunction(() => !window.aulaApp.session.dirty, null, { timeout: 30000 });
    check(page, 'sending');
    await page.ctx.close();
  },

  async 'per-key'() {
    const page = await open();
    await enter(page);
    await tab(page, 'perkey');
    await page.click('#pkSelAll');
    await page.click('#pkPaintSel');
    await wait(150);
    await page.click('#segPaint [data-paint="gradient"]');
    await page.click('#pkAll');
    await wait(900);
    await snap(page, 'per-key');
    check(page, 'per-key');
    await page.ctx.close();
  },

  async keys() {
    const page = await open();
    await enter(page);
    await tab(page, 'keys');
    await page.waitForFunction(() => window.aulaApp.keys.ka.state.status === 'ready', null, { timeout: 10000 });
    await page.evaluate(() => window.aulaApp.keys.pick(window.AulaLayout.KEYS.find((k) => k.n === 'Caps')));
    await wait(300);
    await page.click('#kaGroups [data-group="fkeys"]');
    await wait(200);
    await page.locator('#kaGrid .ka-key').nth(12).click(); // F13 on Caps, not applied yet
    await wait(900);
    await snap(page, 'keys');
    check(page, 'keys');
    await page.ctx.close();
  },

  async charging() {
    const page = await open('charging');
    await enter(page, /dongle/i);
    await tab(page, 'battery', 1200);
    await snap(page, 'charging');
    check(page, 'charging');
    await page.ctx.close();
  },

  // The app is still talking to a keyboard that has not answered yet ("Waking the keyboard, attempt 2 of 3").
  async connecting() {
    const page = await open('silent');
    await page.click('#hmStart');
    await page.waitForSelector('#hmList .hm-dev');
    await wait(600);
    await page.locator('#hmList .hm-dev[data-pos="cur"]').first().click();
    await page.waitForFunction(() => !document.getElementById('overlay').hidden && /attempt 2/.test(document.getElementById('ovBody').textContent), null, { timeout: 40000 });
    await wait(400);
    await snap(page, 'connecting');
    check(page, 'connecting');
    await page.ctx.close();
  },

  // The keyboard answered that it is asleep.
  async asleep() {
    const page = await open('asleep');
    await page.click('#hmStart');
    await page.waitForSelector('#hmList .hm-dev');
    await wait(600);
    await page.locator('#hmList .hm-dev[data-pos="cur"]').first().click();
    await page.waitForFunction(() => !document.getElementById('overlay').hidden && /asleep/.test(document.getElementById('ovTitle').textContent), null, { timeout: 20000 });
    await wait(1200);
    await snap(page, 'asleep');
    check(page, 'asleep');
    await page.ctx.close();
  },

  async settings() {
    const page = await open();
    await enter(page);
    await tab(page, 'settings');
    await snap(page, 'settings');
    check(page, 'settings');
    await page.ctx.close();
  },

  async 'settings-theme'() {
    const page = await open();
    await enter(page);
    await tab(page, 'settings');
    await settingsPage(page, 'theme');
    const tile = page.locator('#bgPresets .bg-tile[data-preset]').first();
    // SHOT_NO_PRESET=1 leaves the picture off (the pictures in src/img/backgrounds are shown behind the app otherwise).
    if (!process.env.SHOT_NO_PRESET && (await tile.count())) {
      await tile.click();
      await wait(5200); // the "Background set." note fades out by itself
    }
    await page.evaluate(() => {
      const box = document.getElementById('bgPresetSet');
      if (box && !box.hidden) box.scrollIntoView({ block: 'end' }); // the preset pictures, at the bottom of the Theme page
    });
    await wait(500);
    await snap(page, 'settings-theme');
    check(page, 'settings-theme');
    await page.ctx.close();
  },

  // The F75 Max (experimental): a simulated one on its 2.4G dongle, found and opened the way a real one is. Its picture is the white / blue /
  // purple board (src/img/board, made by scripts/render-board/render.py).
  async max() {
    const page = await open('max');
    await enter(page, /F75 Max/i);
    await wait(800);
    await snap(page, 'max');
    check(page, 'max');
    await page.ctx.close();
  },

  // The F75 Max's Lighting section with the Screen cover card (right column, under the lighting controls): a simulated Max on its cable,
  // and a cover that is "playing".
  async maxScreen() {
    const page = await open('maxscreen');
    await enter(page, /F75 Max/i);
    await wait(800);
    await playDemoSong(page);
    await page.evaluate(() => {
      const card = document.getElementById('mxCoverCard');
      if (card) card.scrollIntoView({ block: 'start' }); // the card in view, from its title down
    });
    await wait(400);
    await snap(page, 'max-screen');
    check(page, 'max-screen');
    await page.ctx.close();
  },

  // The same card with the Vinyl disc style and its "Disc speed" slider. It also drives the slider the way a person does and checks what reaches
  // the simulated screen (the stream's header holds the frame count and one delay byte per frame, in 2 ms ticks): the loop goes at 50% to begin with,
  // a drag is ONE new upload at the end and not one per step, a speed put back to what the screen shows sends nothing, and the Square style has no slider.
  async maxScreenVinyl() {
    const page = await open('maxscreen');
    await enter(page, /F75 Max/i);
    await wait(800);
    const ok = (c, m) => {
      if (!c) throw new Error(m);
    };
    const sent = () => page.evaluate(() => window.aulaApp.max.max.display.device.chunks.length); // output reports the simulated screen has been given
    const header = () => page.evaluate(() => {
      const first = window.aulaApp.max.max.display.device.chunks[0]; // the first chunk starts with the stream's header
      return { frames: first[0], ticks: [...first.slice(1, 1 + first[0])] };
    });
    const want = (pct) => page.evaluate((p) => window.AulaMaxScreen.vinylDelay(p) / 2, pct); // what the header byte of every frame must be
    const forgetSent = () => page.evaluate(() => { window.aulaApp.max.max.display.device.chunks.length = 0; });
    const hidden = () => page.evaluate(() => document.getElementById('mxCoverSpeedField').hidden);
    const speed = () => page.evaluate(() => Number(document.getElementById('mxCoverSpeed').value));

    await playDemoSong(page); // the Square style sends the still first
    await page.waitForFunction(() => window.aulaApp.max.max.display && window.aulaApp.max.max.display.device.chunks.length >= 9, null, { timeout: 15000 });
    ok(await hidden(), 'the Square style has no speed slider');
    await forgetSent();

    // Vinyl: the slider shows up at 50%, and the loop goes with 16 frames of 224 ms (header byte 112)
    await page.click('#mxCoverStyle [data-cover-style="vinyl"]');
    await page.waitForFunction(() => window.aulaApp.max.max.display.device.chunks.length >= 129, null, { timeout: 20000 });
    await wait(500);
    ok(!(await hidden()), 'the Vinyl style shows the speed slider');
    ok((await speed()) === 50, `the disc starts at 50% (${await speed()})`);
    ok((await page.textContent('#mxCoverSpeedVal')) === '50% · one turn in 3.6 s', `the value reads 50%, 3.6 s: ${await page.textContent('#mxCoverSpeedVal')}`);
    let h = await header();
    ok(h.frames === 16 && h.ticks.every((t) => t === 112), `the loop goes at 224 ms a frame: ${JSON.stringify(h)}`);
    // the card with the slider is taller than the app's default window, so this picture is taken in a taller one to show all of it
    await page.setViewportSize({ width: W, height: 1160 });
    await wait(400);
    await page.evaluate(() => {
      const card = document.getElementById('mxCoverCard');
      if (card) card.scrollIntoView({ block: 'start' });
    });
    await wait(500);
    await snap(page, 'max-screen-vinyl');
    await page.setViewportSize({ width: W, height: H });
    await wait(300);

    // a drag with the mouse, from 50% up to about 100%: nothing is sent while it moves or just after, then ONE new loop at the speed it ended on
    await forgetSent();
    await page.locator('#mxCoverSpeed').scrollIntoViewIfNeeded();
    await wait(300);
    const box = await page.locator('#mxCoverSpeed').boundingBox();
    const th = 22; // the thumb's width (--th)
    const at = (pct) => box.x + th / 2 + (box.width - th) * ((pct - 25) / 175);
    const y = box.y + box.height / 2;
    await page.mouse.move(at(50), y);
    await page.mouse.down();
    for (let p = 54; p <= 100; p += 6) {
      await page.mouse.move(at(p), y, { steps: 2 });
      await wait(30);
      if (p === 78) {
        await wait(1400); // the thumb held still for longer than the settle time (a person thinking with the button down): still nothing is sent
        ok((await sent()) === 0, `nothing is sent while the thumb is held (${await sent()} chunks)`);
      }
    }
    await page.mouse.up();
    const end = await speed();
    ok(end >= 94 && end <= 106, `the drag ended near 100% (${end}%)`);
    ok(new RegExp(`^${end}% · one turn in [0-9.]+ s$`).test(await page.textContent('#mxCoverSpeedVal')), `the value follows the slider: ${await page.textContent('#mxCoverSpeedVal')}`);
    await wait(350);
    ok((await sent()) === 0, `nothing is sent right after the slider moved (${await sent()} chunks)`);
    await page.waitForFunction(() => window.aulaApp.max.max.display.device.chunks.length >= 129, null, { timeout: 20000 });
    await wait(1500);
    ok((await sent()) === 129, `one upload, not one per step (${await sent()} chunks)`);
    const ticks = await want(end);
    h = await header();
    ok(h.frames === 16 && h.ticks.every((t) => t === ticks), `the loop goes at the slider's speed, header byte ${ticks}: ${JSON.stringify(h)}`);

    // keys: a step up and straight back is no change, so nothing goes out
    await forgetSent();
    await page.focus('#mxCoverSpeed');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    ok((await speed()) === end, 'a step up and back is where it started');
    await wait(2500);
    ok((await sent()) === 0, `a speed put back to what the screen shows sends nothing (${await sent()} chunks)`);

    // the slowest and the fastest the slider goes still make a loop the screen can play
    for (const [pct, name] of [[25, 'slowest'], [200, 'fastest']]) {
      await forgetSent();
      await page.fill('#mxCoverSpeed', String(pct));
      await page.dispatchEvent('#mxCoverSpeed', 'input');
      await page.waitForFunction(() => window.aulaApp.max.max.display.device.chunks.length >= 129, null, { timeout: 20000 });
      await wait(400);
      h = await header();
      const t = await want(pct);
      ok(h.frames === 16 && h.ticks.every((x) => x === t && x >= 1 && x <= 255), `the ${name} (${pct}%) goes with header byte ${t}: ${JSON.stringify(h)}`);
    }

    // the speed is remembered, and the Square style takes the slider away again
    const kept = await page.evaluate(() => JSON.parse(window.aulaHost.loadMemory()['aula.max.screen.v1'] || '{}').speed); // (the app's own store: the desktop app's memory)
    ok(kept === 200, `the speed is remembered (${kept})`);
    await page.click('#mxCoverStyle [data-cover-style="square"]');
    await wait(400);
    ok(await hidden(), 'the Square style takes the slider away again');
    check(page, 'max-screen-vinyl');
    await page.ctx.close();
  },

  // The F75 Max's TFT Editor page: a picture drawn and lettered by hand, with a second frame, as the page shows it. It also drives the editor
  // the way a person does (drag to draw, add text, place it, add a frame, preview, upload) and fails when any of it does not work.
  async maxEditor() {
    const page = await open('maxscreen');
    await enter(page, /F75 Max/i);
    await wait(800);
    await page.click('#tab-tft'); // the editor has its own page: the TFT Editor tab, which an F75 Max adds to the header
    await wait(400);
    const ok = (c, m) => {
      if (!c) throw new Error(m);
    };
    const stage = page.locator('#mxEdStage');
    await stage.scrollIntoViewIfNeeded();
    await wait(500);
    // Playwright scrolls the page to reach a button, so where the picture is on screen is measured again for every drag
    const drag = async (pts) => {
      await stage.scrollIntoViewIfNeeded();
      const box = await stage.boundingBox();
      const at = (x, y) => ({ x: box.x + (x / 128) * box.width, y: box.y + (y / 128) * box.height });
      await page.mouse.move(at(...pts[0]).x, at(...pts[0]).y);
      await page.mouse.down();
      for (const q of pts.slice(1)) await page.mouse.move(at(...q).x, at(...q).y, { steps: 4 });
      await page.mouse.up();
    };
    const lit = () => page.evaluate(() => {
      const c = document.getElementById('mxEdStage');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] | d[i + 1] | d[i + 2]) n++;
      return n;
    });
    ok((await lit()) === 0, 'the first frame starts black');

    // a smile in yellow, two eyes in red
    await page.click('#mxEdSwatches [data-hex="#ffd400"]');
    await page.fill('#mxEdSize', '3');
    await page.dispatchEvent('#mxEdSize', 'input');
    await drag([[36, 78], [44, 92], [58, 100], [72, 100], [86, 92], [94, 78]]);
    await page.click('#mxEdSwatches [data-hex="#ff2d2d"]');
    await drag([[44, 62], [44, 72]]);
    await drag([[84, 62], [84, 72]]);
    const drawn = await lit();
    ok(drawn > 400, `drawing lights pixels (${drawn})`);

    // text: typed, put down, dragged, placed
    await page.click('#mxEdTools [data-tool="text"]');
    await page.fill('#mxEdText', 'Hiiiii');
    await page.dispatchEvent('#mxEdText', 'input');
    await page.click('#mxEdSwatches [data-hex="#00e5ff"]');
    await page.click('#mxEdAddText');
    ok(await page.evaluate(() => !document.getElementById('mxEdPlaceRow').hidden), 'placing shows Place on frame');
    await drag([[64, 64], [64, 28]]);
    await page.click('#mxEdPlace');
    ok(await page.evaluate(() => document.getElementById('mxEdPlaceRow').hidden), 'placing is over');
    const lettered = await lit();
    ok(lettered > drawn + 300, `text adds pixels (${drawn} -> ${lettered})`);

    // undo takes the text back, and the text can be put down again
    await page.click('#mxEdUndo');
    ok((await lit()) === drawn, 'undo takes the text off');
    await page.click('#mxEdAddText');
    await drag([[64, 64], [64, 28]]);
    await page.click('#mxEdPlace');

    // frame 2: a copy with a wink (the left eye closed), frame 3: blank
    await page.click('#mxEdDup');
    await page.click('#mxEdTools [data-tool="draw"]');
    await page.click('#mxEdEraser');
    await drag([[44, 58], [44, 76]]);
    await page.click('#mxEdSwatches [data-hex="#ff2d2d"]'); // a colour puts the eraser down
    await drag([[40, 68], [48, 68]]);
    const thumbs = () => page.evaluate(() => [...document.querySelectorAll('#mxEdStrip canvas')].map((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] | d[i + 1] | d[i + 2]) n++;
      return n;
    }));
    const [one, two] = await thumbs();
    ok(two > 0 && two !== one, `frame 2 is its own picture (${one} / ${two} lit)`);
    await page.click('#mxEdAdd');
    const frames = await page.evaluate(() => document.querySelectorAll('#mxEdStrip .mx-ed-frame').length);
    ok(frames === 3, `three frames in the strip (${frames})`);
    // (the picture itself shows the frame before faintly, so the frame is read from its thumbnail)
    const thumbLit = () => page.evaluate(() => {
      const c = document.querySelector('#mxEdStrip .mx-ed-frame[aria-pressed="true"] canvas');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] | d[i + 1] | d[i + 2]) n++;
      return n;
    });
    ok((await thumbLit()) === 0, 'a new frame is black');
    await page.click('#mxEdUndo'); // takes the new frame away again
    ok(await page.evaluate(() => document.querySelectorAll('#mxEdStrip .mx-ed-frame').length) === 2, 'undo takes the new frame away');
    await page.click('#mxEdStrip .mx-ed-frame:nth-child(1)');
    await page.fill('#mxEdDelay', '300');
    await page.dispatchEvent('#mxEdDelay', 'input');
    await page.click('#mxEdDelayAll');
    ok(/300 ms/.test(await page.textContent('#mxEdDelayVal')), 'the delay is shown');
    await page.click('#mxEdGrid');

    // preview, then the picture for the page
    await page.click('#mxEdPlay');
    await wait(900);
    ok(await page.evaluate(() => document.getElementById('mxEditorCard').dataset.playing === '1'), 'preview plays');
    await page.click('#mxEdPlay');
    await page.click('#mxEdGrid');
    // the card is taller than the app's default window, so this picture is taken in a taller one to show all of it
    await page.setViewportSize({ width: W, height: 1340 });
    await wait(400);
    await page.evaluate(() => {
      const card = document.getElementById('mxEditorCard');
      if (card) card.scrollIntoView({ block: 'start' });
    });
    await wait(500);
    await snap(page, 'max-editor');
    await page.setViewportSize({ width: W, height: H });
    await wait(300);

    // upload: two frames go as a loop over the cable's screen interface
    await page.click('#mxEdSend');
    await page.waitForFunction(() => window.aulaApp.max.max.last && window.aulaApp.max.max.last.name === 'screen', null, { timeout: 15000 });
    const last = await page.evaluate(() => ({ ok: window.aulaApp.max.max.last.ok, error: window.aulaApp.max.max.last.error }));
    ok(last.ok, `the upload worked: ${last.error || ''}`);

    // export: the GIF goes to the app's Save dialog as base64, and starts like a GIF
    await page.evaluate(() => {
      window.__saved = null;
      window.aulaHost.saveFile = async (name, data, opts) => {
        window.__saved = { name, base64: !!(opts && opts.base64), head: atob(data).slice(0, 6), bytes: atob(data).length };
        return true;
      };
    });
    await page.click('#mxEdExport');
    await page.waitForFunction(() => window.__saved, null, { timeout: 5000 });
    const saved = await page.evaluate(() => window.__saved);
    ok(saved.base64 && saved.head === 'GIF89a' && saved.bytes > 100 && saved.name === 'aula-screen.gif', `export hands a GIF to the Save dialog: ${JSON.stringify(saved)}`);
    check(page, 'max-editor');
    await page.ctx.close();
  },

  // The F75 HE (experimental): a simulated one on its 2.4G dongle, found and opened the way a real one is.
  async he() {
    const page = await open('he');
    await enter(page, /F75 HE/i);
    await wait(800);
    await tab(page, 'perkey');
    await page.click('#mxFillAll'); // Playwright scrolls the page to reach the button, and the next tab opens at the same scroll position
    await wait(700);
    await toTop(page);
    await snap(page, 'he-perkey');
    check(page, 'he');
    await page.ctx.close();
  },

};

// ------------------------------------------------------------------------------------------------------------- main

(async () => {
  const args = process.argv.slice(2);
  if (args.includes('--list')) {
    console.log(Object.keys(SHOTS).join('\n'));
    return;
  }
  if (!chromium) {
    console.error('Playwright is not installed. Run:  npm install --no-save playwright  and  npx playwright install chromium');
    process.exit(1);
  }
  const wanted = args.filter((a) => !a.startsWith('-'));
  const unknown = wanted.filter((n) => !SHOTS[n]);
  if (unknown.length) {
    console.error(`Unknown: ${unknown.join(', ')}. Known: ${Object.keys(SHOTS).join(', ')}`);
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const { server, base } = await serve();
  state.base = base;
  state.browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--force-color-profile=srgb', '--hide-scrollbars', '--disable-lcd-text'] });
  let failed = 0;
  for (const name of wanted.length ? wanted : Object.keys(SHOTS)) {
    console.log(`== ${name}`);
    try {
      await SHOTS[name]();
    } catch (e) {
      failed++;
      console.error(`  FAILED: ${e.message.split('\n')[0]}`);
      if (process.env.DEBUG) console.error(e.stack);
    }
  }
  await state.browser.close();
  server.close();
  console.log(failed ? `\n${failed} scene(s) failed` : '\nall screenshots written to docs/screenshots');
  process.exit(failed ? 1 : 0);
})();
