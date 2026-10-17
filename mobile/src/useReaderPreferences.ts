import { useCallback, useState } from 'react';

import { defaultReaderPreferences, persistReaderPreferences, type ReaderPreferences } from './libraryRepository';

type UseReaderPreferencesOptions = {
  initialPreferences: ReaderPreferences;
  onPreferencesChange(preferences: ReaderPreferences): void;
  onError(error: string): void;
};

export function useReaderPreferences({
  initialPreferences,
  onPreferencesChange,
  onError,
}: UseReaderPreferencesOptions) {
  const [preferences, setPreferences] = useState(initialPreferences ?? defaultReaderPreferences);

  const changeReaderPreferences = useCallback((patch: Partial<ReaderPreferences>) => {
    const next = { ...preferences, ...patch };
    setPreferences(next);
    onPreferencesChange(next);
    void persistReaderPreferences(next).catch((error: unknown) => onError(message(error)));
  }, [onError, onPreferencesChange, preferences]);

  return { preferences, changeReaderPreferences };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
