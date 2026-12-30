import { formatGoalElapsed } from '#/tui/components/messages/goal-format';
import { t } from '#/tui/i18n';

interface WaitProgress {
  readonly elapsedS: number;
  readonly timeoutS: number;
  readonly runningCount: number;
}

export function toolStatusText(fields: Readonly<Record<string, unknown>>): string | undefined {
  const { status, wait } = fields;
  if (typeof status !== 'string' || status.length === 0) return undefined;
  if (!isWaitProgress(wait)) return status;
  const elapsed = formatGoalElapsed(wait.elapsedS * 1000);
  const timeout = formatGoalElapsed(wait.timeoutS * 1000);
  return t({
    en: status,
    zh: `已等待 ${elapsed} / ${timeout} · ${tasksStillRunningText(wait.runningCount)}`,
  });
}

export function tasksStillRunningText(count: number): string {
  return t({
    en: `${String(count)} background task${count === 1 ? '' : 's'} still running`,
    zh: `${String(count)} 个后台任务仍在运行`,
  });
}

function isWaitProgress(value: unknown): value is WaitProgress {
  if (typeof value !== 'object' || value === null) return false;
  const { elapsedS, timeoutS, runningCount } = value as Partial<Record<keyof WaitProgress, unknown>>;
  return [elapsedS, timeoutS, runningCount].every((part) => typeof part === 'number');
}
