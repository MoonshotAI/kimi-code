import type { CronTask } from '#/features/cron/cronTask';
import { computeNextCronRun, parseCronExpression, type ParsedCronExpression } from '#/features/cron/internal/cron-expr';
import { jitteredNextCronRunMs, oneShotJitteredNextCronRunMs } from '#/features/cron/internal/jitter';

export const CRON_STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;

export function isCronTaskStale(task: CronTask, now: number, noStale = false): boolean {
  if (noStale || task.recurring === false) return false;
  const age = now - task.createdAt;
  return Number.isFinite(age) && age >= CRON_STALE_THRESHOLD_MS;
}

export function computeJitteredCronFireAt(
  task: CronTask,
  parsed: ParsedCronExpression,
  baseMs: number,
  noJitter = false,
): number | null {
  const ideal = computeNextCronRun(parsed, baseMs);
  if (ideal === null) return null;
  if (task.recurring === false) {
    return oneShotJitteredNextCronRunMs(task, ideal, undefined, noJitter);
  }
  return jitteredNextCronRunMs(task, parsed, ideal, undefined, noJitter);
}

export function nextCronTaskFireAt(task: CronTask, now: number, noJitter = false): number | null {
  const persistedCursor =
    task.lastFiredAt !== undefined &&
    Number.isFinite(task.lastFiredAt) &&
    task.lastFiredAt <= now
      ? task.lastFiredAt
      : undefined;
  const baseFromMs =
    persistedCursor !== undefined && persistedCursor > task.createdAt
      ? persistedCursor
      : task.createdAt;
  return computeJitteredCronFireAt(task, parseCronExpression(task.cron), baseFromMs, noJitter);
}
