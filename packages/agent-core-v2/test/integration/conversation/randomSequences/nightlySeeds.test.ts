import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { failureCard, readResults } from '../../../../../../scripts/e2e-nightly-notify.mjs';
import { nightlyProblems, nightlyResults, nightlySummary, writeNightlyOutcome } from './nightlyReport';
import { requiredSeeds, runRequiredSeeds, type SeedCoverage } from './nightlySeeds';
import { onlyUndoReminder, recoveryNotes, recoveryPlanSeed, recoveryProblems, sampleRecoveryPoints, undoReminder, type RecoveryPoint, type RecoveryTrace } from './recovery';
import type { WireRecord } from '#/wire/record';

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

it('only carries the original reminder finding across a prefix with an undo', () => {
  const points: RecoveryPoint[] = [];
  const reminders = new Map([[2, '<system-reminder>Plan mode</system-reminder>']]);
  sampleRecoveryPoints(points, 705, [
    { type: 'context.append_loop_event', event: { type: 'step.end' } },
    { type: 'interaction.request', kind: 'question' },
    { type: 'context.undo' },
    { type: 'interaction.request', kind: 'approval' },
  ] as WireRecord[], reminders);
  expect(points.map(point => point.reminders)).toEqual([undefined, reminders]);
});

it('only classifies the exact reminder pair left by undo, including on an inherited request', () => {
  const reminder = { role: 'user', text: '<system-reminder>Plan mode</system-reminder>' };
  const input = { role: 'user', text: '[recovery-3]' };
  const pair = undoReminder([reminder, input, reminder], input.text)!;
  const kept = new Map([[pair.index, pair.text]]);
  const problem = 'request #0 (main): messages[2] (user) duplicates the previous user message';
  const body = { messages: [{ role: 'system' }, reminder, reminder] };
  const requests = [{ index: 0, lane: 'main', body, view: { messages: [reminder, reminder] } }];
  expect(onlyUndoReminder(kept, [problem], requests)).toBe(true);
  expect(onlyUndoReminder(kept, [problem.replace('main', 'compaction')], [{ ...requests[0]!, lane: 'compaction' }])).toBe(true);
  expect(onlyUndoReminder(new Map(), [problem], requests)).toBe(false);
  expect(onlyUndoReminder(kept, [problem, 'cache break'], requests)).toBe(false);
  expect(onlyUndoReminder(kept, [problem.replace('[2]', '[1]')], requests)).toBe(false);
  expect(onlyUndoReminder(kept, [problem], [{ index: 0, lane: 'main', body, view: { messages: [input, input] } }])).toBe(false);
  expect(undoReminder([input, input, input], input.text)).toBeUndefined();
  expect(undoReminder([reminder, input], input.text)).toBeUndefined();
  const known = { ...row, knownReminderOnly: true };
  expect(recoveryProblems([known])).toEqual([]);
  expect(recoveryNotes([known], 'kimi.test.ts').join(' ')).toContain('084');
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
