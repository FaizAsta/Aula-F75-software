/*
 * Background: a picture shown behind the whole app, at an opacity the person sets with a slider (10% to 100%, 50% to start).
 *
 * The chosen file is shrunk (longest side 1920 px) and kept as a data URL, so the app has its own copy and keeps working
 * if the original file is moved or deleted. app.js saves it under one key of its own and paints it on #appBg. The opacity
 * is the CSS variable --bg-opacity on that layer; its fallback in the CSS (.app-bg) is OPACITY here, so a test can check
 * that the two agree.
 *
 * Preset backgrounds: every picture (PNG, JPEG or WebP) in src/img/backgrounds is offered in Settings > Theme. None is
 * chosen by default. The folder is read by main.js when the app starts, so a picture dropped in the folder before
 * `npm run dist` is part of the built app with no list to edit. Only the file name is remembered (never a path).
 *
 * One button for all of it: Settings > Theme has a single "Choose picture or video" button. What the file is decides what happens
 * (pickKind): a still picture is shrunk and kept as a data URL, a video or animated GIF is copied into the app's data folder.
 *
 * Video backgrounds (live wallpapers): a video (MP4, WebM, ...) or an animated GIF is far too big for the remembered-data file, so the
 * desktop app copies it into its own data folder (main.js, through bgvideo.js) under a name this module made ("bg-<time>.mp4") and
 * only that name is remembered, under 'aula.bgVideo'. The page builds the address from the folder main.js gave it and the name,
 * and only for names that pass isVideoName(). The video plays muted and looping on #appBgVideo, at the same opacity as a picture.
 *
 * Recently used: in the desktop app the last few pictures, videos and GIFs the person used (MAX_RECENT, newest first) are kept as files in
 * the same folder and shown as tiles in Settings > Theme, right after the + box, so one tap brings one back. A video or GIF keeps its
 * "bg-<time>.<ext>" name; a picture is kept as a shrunk WebP under "bgp-<time>.webp" (see newPictureName()). Only those names are
 * remembered, as a list under 'aula.bgRecent'. Nothing else in the folder is ever served, kept or deleted (isRecentName()).
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AulaBg = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const OPACITY = 0.5; // the opacity until the person moves the slider
  const MIN_OPACITY = 0.1;
  const MAX_OPACITY = 1;
  const MAX_EDGE = 1920; // longest side of the saved copy, in pixels
  const FALLBACK_EDGES = [1280, 800]; // tried in turn if the copy is still too big to keep
  const QUALITY = 0.85;
  const PRESET_DIR = 'img/backgrounds'; // under src/, next to index.html
  const PRESET_EXT = /\.(png|jpe?g|webp)$/i;
  const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp']; // the still pictures the one "Choose picture or video" button offers
  const MAX_FILE = 100 * 1024 * 1024; // the picture the person picks (the saved copy is shrunk, see MAX_STORED)
  const MAX_STORED = 3 * 1024 * 1024; // the saved copy, as text (a data URL)

  const VIDEO_DIR = 'backgrounds'; // under the app's data folder (never under src/): where the copies of the person's videos live
  const VIDEO_EXTENSIONS = ['mp4', 'webm', 'm4v', 'ogv', 'mov', 'gif']; // what the file picker offers; GIF is the one animated picture
  const VIDEO_EXT = /\.(mp4|webm|m4v|ogv|mov|gif)$/i;
  const VIDEO_NAME = /^bg-\d{10,16}\.(mp4|webm|m4v|ogv|mov|gif)$/; // the names newVideoName() makes, and the only ones ever served or deleted
  const MAX_VIDEO = 500 * 1024 * 1024; // the file the person picks, in bytes
  const PICTURE_NAME = /^bgp-\d{10,16}\.webp$/; // the names newPictureName() makes: the kept copy of a picture the person used
  const MAX_RECENT = 6; // how many recently used pictures / videos are kept (the oldest goes when a new one is added)

  /** The size to draw a w x h picture at so its longest side is at most `max`. Never enlarges. null for a bad size. */
  function fit(w, h, max = MAX_EDGE) {
    if (!(w > 0) || !(h > 0) || !(max > 0)) return null;
    const k = Math.min(1, max / Math.max(w, h));
    return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
  }

  /** Whatever was saved (a number or text) -> an opacity from MIN_OPACITY to MAX_OPACITY in steps of 0.05. Bad input gives OPACITY. */
  function clampOpacity(v) {
    const n = typeof v === 'string' ? (v.trim() === '' ? NaN : Number(v)) : v;
    if (typeof n !== 'number' || !Number.isFinite(n)) return OPACITY;
    return Math.round(Math.min(MAX_OPACITY, Math.max(MIN_OPACITY, n)) * 20) / 20;
  }

  /** True for a picture saved by this module (or an older copy of one). Anything else is ignored, never painted. */
  function isDataImage(s) {
    return typeof s === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s);
  }

  /** The CSS value that paints a saved picture: url("data:..."). */
  function cssUrl(s) {
    return isDataImage(s) ? `url("${s}")` : '';
  }

  /** True for a plain file name in the presets folder: a picture type, no folders, no dots-only tricks. */
  function isPresetName(s) {
    return (
      typeof s === 'string' &&
      s.length > 0 &&
      s.length <= 120 &&
      PRESET_EXT.test(s) &&
      !/[\\/:*?"<>|\u0000-\u001f]/.test(s) &&
      !s.startsWith('.')
    );
  }

  /** Whatever a folder listing gave -> the usable picture names, without repeats, in A to Z order (numbers as numbers). */
  function presetNames(list) {
    const out = [...new Set((Array.isArray(list) ? list : []).filter(isPresetName))];
    return out.sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
  }

  /** The address of a preset picture, relative to index.html. '' for a name that is not a preset. */
  function presetUrl(name) {
    return isPresetName(name) ? `${PRESET_DIR}/${encodeURIComponent(name)}` : '';
  }

  /** The CSS value that paints a preset: url("img/backgrounds/name.webp"). */
  function presetCss(name) {
    const u = presetUrl(name);
    return u ? `url("${u}")` : '';
  }

  /** A readable name for a file name: "dark-forest_01.webp" -> "Dark forest 01". */
  function presetLabel(name) {
    const base = String(name || '').replace(PRESET_EXT, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Picture';
  }

  /** True for a name made by newVideoName(): "bg-" and a time, then a video extension. Nothing else is served, kept or deleted. */
  function isVideoName(s) {
    return typeof s === 'string' && VIDEO_NAME.test(s);
  }

  /** True for a still picture the person may choose (PNG, JPEG, WebP) by its name. A GIF is not one: it moves, so it is kept like a video. */
  function isImageFileName(name) {
    return PRESET_EXT.test(String(name || ''));
  }

  /** What a chosen file is, by its name: 'image' (a still picture), 'video', 'animated' (a GIF), or null for anything else. */
  function pickKind(name) {
    if (isImageFileName(name)) return 'image';
    return mediaKind(name);
  }

  /** 'animated' for a GIF (painted like a picture, but it moves), 'video' for anything else with a video extension, null for the rest. */
  function mediaKind(name) {
    const n = String(name || '');
    if (!VIDEO_EXT.test(n)) return null;
    return /\.gif$/i.test(n) ? 'animated' : 'video';
  }

  /** Looks at the file the person picked (its name, size in bytes, and whether it is a regular file). { ok: true, ext } or { ok: false, error } with a message to show as it is. */
  function checkVideoFile(name, size, isFile = true) {
    const m = VIDEO_EXT.exec(String(name || ''));
    if (!m || isFile === false) return { ok: false, error: 'Pick a picture, a video (MP4 or WebM) or an animated GIF.' };
    if (!(size > 0)) return { ok: false, error: 'That file is empty.' };
    if (size > MAX_VIDEO) return { ok: false, error: `That file is too big (over ${Math.floor(MAX_VIDEO / 1048576)} MB).` };
    return { ok: true, ext: m[1].toLowerCase() };
  }

  /** The name the copy of a picked video is kept under: "bg-1732190000000.mp4". */
  function newVideoName(ext, now = Date.now()) {
    const e = String(ext || '').toLowerCase();
    return VIDEO_EXTENSIONS.includes(e) ? `bg-${Math.floor(now)}.${e}` : '';
  }

  /** True for the address of the folder main.js keeps the videos in: a file: address that ends in "/" and has nothing that could break out of a URL. */
  function isVideoBase(s) {
    return typeof s === 'string' && s.length <= 2048 && /^file:\/\/[^\s"'\\<>`{}|^?#\u0000-\u001f]*\/$/.test(s);
  }

  /** The address of a kept video: the folder's address and the name. '' when either does not pass its check. */
  function videoUrl(base, name) {
    return isVideoBase(base) && isVideoName(name) ? base + name : '';
  }

  /** True for a name made by newPictureName(): "bgp-" and a time, then .webp. */
  function isPictureName(s) {
    return typeof s === 'string' && PICTURE_NAME.test(s);
  }

  /** The name the kept copy of a picture is saved under: "bgp-1732190000000.webp". */
  function newPictureName(now = Date.now()) {
    return `bgp-${Math.floor(now)}.webp`;
  }

  /** True for any file this app keeps in its folder for a recently used background: a video / GIF copy or a picture copy. */
  function isRecentName(s) {
    return isVideoName(s) || isPictureName(s);
  }

  /** What a kept file is, by its name: 'image', 'video', 'animated' (a GIF) or null. */
  function recentKind(name) {
    if (isPictureName(name)) return 'image';
    return isVideoName(name) ? mediaKind(name) : null;
  }

  /** The time a kept file was made, from its name, in milliseconds. 0 for a name that is not one. */
  function recentTime(name) {
    const m = isRecentName(name) ? /^bgp?-(\d+)\./.exec(name) : null;
    return m ? Number(m[1]) : 0;
  }

  /** The caption of a recent tile. */
  function recentLabel(name) {
    const k = recentKind(name);
    return k === 'video' ? 'Your video' : k === 'animated' ? 'Your GIF' : 'Your picture';
  }

  /** The address of a kept file (picture, video or GIF): the folder's address and the name. '' when either does not pass its check. */
  function recentUrl(base, name) {
    return isVideoBase(base) && isRecentName(name) ? base + name : '';
  }

  /** The CSS value that paints a kept picture or GIF: url("file:///..."). */
  function recentCss(base, name) {
    const u = recentUrl(base, name);
    return u ? `url("${u}")` : '';
  }

  /** Whatever was saved under 'aula.bgRecent' (text) -> the usable names, newest first, no repeats, at most `max`. Bad input gives []. */
  function parseRecent(raw, max = MAX_RECENT) {
    let list = raw;
    if (typeof raw === 'string') {
      try {
        list = JSON.parse(raw);
      } catch (_) {
        list = [];
      }
    }
    return [...new Set((Array.isArray(list) ? list : []).filter(isRecentName))].slice(0, max);
  }

  /** Puts `name` first in the list (moving it if it was there). Gives { list, dropped }: the new list, and the names pushed out of it. */
  function pushRecent(list, name, max = MAX_RECENT) {
    if (!isRecentName(name)) return { list: parseRecent(list, max), dropped: [] };
    const all = [name, ...parseRecent(list, Infinity).filter((n) => n !== name)];
    return { list: all.slice(0, max), dropped: all.slice(max) };
  }

  /** The list without `name`. */
  function dropRecent(list, name) {
    return parseRecent(list, Infinity).filter((n) => n !== name);
  }

  /** True when the bytes are a WebP file (RIFF....WEBP). The only kind of picture kept as a file here. */
  function isWebpBytes(b) {
    if (!b || typeof b.length !== 'number' || b.length < 12) return false;
    const at = (i) => b[i];
    return at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50;
  }

  /** The CSS value that paints a kept animated picture (a GIF): url("file:///..."). */
  function videoCss(base, name) {
    const u = videoUrl(base, name);
    return u ? `url("${u}")` : '';
  }

  /** A picked File -> a shrunk data URL. Rejects with a message that can be shown as it is. */
  async function fromFile(file) {
    if (!file || !/^image\//.test(file.type || '')) throw new Error('Pick a picture (PNG, JPEG or WebP).');
    if (file.size > MAX_FILE) throw new Error(`That picture is too big (over ${Math.floor(MAX_FILE / 1048576)} MB).`);
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('Could not read that picture.'));
        i.src = url;
      });
      for (const edge of [MAX_EDGE, ...FALLBACK_EDGES]) {
        const d = fit(img.naturalWidth, img.naturalHeight, edge);
        if (!d) break;
        const c = document.createElement('canvas');
        c.width = d.w;
        c.height = d.h;
        c.getContext('2d').drawImage(img, 0, 0, d.w, d.h);
        const out = c.toDataURL('image/webp', QUALITY);
        if (isDataImage(out) && out.length <= MAX_STORED) return out;
      }
      throw new Error('That picture is too detailed to keep. Try a smaller one.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  return {
    OPACITY, MIN_OPACITY, MAX_OPACITY, clampOpacity, MAX_EDGE, MAX_FILE, MAX_STORED, PRESET_DIR, IMAGE_EXTENSIONS, isImageFileName, pickKind, fit, isDataImage, cssUrl, isPresetName, presetNames, presetUrl, presetCss, presetLabel, fromFile,
    VIDEO_DIR, VIDEO_EXTENSIONS, MAX_VIDEO, isVideoName, mediaKind, checkVideoFile, newVideoName, isVideoBase, videoUrl, videoCss,
    MAX_RECENT, isPictureName, newPictureName, isRecentName, recentKind, recentTime, recentLabel, recentUrl, recentCss, parseRecent, pushRecent, dropRecent, isWebpBytes,
  };
});
