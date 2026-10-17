import type { DownloadTask } from './libraryRepository';

export const MAX_CONCURRENT_DOWNLOAD_TASKS = 2;

export function selectRunnableDownloadTasks(
  tasks: readonly DownloadTask[],
  activeTaskIds: ReadonlySet<string>,
  limit = MAX_CONCURRENT_DOWNLOAD_TASKS,
): DownloadTask[] {
  const availableSlots = Math.max(0, limit - activeTaskIds.size);
  if (!availableSlots) return [];
  return tasks
    .filter((task) => (task.status === 'running' || task.status === 'queued') && !activeTaskIds.has(task.outputBookId))
    .sort((left, right) => Number(right.status === 'running') - Number(left.status === 'running'))
    .slice(0, availableSlots);
}
