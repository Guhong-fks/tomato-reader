const { withAppBuildGradle } = require('@expo/config-plugins');

const MARKER = '// tomato-reader-short-object-paths';
const SHORT_OBJECT_PATHS = `
${MARKER}
// Android-targeted CMake does not inherit the Windows host path limit.
// Hash long source paths so the SDK's Ninja can stat codegen object files.
if (System.getProperty('os.name').toLowerCase().contains('windows')) {
    // CMake needs enough room for the target directory plus a hashed source path.
    // Keep separate checkouts isolated without using their long absolute paths.
    def nativeBuildId = Integer.toHexString(rootDir.absolutePath.hashCode())
    android.externalNativeBuild.cmake.buildStagingDirectory = new File(
        System.getProperty('user.home'), ".cxx/tomato-reader/" + nativeBuildId)
    android.defaultConfig.externalNativeBuild.cmake {
        arguments "-DCMAKE_OBJECT_PATH_MAX=240"
    }
}
`;

module.exports = function withAndroidShortObjectPaths(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== 'groovy') {
      throw new Error('withAndroidShortObjectPaths requires a Groovy app/build.gradle');
    }
    if (modConfig.modResults.contents.includes(MARKER)) {
      modConfig.modResults.contents = modConfig.modResults.contents.replace(
        /\n\/\/ tomato-reader-short-object-paths\n[\s\S]*?\n}\n/,
        SHORT_OBJECT_PATHS,
      );
    } else {
      modConfig.modResults.contents += SHORT_OBJECT_PATHS;
    }
    return modConfig;
  });
};
