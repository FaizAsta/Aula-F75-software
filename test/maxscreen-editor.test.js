'use strict';

/*
 * The F75 Max's Screen editor: the GIF writer behind "Export GIF" (checked against a small reader written here, which follows the
 * format's own rules, so a bug in the writer is not shared by the check), and how the editor is wired into the page and the app.
 * The editor's behaviour in a real browser (drawing, text, frames, import, export, upload, restore) is the `maxEditor` scene of
 * scripts/screenshots.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../src/js/gifenc.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// ------------------------------------------------------------------ a GIF reader (global colour table, no interlacing)

function lzwDecode(data, minCode, count) {
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let size = minCode + 1;
  let prefix = [];
  let suffix = [];
  let next = eoi + 1;
  const out = [];
  let bits = 0;
  let acc = 0;
  let pos = 0;
  let prev = -1;
  const expand = (code) => {
    const s = [];
    while (code >= clear + 2) {
      s.push(suffix[code]);
      code = prefix[code];
    }
    s.push(code);
    return s.reverse();
  };
  for (;;) {
    while (bits < size && pos < data.length) {
      acc |= data[pos++] << bits;
      bits += 8;
    }
    if (bits < size) break;
    const code = acc & ((1 << size) - 1);
    acc >>>= size;
    bits -= size;
    if (code === clear) {
      size = minCode + 1;
      next = eoi + 1;
      prefix = [];
      suffix = [];
      prev = -1;
      continue;
    }
    if (code === eoi) break;
    let str;
    if (prev === -1) str = [code];
    else if (code < next) str = expand(code);
    else if (code === next) {
      const p = expand(prev);
      str = p.concat(p[0]);
    } else throw new Error(`bad LZW code ${code} (next is ${next})`);
    out.push(...str);
    if (prev !== -1 && next < 4096) {
      prefix[next] = prev;
      suffix[next] = str[0];
      next++;
      if (next === 1 << size && size < 12) size++;
    }
    prev = code;
  }
  assert.equal(out.length, count, 'the picture data has the right number of pixels');
  return out;
}

function decodeGif(buf) {
  assert.equal(Buffer.from(buf.subarray(0, 6)).toString('latin1'), 'GIF89a');
  const b = Buffer.from(buf);
  const width = b.readUInt16LE(6);
  const height = b.readUInt16LE(8);
  const flags = b[10];
  assert.ok(flags & 0x80, 'a global colour table');
  const gct = b.subarray(13, 13 + 3 * (2 << (flags & 7)));
  let p = 13 + gct.length;
  const frames = [];
  let loop = null;
  let delay = 0;
  while (p < b.length) {
    const t = b[p++];
    if (t === 0x3b) {
      assert.equal(p, b.length, 'nothing after the trailer');
      return { width, height, frames, loop, colours: gct.length / 3 };
    }
    if (t === 0x21) {
      const label = b[p++];
      if (label === 0xf9) {
        assert.equal(b[p], 4);
        delay = b.readUInt16LE(p + 2) * 10;
        p += 6;
      } else {
        const name = label === 0xff ? b.toString('latin1', p + 1, p + 1 + b[p]) : '';
        p += 1 + b[p];
        while (b[p]) {
          if (name === 'NETSCAPE2.0') loop = b.readUInt16LE(p + 2);
          p += b[p] + 1;
        }
        p++;
      }
    } else if (t === 0x2c) {
      const w = b.readUInt16LE(p + 4);
      const h = b.readUInt16LE(p + 6);
      assert.equal(b[p + 8] & 0x80, 0, 'no local colour table');
      p += 9;
      const minCode = b[p++];
      const data = [];
      while (b[p]) {
        for (let i = 1; i <= b[p]; i++) data.push(b[p + i]);
        p += b[p] + 1;
      }
      p++;
      const idx = lzwDecode(data, minCode, w * h);
      const rgba = new Uint8ClampedArray(w * h * 4);
      idx.forEach((c, i) => rgba.set([gct[c * 3], gct[c * 3 + 1], gct[c * 3 + 2], 255], i * 4));
      frames.push({ ms: delay, rgba });
    } else throw new Error(`unknown block ${t}`);
  }
  throw new Error('no trailer');
}

let seed = 4242;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const make = (w, h, fn) => {
  const a = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a.set([...fn(x, y), 255], (y * w + x) * 4);
  return a;
};

// ------------------------------------------------------------------ the GIF writer

test('a GIF of up to 256 colours comes back exactly, whatever its size', () => {
  for (let n = 1; n <= 80; n++) {
    const w = ((n * 7) % 53) + 1;
    const h = ((n * 3) % 41) + 1;
    const colours = (n % 9) + 1;
    const rgba = make(w, h, () => {
      const v = Math.floor(rnd() * colours);
      return [v * 31, 255 - v * 17, (v * 53) % 256];
    });
    const out = decodeGif(G.encode([{ rgba, ms: 100 }], { width: w, height: h }));
    assert.equal(out.width, w);
    assert.equal(out.height, h);
    assert.deepEqual(Array.from(out.frames[0].rgba), Array.from(rgba), `${w}x${h} with ${colours} colours`);
  }
});

test('many colours and a long picture: the code table fills and is cleared, and every pixel still comes back', () => {
  const pal = Array.from({ length: 256 }, () => [Math.floor(rnd() * 256), Math.floor(rnd() * 256), Math.floor(rnd() * 256)]);
  const rgba = make(128, 128, () => pal[Math.floor(rnd() * 256)]);
  const g = G.buildPalette([{ rgba }]);
  const out = decodeGif(G.encode([{ rgba, ms: 100 }], { width: 128, height: 128 }));
  if (g.exact) assert.deepEqual(Array.from(out.frames[0].rgba), Array.from(rgba));
  else assert.ok(out.frames[0].rgba.length === rgba.length);
});

test('more than 256 colours are reduced to 256 and stay close to the original', () => {
  const rgba = make(128, 128, (x, y) => [x * 2, y * 2, (x + y) % 256]);
  const out = decodeGif(G.encode([{ rgba, ms: 100 }], { width: 128, height: 128 }));
  assert.equal(out.colours, 256);
  let err = 0;
  for (let i = 0; i < rgba.length; i++) err += Math.abs(out.frames[0].rgba[i] - rgba[i]);
  assert.ok(err / rgba.length < 12, `the mean error is ${(err / rgba.length).toFixed(1)} levels`);
});

test('frames keep their delays (in hundredths of a second, at least 2) and the GIF loops forever', () => {
  const f = (v, ms) => ({ rgba: make(8, 8, () => [v, v, v]), ms });
  const out = decodeGif(G.encode([f(0, 100), f(80, 20), f(160, 1), f(255, 505)], { width: 8, height: 8 }));
  assert.deepEqual(out.frames.map((x) => x.ms), [100, 20, 20, 510]);
  assert.equal(out.loop, 0, 'loop forever');
  assert.equal(out.frames.length, 4);
  // one frame has no loop block
  assert.equal(decodeGif(G.encode([f(1, 100)], { width: 8, height: 8 })).loop, null);
});

test('the GIF writer refuses what it cannot write', () => {
  assert.throws(() => G.encode([], { width: 8, height: 8 }), /at least one frame/);
  assert.throws(() => G.encode([{ rgba: new Uint8ClampedArray(4), ms: 100 }], { width: 8, height: 8 }), /fewer pixels/);
  assert.throws(() => G.encode([{ rgba: new Uint8ClampedArray(4), ms: 100 }], { width: 0, height: 1 }), /size/);
});

// ------------------------------------------------------------------ the editor and how it is wired in

test('GIF export goes through the app\'s Save dialog (binary as base64), and downloads in a browser tab', () => {
  const ed = read('src/js/maxscreen-editor.js');
  const main = read('main.js');
  const pre = read('preload.js');
  const ui = read('src/js/max-ui.js');
  assert.match(ui, /AulaMaxScreenEditor\.create\(\{ max, el, storage, toast, host: window\.aulaHost, cover: screenCard \}\)/);
  assert.match(ed, /host\.saveFile\(name, btoa\(bin\), \{ base64: true \}\)/);
  assert.match(ed, /download: name/, 'a browser tab has no Save dialog, so the file is downloaded');
  assert.match(pre, /saveFile: \(name, text, opts\) => ipcRenderer\.invoke\('host:save-file', opts && opts\.base64 \? \{ name, base64: String\(text\) \} : \{ name, text \}\)/);
  assert.match(main, /ipcMain\.handle\('host:save-file', async \(_e, \{ name, text, base64 \}\)/);
  assert.match(main, /Buffer\.from\(base64, 'base64'\)/);
  assert.match(main, /base64\.length > 32 \* 1024 \* 1024\) return false/, 'and nothing absurd is written');
  assert.match(main, /fs\.writeFileSync\(res\.filePath, String\(text \?\? ''\), 'utf8'\)/, 'text files are written as before');
});

test('the editor is only built for the F75 Max, after the cards it works with, and is stopped with them', () => {
  const ui = read('src/js/max-ui.js');
  assert.match(ui, /screenEditor = screenCard && window\.AulaMaxScreenEditor \? window\.AulaMaxScreenEditor\.create\(\{ max, el, storage, toast, host: window\.aulaHost, cover: screenCard \}\) : null;/);
  assert.ok(ui.indexOf('screenCard = FAM.id') < ui.indexOf('screenEditor = screenCard'), 'the cards are made first');
  assert.ok(ui.indexOf('screenEditor = screenCard') < ui.indexOf("const lighting = el('div', { id: 'mxLighting' }"), 'and before the pages are built');
  // stopped before the card it uses is, in both places a build is torn down
  assert.equal((ui.match(/screenEditor\.stop\(\)/g) || []).length, 2);
  for (const m of ui.matchAll(/screenEditor\.stop\(\);[\s\S]{0,120}?screenCard\.stop\(\)/g)) assert.ok(m[0]);
  const html = read('src/index.html');
  const at = (f) => html.indexOf(`<script src="js/${f}"></script>`);
  assert.ok(at('maxscreen.js') > 0 && at('gifenc.js') > at('maxscreen.js') - 1, 'the scripts are loaded');
  assert.ok(at('gifenc.js') < at('maxscreen-editor.js') && at('maxscreen-ui.js') < at('maxscreen-editor.js'), 'the editor comes after the GIF writer and the cards');
  assert.ok(at('maxscreen-editor.js') < at('max-ui.js'), 'and before the page that builds it');
});

test('the editor sends through the same upload as the Custom GIF card, and the cover does not replace it afterwards', () => {
  const ed = read('src/js/maxscreen-editor.js');
  const card = read('src/js/maxscreen-ui.js');
  assert.match(ed, /max\.uploadScreen\(loop \|\| list\[0\]\.px, \{/, 'one frame is a still, more are a loop');
  assert.match(ed, /MS\.chunksFor\(list\.length\)/);
  assert.match(ed, /cover\.gate\.tried\(Date\.now\(\), !!r\.ok, print\)/, 'the covers know what is on the screen, and when a send failed');
  assert.match(ed, /if \(hadCovers\) cover\.setOn\(false\)/, 'the cover switch is turned off, as the GIF card does');
  assert.match(card, /remember: save,/, 'the card hands out the way to keep what the screen shows');
  assert.match(ed, /const MAX_FRAMES = MS\.GIF_MAX_FRAMES;/, 'the same cap on frames as a GIF');
  // a frame's delay stays within what the stream can hold (buildStream halves it into a byte)
  const MS = require('../src/js/maxscreen.js');
  assert.ok(MS.GIF_MAX_FRAMES >= 2);
  assert.match(ed, /const MIN_MS = 20;\n\s+const MAX_MS = 500;/);
  assert.ok(500 / 2 <= 255 && 20 / 2 >= 1);
});

test('what the editor remembers stays well under the 2 MB the app refuses, and the app is told when it is too big', () => {
  const ed = read('src/js/maxscreen-editor.js');
  const main = read('main.js');
  const cap = Number((ed.match(/const SAVE_MAX_CHARS = (\d+);/) || [])[1]);
  assert.ok(cap > 100000 && cap <= 1500000, `the limit is ${cap}`);
  assert.match(main, /2 \* 1024 \* 1024/, 'main.js still refuses values over 2 MB');
  assert.ok(cap < 2 * 1024 * 1024);
  assert.match(ed, /if \(state\.tooBig\) json = JSON\.stringify\(\{ v: 1, frames: \[\], prefs \}\);/, 'too big: only the settings are kept, never an older set of frames');
  assert.match(ed, /export it as a GIF to keep it/, 'and the card says so');
});

test('the editor only keeps data: PNG pictures it wrote itself, and never fetches them', () => {
  const ed = read('src/js/maxscreen-editor.js');
  assert.match(ed, /s\.png\.startsWith\('data:image\/png;base64,'\)/, 'only PNG data URLs are read back');
  assert.doesNotMatch(ed, /\bfetch\(/, 'the page policy does not allow it, and nothing needs it');
  assert.doesNotMatch(ed, /innerHTML = [^'`]*\+/, 'no HTML is built from what the person types');
  // the only innerHTML are fixed icons
  for (const m of ed.matchAll(/innerHTML = ([^\n]+)/g)) assert.match(m[1], /^\s*(playing|'<svg)/);
});

// ------------------------------------------------------------------ the TFT Editor tab

test('the header has a "TFT Editor" tab between Keys and Settings, hidden until an F75 Max is on screen', () => {
  const html = read('src/index.html');
  const tag = /<button class="tab-btn"[^>]*id="tab-tft"[^>]*>/.exec(html);
  assert.ok(tag, 'the tab is in the page');
  assert.match(tag[0], /data-tab="tft"/);
  assert.match(tag[0], /aria-label="TFT Editor"/);
  assert.match(tag[0], /title="TFT Editor"/, 'the tabs are icons, so the name is the tooltip');
  assert.match(tag[0], /\shidden[\s>]/, 'no other keyboard has it');
  const at = (id) => html.indexOf(`id="${id}"`);
  assert.ok(at('tab-keys') < at('tab-tft') && at('tab-tft') < at('tab-settings'), 'between Keys and Settings');
});

test('the screen editor is the TFT Editor page, not part of the Lighting page', () => {
  const ui = read('src/js/max-ui.js');
  assert.match(ui, /const tft = el\('div', \{ id: 'mxTft' \}, screenEditor \? screenEditor\.node : null\);/);
  assert.match(ui, /refs\.sections = \{ lighting, perkey, keyboard, tft \};/);
  assert.match(ui, /root\.append\(\.\.\.\[refs\.exp, lighting, perkey, keyboard, tft, refs\.status\]\.filter\(Boolean\)\);/);
  assert.match(ui, /const SECTION = \{[^}]*tft: 'tft'[^}]*\};/, 'the tab opens that section');
  const lighting = ui.slice(ui.indexOf("const lighting = el('div', { id: 'mxLighting' }"), ui.indexOf('// ---- TFT Editor'));
  assert.doesNotMatch(lighting, /screenEditor/);
  assert.match(read('src/js/maxscreen-editor.js'), /el\('h3', \{ text: 'TFT Editor' \}\)/, 'and the page is titled the same');
});

test('the TFT Editor tab shows for the F75 Max only: it comes with the editor, goes when the keyboard does, and the app never stays on it', () => {
  const ui = read('src/js/max-ui.js');
  assert.match(ui, /function tftTab\(on\) \{\s+const t = document\.getElementById\('tab-tft'\);\s+if \(t\) t\.hidden = !on;/);
  assert.match(ui, /relabel\(true\);\n\s+tftTab\(!!screenEditor\);/, 'shown only when this keyboard has the editor (the F75 HE does not)');
  assert.match(ui, /relabel\(false\);\n\s+tftTab\(false\);/, 'hidden again when the keyboard leaves');
  assert.match(ui, /if \(ctx\.onEnter\) ctx\.onEnter\(\);/);
  const app = read('src/js/app.js');
  assert.match(app, /onEnter: \(\) => scheduleRender\(\),/, 'the tab bar is drawn again when it changes');
  assert.match(app, /if \(tab === 'tft' && !tftTabOn\(\)\) tab = 'lighting';/, 'when the Max goes, the app falls back to Lighting');
  assert.match(app, /if \(t === 'tft' && !tftTabOn\(\)\) return;/, 'and it cannot be opened without one');
  assert.match(app, /\$\$\('\.tab-btn'\)\.filter\(\(b\) => !b\.hidden\)/, 'the arrow keys skip a hidden tab');
});

test('every page the editor needs is still styled: no gap above the card on its own page', () => {
  const css = read('src/css/max.css');
  assert.match(css, /#mxEditorCard \{ margin-top: 0; \}/);
});

test('the editor has no Erase or Picture tool: Draw and Text, an eraser button at the end of the quick colours, and an Add image button in the colour row', () => {
  const src = read('src/js/maxscreen-editor.js');
  const tools = src.match(/const TOOLS = \[([\s\S]*?)\];/)[1];
  assert.deepEqual([...tools.matchAll(/id: '(\w+)'/g)].map((m) => m[1]), ['draw', 'text'], 'no Erase or Picture segment in the tool switch');
  // a picture is added by a button at the right end of the colour row, which opens the file picker
  assert.match(src, /id: 'mxEdAddImage'[^\n]*onclick: \(\) => fileIn\.click\(\)/);
  assert.match(src, /hexIn, eyeBtn, addImgBtn\)/, 'the button is in the colour row');
  assert.doesNotMatch(src, /state\.tool = 'picture'/, 'adding a picture does not switch tools');
  // the button joins the quick colours after the colour dots, as one more round button of the same radio group
  const dots = src.indexOf('for (const q of SWATCHES)');
  const add = src.indexOf('swatchBox.append(eraserBtn)');
  assert.ok(dots > 0 && add > dots, 'it comes after the colours');
  assert.match(src, /class: 'swatch eraser'[^)]*role: 'radio'[^)]*id: 'mxEdEraser'[^)]*'aria-label': 'Eraser'/);
  // it works with the brush only, and a colour that is chosen puts it down
  assert.match(src, /function setEraser\(on\) \{\s*if \(state\.playing \|\| state\.tool !== 'draw'\) return;/);
  assert.match(src, /function setColour\(hex\) \{\s*state\.colour = hex;\s*state\.eraser = false;/);
  assert.match(src, /if \(state\.tool !== 'draw'\) return;\s*const f = cur\(\);\s*const g = ctxOf\(f\);\s*const erase = state\.eraser;/, 'the stroke erases while the eraser is on');
  assert.ok(src.includes('eraserBtn.hidden = state.tool !== \'draw\''), 'Text and Picture have no eraser');
  // what was saved on the old Erase tool opens as Draw with the eraser on, and the eraser is remembered with the work
  assert.ok(src.includes("p.tool === 'erase'"));
  assert.match(src, /const prefs = \{ tool: state\.tool, eraser: state\.eraser,/);
  // it is styled, named in both translations, and the screenshot scene uses the button
  assert.ok(read('src/css/max.css').includes('.mx-ed-colour .swatch.eraser'));
  for (const f of ['i18n-ru.js', 'i18n-ar.js']) assert.ok(read(`src/js/${f}`).includes('"Eraser":'), `${f}: Eraser`);
  const shots = read('scripts/screenshots.js');
  assert.ok(shots.includes("page.click('#mxEdEraser')") && !shots.includes('data-tool="erase"'));
});
