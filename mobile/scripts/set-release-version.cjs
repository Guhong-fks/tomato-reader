const fs = require('node:fs');
const path = require('node:path');

function parseReleaseTag(tag) {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  if (!match) throw new Error(`Expected a stable release tag such as v1.2.3; received: ${tag}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (minor >= 1000 || patch >= 1000) throw new Error('Minor and patch versions must be below 1000.');
  const versionCode = major * 1_000_000 + minor * 1_000 + patch;
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) {
    throw new Error('The tag produces an Android versionCode outside the supported range.');
  }
  return { version: `${major}.${minor}.${patch}`, versionCode };
}

function applyReleaseVersion(tag, appJsonPath = path.join(__dirname, '..', 'app.json')) {
  const release = parseReleaseTag(tag);
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  appJson.expo.version = release.version;
  appJson.expo.android.versionCode = release.versionCode;
  fs.writeFileSync(appJsonPath, `${JSON.stringify(appJson, null, 2)}\n`);
  return release;
}

if (require.main === module) {
  try {
    const tag = process.argv[2];
    if (!tag) throw new Error('Pass the release tag as the first argument.');
    const release = applyReleaseVersion(tag);
    process.stdout.write(`Configured Android release ${release.version} (versionCode ${release.versionCode}).\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { applyReleaseVersion, parseReleaseTag };
