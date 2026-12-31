jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }) => children,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn(async () => {}),
  deactivateKeepAwake: jest.fn(async () => {}),
  useKeepAwake: jest.fn(),
}));

jest.mock('expo-brightness', () => ({
  getBrightnessAsync: jest.fn(async () => 0.5),
  setBrightnessAsync: jest.fn(async () => {}),
  restoreSystemBrightnessAsync: jest.fn(async () => {}),
}));

jest.mock('../../modules/download-foreground-service', () => ({
  isDownloadForegroundServiceAvailable: jest.fn(() => true),
  requestDownloadNotificationPermission: jest.fn(async () => true),
  updateDownloadForegroundNotification: jest.fn(async () => true),
  stopDownloadForegroundNotification: jest.fn(async () => {}),
}));
