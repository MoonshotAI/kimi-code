import { median } from '../../../../../tests/scenarios/support/perf-stats';

export type Side = 'reference' | 'candidate';
export interface Limit {
  readonly extraMs: number;
  readonly ratio: number;
}

export interface Pair {
  readonly reference: number;
  readonly candidate: number;
}

export const orders: readonly (readonly [Side, Side])[] = [
  ['reference', 'candidate'],
  ['candidate', 'reference'],
  ['candidate', 'reference'],
  ['reference', 'candidate'],
];

export function compare(pairs: readonly Pair[], limit: Limit) {
  if (pairs.length !== orders.length) throw new Error(`Incomplete comparison: expected ${orders.length} pairs, received ${pairs.length}`);
  const rows = pairs.map(({ reference, candidate }) => {
    if (![reference, candidate].every(x => Number.isFinite(x) && x > 0)) throw new Error('Both sides need a positive, finite duration');
    const delta = candidate - reference;
    const ratio = candidate / reference;
    return { delta, ratio, hit: delta >= limit.extraMs && ratio >= limit.ratio };
  });
  const hits = rows.filter(row => row.hit).length;
  return {
    reference: median(pairs.map(row => row.reference)),
    candidate: median(pairs.map(row => row.candidate)),
    delta: median(rows.map(row => row.delta)),
    ratio: median(rows.map(row => row.ratio)),
    hits,
    suspect: hits >= 3,
  };
}
