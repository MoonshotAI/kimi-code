import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { failureCard, readResults } from '../../../../../../scripts/e2e-nightly-notify.mjs';
import { nightlyProblems, nightlyResults, nightlySummary, writeNightlyOutcome } from './nightlyReport';
import { requiredSeeds, runRequiredSeeds, type SeedCoverage } from './nightlySeeds';
import { recoveryNotes, recoveryPlanSeed, recoveryProblems, type RecoveryTrace } from './recovery';

it('covers every PR seed every night and all 700 nightly seeds twice in any week', async () => {
  for (let start = 0; start < 7; start++) {
    const visits = new Map<number, number[]>();
    for (let day = start; day < start + 7; day++) {
      const fixed: number[] = [];
      for (const first of [1, 26, 51, 76]) {
        const ranges = requiredSeeds(day, first, first + 24);
        await runRequiredSeeds(ranges, [], (seed, ops) => {
          if (ops === 'pr') fixed.push(seed);
          else visits.set(seed, [...(visits.get(seed) ?? []), day]);
          return Promise.resolve(true);
        });
      }
      expect(fixed).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    }
    expect(visits.size).toBe(700);
    for (let seed = 101; seed <= 800; seed++) {
      const days = visits.get(seed)!;
      expect(days).toHaveLength(2);
      expect([3, 4]).toContain(days[1]! - days[0]!);
    }
  }
  expect(() => requiredSeeds(NaN, 1, 25)).toThrow('UTC day');
});

it('records the failed seed, continues the block and never claims an interrupted block completed', async () => {
  const coverage: SeedCoverage[] = [];
  await expect(runRequiredSeeds(requiredSeeds(0, 1, 3), coverage, async seed => {
    if (seed === 102) throw new Error('interrupted');
    return seed !== 2;
  })).rejects.toThrow('interrupted');
  expect(coverage).toEqual([
    { ops: 'pr', first: 1, last: 3, completed: 3, failed: [2] },
    { ops: 'nightly', first: 101, last: 103, completed: 1, failed: [] },
  ]);
});

const row: RecoveryTrace = {
  seed: 100000204, index: 29, kind: 'approval', pending: 1, pressure: true,
  path: { order: ['steer', 'undo', 'fork'], partial: false, reopenFirst: false, followFork: true },
  steps: ['compacted'], failures: 1,
};

it('keeps the recovery plan stable when unrelated wire events shift the sampled record', () => {
  const point = { ...row, records: [] };
  expect(recoveryPlanSeed(point)).toBe(recoveryPlanSeed({ ...point, index: 28 }));
  expect(recoveryPlanSeed(point)).not.toBe(recoveryPlanSeed({ ...point, pending: 0 }));
});

it('blocks recovery failures even when every user input was delivered', () => {
  expect(recoveryProblems([row])).toHaveLength(1);
});

it('fails the test, notification and summary on a lost receipt and archives coverage separately', () => {
  const lost = { ...row, mismatch: { expected: ['[recovery-1]'], received: [] } };
  const recoveryFailures = recoveryProblems([lost]);
  const coverage = [{ ops: 'nightly' as const, first: 101, last: 125, completed: 25, failed: [] }];
  const outcome = { suite: 'kimi', firstSeed: 100000101, sequences: 150, minutes: 20, errors: [], recoveryFailures, notes: recoveryNotes([lost], 'kimi.test.ts'), coverage };
  expect(nightlyProblems(outcome).join(' ')).toContain('实收 空');
  expect(nightlyResults(outcome).status).toBe('failed');
  expect(nightlyResults(outcome).failures[0]?.project).toContain('引擎随机序列 · kimi');
  expect(nightlySummary(outcome)).toContain('kimi：没通过');
  expect(nightlySummary(outcome)).toContain('RANDOM_SEQUENCES_RECOVERY_START=100000204');
  expect(nightlySummary(outcome)).toContain('101–125 完成 25/25');
  const dir = mkdtempSync(join(tmpdir(), 'nightly-seeds-'));
  try {
    writeNightlyOutcome(outcome, { resultsDir: dir });
    const results = readResults(dir);
    expect(results).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, 'kimi-seeds.jsonl'), 'utf8'))).toEqual(coverage[0]);
    const run = {
      html_url: 'https://example.org/run', head_sha: 'abcdef012345', head_branch: 'main', event: 'schedule',
      created_at: '2026-12-20T20:07:00Z', repository: { html_url: 'https://example.org/repo' },
    };
    expect(JSON.stringify(failureCard({ run, jobs: [], results }))).toContain('Kimi 会话恢复失败');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
