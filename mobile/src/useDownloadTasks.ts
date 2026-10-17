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
  const downloadControllers = useRef(new Map<string, AbortController>());
  const openWhenDownloadCompletes = useRef(new Set<string>());
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const updateDownloadTaskState = useCallback((task: DownloadTask) => {
    setDownloadTasks((current) => [task, ...current.filter((item) => item.outputBookId !== task.outputBookId)]);
  }, []);

  const removeDownloadTaskState = useCallback((taskId: string) => {
    setDownloadTasks((current) => current.filter((task) => task.outputBookId !== taskId));
    setDownloadProgress((current) => {
      const next = { ...current };
      delete next[taskId];
      return next;
    });
  }, []);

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
    setDownloadTasks(pendingTasks);
  }, []);

  const isTaskActive = useCallback((taskId: string) => downloadControllers.current.has(taskId), []);

  const runDownloadTask = useCallback(async (task: DownloadTask, openWhenComplete: boolean) => {
    if (downloadControllers.current.has(task.outputBookId)
      || downloadControllers.current.size >= MAX_CONCURRENT_DOWNLOAD_TASKS) return;
    if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
    if (/^(?:\d{1,30}$|tomato~)/.test(task.officialBookId)) {
      const paused: DownloadTask = { ...task, status: 'paused', lastError: '番茄来源已下线，无法继续联网下载；已完成章节仍保留。' };
      try { await persistDownloadTask(paused); } catch { /* Keep the task visible even if its status cannot be saved. */ }
      updateDownloadTaskState(paused);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      optionsRef.current.setError(paused.lastError);
      return;
    }

    const controller = new AbortController();
    downloadControllers.current.set(task.outputBookId, controller);
    const running: DownloadTask = { ...task, status: 'running', lastError: '' };
    updateDownloadTaskState(running);
    optionsRef.current.setNetworkImportError('');
    optionsRef.current.setError('');
    try {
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
      setDownloadTasks((current) => [...current]);
      setDownloadProgress((current) => {
        const next = { ...current };
        delete next[task.outputBookId];
        return next;
      });
    }
  }, [removeDownloadTaskState, updateDownloadTaskState]);

  const enqueueDownloadTask = useCallback(async (input: NewDownloadTask) => {
    try {
      const openWhenComplete = downloadControllers.current.size === 0
        && !downloadTasks.some((item) => item.status === 'running' || item.status === 'queued');
      const task: DownloadTask = {
        version: 1,
        outputBookId: createLocalId(),
        ...input,
        status: downloadControllers.current.size < MAX_CONCURRENT_DOWNLOAD_TASKS ? 'running' : 'queued',
        lastError: '',
      };
      await persistDownloadTask(task);
      updateDownloadTaskState(task);
      if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
      if (task.status === 'running') void runDownloadTask(task, openWhenComplete);
      return true;
    } catch (error) {
      optionsRef.current.setNetworkImportError(`无法保存下载任务：${message(error)}`);
      return false;
    }
  }, [downloadTasks, runDownloadTask, updateDownloadTaskState]);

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
    if (task.status === 'running' || task.status === 'queued'
      || downloadControllers.current.has(task.outputBookId)) return;
    if (downloadControllers.current.size >= MAX_CONCURRENT_DOWNLOAD_TASKS) {
      const queued: DownloadTask = { ...task, status: 'queued', lastError: '' };
      try {
        await persistDownloadTask(queued);
        updateDownloadTaskState(queued);
        if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
      } catch (error) {
        optionsRef.current.setError(`无法排队下载：${message(error)}`);
      }
      return;
    }
    await runDownloadTask(task, openWhenComplete);
  }, [runDownloadTask, updateDownloadTaskState]);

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
    const activeIds = new Set(downloadControllers.current.keys());
    const runnable = selectRunnableDownloadTasks(downloadTasks, activeIds);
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
