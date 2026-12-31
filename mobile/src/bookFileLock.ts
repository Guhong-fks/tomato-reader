type BookLockState = {
  activeReads: number;
  committing: boolean;
  readWaiters: Array<() => void>;
  commitWaiters: Array<() => void>;
};

const bookLocks = new Map<string, BookLockState>();

function getOrCreateState(bookId: string): BookLockState {
  let state = bookLocks.get(bookId);
  if (!state) {
    state = { activeReads: 0, committing: false, readWaiters: [], commitWaiters: [] };
    bookLocks.set(bookId, state);
  }
  return state;
}

function cleanupIfIdle(bookId: string, state: BookLockState): void {
  if (state.activeReads === 0 && !state.committing && state.readWaiters.length === 0 && state.commitWaiters.length === 0) {
    bookLocks.delete(bookId);
  }
}

function flushNext(bookId: string, state: BookLockState): void {
  if (state.committing) return;
  if (state.commitWaiters.length > 0) {
    if (state.activeReads === 0) {
      state.committing = true;
      const nextCommit = state.commitWaiters.shift()!;
      nextCommit();
    }
    return;
  }
  while (state.readWaiters.length > 0) {
    state.activeReads += 1;
    const nextRead = state.readWaiters.shift()!;
    nextRead();
  }
  cleanupIfIdle(bookId, state);
}

/**
 * Runs a read operation against a local book file. Multiple reads execute concurrently,
 * waiting only during the brief atomic file-swap commit of an in-progress book update.
 */
export async function withBookFileRead<T>(bookId: string, action: () => T | Promise<T>): Promise<T> {
  if (!bookId) return await action();
  const state = getOrCreateState(bookId);
  if (state.committing || state.commitWaiters.length > 0) {
    await new Promise<void>((resolve) => {
      state.readWaiters.push(resolve);
    });
  } else {
    state.activeReads += 1;
  }
  try {
    return await action();
  } finally {
    state.activeReads = Math.max(0, state.activeReads - 1);
    flushNext(bookId, state);
  }
}

/**
 * Runs an exclusive file-swap / metadata commit for a local book. Waits for any in-flight
 * reads to finish, blocks new reads for the duration of the swap, then resumes them cleanly.
 */
export async function withBookFileCommit<T>(bookId: string, action: () => T | Promise<T>): Promise<T> {
  if (!bookId) return await action();
  const state = getOrCreateState(bookId);
  if (state.committing || state.activeReads > 0) {
    await new Promise<void>((resolve) => {
      state.commitWaiters.push(resolve);
    });
  } else {
    state.committing = true;
  }
  try {
    return await action();
  } finally {
    state.committing = false;
    flushNext(bookId, state);
  }
}
