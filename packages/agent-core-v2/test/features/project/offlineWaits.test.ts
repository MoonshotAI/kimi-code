import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { OfflineWaits } from '#/features/project/offlineWaits';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

let waits: OfflineWaits;
let went: string[];
let shown: Map<string, number | undefined>;

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  waits = new OfflineWaits();
  went = [];
  shown = new Map();
});

afterEach(() => {
  waits.dispose();
  vi.useRealTimers();
});

function wait(id: string, opts?: { readonly soon: boolean }): void {
  waits.wait(id, { goOn: () => went.push(id), show: (retryAt) => shown.set(id, retryAt) }, opts);
}

const triesWithin = (ms: number): readonly string[] => {
  const before = went.length;
  vi.advanceTimersByTime(ms);
  return went.slice(before);
};

it('tries again after 15 s, then later each time, at most after 5 minutes', () => {
  const pauses = [15, 30, 60, 120, 240, 300, 300].map((seconds) => {
    wait('a');
    const retryAt = shown.get('a')!;
    expect(triesWithin(retryAt - Date.now() - 1)).toEqual([]);
    expect(triesWithin(1)).toEqual(['a']);
    return seconds;
  });
  expect(Date.now()).toBe(pauses.reduce((sum, seconds) => sum + seconds * SECOND, 0));
});

it('lets one of many try at a time, and the others follow one by one when it gets an answer', () => {
  const all = Array.from({ length: 20 }, (_, index) => `t${String(index)}`);
  for (const id of all) wait(id);
  expect(triesWithin(15 * SECOND)).toEqual(['t0']);
  expect(shown.get('t1')).toBeUndefined();
  expect(triesWithin(10 * MINUTE)).toEqual([]);
  wait('t0');
  expect(triesWithin(30 * SECOND)).toEqual(['t1']);
  waits.reached('somebody else, whose model runs on this computer');
  expect(triesWithin(MINUTE)).toEqual([]);
  waits.reached('t1');
  waits.reached('t1');
  expect(went.at(-1)).toBe('t2');
  expect(triesWithin(SECOND)).toEqual(['t3', 't4']);
  expect(triesWithin(MINUTE)).toHaveLength(16);
  expect(new Set(went)).toEqual(new Set(all));
});

it('waits again as at the beginning when the connection is lost while the others follow', () => {
  for (const id of ['a', 'b', 'c', 'd']) wait(id);
  vi.advanceTimersByTime(15 * SECOND);
  waits.reached('a');
  expect(went).toEqual(['a', 'b']);
  wait('b');
  expect(triesWithin(15 * SECOND - 1)).toEqual([]);
  expect(triesWithin(1)).toEqual(['c']);
});

it('tries at once when the user asks for it, without calling the others', () => {
  wait('a');
  wait('b');
  expect(waits.retryNow('b')).toBe(true);
  expect(went).toEqual(['b']);
  expect(waits.retryNow('b')).toBe(false);
  wait('b');
  expect(shown.get('b')).toBe(15 * SECOND);
  expect(triesWithin(15 * SECOND)).toEqual(['a']);
});

it('goes on for the others when the one that tries is stopped, and does nothing when nobody waits', () => {
  wait('a');
  wait('b');
  vi.advanceTimersByTime(15 * SECOND);
  waits.leave('a');
  expect(triesWithin(30 * SECOND)).toEqual(['b']);
  waits.leave('b');
  expect(vi.getTimerCount()).toBe(0);
  wait('c');
  waits.leave('c');
  expect(vi.getTimerCount()).toBe(0);
});

it('begins at once with agents that had waited before the app was closed', () => {
  wait('a', { soon: true });
  wait('b', { soon: true });
  expect(triesWithin(0)).toEqual(['a']);
  wait('a');
  expect(triesWithin(15 * SECOND)).toEqual(['b']);
});
