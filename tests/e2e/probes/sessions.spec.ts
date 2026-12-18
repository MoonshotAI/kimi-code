import { TIMEOUTS, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import type { SessionBadge } from '../support/verbs';
import { sessionMismatch, waitForSessionBadge, waitForSidebarSessions } from '../surfaces/session-list';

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

test('a background session can finish after two unchanged empty readings without showing a spinner', async () => {
  const frames: SessionBadge[][] = [[], [], [], ['unread'], []];
  await waitForSessionBadge('Background', 'unread', async () => {
    const marks = frames.shift();
    return marks && { marks, open: false };
  }, async () => true, TIMEOUTS.wait);
  expect(frames).toEqual([[]]);
});

test('opening a session can clear its unread mark after the foreground becomes idle', async () => {
  const frames: SessionBadge[][] = [['unread'], ['unread'], [], ['unread']];
  await waitForSessionBadge('Opened', 'none', async () => {
    const marks = frames.shift();
    return marks && { marks, open: true };
  }, async () => true, TIMEOUTS.wait);
  expect(frames).toEqual([['unread']]);
  await expect(waitForSessionBadge('Opened', 'none', async () => ({ marks: ['unread'], open: true }), async () => true, 0))
    .rejects.toThrow('but it shows unread');
});

test('a missing or wrong background badge still fails with the last observed state', async () => {
  await expect(waitForSessionBadge('Background', 'unread', async () => ({ marks: [], open: false }), async () => true, 0))
    .rejects.toThrow('but it shows no mark');
  await expect(waitForSessionBadge('Background', 'unread', async () => ({ marks: ['approval'], open: false }), async () => true, 0))
    .rejects.toThrow('but it shows approval');
});

test('a missing session or a closed page cannot prove that a badge has cleared', async () => {
  await expect(waitForSessionBadge('Background', 'none', async () => undefined, async () => false, 0))
    .rejects.toBeInstanceOf(WaitTimeoutError);
  await expect(waitForSessionBadge('Background', 'none', async () => 'closed', async () => false, 0))
    .rejects.toThrow(/^The page closed/);
  await waitForSessionBadge('Background', 'none', async () => ({ marks: [], open: false }), async () => true, 0);
});

test('a busy foreground cannot establish a missing mark on the open session', async () => {
  await expect(waitForSessionBadge('Open', 'approval', async () => ({ marks: [], open: true }), async () => false, 0))
    .rejects.toBeInstanceOf(WaitTimeoutError);
});
