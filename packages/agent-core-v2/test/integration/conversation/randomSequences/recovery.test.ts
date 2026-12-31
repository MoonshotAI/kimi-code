import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { readResults } from '../../../../../../scripts/e2e-nightly-notify.mjs';
import type { WireRecord } from '#/wire/record';
import { receipts, recoveryNotes, sampleRecoveryPoints, type RecoveryPoint, type RecoveryTrace } from './recovery';

it('counts marked user inputs in order, including two in one message', () => {
  expect(receipts(['[turn 9] [recovery-2] [recovery-1]', '[recovery-1]'])).toEqual([
    '[recovery-2]',
    '[recovery-1]',
    '[recovery-1]',
  ]);
});

it('samples the first main-agent prefix per interaction and open-call count, before seeing the answer', () => {
  const event = (type: string, toolCallId?: string) =>
    ({ type: 'context.append_loop_event', event: { type, toolCallId } } as WireRecord);
  const approval = { type: 'interaction.request', kind: 'approval' } as WireRecord;
  const points: RecoveryPoint[] = [];
  const history = [
    approval,
    event('step.end'),
    event('step.begin'),
    approval,
    event('tool.call', 'a'),
    { ...approval, agentId: 'other' },
    approval,
    event('tool.call', 'b'),
    event('tool.call', 'c'),
    approval,
    event('tool.result', 'c'),
    approval,
    event('tool.result', 'b'),
    event('tool.result', 'a'),
    approval,
    { ...approval, kind: 'question' },
    event('step.end'),
  ];
  sampleRecoveryPoints(points, 8, history);
  sampleRecoveryPoints(points, 9, history);
  expect(points.map((p) => [p.seed, p.kind, p.pending, p.index])).toEqual([
    [8, 'approval', 0, 3],
    [8, 'approval', 1, 5],
    [8, 'approval', 3, 8],
    [8, 'question', 0, 14],
  ]);
  expect(points[1]!.records).toEqual([...history.slice(0, 5), approval]);
});

it('archives recovery traces without creating extra protocol verdicts and gives one replay per failing seed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-recovery-'));
  const trace: RecoveryTrace = {
    seed: 19, index: 5, kind: 'question', pending: 1, pressure: true,
    path: { order: ['fork', 'steer', 'undo'], partial: false, reopenFirst: false, followFork: true },
    steps: ['compacted', 'fork'], failures: 1,
    mismatch: { expected: ['[recovery-1]'], received: [] },
  };
  const rows = [trace, { ...trace, index: 7 }];
  try {
    const notes = recoveryNotes(rows, 'kimi.test.ts', dir);
    expect(readResults(dir)).toEqual([]);
    const lines = readFileSync(join(dir, 'kimi-recovery.jsonl'), 'utf8').trim().split('\n');
    expect(lines.map(line => JSON.parse(line))).toEqual(rows);
    expect(notes[0]).toContain('2 条实际压缩，2 条异常');
    expect(notes[1]).toContain('应收 [recovery-1]，实收 空');
    expect(notes.filter(note => note.includes('RANDOM_SEQUENCES_RECOVERY_START=19 '))).toHaveLength(1);
    expect(notes.at(-1)).toContain("vitest run kimi.test.ts -t 'replays interrupted sequences'");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('reports a missing sample explicitly', () => {
  expect(recoveryNotes([], 'kimi.test.ts')).toEqual(['会话恢复探索未遇到可回放的交互记录。']);
});
