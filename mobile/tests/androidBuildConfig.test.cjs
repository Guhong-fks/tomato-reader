const assert = require('node:assert/strict');
const { test } = require('node:test');

const app = require('../app.json');

async function applyPlugin(contents) {
  const plugin = require('../plugins/withAndroidShortObjectPaths');
  const config = plugin({ name: 'test', slug: 'test' });
  const result = await config.mods.android.appBuildGradle({
    ...config,
    modResults: { language: 'groovy', contents },
    modRequest: { platform: 'android', modName: 'appBuildGradle', introspect: false },
  });
  return result.modResults.contents;
}

test('Expo registers the native object path fix', () => {
  assert.ok(app.expo.plugins.includes('./plugins/withAndroidShortObjectPaths'));
});

test('native object path fix preserves Gradle content and is idempotent', async () => {
  const original = 'apply plugin: "com.android.application"\nandroid { defaultConfig { } }\n';
  const once = await applyPlugin(original);
  assert.ok(once.startsWith(original));
  assert.match(once, /os\.name/);
  assert.match(once, /externalNativeBuild/);
  assert.match(once, /buildStagingDirectory/);
  assert.match(once, /rootDir.absolutePath.hashCode\(\)/);
  assert.match(once, /-DCMAKE_OBJECT_PATH_MAX=240/);
  assert.equal(await applyPlugin(once), once);
});
