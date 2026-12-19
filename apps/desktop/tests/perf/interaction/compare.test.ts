import { expect, it } from 'vitest';

import { compare } from './compare';

const limit = { extraMs: 150, ratio: 1.5 };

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
