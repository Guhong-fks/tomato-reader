module.exports = ({ config }) => {
  // EAS CLI does not load .env files when evaluating dynamic config, so the
  // project ID is also provided as a fallback here. The environment variable
  // still takes precedence (CI sets EAS_PROJECT_ID via repository variables).
  // Not a secret: it appears in the public update URL of every OTA-enabled APK.
  const projectId = process.env.EAS_PROJECT_ID?.trim() || 'a1b0b662-1692-4622-aacd-1b204fabaf19';
  const updates = {
    enabled: Boolean(projectId),
    checkAutomatically: 'ON_LOAD',
  };

  if (projectId) {
    updates.url = `https://u.expo.dev/${projectId}`;
    updates.requestHeaders = { 'expo-channel-name': 'production' };
  }

  return {
    ...config,
    runtimeVersion: { policy: 'appVersion' },
    updates,
    extra: {
      ...config.extra,
      ...(projectId ? { eas: { projectId } } : {}),
    },
  };
};
