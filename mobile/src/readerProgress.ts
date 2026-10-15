import type { Progress } from './libraryRepository';

type ProgressWriter = (progress: Progress) => Promise<void>;

export function createDebouncedProgressSaver(
  writeProgress: ProgressWriter,
  onError: (error: unknown) => void,
  delayMs = 400,
  onSaved?: () => void,
) {
  let pending: Progress | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const flush = async (): Promise<void> => {
    clearTimer();
    let wroteProgress = false;
    while (pending) {
      if (inFlight) {
        await inFlight;
        continue;
      }
      const snapshot = pending;
      const write = Promise.resolve().then(() => writeProgress(snapshot));
      inFlight = write;
      try {
        await write;
        wroteProgress = true;
        if (pending === snapshot) pending = null;
      } finally {
        if (inFlight === write) inFlight = null;
      }
    }
    if (wroteProgress) onSaved?.();
  };

  const schedule = (progress: Progress) => {
    pending = { ...progress };
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      void flush().catch(onError);
    }, delayMs);
  };

  return { schedule, flush, dispose: flush };
}
