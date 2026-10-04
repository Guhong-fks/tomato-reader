const { withAppBuildGradle } = require('@expo/config-plugins');

const SIGNING_CONFIG = `
// tomato-reader-release-signing
def tomatoReleaseKeystorePath = System.getenv('ANDROID_KEYSTORE_PATH')
if (tomatoReleaseKeystorePath) {
    android.signingConfigs.create('tomatoRelease') {
        storeFile file(tomatoReleaseKeystorePath)
        storePassword System.getenv('ANDROID_KEYSTORE_PASSWORD')
        keyAlias System.getenv('ANDROID_KEY_ALIAS')
        keyPassword System.getenv('ANDROID_KEY_PASSWORD')
    }
    android.buildTypes.release.signingConfig android.signingConfigs.tomatoRelease
}
`;

function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (!modConfig.modResults.contents.includes('// tomato-reader-release-signing')) {
      modConfig.modResults.contents += SIGNING_CONFIG;
    }
    return modConfig;
  });
}

module.exports = withAndroidReleaseSigning;
