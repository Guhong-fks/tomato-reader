import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Brightness from 'expo-brightness';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

const READER_KEEP_AWAKE_TAG = 'tomato-reader-screen';

type UseReaderHardwareOptions = {
  keepAwake?: boolean;
  customBrightness?: number | null;
};

/**
 * Manages screen wake-lock and per-activity brightness while a reader screen is active,
 * restoring OS defaults on backgrounding or unmount.
 */
export function useReaderHardware({
  keepAwake = true,
  customBrightness = null,
}: UseReaderHardwareOptions): void {
  useEffect(() => {
    let active = true;
    const syncHardware = async (foreground: boolean) => {
      if (!active) return;
      try {
        if (foreground && keepAwake) {
          await activateKeepAwakeAsync(READER_KEEP_AWAKE_TAG);
        } else {
          await deactivateKeepAwake(READER_KEEP_AWAKE_TAG);
        }
      } catch { /* Native module may be unavailable in tests or web. */ }

      if (Platform.OS === 'web') return;
      try {
        if (foreground && typeof customBrightness === 'number' && Number.isFinite(customBrightness)) {
          const clamped = Math.max(0.05, Math.min(1, customBrightness));
          await Brightness.setBrightnessAsync(clamped);
        } else if (typeof Brightness.restoreSystemBrightnessAsync === 'function') {
          await Brightness.restoreSystemBrightnessAsync();
        }
      } catch { /* Brightness control is optional and must never block reading. */ }
    };

    void syncHardware(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', (nextState) => {
      void syncHardware(nextState === 'active');
    });

    return () => {
      active = false;
      subscription.remove();
      void deactivateKeepAwake(READER_KEEP_AWAKE_TAG).catch(() => {});
      if (Platform.OS !== 'web' && typeof Brightness.restoreSystemBrightnessAsync === 'function') {
        void Brightness.restoreSystemBrightnessAsync().catch(() => {});
      }
    };
  }, [customBrightness, keepAwake]);
}
