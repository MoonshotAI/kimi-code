import { until, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';

import type { SessionBadge } from '../support/verbs';
import { ObservedMismatch } from './observation';

export interface SessionRowReading {
  readonly id: string;
  readonly title: string;
  readonly active?: boolean;
}

export interface SessionTarget extends SessionRowReading {
  readonly current: string | undefined;
}

export async function waitForSessionTitles(
  title: string,
  read: () => Promise<readonly SessionRowReading[] | 'closed' | undefined>,
  current: () => string | undefined,
  timeoutMs: number,
): Promise<{ rows: readonly SessionRowReading[]; current: string | undefined }> {
  const initial = current();
  const pending = new Set<string>();
  let candidate: string | undefined;
  let previous: string | undefined;
  const result = await until(`the sidebar to identify sessions before checking the title ${JSON.stringify(title)}`, async () => {
    const rows = await read();
    if (rows === 'closed') return { error: 'The page closed while waiting for session titles.' };
    if (initial !== current()) return { error: 'The open session changed while waiting for session titles.' };
    const prior = previous;
    previous = undefined;
    if (!rows || rows.some(row => !row.id)) return undefined;
    for (const id of pending) {
      if (!rows.some(row => row.id === id)) return { error: `Session ${id} disappeared before its title was ready.` };
    }
    if (rows.some(row => row.active && row.id !== initial)) return undefined;
    const matching = rows.filter(row => row.title === title);
    if (candidate && !matching.some(row => row.id === candidate)) {
      return { error: `Session identity changed while waiting for ${JSON.stringify(title)}.` };
    }
    if (matching.length === 1) candidate = matching[0]!.id;
    for (const row of rows) if (!row.title) pending.add(row.id);
    if (rows.some(row => !row.title)) return undefined;
    if (matching.length) return { rows, current: initial };
    if (initial && !rows.some(row => row.id === initial)) return undefined;
    previous = JSON.stringify(rows);
    return previous === prior ? { rows, current: initial } : undefined;
  }, { timeoutMs });
  if ('error' in result) throw new Error(result.error);
  return result;
}

export function sessionMismatch(titles: readonly string[], actual: readonly string[]) {
  const wanted = titles.toSorted();
  const listed = actual.toSorted();
  if (wanted.length === listed.length && wanted.every((title, index) => title === listed[index])) return undefined;
  return { wanted, listed };
}

type SidebarReading = readonly string[] | 'closed' | undefined;

export async function waitForSidebarSessions(titles: readonly string[], read: () => Promise<SidebarReading>, timeoutMs: number, against?: readonly string[]): Promise<void> {
  const label = `the sidebar to list the sessions ${JSON.stringify(titles)}`;
  let last: ReturnType<typeof sessionMismatch>;
  try {
    const result = await until(label, async () => {
      last = undefined;
      const shown = await read();
      if (shown === 'closed') return 'closed';
      if (shown === undefined) return undefined;
      last = sessionMismatch(titles, shown);
      if (!last) return 'matched';
      return against && !sessionMismatch(against, shown) ? 'alternative' : undefined;
    }, { timeoutMs });
    if (result === 'closed') throw new Error(`The page closed while the test waited for ${label}.`);
    if (result === 'alternative' && last) {
      throw new ObservedMismatch(`expectSessions() wanted the sidebar to list ${JSON.stringify(last.wanted)}, but it lists ${JSON.stringify(last.listed)}.`);
    }
  } catch (cause) {
    if (!(cause instanceof WaitTimeoutError) || last === undefined) throw cause;
    throw new Error(`expectSessions() wanted the sidebar to list ${JSON.stringify(last.wanted)}, but it lists ${JSON.stringify(last.listed)}.\n${cause.message}`, { cause });
  }
}

type BadgeReading = { readonly marks: readonly SessionBadge[]; readonly open: boolean } | 'closed' | undefined;

export async function waitForSessionBadge(
  title: string,
  badge: SessionBadge,
  read: () => Promise<BadgeReading>,
  foregroundIdle: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const wanted = badge === 'none' ? 'no mark' : `the ${badge} mark`;
  const label = `the session ${JSON.stringify(title)} to show ${wanted}`;
  let previous: string | undefined;
  let last: string | undefined;
  try {
    const result = await until(label, async () => {
      const prior = previous;
      previous = undefined;
      last = undefined;
      const reading = await read();
      if (reading === 'closed') return 'closed';
      if (reading === undefined) return undefined;
      const { marks, open } = reading;
      if (badge === 'none' ? marks.length === 0 : marks.includes(badge)) return 'matched';
      const canSettle = open && badge !== 'none';
      if (canSettle && !(await foregroundIdle())) return undefined;
      last = marks.length === 0 ? 'no mark' : marks.join(' and ');
      if (!canSettle) return undefined;
      if (last === prior) return 'mismatch';
      previous = last;
      return undefined;
    }, { timeoutMs });
    if (result === 'matched') return;
    if (result === 'closed') throw new Error(`The page closed while the test waited for ${label}.`);
  } catch (cause) {
    if (!(cause instanceof WaitTimeoutError) || last === undefined) throw cause;
    throw new Error(`expectSessionBadge() wanted ${label}, but it shows ${last}.\n${cause.message}`, { cause });
  }
  throw new Error(`expectSessionBadge() wanted ${label}, but it shows ${last}.`);
}
