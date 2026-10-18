import type { DownloadTask } from './libraryRepository';

export const MAX_CONCURRENT_DOWNLOAD_TASKS = 2;

/** Tasks arrive oldest-first. Stable priority keeps recovered running work ahead of queued FIFO.
 * Occupied IDs include active controllers and admissions whose initial save is still pending.
 */
export function selectRunnableDownloadTasks(
  tasks: readonly DownloadTask[],
  occupiedTaskIds: ReadonlySet<string>,
  limit = MAX_CONCURRENT_DOWNLOAD_TASKS,
): DownloadTask[] {
  const availableSlots = Math.max(0, limit - occupiedTaskIds.size);
  if (!availableSlots) return [];
  return tasks
    .filter((task) => (task.status === 'running' || task.status === 'queued') && !occupiedTaskIds.has(task.outputBookId))
    .sort((left, right) => Number(right.status === 'running') - Number(left.status === 'running'))
    .slice(0, availableSlots);
}
