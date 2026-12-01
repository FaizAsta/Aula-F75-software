'use strict';

/*
 * Gives the Linux AppImage its update information, so AppImageUpdate, Gear Lever, AppImageLauncher and the like can update it.
 *
 * It is an electron-builder hook (package.json: build.afterAllArtifactBuild), so it runs by itself at the end of
 * `npm run dist:linux`. For every .AppImage the build made it does two things:
 *
 *   1. Writes the update information into the AppImage, in the ".upd_info" section of its runtime (the first part of the
 *      file). This is what `./Aula-Control-x86_64.AppImage --appimage-updateinformation` prints and what tools look for.
 *      The text is "gh-releases-zsync|<owner>|<repo>|latest|<AppImage name>.zsync": look at the latest release of this
 *      repository (the one in package.json, aulaControl.updateRepo) and fetch that .zsync file from it.
 *   2. Makes that .zsync file next to the AppImage with `zsyncmake`. It has to be attached to the GitHub release, next to
 *      the AppImage, or the tools find the update information but have nothing to download.
 *
 * Step 1 needs nothing but this file. Step 2 needs the `zsyncmake` program (Debian / Ubuntu: sudo apt-get install zsync). Without it
 * the AppImage still gets its update information and the build still succeeds, but a warning says the .zsync file is missing.
 * A problem in step 1 (for example a runtime without the ".upd_info" section) is a warning too: the AppImage is still built.
 *
 * Nothing here runs on Windows: a Windows build has no .AppImage, so the hook returns straight away.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SECTION = '.upd_info';
const PKG = require('../package.json');

/** "gh-releases-zsync|owner|repo|latest|<name>.zsync" for the AppImage called `fileName`. Throws when the repository is not set. */
function updateInfoFor(fileName, repo = PKG.aulaControl && PKG.aulaControl.updateRepo) {
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(String(repo || '').trim());
  if (!m || /^owner\/repo$/i.test(m[0])) throw new Error('package.json needs aulaControl.updateRepo, like "owner/repo"');
  return `gh-releases-zsync|${m[1]}|${m[2]}|latest|${path.basename(fileName)}.zsync`;
}

function readFully(fd, buf, position) {
  let done = 0;
  while (done < buf.length) {
    const n = fs.readSync(fd, buf, done, buf.length - done, position + done);
    if (n <= 0) throw new Error('the file ended before the end of its ELF headers');
    done += n;
  }
}

/** { offset, size } of the named section of an ELF file (read from the section table, so only a few kilobytes are read), or null. */
function findSection(fd, wanted) {
  const head = Buffer.alloc(64);
  const got = fs.readSync(fd, head, 0, head.length, 0);
  if (got < head.length || head.readUInt32BE(0) !== 0x7f454c46) throw new Error('not an ELF file (an AppImage starts with its runtime, which is one)');
  if (head[4] !== 2 || head[5] !== 1) throw new Error('only 64-bit little-endian ELF files are supported');
  const shoff = Number(head.readBigUInt64LE(0x28));
  const shentsize = head.readUInt16LE(0x3a);
  const shnum = head.readUInt16LE(0x3c);
  const shstrndx = head.readUInt16LE(0x3e);
  if (!shoff || shentsize < 64 || !shnum || shstrndx >= shnum) throw new Error('the ELF file has no section table');
  const table = Buffer.alloc(shentsize * shnum);
  readFully(fd, table, shoff);
  const section = (i) => ({ name: table.readUInt32LE(i * shentsize), offset: Number(table.readBigUInt64LE(i * shentsize + 24)), size: Number(table.readBigUInt64LE(i * shentsize + 32)) });
  const strings = section(shstrndx);
  const names = Buffer.alloc(strings.size);
  readFully(fd, names, strings.offset);
  for (let i = 0; i < shnum; i++) {
    const s = section(i);
    let end = names.indexOf(0, s.name);
    if (end < 0) end = names.length;
    if (names.toString('latin1', s.name, end) === wanted) return { offset: s.offset, size: s.size };
  }
  return null;
}

/** Writes `info` into the ".upd_info" section of the AppImage (the rest of the section is zeroed, the rest of the file is not touched). */
function patchUpdateInfo(file, info) {
  const fd = fs.openSync(file, 'r+');
  try {
    const sec = findSection(fd, SECTION);
    if (!sec) throw new Error(`${path.basename(file)} has no ${SECTION} section, so it cannot carry update information`);
    const text = Buffer.from(info, 'utf8');
    if (text.length + 1 > sec.size) throw new Error(`the update information is ${text.length} bytes; the section holds ${sec.size - 1}`);
    const data = Buffer.alloc(sec.size); // zero filled: the text ends with a 0 byte, as the tools expect
    text.copy(data);
    fs.writeSync(fd, data, 0, data.length, sec.offset);
  } finally {
    fs.closeSync(fd);
  }
}

/** The update information stored in the AppImage ('' when there is none). */
function readUpdateInfo(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const sec = findSection(fd, SECTION);
    if (!sec) return '';
    const data = Buffer.alloc(sec.size);
    readFully(fd, data, sec.offset);
    const end = data.indexOf(0);
    return data.toString('utf8', 0, end < 0 ? data.length : end);
  } finally {
    fs.closeSync(fd);
  }
}

/** Runs zsyncmake for the AppImage. { ok: true, file } or { ok: false, reason }. `run` is spawnSync (the tests pass a fake). */
function makeZsync(file, run = spawnSync) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const out = `${name}.zsync`;
  // Run inside the folder with plain names, so the .zsync file records "Aula-Control-x86_64.AppImage" and no path. The "-u" address
  // is relative: the tools look for the AppImage next to the .zsync file, on the same release.
  const r = run('zsyncmake', ['-u', name, '-o', out, name], { cwd: dir, encoding: 'utf8' });
  if (r.error) {
    return { ok: false, reason: r.error.code === 'ENOENT' ? 'zsyncmake is not installed (Debian / Ubuntu: sudo apt-get install zsync)' : String(r.error.message || r.error) };
  }
  if (r.status !== 0) return { ok: false, reason: `zsyncmake failed (${r.status}): ${String(r.stderr || '').trim()}` };
  if (!fs.existsSync(path.join(dir, out))) return { ok: false, reason: 'zsyncmake did not write the .zsync file' };
  return { ok: true, file: path.join(dir, out) };
}

function warn(message) {
  console.warn(`  • appimage-update-info: ${message}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=AppImage update file::${message}`);
}

/** The hook. `deps` is only for the tests; electron-builder passes the build result alone. Returns the extra files it made. */
async function afterAllArtifactBuild(buildResult, deps = {}) {
  const run = deps.run || spawnSync;
  const say = deps.warn || warn;
  const log = deps.log || ((m) => console.log(`  • appimage-update-info: ${m}`));
  const made = [];
  for (const file of (buildResult && buildResult.artifactPaths) || []) {
    if (!/\.AppImage$/i.test(file)) continue;
    const info = updateInfoFor(file);
    // The AppImage itself is already good at this point, so a problem here must not fail the whole build: say what went wrong, loudly.
    try {
      patchUpdateInfo(file, info);
      if (readUpdateInfo(file) !== info) throw new Error('what was written could not be read back');
    } catch (err) {
      say(`${path.basename(file)} has NO update information: ${err.message}.`);
      continue;
    }
    log(`${path.basename(file)} now carries "${info}"`);
    const z = makeZsync(file, run);
    if (z.ok) {
      made.push(z.file);
      log(`wrote ${path.basename(z.file)}: attach it to the release next to the AppImage`);
    } else {
      say(`${path.basename(file)} has its update information, but no ${path.basename(file)}.zsync was made: ${z.reason}. Tools that update an AppImage need that file on the release.`);
    }
  }
  return made;
}

module.exports = afterAllArtifactBuild; // electron-builder takes the module itself ...
module.exports.afterAllArtifactBuild = afterAllArtifactBuild; // ... or the export with the hook's name
module.exports.updateInfoFor = updateInfoFor;
module.exports.patchUpdateInfo = patchUpdateInfo;
module.exports.readUpdateInfo = readUpdateInfo;
module.exports.findSection = findSection;
module.exports.makeZsync = makeZsync;
