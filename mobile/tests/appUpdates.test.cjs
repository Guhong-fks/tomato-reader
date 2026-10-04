const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadTs(file) {
  const full = path.join(__dirname, '../src', `${file}.ts`);
  const loaded = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports: loaded.exports, module: loaded, fetch, Error, Number, String, Array, Object, Math, RegExp });
  return loaded.exports;
}

const updates = loadTs('appUpdates');
const { parseReleaseTag } = require('../scripts/set-release-version.cjs');

function releasePayload(tag = 'v1.2.3') {
  return {
    tag_name: tag,
    name: `Tomato Reader ${tag}`,
    body: '修复阅读体验',
    draft: false,
    prerelease: false,
    published_at: '2026-10-04T00:00:00Z',
    assets: [{
      name: `TomatoReader-${tag}.apk`,
      browser_download_url: `https://github.com/Guhong-fks/tomato-reader/releases/download/${tag}/TomatoReader-${tag}.apk`,
      size: 1024 * 1024,
    }],
  };
}

test('parses stable GitHub release metadata and matching APK asset', () => {
  const release = updates.parseLatestRelease(releasePayload());
  assert.equal(release.version, '1.2.3');
  assert.equal(release.downloadUrl, 'https://github.com/Guhong-fks/tomato-reader/releases/download/v1.2.3/TomatoReader-v1.2.3.apk');
  assert.equal(release.notes, '修复阅读体验');
});

test('rejects an APK hosted outside this repository release', () => {
  const payload = releasePayload();
  payload.assets[0].browser_download_url = 'https://example.com/TomatoReader-v1.2.3.apk';
  assert.throws(() => updates.parseLatestRelease(payload), /不属于本项目/);
});

test('rejects a release with a missing or mismatched APK asset', () => {
  const payload = releasePayload();
  payload.assets[0].name = 'another-app.apk';
  assert.throws(() => updates.parseLatestRelease(payload), /未附带/);
});

test('compares stable versions and ignores malformed values', () => {
  assert.equal(updates.compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(updates.compareVersions('v1.2.3', '1.2.3'), 0);
  assert.equal(updates.compareVersions('1.2.3', '1.2.4'), -1);
  assert.equal(updates.compareVersions('1.2', '1.2.0'), null);
  assert.equal(updates.isNewerRelease(updates.parseLatestRelease(releasePayload()), '1.2.2'), true);
});

test('returns no stable release for drafts and prereleases', () => {
  assert.equal(updates.parseLatestRelease({ ...releasePayload(), prerelease: true }), null);
  assert.equal(updates.parseLatestRelease({ ...releasePayload(), draft: true }), null);
});

test('GitHub latest endpoint maps no-release, rate-limit, and server responses', async () => {
  assert.equal(await updates.fetchLatestRelease(async () => ({ status: 404, ok: false })), null);
  await assert.rejects(updates.fetchLatestRelease(async () => ({ status: 403, ok: false })), /限制了更新检查/);
  await assert.rejects(updates.fetchLatestRelease(async () => ({ status: 500, ok: false })), /HTTP 500/);
  const release = await updates.fetchLatestRelease(async () => ({ status: 200, ok: true, json: async () => releasePayload() }));
  assert.equal(release.version, '1.2.3');
});

test('release tags produce increasing Android version codes and reject invalid tags', () => {
  assert.deepEqual(parseReleaseTag('v1.0.1'), { version: '1.0.1', versionCode: 1_000_001 });
  assert.ok(parseReleaseTag('v1.1.0').versionCode > parseReleaseTag('v1.0.999').versionCode);
  assert.throws(() => parseReleaseTag('1.2.3'), /stable release tag/);
  assert.throws(() => parseReleaseTag('v1.1000.0'), /below 1000/);
});
