import { requireOptionalNativeModule } from 'expo-modules-core';

type NativeDownloadForegroundModule = {
  requestNotificationPermission(): Promise<boolean>;
  startOrUpdate(title: string, detail: string, completed: number, total: number): Promise<boolean>;
  stop(): Promise<void>;
};

const nativeModule = requireOptionalNativeModule<NativeDownloadForegroundModule>('TomatoDownloadForeground');

export type DownloadForegroundNotification = {
  title: string;
  detail: string;
  completed: number;
  total: number;
};

export function isDownloadForegroundServiceAvailable(): boolean {
  return nativeModule !== null;
}

export async function requestDownloadNotificationPermission(): Promise<boolean> {
  if (!nativeModule) return false;
  try {
    return await nativeModule.requestNotificationPermission();
  } catch {
    return false;
  }
}

export async function updateDownloadForegroundNotification(
  payload: DownloadForegroundNotification,
): Promise<boolean> {
  if (!nativeModule) return false;
  try {
    return await nativeModule.startOrUpdate(
      payload.title,
      payload.detail,
      Math.max(0, Math.floor(payload.completed)),
      Math.max(0, Math.floor(payload.total)),
    );
  } catch {
    return false;
  }
}

export async function stopDownloadForegroundNotification(): Promise<void> {
  if (!nativeModule) return;
  try {
    await nativeModule.stop();
  } catch {
    // Ignore cleanup errors when service is already stopped.
  }
}
