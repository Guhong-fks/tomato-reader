import { useCallback, useEffect, useRef, useState } from 'react';

import { createLocalId } from './id';
import {
  clearDownloadTask,
  loadDownloadTasks,
  persistDownloadTask,
  type Book,
  type DownloadTask,
} from './libraryRepository';
import { MAX_CONCURRENT_DOWNLOAD_TASKS, selectRunnableDownloadTasks } from './downloadTaskQueue';
import { discardTomatoDownloadFiles, downloadTomatoBook } from './tomatoDownload';

type UseDownloadTasksOptions = {
  loading: boolean;
  refresh(): Promise<void>;
  openBook(book: Book): Promise<void>;
  isNetworkImportOpen: boolean;
  setError(message: string): void;
  setNetworkImportError(message: string): void;
  onCompletedOpen?(book: Book): void;
};

type NewDownloadTask = Pick<DownloadTask, 'title' | 'officialBookId' | 'chapters' | 'firstChapterNumber'>;

export function useDownloadTasks(options: UseDownloadTasksOptions) {
  const [downloadTasks, setDownloadTasks] = useState<DownloadTask[]>([]);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, string>>({});
  const downloadTasksRef = useRef<DownloadTask[]>([]);
  const pendingDownloadTasks = useRef(new Map<string, DownloadTask>());
  const downloadControllers = useRef(new Map<string, AbortController>());
  const openWhenDownloadCompletes = useRef(new Set<string>());
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const updateDownloadTasks = useCallback((update: DownloadTask[] | ((current: DownloadTask[]) => DownloadTask[])) => {
    const next = typeof update === 'function' ? update(downloadTasksRef.current) : update;
    downloadTasksRef.current = next;
    setDownloadTasks(next);
  }, []);

  const updateDownloadTaskState = useCallback((task: DownloadTask) => {
    updateDownloadTasks((current) => current.some((item) => item.outputBookId === task.outputBookId)
      ? current.map((item) => item.outputBookId === task.outputBookId ? task : item)
      : [...current, task]);
  }, [updateDownloadTasks]);

  const removeDownloadTaskState = useCallback((taskId: string) => {
    updateDownloadTasks((current) => current.filter((task) => task.outputBookId !== taskId));
    setDownloadProgress((current) => {
      const next = { ...current };
      delete next[taskId];
      return next;
    });
  }, [updateDownloadTasks]);

  const restoreTasks = useCallback(async (books: readonly Book[]) => {
    const tasks = await loadDownloadTasks();
    const pendingTasks: DownloadTask[] = [];
    for (const task of tasks) {
      if (books.some((book) => book.id === task.outputBookId)) {
        await clearDownloadTask(task.outputBookId);
      } else {
        pendingTasks.push(task);
      }
    }
    // Repository rows are newest-first; scheduling owns oldest-first queue order.
    updateDownloadTasks(pendingTasks.reverse());
  }, [updateDownloadTasks]);

  const isTaskActive = useCallback((taskId: string) => downloadControllers.current.has(taskId), []);

  const runDownloadTask = useCallback(async (task: DownloadTask, openWhenComplete: boolean) => {
    if (downloadControllers.current.has(task.outputBookId)
      || downloadControllers.current.size >= MAX_CONCURRENT_DOWNLOAD_TASKS) return;
    // Reserve synchronously before any await, including when saving an unavailable-source task.
    const controller = new AbortController();
    downloadControllers.current.set(task.outputBookId, controller);
    if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
    const running: DownloadTask = { ...task, status: 'running', lastError: '' };
    try {
      if (/^(?:\d{1,30}$|tomato~)/.test(task.officialBookId)) {
        const paused: DownloadTask = { ...task, status: 'paused', lastError: '番茄来源已下线，无法继续联网下载；已完成章节仍保留。' };
        try { await persistDownloadTask(paused); } catch { /* Keep the task visible even if its status cannot be saved. */ }
        updateDownloadTaskState(paused);
        openWhenDownloadCompletes.current.delete(task.outputBookId);
        optionsRef.current.setError(paused.lastError);
        return;
      }
      updateDownloadTaskState(running);
      optionsRef.current.setNetworkImportError('');
      optionsRef.current.setError('');
      await persistDownloadTask(running);
      const { book } = await downloadTomatoBook({
        title: task.title,
        officialBookId: task.officialBookId,
        chapters: task.chapters,
        firstChapterNumber: task.firstChapterNumber,
        localBookId: task.outputBookId,
        signal: controller.signal,
        onProgress: (progress) => setDownloadProgress((current) => ({ ...current, [task.outputBookId]: progress })),
      });
      await clearDownloadTask(task.outputBookId);
      removeDownloadTaskState(task.outputBookId);
      await optionsRef.current.refresh();
      const shouldOpenWhenComplete = openWhenDownloadCompletes.current.has(task.outputBookId);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      if (shouldOpenWhenComplete) {
        optionsRef.current.onCompletedOpen?.(book);
        void optionsRef.current.openBook(book);
      }
    } catch (error) {
      const detail = controller.signal.aborted ? '' : message(error);
      const paused: DownloadTask = { ...running, status: 'paused', lastError: detail };
      try { await persistDownloadTask(paused); } catch (saveError) {
        optionsRef.current.setError(`下载已停止，但任务状态保存失败：${message(saveError)}`);
      }
      updateDownloadTaskState(paused);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      if (controller.signal.aborted) {
        optionsRef.current.setNetworkImportError('下载已暂停；已完成章节已保留，继续任务即可接着下载。');
      } else if (optionsRef.current.isNetworkImportOpen || openWhenComplete) {
        optionsRef.current.setNetworkImportError(`下载暂时中断：${detail}。任务已保留，可从书架继续。`);
      }
    } finally {
      if (downloadControllers.current.get(task.outputBookId) === controller) {
        downloadControllers.current.delete(task.outputBookId);
      }
      updateDownloadTasks((current) => [...current]);
      setDownloadProgress((current) => {
        const next = { ...current };
        delete next[task.outputBookId];
        return next;
      });
    }
  }, [removeDownloadTaskState, updateDownloadTaskState, updateDownloadTasks]);

  const enqueueDownloadTask = useCallback(async (input: NewDownloadTask) => {
    let pendingTaskId: string | undefined;
    try {
      const scheduledTasks = [...downloadTasksRef.current, ...pendingDownloadTasks.current.values()];
      const runningCount = scheduledTasks.filter((item) => item.status === 'running').length;
      const hasQueuedTasks = scheduledTasks.some((item) => item.status === 'queued');
      const openWhenComplete = !scheduledTasks.some((item) => item.status === 'running' || item.status === 'queued');
      const task: DownloadTask = {
        version: 1,
        outputBookId: createLocalId(),
        ...input,
        status: runningCount < MAX_CONCURRENT_DOWNLOAD_TASKS && !hasQueuedTasks ? 'running' : 'queued',
        lastError: '',
      };
      pendingTaskId = task.outputBookId;
      pendingDownloadTasks.current.set(task.outputBookId, task);
      await persistDownloadTask(task);
      pendingDownloadTasks.current.delete(task.outputBookId);
      pendingTaskId = undefined;
      if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
      updateDownloadTaskState(task);
      return true;
    } catch (error) {
      if (pendingTaskId) {
        pendingDownloadTasks.current.delete(pendingTaskId);
        updateDownloadTasks((current) => [...current]);
      }
      optionsRef.current.setNetworkImportError(`无法保存下载任务：${message(error)}`);
      return false;
    }
  }, [updateDownloadTaskState, updateDownloadTasks]);

  const pauseDownloadTask = useCallback(async (task: DownloadTask) => {
    const controller = downloadControllers.current.get(task.outputBookId);
    if (!controller) return;
    const paused: DownloadTask = { ...task, status: 'paused', lastError: '' };
    try {
      await persistDownloadTask(paused);
      updateDownloadTaskState(paused);
      controller.abort();
    } catch (error) {
      optionsRef.current.setError(`无法暂停下载：${message(error)}`);
    }
  }, [updateDownloadTaskState]);

  const resumeDownloadTask = useCallback(async (task: DownloadTask, openWhenComplete: boolean) => {
    const current = downloadTasksRef.current.find((item) => item.outputBookId === task.outputBookId) ?? task;
    if (current.status === 'running' || current.status === 'queued'
      || pendingDownloadTasks.current.has(task.outputBookId)
      || downloadControllers.current.has(task.outputBookId)) return;
    const queued: DownloadTask = { ...current, status: 'queued', lastError: '' };
    pendingDownloadTasks.current.set(task.outputBookId, queued);
    try {
      await persistDownloadTask(queued);
      if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
      updateDownloadTasks((current) => [...current.filter((item) => item.outputBookId !== task.outputBookId), queued]);
    } catch (error) {
      optionsRef.current.setError(`无法排队下载：${message(error)}`);
    } finally {
      pendingDownloadTasks.current.delete(task.outputBookId);
      updateDownloadTasks((current) => [...current]);
    }
  }, [updateDownloadTasks]);

  const discardDownloadTask = useCallback(async (task: DownloadTask) => {
    if (downloadControllers.current.has(task.outputBookId)) return;
    try {
      await discardTomatoDownloadFiles(task.outputBookId);
      await clearDownloadTask(task.outputBookId);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      removeDownloadTaskState(task.outputBookId);
      optionsRef.current.setError('');
    } catch (error) {
      optionsRef.current.setError(`移除下载任务失败：${message(error)}`);
    }
  }, [removeDownloadTaskState]);

  useEffect(() => {
    if (options.loading) return;
    // Durable submissions still in flight reserve admissions, but cannot run until committed.
    const occupiedIds = new Set(downloadControllers.current.keys());
    for (const task of pendingDownloadTasks.current.values()) {
      if (task.status === 'running') occupiedIds.add(task.outputBookId);
    }
    const runnable = selectRunnableDownloadTasks(downloadTasksRef.current, occupiedIds);
    for (const task of runnable) {
      void runDownloadTask(task, openWhenDownloadCompletes.current.has(task.outputBookId));
    }
  }, [downloadTasks, options.loading, runDownloadTask]);

  return {
    downloadTasks,
    downloadProgress,
    restoreTasks,
    isTaskActive,
    enqueueDownloadTask,
    pauseDownloadTask,
    resumeDownloadTask,
    discardDownloadTask,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
