import { expect, it } from 'vitest';

import type { ProfileModelContext } from '#/features/agentProfile/agent/profile';
import { RuntimeCompactionStrategy } from '#/features/compaction/strategy';

const windows = [
  131_072, 166_666, 166_667, 262_144, 333_333, 333_334,
  499_999, 500_000, 500_001, 524_288, 786_432, 1_048_576,
];

for (const percent of [50, 70, 85, 90, 99]) {
  it(`recomputes the compaction threshold as the effective input window changes at ${percent}%`, () => {
    let context: ProfileModelContext;
    const strategy = new RuntimeCompactionStrategy(() => context);
    for (const size of windows) {
      for (const reserve of [0, 2_048, 50_000, size - 1, size, size + 1]) {
        for (const model of [{ maxContextSize: size }, { maxContextSize: size * 2, maxInputSize: size }]) {
          context = { model, compactionTriggerRatio: percent / 100, reservedContextSize: reserve } as ProfileModelContext;
          const trigger = Math.min(Math.ceil(size * percent / 100), reserve < size ? size - reserve : size);
          expect(strategy.checkAfterStep).toBe(percent < 85);
          const near = (n: number) => [n - 1, n, n + 1];
          const probes = [...new Set([0, ...near(trigger), size, size + 1])];
          const label = JSON.stringify({ model, percent, reserve, trigger });
          expect(probes.map(used => strategy.shouldCompact(used)), label).toEqual(probes.map(used => used >= trigger));
          const budgets = [0, Math.floor(size / 2), size - 1, size, size + 1].map(overhead => strategy.postCompactionMessageBudget(overhead));
          expect(budgets, label).toEqual(budgets.toSorted((left, right) => right - left));
          expect(budgets.slice(-2), label).toEqual([0, 0]);
        }
      }
    }
  });
}
