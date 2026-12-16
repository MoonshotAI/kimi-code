import { until, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';

export function sessionMismatch(titles: readonly string[], actual: readonly string[]) {
  const wanted = titles.toSorted();
  const listed = actual.toSorted();
  if (wanted.length === listed.length && wanted.every((title, index) => title === listed[index])) return undefined;
  return { wanted, listed };
}

type SidebarReading = readonly string[] | 'closed' | undefined;

export async function waitForSidebarSessions(titles: readonly string[], read: () => Promise<SidebarReading>, timeoutMs: number): Promise<void> {
  const label = `the sidebar to list the sessions ${JSON.stringify(titles)}`;
  let last: ReturnType<typeof sessionMismatch>;
  try {
    const result = await until(label, async () => {
      last = undefined;
      const shown = await read();
      if (shown === 'closed') return 'closed';
      if (shown === undefined) return undefined;
      last = sessionMismatch(titles, shown);
      return last === undefined ? 'matched' : undefined;
    }, { timeoutMs });
    if (result === 'closed') throw new Error(`The page closed while the test waited for ${label}.`);
  } catch (cause) {
    if (!(cause instanceof WaitTimeoutError) || last === undefined) throw cause;
    throw new Error(`expectSessions() wanted the sidebar to list ${JSON.stringify(last.wanted)}, but it lists ${JSON.stringify(last.listed)}.\n${cause.message}`, { cause });
  }
}
