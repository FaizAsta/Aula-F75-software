'use strict';

/*
 * Video backgrounds, the file side (the main process uses this; the page never sees a path). The one "Choose picture or video"
 * dialog is opened by main.js; a still picture it returns is read here (readImage) and a video or GIF is copied here (importVideo).
 *
 * A picked video is copied into the app's own data folder under a name made by src/js/background.js ("bg-<time>.mp4"), so the
 * background keeps working if the original is moved or deleted, and uninstalling removes it with the rest of the app's data.
 * Only that name is remembered by the page. Only files whose name passes isRecentName() are ever created or deleted here, so
 * nothing else in the folder can be touched.
 *
 * Recently used backgrounds live in the same folder: a video or GIF as the copy importVideo() made, a picture as the shrunk WebP
 * the page hands to savePicture() ("bgp-<time>.webp"). readPicture() gives one back by name, tidy() deletes every kept file that is no longer in the recent list.
 */

const fs = require('node:fs');
const path = require('node:path');
const bg = require('./src/js/background.js');

/** Copies the file at `srcPath` into `dir`. Resolves { ok: true, name } or { ok: false, error } with a message that can be shown as it is. */
async function importVideo(srcPath, dir, now = Date.now()) {
  let stat;
  try {
    stat = await fs.promises.stat(srcPath);
  } catch (_) {
    return { ok: false, error: 'Could not open that file.' };
  }
  const check = bg.checkVideoFile(path.basename(String(srcPath)), stat.size, stat.isFile());
  if (!check.ok) return check;
  try {
    await fs.promises.mkdir(dir, { recursive: true });
  } catch (_) {
    return { ok: false, error: 'Could not copy that file. Is there enough free space?' };
  }
  // A name that is already taken (two copies in the same millisecond) is never overwritten or deleted: the next free one is used.
  for (let i = 0; i < 5; i++) {
    const name = bg.newVideoName(check.ext, now + i);
    const dest = path.join(dir, name);
    try {
      await fs.promises.copyFile(srcPath, dest, fs.constants.COPYFILE_EXCL);
      return { ok: true, name };
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      await fs.promises.rm(dest, { force: true }).catch(() => {}); // our own half-written copy: never leave it behind
      break;
    }
  }
  return { ok: false, error: 'Could not copy that file. Is there enough free space?' };
}

/**
 * Reads a chosen still picture (PNG, JPEG or WebP) so the page can shrink and keep it like it always did. The page never sends a
 * path: the file was picked in the dialog the main process opened. Resolves { ok: true, type, data } (data is the file's bytes) or
 * { ok: false, error } with a message that can be shown as it is.
 */
async function readImage(srcPath) {
  let stat;
  try {
    stat = await fs.promises.stat(srcPath);
  } catch (_) {
    return { ok: false, error: 'Could not open that file.' };
  }
  const name = path.basename(String(srcPath));
  if (!stat.isFile() || !bg.isImageFileName(name)) return { ok: false, error: 'Pick a picture, a video (MP4 or WebM) or an animated GIF.' };
  if (!(stat.size > 0)) return { ok: false, error: 'That file is empty.' };
  if (stat.size > bg.MAX_FILE) return { ok: false, error: `That picture is too big (over ${Math.floor(bg.MAX_FILE / 1048576)} MB).` };
  try {
    const ext = path.extname(name).toLowerCase();
    const type = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return { ok: true, type, data: await fs.promises.readFile(srcPath) };
  } catch (_) {
    return { ok: false, error: 'Could not open that file.' };
  }
}

/**
 * Saves a picture the page already shrunk (a WebP, as bytes) as a kept copy in `dir`, under a new "bgp-<time>.webp" name, so it can
 * be offered again among the recently used backgrounds. Resolves { ok: true, name } or { ok: false, error }.
 */
async function savePicture(bytes, dir, now = Date.now()) {
  let buf;
  try {
    buf = Buffer.isBuffer(bytes) ? bytes : bytes instanceof ArrayBuffer ? Buffer.from(bytes) : ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
  } catch (_) {
    buf = null;
  }
  if (!buf || !(buf.length > 0) || buf.length > bg.MAX_STORED || !bg.isWebpBytes(buf)) return { ok: false, error: 'Could not keep that picture.' };
  try {
    await fs.promises.mkdir(dir, { recursive: true });
  } catch (_) {
    return { ok: false, error: 'Could not keep that picture. Is there enough free space?' };
  }
  // Like importVideo(): a name that is already taken is never overwritten; the next free one is used.
  for (let i = 0; i < 5; i++) {
    const name = bg.newPictureName(now + i);
    const dest = path.join(dir, name);
    try {
      await fs.promises.writeFile(dest, buf, { flag: 'wx' });
      return { ok: true, name };
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      await fs.promises.rm(dest, { force: true }).catch(() => {}); // our own half-written copy: never leave it behind
      break;
    }
  }
  return { ok: false, error: 'Could not keep that picture. Is there enough free space?' };
}

/** Reads a kept picture back by its name (only a "bgp-<time>.webp" name is read, never a path). Resolves { ok: true, type, data } or { ok: false, error }. */
async function readPicture(name, dir) {
  if (!bg.isPictureName(name)) return { ok: false, error: 'Could not open that picture.' };
  try {
    const data = await fs.promises.readFile(path.join(dir, name));
    if (!(data.length > 0) || data.length > bg.MAX_STORED || !bg.isWebpBytes(data)) return { ok: false, error: 'Could not open that picture.' };
    return { ok: true, type: 'image/webp', data };
  } catch (_) {
    return { ok: false, error: 'That picture is gone.' };
  }
}

/**
 * Deletes every kept file (video, GIF or picture copy) in `dir` except the ones in `keep`: a name, or a list of names ('' or []
 * deletes them all). Best effort: Windows will not delete a file that is still playing, and that is fine, because this runs again
 * at the next start. Resolves the names it deleted.
 */
async function tidy(dir, keep = '') {
  const keepSet = new Set((Array.isArray(keep) ? keep : [keep]).filter((n) => typeof n === 'string' && n));
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch (_) {
    return [];
  }
  const gone = [];
  for (const n of names) {
    if (!bg.isRecentName(n) || keepSet.has(n)) continue;
    try {
      await fs.promises.rm(path.join(dir, n), { force: true });
      gone.push(n);
    } catch (_) {
      /* in use right now: it goes the next time */
    }
  }
  return gone;
}

module.exports = { importVideo, readImage, savePicture, readPicture, tidy };
