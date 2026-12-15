import { useCallback, useEffect, useMemo, useState } from 'react';

import { persistProgress, type Progress } from './libraryRepository';
import { createDebouncedProgressSaver } from './readerProgress';

type UseReaderProgressOptions = {
  bookId: string;
  onError(error: string): void;
  toStoredProgress?(progress: Progress): Progress;
};

export function useReaderProgress({ bookId, onError, toStoredProgress }: UseReaderProgressOptions) {
  const [progressSaveStatus, setProgressSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const progressSaver = useMemo(() => createDebouncedProgressSaver(
    (progress) => persistProgress(bookId, toStoredProgress?.(progress) ?? progress),
    (error) => {
      setProgressSaveStatus('error');
      onError(message(error));
    },
    400,
    () => setProgressSaveStatus('saved'),
  ), [bookId, onError, toStoredProgress]);

  const scheduleProgressSave = useCallback((progress: Progress) => {
    setProgressSaveStatus('saving');
    progressSaver.schedule(progress);
  }, [progressSaver]);

  const flushProgress = useCallback(async () => {
    try {
      await progressSaver.flush();
    } catch (error) {
      setProgressSaveStatus('error');
      throw error;
    }
  }, [progressSaver]);

  const markProgressSaveError = useCallback(() => setProgressSaveStatus('error'), []);

  useEffect(() => () => {
    void progressSaver.dispose().catch((error: unknown) => onError(`阅读进度保存失败：${message(error)}`));
  }, [onError, progressSaver]);

  return { progressSaveStatus, scheduleProgressSave, flushProgress, markProgressSaveError };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
