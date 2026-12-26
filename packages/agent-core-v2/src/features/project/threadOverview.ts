import type { ProjectThreadRecord, ProjectThreadStatus, ThreadContext } from './projectTypes';
import { allowsNoChanges } from './roleAccess';

/** What needs attention first comes first. */
export const THREAD_STATUS_ORDER = [
  'waiting_on_you',
  'failed',
  'interrupted',
  'stopped',
  'queued',
  'working',
  'idle',
  'done',
] as const satisfies readonly ProjectThreadStatus[];

/** Newest first among equals; the time of the last change would move threads between two pages of a list. */
export function sortByAttention(threads: readonly ProjectThreadRecord[]): readonly ProjectThreadRecord[] {
  const rank = (thread: ProjectThreadRecord): number => THREAD_STATUS_ORDER.indexOf(thread.status);
  return threads.toSorted((a, b) => rank(a) - rank(b) || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

export function countByStatus(
  threads: readonly ProjectThreadRecord[],
): Partial<Record<ProjectThreadStatus, number>> {
  return Object.fromEntries(
    THREAD_STATUS_ORDER.flatMap((status) => {
      const count = threads.filter((thread) => thread.status === status).length;
      return count === 0 ? [] : [[status, count]];
    }),
  );
}

export function mayBeChangingFiles(thread: ProjectThreadRecord): boolean {
  return !changesNothing(thread) && (thread.status === 'working' || thread.status === 'waiting_on_you');
}

/** What its role allowed at the last turn: neither editing nor commands, so it needs no folder of its own. */
export function changesNothing(thread: ProjectThreadRecord): boolean {
  return allowsNoChanges(thread.roleLimits?.access);
}

export function percentFull(context: ThreadContext | undefined): number | undefined {
  return context === undefined ? undefined : Math.min(100, Math.round((context.tokens / context.limit) * 100));
}

export function shorten(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/** Done, or at rest after a completed turn that it closed with a recap and without a question. */
export function workIsFinished(thread: ProjectThreadRecord): boolean {
  if (thread.status === 'done') return true;
  return (
    thread.status === 'idle' &&
    thread.lastTurn?.outcome === 'completed' &&
    thread.wrapUp !== undefined &&
    thread.wrapUp.ask === undefined
  );
}
