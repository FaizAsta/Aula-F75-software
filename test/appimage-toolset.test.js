'use strict';

/*
 * The AppImage is built with electron-builder's static runtime ("toolsets.appimage"), so it starts without libfuse2 on the
 * user's PC. That setting only exists in electron-builder 26 (the 1.0.3 toolset since 26.9.0): an older electron-builder
 * refuses a package.json that has it, and a newer one without it builds the old launcher again. These tests keep the two
 * in step, since a build cannot be tried here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

/** [major, minor, patch] of a version or range like "26.15.3" or "^26.15.3". */
function parts(range) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(range || ''));
  assert.ok(m, `"${range}" is not a version`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

test('the AppImage asks for the static runtime, which needs no libfuse2', () => {
  assert.ok(pkg.build.toolsets, 'package.json build.toolsets is set');
  assert.equal(pkg.build.toolsets.appimage, '1.0.3');
});

test('electron-builder is version 26.9.0 or newer, but not 27 (27 needs Node 22.12 and has breaking changes)', () => {
  const [major, minor] = parts(pkg.devDependencies['electron-builder']);
  assert.equal(major, 26, 'electron-builder 26.x');
  assert.ok(minor >= 9, 'the 1.0.3 AppImage toolset needs electron-builder 26.9.0 or newer');
  assert.ok(!/^[>*]|\|\||x$/.test(String(pkg.devDependencies['electron-builder']).trim()), 'the range cannot reach 27');
});

test('the update-information hook still points at the fixed AppImage name the runtime patch expects', () => {
  assert.equal(pkg.build.afterAllArtifactBuild, './scripts/appimage-update-info.js');
  assert.equal(pkg.build.appImage.artifactName, 'Aula-Control-x86_64.AppImage');
});
