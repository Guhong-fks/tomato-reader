import { useCallback, useEffect, useRef, useState } from 'react';

import { createLocalId } from './id';
import {
  clearDownloadTask,
  loadDownloadTasks,
  persistDownloadTask,
  transferOnlineBookToLocal,
  type Book,
  type DownloadTask,
  type DownloadTaskFailure,
} from './libraryRepository';
import { MAX_CONCURRENT_DOWNLOAD_TASKS, selectRunnableDownloadTasks } from './downloadTaskQueue';
import {
  requestDownloadNotificationPermission,
  stopDownloadForegroundNotification,
  updateDownloadForegroundNotification,
} from '../modules/download-foreground-service';
import {
  DownloadChapterError,
  discardTomatoDownloadFiles,
  downloadTomatoBook,
  savePartialDownloadBook,
} from './tomatoDownload';

type UseDownloadTasksOptions = {
  loading: boolean;
  refresh(): Promise<void>;
  openBook(book: Book): Promise<void>;
  isNetworkImportOpen: boolean;
  setError(message: string): void;
  setNetworkImportError(message: string): void;
  onCompletedOpen?(book: Book): void;
};

type NewDownloadTask = Pick<DownloadTask, 'title' | 'officialBookId' | 'sourceName' | 'chapters' | 'firstChapterNumber' | 'replaceBookId'>;

export function useDownloadTasks(options: UseDownloadTasksOptions) {
  const [downloadTasks, setDownloadTasks] = useState<DownloadTask[]>([]);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, string>>({});
  const downloadTasksRef = useRef<DownloadTask[]>([]);
  const pendingDownloadTasks = useRef(new Map<string, DownloadTask>());
  const downloadControllers = useRef(new Map<string, AbortController>());
  const activeTransferProgress = useRef(new Map<string, { title: string; completed: number; total: number; detail: string }>());
  const lastNotificationSyncAt = useRef(0);
  const notificationPermissionAsked = useRef(false);
  const openWhenDownloadCompletes = useRef(new Set<string>());
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const syncForegroundNotification = useCallback((force = false) => {
    const active = [...activeTransferProgress.current.values()];
    if (!active.length) {
      lastNotificationSyncAt.current = 0;
      void stopDownloadForegroundNotification();
      return;
    }
    const now = Date.now();
    if (!force && now - lastNotificationSyncAt.current < 800) return;
    lastNotificationSyncAt.current = now;
    const completed = active.reduce((sum, item) => sum + item.completed, 0);
    const total = active.reduce((sum, item) => sum + item.total, 0);
    const title = active.length === 1
      ? `正在下载《${active[0].title}》`
      : `正在下载 ${active.length} 本小说`;
    const detail = active.length === 1
      ? active[0].detail || `已完成 ${completed}/${total} 章`
      : `总进度 ${completed}/${total} 章`;
    void updateDownloadForegroundNotification({ title, detail, completed, total });
  }, []);

  useEffect(() => () => {
    activeTransferProgress.current.clear();
    void stopDownloadForegroundNotification();
  }, []);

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
    const running: DownloadTask = { ...task, status: 'running', lastError: '', lastFailure: undefined };
    let trackedCompletedCount = task.completedCount ?? 0;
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
      if (!notificationPermissionAsked.current) {
        notificationPermissionAsked.current = true;
        void requestDownloadNotificationPermission();
      }
      const activeChapterTotal = task.chapters.filter((chapter) => !chapter.skipped).length || task.chapters.length;
      activeTransferProgress.current.set(task.outputBookId, {
        title: task.title,
        completed: trackedCompletedCount,
        total: activeChapterTotal,
        detail: `准备下载（${trackedCompletedCount}/${activeChapterTotal} 章）`,
      });
      syncForegroundNotification(true);
      const { book } = await downloadTomatoBook({
        title: task.title,
        officialBookId: task.officialBookId,
        chapters: task.chapters,
        firstChapterNumber: task.firstChapterNumber,
        localBookId: task.outputBookId,
        signal: controller.signal,
        onProgress: (progress) => setDownloadProgress((current) => ({ ...current, [task.outputBookId]: progress })),
        onProgressDetail: (detail) => {
          trackedCompletedCount = detail.completedCount;
          activeTransferProgress.current.set(task.outputBookId, {
            title: task.title,
            completed: detail.completedCount,
            total: detail.totalCount,
            detail: detail.message,
          });
          syncForegroundNotification(false);
          updateDownloadTasks((current) => current.map((item) => item.outputBookId === task.outputBookId
            && item.completedCount !== detail.completedCount
            ? { ...item, completedCount: detail.completedCount }
            : item));
        },
      });
      if (task.replaceBookId && typeof transferOnlineBookToLocal === 'function') {
        await transferOnlineBookToLocal(task.replaceBookId, book.id);
      }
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
      let lastFailure: DownloadTaskFailure | undefined;
      if (!controller.signal.aborted && error instanceof DownloadChapterError) {
        trackedCompletedCount = error.completedCount;
        lastFailure = error.failure;
      }
      const paused: DownloadTask = {
        ...running,
        status: 'paused',
        lastError: detail,
        completedCount: trackedCompletedCount,
        ...(lastFailure ? { lastFailure } : {}),
      };
      try { await persistDownloadTask(paused); } catch (saveError) {
        optionsRef.current.setError(`下载已停止，但任务状态保存失败：${message(saveError)}`);
      }
      updateDownloadTaskState(paused);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      if (controller.signal.aborted) {
        optionsRef.current.setNetworkImportError('下载已暂停；已完成章节已保留，继续任务即可接着下载。');
      } else if (optionsRef.current.isNetworkImportOpen || openWhenComplete) {
        optionsRef.current.setNetworkImportError(`下载暂时中断：${detail}。已完成章节已保留，可从书架继续或先保存已下载部分。`);
      }
    } finally {
      if (downloadControllers.current.get(task.outputBookId) === controller) {
        downloadControllers.current.delete(task.outputBookId);
      }
      activeTransferProgress.current.delete(task.outputBookId);
      syncForegroundNotification(true);
      updateDownloadTasks((current) => [...current]);
      setDownloadProgress((current) => {
        const next = { ...current };
        delete next[task.outputBookId];
        return next;
      });
    }
  }, [removeDownloadTaskState, syncForegroundNotification, updateDownloadTaskState, updateDownloadTasks]);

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
      const grouped = new Map<string, string[]>();
      for (const chapter of task.chapters) {
        const sourceId = chapter.sourceBookId || task.officialBookId;
        const list = grouped.get(sourceId);
        if (list) list.push(chapter.id);
        else grouped.set(sourceId, [chapter.id]);
      }
      const targets = [...grouped.entries()].map(([officialBookId, chapterIds]) => ({ officialBookId, chapterIds }));
      await discardTomatoDownloadFiles(
        task.outputBookId,
        targets.length === 1 ? targets[0] : targets,
      );
      await clearDownloadTask(task.outputBookId);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      removeDownloadTaskState(task.outputBookId);
      optionsRef.current.setError('');
    } catch (error) {
      optionsRef.current.setError(`移除下载任务失败：${message(error)}`);
    }
  }, [removeDownloadTaskState]);

  const switchTaskSource = useCallback(async (
    task: DownloadTask,
    params: {
      newBookId: string;
      newSourceName?: string;
      keptCount: number;
      remainingChapters: Array<{ id: string; title: string; accessible?: boolean }>;
    },
  ) => {
    const current = downloadTasksRef.current.find((item) => item.outputBookId === task.outputBookId) ?? task;
    if (current.status === 'running' || current.status === 'queued'
      || pendingDownloadTasks.current.has(current.outputBookId)
      || downloadControllers.current.has(current.outputBookId)) return false;
    const safeKept = Math.max(0, Math.min(params.keptCount, current.chapters.length));
    if (!params.remainingChapters.length) {
      optionsRef.current.setError('新书源接续章节为空，请重新选择范围。');
      return false;
    }
    const keptChapters = current.chapters.slice(0, safeKept).map((chapter) => ({
      ...chapter,
      sourceBookId: chapter.sourceBookId || current.officialBookId,
      ...(chapter.sourceName || current.sourceName ? { sourceName: chapter.sourceName || current.sourceName } : {}),
    }));
    const newChapters = params.remainingChapters.map((chapter) => ({
      ...chapter,
      sourceBookId: params.newBookId,
      ...(params.newSourceName ? { sourceName: params.newSourceName } : {}),
    }));
    const switches = [
      ...(current.switchedSources ?? []),
      {
        fromBookId: current.officialBookId,
        toBookId: params.newBookId,
        atIndex: safeKept,
        switchedAt: Date.now(),
      },
    ];
    const queued: DownloadTask = {
      ...current,
      officialBookId: params.newBookId,
      ...(params.newSourceName ? { sourceName: params.newSourceName } : {}),
      chapters: [...keptChapters, ...newChapters],
      status: 'queued',
      lastError: '',
      lastFailure: undefined,
      completedCount: safeKept,
      switchedSources: switches,
    };
    pendingDownloadTasks.current.set(current.outputBookId, queued);
    try {
      await persistDownloadTask(queued);
      updateDownloadTasks((list) => [...list.filter((item) => item.outputBookId !== current.outputBookId), queued]);
      optionsRef.current.setError('');
      return true;
    } catch (error) {
      optionsRef.current.setError(`换源保存失败：${message(error)}`);
      return false;
    } finally {
      pendingDownloadTasks.current.delete(current.outputBookId);
      updateDownloadTasks((list) => [...list]);
    }
  }, [updateDownloadTasks]);

  const savePartialDownloadTask = useCallback(async (task: DownloadTask) => {
    if (downloadControllers.current.has(task.outputBookId)) return false;
    const current = downloadTasksRef.current.find((item) => item.outputBookId === task.outputBookId) ?? task;
    try {
      optionsRef.current.setError('');
      await savePartialDownloadBook({
        title: current.title,
        officialBookId: current.officialBookId,
        chapters: current.chapters,
        firstChapterNumber: current.firstChapterNumber,
        localBookId: current.outputBookId,
        onProgress: (progress) => setDownloadProgress((state) => ({ ...state, [current.outputBookId]: progress })),
      });
      await clearDownloadTask(current.outputBookId);
      openWhenDownloadCompletes.current.delete(current.outputBookId);
      removeDownloadTaskState(current.outputBookId);
      await optionsRef.current.refresh();
      return true;
    } catch (error) {
      optionsRef.current.setError(`保存已下载章节失败：${message(error)}`);
      return false;
    } finally {
      setDownloadProgress((state) => {
        const next = { ...state };
        delete next[current.outputBookId];
        return next;
      });
    }
  }, [removeDownloadTaskState]);

  const skipFailedChapterAndResume = useCallback(async (task: DownloadTask) => {
    const current = downloadTasksRef.current.find((item) => item.outputBookId === task.outputBookId) ?? task;
    if (!current.lastFailure
      || current.status === 'running' || current.status === 'queued'
      || pendingDownloadTasks.current.has(current.outputBookId)
      || downloadControllers.current.has(current.outputBookId)) return;
    const failedIndex = current.lastFailure.chapterIndex;
    const nextChapters = current.chapters.map((chapter, index) => index === failedIndex
      ? { ...chapter, skipped: true }
      : chapter);
    if (!nextChapters.some((chapter) => !chapter.skipped)) {
      optionsRef.current.setError('没有其余可下载章节；你可以保存已下载部分或移除此任务。');
      return;
    }
    const queued: DownloadTask = {
      ...current,
      chapters: nextChapters,
      status: 'queued',
      lastError: '',
      lastFailure: undefined,
    };
    pendingDownloadTasks.current.set(current.outputBookId, queued);
    try {
      await persistDownloadTask(queued);
      updateDownloadTasks((list) => [...list.filter((item) => item.outputBookId !== current.outputBookId), queued]);
    } catch (error) {
      optionsRef.current.setError(`无法跳过章节并继续：${message(error)}`);
    } finally {
      pendingDownloadTasks.current.delete(current.outputBookId);
      updateDownloadTasks((list) => [...list]);
    }
  }, [updateDownloadTasks]);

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
    savePartialDownloadTask,
    skipFailedChapterAndResume,
    switchTaskSource,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
