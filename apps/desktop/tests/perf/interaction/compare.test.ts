import { expect, it } from 'vitest';

import { checkBudget, compare, compareCounts, feedbackTimes } from './compare';

const limit = { extraMs: 150, ratio: 1.5 };

it('retains isolated stalls and flags three slow recoveries even without a usable reference', () => {
  expect(checkBudget([100, 120, 500, 1_000], 500)).toEqual({ value: 310, over: 2, stalls: 1, exceeded: false });
  expect(checkBudget([100, 500, 510, 600], 500)).toEqual({ value: 505, over: 3, stalls: 0, exceeded: true });
  expect(() => checkBudget([30, 20, 40], 500)).toThrow('Expected 4 measurements');
  expect(() => checkBudget([30, 20, 40, NaN], 500)).toThrow('finite');
});

it('requires the relative and absolute slowdowns in the same three pairs', () => {
  const slow = { reference: 150, candidate: 400 };
  const noisy = { reference: 10, candidate: 40 };
  const shared = { reference: 1_000, candidate: 1_200 };
  expect(compare([noisy, slow, shared, slow], limit)).toMatchObject({ hits: 2, suspect: false });
  expect(compare([slow, shared, slow, slow], limit)).toMatchObject({ hits: 3, suspect: true });
});

it('keeps one stall out of the regression count without discarding the pair', () => {
  const samples = [145, 150, 155, 2_000].map(candidate => ({ reference: 150, candidate }));
  expect(compare(samples, limit)).toMatchObject({ hits: 1, candidate: 152.5, suspect: false });
  expect(() => compare(samples.slice(1), limit)).toThrow('Incomplete comparison');
  expect(() => compare([...samples.slice(1), { reference: 0, candidate: 145 }], limit)).toThrow('positive');
});

it('reports pauses that three pairs have and the reference has not', () => {
  const pairs = (...candidates: number[]) => candidates.map(candidate => ({ reference: 0, candidate }));
  expect(compareCounts(pairs(160, 30, 0, 45), 30)).toEqual({ hits: 3, suspect: true });
  expect(compareCounts(pairs(160, 29, 2, 45), 30)).toEqual({ hits: 2, suspect: false });
  expect(() => compareCounts(pairs(160, 160, 160), 30)).toThrow('Incomplete comparison');
});

it('distinguishes driver backlog, delivery and rendering even when two keys first appear in one frame', () => {
  const keys = [{ due: 0, sent: 0, done: 5 }, { due: 90, sent: 200, done: 201 }];
  const timing = feedbackTimes(keys, [3, 450], [1150, 1150], 1);
  expect(timing.keys[1]).toMatchObject({ late: 110, dispatch: 250, render: 700, roundTrip: 1, feedback: 950 });
  expect(timing).toMatchObject({ worst: 1150, blockedMs: 1050, stalls: 1 });
  expect(() => feedbackTimes(keys, [3], [5], 1)).toThrow('Incomplete');
  expect(() => feedbackTimes(keys, [3, 450], [5, 410], 1)).toThrow('Invalid');
  expect(() => feedbackTimes(keys, [3, 450], [5, 460], 80)).toThrow('clock');
});

it('separates a known slow renderer from a small relative change and reports equal slowdowns in long sessions', () => {
  const sample = (reference: number, candidate: number) => ({ reference, candidate });
  const cases = [sample(72, 535), sample(67, 584), sample(105, 465), sample(73, 488)];
  expect(compare(cases, limit).suspect).toBe(true);
  expect(compare(cases.map(pair => sample(pair.candidate, pair.reference)), limit).suspect).toBe(false);
  expect(compare(Array.from({ length: 4 }, () => sample(120, 240)), { extraMs: 60, ratio: 1.4 }).suspect).toBe(true);
});
