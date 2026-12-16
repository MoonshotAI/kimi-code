import { TIMEOUTS, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import { sessionMismatch, waitForSidebarSessions } from '../surfaces/session-list';

test('session order is immaterial but each copy of a title counts', () => {
  expect(sessionMismatch([], [])).toBeUndefined();
  expect(sessionMismatch(['B', 'A', 'A'], ['A', 'B', 'A'])).toBeUndefined();
  expect(sessionMismatch(['A', 'A', 'B'], ['B', 'A', 'B'])).toEqual({ wanted: ['A', 'A', 'B'], listed: ['A', 'B', 'B'] });
});

test('waits through an unavailable sidebar, a partial list and a stale list', async () => {
  const frames = [undefined, ['A'], ['A', 'C'], ['B', 'A'], ['later']];
  await waitForSidebarSessions(['A', 'B'], async () => frames.shift(), TIMEOUTS.wait);
  expect(frames).toEqual([['later']]);
});

test('the last permitted read still counts, even at a zero remaining budget', async () => {
  await waitForSidebarSessions([], async () => [], 0);
  await waitForSidebarSessions(['A'], async () => ['A'], 0);
});

for (const { wanted, listed } of [
  { wanted: ['A'], listed: ['A', 'B'] },
  { wanted: ['A', 'B', 'C'], listed: ['A', 'B'] },
]) {
  test(`reports the actual list after exhausting the budget for ${JSON.stringify(wanted)}`, async () => {
    let reads = 0;
    await expect(waitForSidebarSessions(wanted, async () => {
      reads++;
      return listed;
    }, 0)).rejects.toThrow(`expectSessions() wanted the sidebar to list ${JSON.stringify(wanted)}, but it lists ["A","B"]`);
    await waitForSidebarSessions(listed, async () => listed, 0);
    expect(reads).toBe(1);
  });
}

test('missing or unreadable evidence cannot satisfy either session assertion', async () => {
  await expect(waitForSidebarSessions([], async () => undefined, 0)).rejects.toBeInstanceOf(WaitTimeoutError);
  await expect(waitForSidebarSessions(['A'], async () => { throw new Error('detached'); }, 0)).rejects.toThrow(/^Timed out .*detached/);
  const frames = [['B'], 'closed' as const, ['A']];
  await expect(waitForSidebarSessions(['A'], async () => frames.shift(), TIMEOUTS.wait)).rejects.toThrow(/^The page closed/);
  expect(frames).toEqual([['A']]);
});
