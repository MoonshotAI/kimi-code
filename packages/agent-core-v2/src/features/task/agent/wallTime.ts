export interface AgentTaskTiming {
  readonly startedAt: number;
  readonly endedAt: number | null;
}

export function formatTaskWallTime(task: AgentTaskTiming): string {
  const durationMs = Math.max(0, (task.endedAt ?? Date.now()) - task.startedAt);
  if (durationMs < 10_000) return `${(durationMs / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(durationMs / 1000);
  if (totalSeconds < 60) return `${String(totalSeconds)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds === 0 ? `${String(minutes)}m` : `${String(minutes)}m ${String(seconds).padStart(2, '0')}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0 ? `${String(hours)}h` : `${String(hours)}h ${String(remainingMinutes).padStart(2, '0')}m`;
}
