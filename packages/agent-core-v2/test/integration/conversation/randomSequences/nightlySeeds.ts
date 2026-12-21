import type { SequenceOps } from './grammar';

const DAYS = 7;
const SEEDS_PER_DAY = 100;

export interface SeedRange {
  readonly ops: SequenceOps;
  readonly first: number;
  readonly last: number;
}

export interface SeedCoverage extends SeedRange {
  readonly completed: number;
  readonly failed: readonly number[];
}

// The four PR files own disjoint slices of 1..100. Give each slice the
// same offset in seven further blocks, this time using the nightly grammar.
// Repeat each block three days later so losing one night doesn't lose a week.
export function requiredSeeds(day: number, first: number, last: number): SeedRange[] {
  if (!Number.isSafeInteger(day) || day < 0) throw new Error('RANDOM_SEQUENCES_DAY must be a non-negative UTC day');
  const block = (slot: number): SeedRange => {
    const offset = (1 + slot) * SEEDS_PER_DAY;
    return { ops: 'nightly', first: first + offset, last: last + offset };
  };
  const today = day % DAYS;
  return [{ ops: 'pr', first, last }, block(today), block((today + DAYS - 3) % DAYS)];
}

// Keep going after a counterexample. A reproducible failure near the start
// of a block must not starve every subsequent seed, including on the repeat.
export async function runRequiredSeeds(
  ranges: readonly SeedRange[],
  coverage: SeedCoverage[],
  check: (seed: number, ops: SequenceOps) => Promise<boolean>,
): Promise<void> {
  for (const range of ranges) {
    const failed: number[] = [];
    const row = { ...range, completed: 0, failed };
    coverage.push(row);
    for (let seed = range.first; seed <= range.last; seed++) {
      if (!(await check(seed, range.ops))) failed.push(seed);
      row.completed++;
    }
  }
}
