import type { AgentTaskInfo } from '#/features/task/agent/task';
import { formatTaskWallTime } from '#/features/task/agent/wallTime';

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
  const { startedAt: _startedAt, endedAt: _endedAt, ...rest } = record;
  const body = formatPlainObject(rest);
  const wallTime = `Wall time: ${formatTaskWallTime(record)}`;
  return body.length === 0 ? wallTime : `${wallTime}\n${body}`;
}
