import type { AgentTaskInfo } from '#/features/task/agent/task';
import { formatTaskWallTime } from '#/features/task/agent/wallTime';

const INTERNAL_TASK_FIELDS = new Set([
  'durationMs',
  'detached',
  'parentToolCallId',
  'toolCallId',
  'terminalNotificationSuppressed',
  'resumeReminded',
]);

export function terminalReason(info: AgentTaskInfo): 'timed_out' | 'stopped' | 'failed' | undefined {
  if (info.status === 'timed_out') return 'timed_out';
  if (info.status === 'killed' && info.stopReason !== undefined) return 'stopped';
  if (info.status === 'failed' && info.stopReason !== undefined) return 'failed';
  return undefined;
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

function fieldName(key: string): string {
  return key.replaceAll(/[A-Z]/g, (match) => `_${match.toLowerCase()}`);
}

export function formatPlainObject(record: object): string {
  return Object.entries(record)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${fieldName(key)}: ${formatValue(value)}`)
    .join('\n');
}

export function formatTaskRecord<T extends { readonly startedAt: number; readonly endedAt: number | null }>(
  record: T,
): string {
  const lines = [
    `task_elapsed: ${formatTaskWallTime(record)}`,
    `started_at: ${new Date(record.startedAt).toISOString()}`,
  ];
  if (record.endedAt !== null) lines.push(`ended_at: ${new Date(record.endedAt).toISOString()}`);
  for (const [key, value] of Object.entries(record)) {
    if (key === 'startedAt' || key === 'endedAt' || INTERNAL_TASK_FIELDS.has(key)) continue;
    if (value === undefined || value === null) continue;
    lines.push(`${fieldName(key)}: ${formatValue(value)}`);
  }
  return lines.join('\n');
}
