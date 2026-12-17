import { until, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';

import type { SessionBadge } from '../support/verbs';
import { ObservedMismatch } from './observation';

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
