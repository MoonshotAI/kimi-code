import { describe, expect, it } from 'vitest';

import {
  HEAD_TAIL_RETENTION_STRATEGY_ID,
  type CompactionRetentionStrategy,
} from '#/agent/contextMemory/compactionRetention';
import { RuntimeCompactionStrategy } from '#/features/compaction/strategy';

describe('default compaction thresholds', () => {
  it.each([50_000, 50_001, 80_000, 131_072, 256_000, 333_333, 333_334, 1_000_000])(
    'uses the same 85% default across a %i token window',
    (maxContextSize) => {
      const strategy = new RuntimeCompactionStrategy(() => ({ model: { maxContextSize } }));
      const trigger = Math.ceil(maxContextSize * 0.85);
      expect(strategy.shouldCompact(trigger - 1)).toBe(false);
      expect(strategy.shouldCompact(trigger)).toBe(true);
    },
  );

  it('still honors an explicit output reserve before the ratio threshold', () => {
    const strategy = new RuntimeCompactionStrategy(() => ({
      model: { maxContextSize: 256_000 },
      reservedContextSize: 50_000,
    }));

    expect(strategy.shouldCompact(205_999)).toBe(false);
    expect(strategy.shouldCompact(206_000)).toBe(true);
  });

  it('ignores reserved context when the reserve is not smaller than the model window', () => {
    const strategy = new RuntimeCompactionStrategy(() => ({
      model: { maxContextSize: 32_000 },
      reservedContextSize: 50_000,
    }));

    expect(strategy.shouldCompact(1)).toBe(false);
    expect(strategy.shouldCompact(28_000)).toBe(true);
  });

  it.each([
    { name: '256k window uses the explicit reserve', maxSize: 262_144, config: { reservedContextSize: 50_000 }, overhead: 20_000, expected: 192_144 },
    { name: '128k window uses the default ratio', maxSize: 131_072, config: {}, overhead: 1_072, expected: 110_339 },
    { name: '1M window aligns with the 85% ratio threshold', maxSize: 1_048_576, config: {}, overhead: 48_576, expected: 842_713 },
    { name: 'reserve larger than the window falls back to the ratio threshold', maxSize: 32_000, config: { reservedContextSize: 50_000 }, overhead: 1_000, expected: 26_200 },
    { name: 'zero reserve uses the ratio threshold', maxSize: 10_000, config: { reservedContextSize: 0 }, overhead: 500, expected: 8_000 },
    { name: 'overhead above the trigger leaves no history budget', maxSize: 10_000, config: { reservedContextSize: 0 }, overhead: 9_000, expected: 0 },
    { name: 'overhead near the window clamps to zero', maxSize: 10_000, config: { reservedContextSize: 0 }, overhead: 9_600, expected: 0 },
    { name: 'high overhead leaves only the room below the trigger', maxSize: 8_000, config: { reservedContextSize: 0 }, overhead: 6_600, expected: 200 },
    { name: 'heavy tool schemas can exhaust the history budget', maxSize: 20_000, config: { reservedContextSize: 4_000 }, overhead: 18_032, expected: 0 },
    { name: 'unknown window leaves the budget unbounded', maxSize: 0, config: {}, overhead: 500, expected: Number.POSITIVE_INFINITY },
  ])('computes post-compaction message budget: $name', ({ maxSize, config, overhead, expected }) => {
    const strategy = new RuntimeCompactionStrategy(() => ({ model: { maxContextSize: maxSize }, ...config }));

    expect(strategy.postCompactionMessageBudget(overhead)).toBe(expected);
  });
});

describe('RuntimeCompactionStrategy', () => {
  it('uses the resolved model ratios and exposes the configured retention strategy', () => {
    const custom: CompactionRetentionStrategy = {
      id: 'custom-retention',
      retain: () => ({ beforeSummary: [], afterSummary: [], keptUserMessageCount: 0 }),
    };
    const context = {
      model: { maxContextSize: 200_000, maxInputSize: 100_000 },
      compactionTriggerRatio: 0.8,
      reservedContextSize: 10_000,
    };
    const strategy = new RuntimeCompactionStrategy(() => context, custom);

    expect(strategy.retentionStrategy).toBe(custom);
    expect(strategy.postCompactionMessageBudget(5_000)).toBe(75_000);
    expect(strategy.postCompactionMessageBudget(5_000, 'window')).toBe(85_000);
    expect(new RuntimeCompactionStrategy(() => context).retentionStrategy.id).toBe(HEAD_TAIL_RETENTION_STRATEGY_ID);
  });
});
