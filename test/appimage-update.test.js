'use strict';

/*
 * The AppImage's update information (scripts/appimage-update-info.js, run by electron-builder after the Linux build).
 * No AppImage is needed: a tiny ELF file with an ".upd_info" section stands in for the AppImage's runtime.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hook = require('../scripts/appimage-update-info');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// A minimal 64-bit little-endian ELF: header, the section's bytes, the name table, then the section table (null, .upd_info,
// .shstrtab). `tail` stands in for the squashfs image an AppImage carries after its runtime.
function fakeAppImage(dir, { sections = ['.upd_info'], size = 1024, tail = 5000, name = 'Aula-Control-x86_64.AppImage' } = {}) {
  const names = Buffer.from(['', ...sections, '.shstrtab'].join('\0') + '\0', 'latin1');
  const nameOffset = (n) => (n === '' ? 0 : names.indexOf(Buffer.from(n + '\0', 'latin1')));
  const dataOffset = 64;
  const dataEnd = dataOffset + size * sections.length;
  const strOffset = dataEnd;
  const shoff = Math.ceil((strOffset + names.length) / 8) * 8;
  const count = sections.length + 2;
  const file = Buffer.alloc(shoff + count * 64 + tail, 0xab); // 0xab everywhere: any stray write shows up
  file.fill(0, 0, shoff + count * 64);
  file.writeUInt32BE(0x7f454c46, 0);
  file[4] = 2; // 64-bit
  file[5] = 1; // little-endian
  file.writeBigUInt64LE(BigInt(shoff), 0x28);
  file.writeUInt16LE(64, 0x34); // header size
  file.writeUInt16LE(64, 0x3a); // section header size
  file.writeUInt16LE(count, 0x3c);
  file.writeUInt16LE(count - 1, 0x3e); // the name table is the last section
  file.fill(0xcd, dataOffset, dataEnd); // the sections start with junk, so zeroing them is visible too
  names.copy(file, strOffset);
  const header = (i, name, offset, length) => {
    const at = shoff + i * 64;
    file.writeUInt32LE(nameOffset(name), at);
    file.writeBigUInt64LE(BigInt(offset), at + 24);
    file.writeBigUInt64LE(BigInt(length), at + 32);
  };
  sections.forEach((n, i) => header(i + 1, n, dataOffset + i * size, size));
  header(count - 1, '.shstrtab', strOffset, names.length);
  const out = path.join(dir, name);
  fs.writeFileSync(out, file);
  return { file: out, original: file, sectionAt: dataOffset, size };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aula-appimage-'));

test('the update information names this repository and the AppImage, with the fixed file name from package.json', () => {
  assert.equal(pkg.build.appImage.artifactName, 'Aula-Control-x86_64.AppImage');
  assert.equal(hook.updateInfoFor(pkg.build.appImage.artifactName), 'gh-releases-zsync|FaizAsta|Aula-F75-software|latest|Aula-Control-x86_64.AppImage.zsync');
  assert.equal(hook.updateInfoFor('/some/dir/x.AppImage', 'me/app'), 'gh-releases-zsync|me|app|latest|x.AppImage.zsync');
  assert.throws(() => hook.updateInfoFor('x.AppImage', ''), /updateRepo/);
  assert.throws(() => hook.updateInfoFor('x.AppImage', 'OWNER/REPO'), /updateRepo/);
});

test('electron-builder runs the hook after the whole build', () => {
  assert.equal(pkg.build.afterAllArtifactBuild, './scripts/appimage-update-info.js');
  assert.equal(typeof require(path.join(root, pkg.build.afterAllArtifactBuild)), 'function');
  assert.equal(typeof hook.afterAllArtifactBuild, 'function', 'electron-builder also looks for the export with the hook\'s name');
  assert.ok(!pkg.build.files.some((f) => /scripts/.test(f)), 'the hook is a build tool: it is not packed into the app');
});

test('patching writes the text into the .upd_info section and touches nothing else', () => {
  const a = fakeAppImage(tmp());
  const info = hook.updateInfoFor(a.file);
  hook.patchUpdateInfo(a.file, info);
  assert.equal(hook.readUpdateInfo(a.file), info);
  const after = fs.readFileSync(a.file);
  assert.equal(after.length, a.original.length, 'the file keeps its size');
  assert.ok(after.subarray(0, a.sectionAt).equals(a.original.subarray(0, a.sectionAt)), 'nothing before the section changed');
  assert.ok(after.subarray(a.sectionAt + a.size).equals(a.original.subarray(a.sectionAt + a.size)), 'nothing after the section changed (the squashfs image)');
  const section = after.subarray(a.sectionAt, a.sectionAt + a.size);
  assert.equal(section.toString('utf8', 0, info.length), info);
  assert.ok(section.subarray(info.length).every((b) => b === 0), 'the rest of the section is zero, so the text ends with a 0 byte');
});

test('patching twice replaces the first text, even a longer one', () => {
  const a = fakeAppImage(tmp());
  hook.patchUpdateInfo(a.file, 'gh-releases-zsync|a|b|latest|a-very-long-file-name-here.AppImage.zsync');
  hook.patchUpdateInfo(a.file, 'zsync|x');
  assert.equal(hook.readUpdateInfo(a.file), 'zsync|x');
});

test('the section is found even when other sections come before it', () => {
  const a = fakeAppImage(tmp(), { sections: ['.sha256_sig', '.upd_info', '.sig_key'], size: 1024 });
  hook.patchUpdateInfo(a.file, 'zsync|y');
  assert.equal(hook.readUpdateInfo(a.file), 'zsync|y');
  const bytes = fs.readFileSync(a.file);
  assert.ok(bytes.subarray(64, 64 + 1024).every((b) => b === 0xcd), '.sha256_sig is untouched');
  assert.ok(bytes.subarray(64 + 2048, 64 + 3072).every((b) => b === 0xcd), '.sig_key is untouched');
});

test('refuses, with a clear message, what it cannot patch', () => {
  const dir = tmp();
  const none = fakeAppImage(dir, { sections: ['.other'], name: 'none.AppImage' });
  assert.throws(() => hook.patchUpdateInfo(none.file, 'x'), /no \.upd_info section/);
  assert.equal(hook.readUpdateInfo(none.file), '');
  const small = fakeAppImage(dir, { size: 16, name: 'small.AppImage' });
  assert.throws(() => hook.patchUpdateInfo(small.file, 'x'.repeat(16)), /holds 15/);
  const text = path.join(dir, 'text.AppImage');
  fs.writeFileSync(text, 'just text, not an AppImage');
  assert.throws(() => hook.patchUpdateInfo(text, 'x'), /not an ELF/);
});

test('the hook patches every AppImage, asks zsyncmake for its .zsync file and returns that file', async () => {
  const dir = tmp();
  const a = fakeAppImage(dir);
  fs.writeFileSync(path.join(dir, 'Aula-Control-amd64.deb'), 'deb');
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts.cwd });
    fs.writeFileSync(path.join(opts.cwd, args[args.indexOf('-o') + 1]), 'zsync file');
    return { status: 0 };
  };
  const made = await hook.afterAllArtifactBuild({ artifactPaths: [path.join(dir, 'Aula-Control-amd64.deb'), a.file] }, { run, warn: assert.fail, log() {} });
  assert.deepEqual(made, [`${a.file}.zsync`]);
  assert.deepEqual(calls, [{ cmd: 'zsyncmake', args: ['-u', 'Aula-Control-x86_64.AppImage', '-o', 'Aula-Control-x86_64.AppImage.zsync', 'Aula-Control-x86_64.AppImage'], cwd: dir }]);
  assert.equal(hook.readUpdateInfo(a.file), 'gh-releases-zsync|FaizAsta|Aula-F75-software|latest|Aula-Control-x86_64.AppImage.zsync');
});

test('the .zsync file is made after the text is written into the AppImage (its checksums cover the final file)', async () => {
  const dir = tmp();
  const a = fakeAppImage(dir);
  let seen = null;
  const run = (_cmd, _args, opts) => {
    seen = hook.readUpdateInfo(path.join(opts.cwd, 'Aula-Control-x86_64.AppImage'));
    fs.writeFileSync(path.join(opts.cwd, 'Aula-Control-x86_64.AppImage.zsync'), 'z');
    return { status: 0 };
  };
  await hook.afterAllArtifactBuild({ artifactPaths: [a.file] }, { run, warn: assert.fail, log() {} });
  assert.match(seen, /^gh-releases-zsync\|FaizAsta\|/);
});

test('without zsyncmake the AppImage still gets its text and the build goes on, with a warning', async () => {
  const dir = tmp();
  const a = fakeAppImage(dir);
  const warnings = [];
  const run = () => ({ error: Object.assign(new Error('spawn zsyncmake ENOENT'), { code: 'ENOENT' }) });
  const made = await hook.afterAllArtifactBuild({ artifactPaths: [a.file] }, { run, warn: (m) => warnings.push(m), log() {} });
  assert.deepEqual(made, []);
  assert.match(hook.readUpdateInfo(a.file), /^gh-releases-zsync\|/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /apt-get install zsync/);
});

test('a runtime that cannot carry update information is a warning, not a failed build', async () => {
  const dir = tmp();
  const a = fakeAppImage(dir, { sections: ['.other'] });
  const warnings = [];
  const run = () => assert.fail('no .zsync is made for a file without update information');
  const made = await hook.afterAllArtifactBuild({ artifactPaths: [a.file] }, { run, warn: (m) => warnings.push(m), log() {} });
  assert.deepEqual(made, []);
  assert.match(warnings[0], /NO update information/);
});

test('a build without an AppImage (the Windows one) is left alone', async () => {
  const run = () => assert.fail('nothing to do');
  assert.deepEqual(await hook.afterAllArtifactBuild({ artifactPaths: ['dist/Aula-Control-Setup.exe', 'dist/Aula-Control-Portable.exe'] }, { run }), []);
  assert.deepEqual(await hook.afterAllArtifactBuild({}, { run }), []);
});

test('zsyncmake failing is reported with its own message', () => {
  const dir = tmp();
  const a = fakeAppImage(dir);
  const r = hook.makeZsync(a.file, () => ({ status: 2, stderr: 'disk full\n' }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /failed \(2\): disk full/);
});
