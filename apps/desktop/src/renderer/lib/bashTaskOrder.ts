import type { TaskItem } from '../types';

function timestampMs(value: string | undefined): number {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? ms : 0;
}

export function sortBashTasks(tasks: readonly TaskItem[]): TaskItem[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .toSorted((a, b) => {
      const aRunning = a.task.state === 'run';
      const bRunning = b.task.state === 'run';
      if (aRunning !== bRunning) return aRunning ? -1 : 1;
      const aTime = aRunning
        ? timestampMs(a.task.createdAt)
        : timestampMs(a.task.completedAt) || timestampMs(a.task.createdAt);
      const bTime = bRunning
        ? timestampMs(b.task.createdAt)
        : timestampMs(b.task.completedAt) || timestampMs(b.task.createdAt);
      return bTime - aTime || a.index - b.index;
    })
    .map(({ task }) => task);
}
