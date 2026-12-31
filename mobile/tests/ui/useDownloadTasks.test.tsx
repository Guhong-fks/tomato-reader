import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { act, cleanup, renderHook } from '@testing-library/react-native';

import { useDownloadTasks } from '../../src/useDownloadTasks';
import { createLocalId } from '../../src/id';
import {
  clearDownloadTask,
  loadDownloadTasks,
  persistDownloadTask,
  transferOnlineBookToLocal,
  type Book,
  type DownloadTask,
} from '../../src/libraryRepository';
import {
  discardTomatoDownloadFiles,
  downloadTomatoBook,
  savePartialDownloadBook,
} from '../../src/tomatoDownload';
import {
  requestDownloadNotificationPermission,
  stopDownloadForegroundNotification,
  updateDownloadForegroundNotification,
} from '../../modules/download-foreground-service';

jest.mock('../../src/id', () => ({ createLocalId: jest.fn() }));
jest.mock('../../src/libraryRepository', () => ({
  clearDownloadTask: jest.fn(),
  loadDownloadTasks: jest.fn(),
  persistDownloadTask: jest.fn(),
  transferOnlineBookToLocal: jest.fn(),
}));
jest.mock('../../src/tomatoDownload', () => {
  class MockDownloadChapterError extends Error {
    readonly failure: unknown;
    readonly completedCount: number;
    constructor(failure: { message: string }, completedCount: number) {
      super(failure.message);
      this.name = 'DownloadChapterError';
      this.failure = failure;
      this.completedCount = completedCount;
    }
  }
  return {
    DownloadChapterError: MockDownloadChapterError,
    discardTomatoDownloadFiles: jest.fn(),
    downloadTomatoBook: jest.fn(),
    savePartialDownloadBook: jest.fn(),
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function task(outputBookId: string, status: DownloadTask['status'] = 'running'): DownloadTask {
  return {
    version: 1, outputBookId, title: outputBookId, officialBookId: `alpha~${outputBookId}`,
    chapters: [{ id: `alpha~chapter-${outputBookId}`, title: '第一章' }],
    firstChapterNumber: 1, status, lastError: '',
  };
}

function input(title: string) {
  const { officialBookId, chapters, firstChapterNumber } = task(title);
  return { title, officialBookId, chapters, firstChapterNumber };
}

function book(id: string): Book {
  return { id, title: id, uri: `file:///${id}.txt`, format: 'txt', chapterCount: 1, createdAt: 1 };
}

function options(loading = false) {
  return {
    loading, refresh: jest.fn(async () => {}), openBook: jest.fn(async (_book: Book) => {}),
    isNetworkImportOpen: false, setError: jest.fn(), setNetworkImportError: jest.fn(),
    onCompletedOpen: jest.fn(),
  };
}

const transfers = new Map<string, ReturnType<typeof deferred<Awaited<ReturnType<typeof downloadTomatoBook>>>>>();
const started = () => jest.mocked(downloadTomatoBook).mock.calls.map(([input]) => input.localBookId);

beforeEach(() => {
  jest.resetAllMocks();
  transfers.clear();
  let nextId = 0;
  jest.mocked(createLocalId).mockImplementation(() => `new-${++nextId}`);
  jest.mocked(loadDownloadTasks).mockResolvedValue([]);
  jest.mocked(persistDownloadTask).mockResolvedValue(undefined);
  jest.mocked(clearDownloadTask).mockResolvedValue(undefined);
  jest.mocked(transferOnlineBookToLocal).mockResolvedValue(undefined);
  jest.mocked(discardTomatoDownloadFiles).mockResolvedValue(undefined);
  jest.mocked(downloadTomatoBook).mockImplementation((input) => {
    const transfer = deferred<Awaited<ReturnType<typeof downloadTomatoBook>>>();
    transfers.set(input.localBookId!, transfer);
    input.signal?.addEventListener('abort', () => transfer.reject(new Error('aborted')));
    return transfer.promise;
  });
});
afterEach(cleanup);

describe('useDownloadTasks with the real React scheduler', () => {
  test('a running-status save failure releases its atomic slot and pumps the next queued task', async () => {
    jest.mocked(loadDownloadTasks).mockResolvedValue([task('queued', 'queued'), task('other'), task('save-fails')]);
    jest.mocked(persistDownloadTask).mockImplementation((item) => item.outputBookId === 'save-fails' && item.status === 'running'
      ? Promise.reject(new Error('disk full')) : Promise.resolve());
    const { result } = await renderHook(() => useDownloadTasks(options()));
    await act(async () => { await result.current.restoreTasks([]); });
    expect(started()).toEqual(['other', 'queued']);
    expect(result.current.isTaskActive('save-fails')).toBe(false);
    expect(result.current.downloadTasks.find((item) => item.outputBookId === 'save-fails')?.status).toBe('paused');
  });

  test('pause persistence failure leaves the transfer active instead of silently aborting it', async () => {
    const settings = options();
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => { await result.current.enqueueDownloadTask(input('first')); });
    jest.mocked(persistDownloadTask).mockRejectedValueOnce(new Error('disk full'));
    await act(async () => { await result.current.pauseDownloadTask(result.current.downloadTasks[0]); });
    expect(result.current.isTaskActive('new-1')).toBe(true);
    expect(jest.mocked(downloadTomatoBook).mock.calls[0][0].signal?.aborted).toBe(false);
    expect(settings.setError).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });

  test('restored repository newest-first rows become a FIFO queue behind recovered running work', async () => {
    jest.mocked(loadDownloadTasks).mockResolvedValue([task('newer-queued', 'queued'), task('recovered'), task('older-queued', 'queued')]);
    const { result } = await renderHook(() => useDownloadTasks(options()));
    await act(async () => { await result.current.restoreTasks([]); });
    expect(started()).toEqual(['recovered', 'older-queued']);
    await act(async () => { transfers.get('recovered')!.resolve({ book: book('recovered') }); });
    expect(started()).toEqual(['recovered', 'older-queued', 'newer-queued']);
  });

  test('a stale enqueue callback reads restored tasks and never auto-opens ahead of them', async () => {
    jest.mocked(loadDownloadTasks).mockResolvedValue([task('restored')]);
    const settings = options(true);
    const { result, rerender } = await renderHook((loading: boolean) => useDownloadTasks({ ...settings, loading }), { initialProps: true });
    const staleEnqueue = result.current.enqueueDownloadTask;
    await act(async () => {
      await result.current.restoreTasks([]);
      await staleEnqueue(input('new'));
    });
    await rerender(false);
    expect(started()).toEqual(['restored', 'new-1']);
    await act(async () => { transfers.get('new-1')!.resolve({ book: book('new-1') }); });
    expect(settings.openBook).not.toHaveBeenCalled();
    expect(settings.onCompletedOpen).not.toHaveBeenCalled();
  });

  test('only the first idle submission auto-opens and completion uses the latest callbacks', async () => {
    const initial = options();
    const { result, rerender } = await renderHook((settings: ReturnType<typeof options>) => useDownloadTasks(settings), { initialProps: initial });
    await act(async () => {
      await Promise.all([result.current.enqueueDownloadTask(input('first')), result.current.enqueueDownloadTask(input('second'))]);
    });
    const latest = options();
    await rerender(latest);
    await act(async () => { jest.mocked(downloadTomatoBook).mock.calls[0][0].onProgress?.('1/2'); });
    expect(result.current.downloadProgress['new-1']).toBe('1/2');
    await act(async () => { transfers.get('new-2')!.resolve({ book: book('new-2') }); });
    expect(latest.openBook).not.toHaveBeenCalled();
    await act(async () => { transfers.get('new-1')!.resolve({ book: book('new-1') }); });
    expect(initial.openBook).not.toHaveBeenCalled();
    expect(latest.openBook).toHaveBeenCalledTimes(1);
    expect(latest.openBook).toHaveBeenCalledWith(book('new-1'));
    expect(latest.onCompletedOpen).toHaveBeenCalledWith(book('new-1'));
    expect(latest.refresh).toHaveBeenCalledTimes(2);
    expect(clearDownloadTask).toHaveBeenCalledWith('new-1');
    expect(result.current.downloadProgress).toEqual({});
    expect(result.current.downloadTasks).toEqual([]);
  });

  test.each([true, false])('queued resume preserves its explicit auto-open intent: %s', async (openWhenComplete) => {
    const paused = task('paused', 'paused');
    jest.mocked(loadDownloadTasks).mockResolvedValue([paused, task('running-2'), task('running-1')]);
    const settings = options();
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => { await result.current.restoreTasks([]); });
    await act(async () => { await result.current.resumeDownloadTask(paused, openWhenComplete); });
    expect(started()).toEqual(['running-1', 'running-2']);
    await act(async () => { transfers.get('running-1')!.resolve({ book: book('running-1') }); });
    expect(started()).toEqual(['running-1', 'running-2', 'paused']);
    await act(async () => { transfers.get('paused')!.resolve({ book: book('paused') }); });
    expect(settings.openBook).toHaveBeenCalledTimes(openWhenComplete ? 1 : 0);
  });

  test('failure clears auto-open intent before a later manual resume without opening', async () => {
    const settings = options();
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => { await result.current.enqueueDownloadTask(input('first')); });
    await act(async () => { transfers.get('new-1')!.reject(new Error('offline')); });
    expect(settings.setNetworkImportError).toHaveBeenCalledWith(expect.stringContaining('offline'));
    await act(async () => { await result.current.resumeDownloadTask(result.current.downloadTasks[0], false); });
    await act(async () => { transfers.get('new-1')!.resolve({ book: book('new-1') }); });
    expect(settings.openBook).not.toHaveBeenCalled();
  });

  test('failed admission releases pending reservations and a later idle submission can auto-open', async () => {
    const settings = options();
    jest.mocked(persistDownloadTask).mockRejectedValueOnce(new Error('disk full'));
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => { expect(await result.current.enqueueDownloadTask(input('failed'))).toBe(false); });
    expect(started()).toEqual([]);
    expect(result.current.downloadTasks).toEqual([]);
    expect(settings.setNetworkImportError).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    await act(async () => { expect(await result.current.enqueueDownloadTask(input('retry'))).toBe(true); });
    await act(async () => { transfers.get('new-2')!.resolve({ book: book('new-2') }); });
    expect(settings.openBook).toHaveBeenCalledWith(book('new-2'));
  });

  test('duplicate and stale resumes share one pending persistence admission', async () => {
    const paused = task('paused', 'paused');
    jest.mocked(loadDownloadTasks).mockResolvedValue([paused]);
    const heldSave = deferred<void>();
    jest.mocked(persistDownloadTask).mockImplementation((item) => item.status === 'queued' ? heldSave.promise : Promise.resolve());
    const settings = options();
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => { await result.current.restoreTasks([]); });
    const staleResume = result.current.resumeDownloadTask;
    let first!: Promise<void>;
    await act(async () => {
      first = staleResume(paused, false);
      await staleResume(paused, false);
    });
    expect(persistDownloadTask).toHaveBeenCalledTimes(1);
    expect(started()).toEqual([]);
    await act(async () => { heldSave.resolve(); await first; });
    await act(async () => { await staleResume(paused, true); });
    expect(started()).toEqual(['paused']);
    expect(persistDownloadTask).toHaveBeenCalledTimes(2);
  });

  test('failed resume keeps the paused task and releases its pending admission for retry', async () => {
    const paused = task('paused', 'paused');
    jest.mocked(loadDownloadTasks).mockResolvedValue([paused]);
    const settings = options();
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => { await result.current.restoreTasks([]); });
    jest.mocked(persistDownloadTask).mockRejectedValueOnce(new Error('disk full'));
    await act(async () => { await result.current.resumeDownloadTask(paused, true); });
    expect(result.current.downloadTasks[0].status).toBe('paused');
    expect(started()).toEqual([]);
    expect(settings.setError).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    await act(async () => { await result.current.resumeDownloadTask(paused, false); });
    await act(async () => { transfers.get('paused')!.resolve({ book: book('paused') }); });
    expect(settings.openBook).not.toHaveBeenCalled();
  });

  test('restoration clears committed books and discard clears only inactive task files and state', async () => {
    const paused = task('paused', 'paused');
    jest.mocked(loadDownloadTasks).mockResolvedValue([task('committed'), paused, task('active')]);
    const { result } = await renderHook(() => useDownloadTasks(options()));
    await act(async () => { await result.current.restoreTasks([book('committed')]); });
    expect(clearDownloadTask).toHaveBeenCalledWith('committed');
    expect(started()).toEqual(['active']);
    await act(async () => { await result.current.discardDownloadTask(task('active')); });
    expect(discardTomatoDownloadFiles).not.toHaveBeenCalled();
    await act(async () => { await result.current.discardDownloadTask(paused); });
    expect(discardTomatoDownloadFiles).toHaveBeenCalledWith('paused', {
      officialBookId: 'alpha~paused',
      chapterIds: ['alpha~chapter-paused'],
    });
    expect(clearDownloadTask).toHaveBeenCalledWith('paused');
    expect(result.current.downloadTasks.map((item) => item.outputBookId)).toEqual(['active']);
  });

  test('savePartialDownloadTask saves cached prefix and removes the download task', async () => {
    const paused: DownloadTask = { ...task('partial', 'paused'), completedCount: 1 };
    jest.mocked(loadDownloadTasks).mockResolvedValue([paused]);
    jest.mocked(savePartialDownloadBook).mockResolvedValue({ book: book('partial'), savedCount: 1 });
    const settings = options();
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => { await result.current.restoreTasks([]); });
    let ok = false;
    await act(async () => { ok = await result.current.savePartialDownloadTask(paused); });
    expect(ok).toBe(true);
    expect(savePartialDownloadBook).toHaveBeenCalledWith(expect.objectContaining({ localBookId: 'partial' }));
    expect(clearDownloadTask).toHaveBeenCalledWith('partial');
    expect(settings.refresh).toHaveBeenCalledTimes(1);
    expect(result.current.downloadTasks).toEqual([]);
  });

  test('skipFailedChapterAndResume marks the failed chapter skipped and queues the task', async () => {
    const paused: DownloadTask = {
      ...task('skip-me', 'paused'),
      chapters: [
        { id: 'alpha~c1', title: '第一章' },
        { id: 'alpha~c2', title: '第二章' },
      ],
      lastFailure: {
        chapterIndex: 0,
        chapterTitle: '第一章',
        kind: 'vip',
        message: '需要登录',
        retryable: false,
        at: 1,
      },
    };
    jest.mocked(loadDownloadTasks).mockResolvedValue([paused]);
    const { result } = await renderHook(() => useDownloadTasks(options()));
    await act(async () => { await result.current.restoreTasks([]); });
    await act(async () => { await result.current.skipFailedChapterAndResume(paused); });
    expect(persistDownloadTask).toHaveBeenCalledWith(expect.objectContaining({
      outputBookId: 'skip-me',
      status: 'queued',
      chapters: [
        { id: 'alpha~c1', title: '第一章', skipped: true },
        { id: 'alpha~c2', title: '第二章' },
      ],
    }));
  });

  test('switchTaskSource keeps downloaded chapter provenance and resumes from new source', async () => {
    const paused: DownloadTask = {
      ...task('switch-me', 'paused'),
      sourceName: '旧源',
      chapters: [
        { id: 'alpha~c1', title: '第一章' },
        { id: 'alpha~c2', title: '第二章' },
      ],
      completedCount: 1,
    };
    jest.mocked(loadDownloadTasks).mockResolvedValue([paused]);
    const { result } = await renderHook(() => useDownloadTasks(options()));
    await act(async () => { await result.current.restoreTasks([]); });
    let ok = false;
    await act(async () => {
      ok = await result.current.switchTaskSource(paused, {
        newBookId: 'beta~book',
        newSourceName: '新源',
        keptCount: 1,
        remainingChapters: [{ id: 'beta~c2', title: '第二章' }, { id: 'beta~c3', title: '第三章' }],
      });
    });
    expect(ok).toBe(true);
    expect(persistDownloadTask).toHaveBeenCalledWith(expect.objectContaining({
      outputBookId: 'switch-me',
      officialBookId: 'beta~book',
      sourceName: '新源',
      status: 'queued',
      completedCount: 1,
      chapters: [
        { id: 'alpha~c1', title: '第一章', sourceBookId: 'alpha~switch-me', sourceName: '旧源' },
        { id: 'beta~c2', title: '第二章', sourceBookId: 'beta~book', sourceName: '新源' },
        { id: 'beta~c3', title: '第三章', sourceBookId: 'beta~book', sourceName: '新源' },
      ],
    }));
  });

  test('completing an online-to-offline task transfers progress and removes the online shelf row', async () => {
    const settings = options();
    const { result } = await renderHook(() => useDownloadTasks(settings));
    await act(async () => {
      await result.current.enqueueDownloadTask({
        ...input('online-book'),
        replaceBookId: 'web~online-id',
      });
    });
    expect(requestDownloadNotificationPermission).toHaveBeenCalledTimes(1);
    expect(updateDownloadForegroundNotification).toHaveBeenCalledWith(expect.objectContaining({
      title: '正在下载《online-book》',
    }));
    await act(async () => { transfers.get('new-1')!.resolve({ book: book('new-1') }); });
    expect(transferOnlineBookToLocal).toHaveBeenCalledWith('web~online-id', 'new-1');
    expect(clearDownloadTask).toHaveBeenCalledWith('new-1');
    expect(stopDownloadForegroundNotification).toHaveBeenCalled();
  });

  test('the run entry atomically reserves even a retired-source task while its pause is persisted', async () => {
    const retired = { ...task('retired'), officialBookId: '123456' };
    const heldPause = deferred<void>();
    jest.mocked(loadDownloadTasks).mockResolvedValue([retired]);
    jest.mocked(persistDownloadTask).mockImplementation((item) => item.outputBookId === 'retired' ? heldPause.promise : Promise.resolve());
    const settings = options(true);
    const { result, rerender } = await renderHook((loading: boolean) => useDownloadTasks({ ...settings, loading }), { initialProps: true });
    await act(async () => { await result.current.restoreTasks([]); });
    await rerender(false);
    await act(async () => { await result.current.enqueueDownloadTask(input('another')); });
    expect(jest.mocked(persistDownloadTask).mock.calls.filter(([item]) => item.outputBookId === 'retired')).toHaveLength(1);
    await act(async () => { heldPause.resolve(); });
    expect(result.current.isTaskActive('retired')).toBe(false);
    expect(result.current.downloadTasks.find((item) => item.outputBookId === 'retired')?.status).toBe('paused');
    expect(started()).toEqual(['new-1']);
  });

  test('an unpersisted running admission reserves its slot against later queued submissions', async () => {
    const heldSave = deferred<void>();
    jest.mocked(persistDownloadTask).mockImplementation((item) => item.outputBookId === 'new-1' ? heldSave.promise : Promise.resolve());
    const { result } = await renderHook(() => useDownloadTasks(options()));
    let first!: Promise<boolean>;
    await act(async () => { first = result.current.enqueueDownloadTask(input('first')); });
    expect(started()).toEqual([]);
    await act(async () => { await result.current.enqueueDownloadTask(input('second')); });
    expect(started()).toEqual(['new-2']);
    await act(async () => { await result.current.enqueueDownloadTask(input('third')); });
    expect(started()).toEqual(['new-2']);
    expect(jest.mocked(persistDownloadTask).mock.calls.find(([item]) => item.outputBookId === 'new-3')?.[0].status).toBe('queued');
    await act(async () => { heldSave.resolve(); await first; });
    expect(started()).toEqual(['new-2', 'new-1']);
  });

  test('resuming an old paused task joins behind already queued tasks', async () => {
    const paused = task('old-paused', 'paused');
    jest.mocked(loadDownloadTasks).mockResolvedValue([task('queued-2', 'queued'), task('queued-1', 'queued'), paused]);
    const settings = options(true);
    const { result, rerender } = await renderHook((loading: boolean) => useDownloadTasks({ ...settings, loading }), { initialProps: true });
    await act(async () => { await result.current.restoreTasks([]); });
    await act(async () => { await result.current.resumeDownloadTask(paused, true); });
    await rerender(false);
    expect(started()).toEqual(['queued-1', 'queued-2']);
  });

  test('restored running tasks take priority and queued work is FIFO as failures and pauses release slots', async () => {
    jest.mocked(loadDownloadTasks).mockResolvedValue([task('restored')]);
    const settings = options(true);
    const { result, rerender } = await renderHook((loading: boolean) => useDownloadTasks({ ...settings, loading }), { initialProps: true });
    await act(async () => { await result.current.restoreTasks([]); });
    await act(async () => {
      await Promise.all(['first', 'second', 'third'].map((title) => result.current.enqueueDownloadTask(input(title))));
    });
    expect(jest.mocked(persistDownloadTask).mock.calls.map(([item]) => item.status)).toEqual(['running', 'queued', 'queued']);
    await rerender(false);
    expect(started()).toEqual(['restored', 'new-1']);
    await act(async () => { transfers.get('restored')!.reject(new Error('offline')); });
    expect(started()).toEqual(['restored', 'new-1', 'new-2']);
    expect(result.current.downloadTasks.find((item) => item.outputBookId === 'restored')?.lastError).toBe('offline');
    await act(async () => {
      await result.current.pauseDownloadTask(result.current.downloadTasks.find((item) => item.outputBookId === 'new-1')!);
    });
    expect(started()).toEqual(['restored', 'new-1', 'new-2', 'new-3']);
    expect(result.current.isTaskActive('new-1')).toBe(false);
    expect(result.current.isTaskActive('new-2')).toBe(true);
    expect(result.current.isTaskActive('new-3')).toBe(true);
  });

  test('resume only submits durable queued state and waits for the same loading gate', async () => {
    const paused = task('paused', 'paused');
    jest.mocked(loadDownloadTasks).mockResolvedValue([paused]);
    const settings = options(true);
    const { result, rerender } = await renderHook((loading: boolean) => useDownloadTasks({ ...settings, loading }), { initialProps: true });
    await act(async () => { await result.current.restoreTasks([]); });
    await act(async () => { void result.current.resumeDownloadTask(paused, true); });
    expect(started()).toEqual([]);
    expect(result.current.downloadTasks[0].status).toBe('queued');
    await rerender(false);
    expect(started()).toEqual(['paused']);
  });

  test('enqueue only submits durable state; the loading gate owns when a transfer may start', async () => {
    const settings = options(true);
    const { result, rerender } = await renderHook((loading: boolean) => useDownloadTasks({ ...settings, loading }), { initialProps: true });
    await act(async () => {
      expect(await result.current.enqueueDownloadTask(input('input'))).toBe(true);
    });
    expect(persistDownloadTask).toHaveBeenCalled();
    expect(result.current.downloadTasks).toHaveLength(1);
    expect(started()).toEqual([]);
    await rerender(false);
    expect(started()).toEqual(['new-1']);
  });
});
