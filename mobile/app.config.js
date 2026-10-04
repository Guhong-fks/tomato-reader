module.exports = ({ config }) => {
  const projectId = process.env.EAS_PROJECT_ID?.trim();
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
