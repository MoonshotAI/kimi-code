import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import type { WireRecord } from '#/wire/record';

export interface RecoveryPoint {
  readonly seed: number;
  readonly index: number;
  readonly kind: string;
  readonly pending: number;
  readonly records: readonly WireRecord[];
}

export const MAX_RECOVERY_POINTS = 4;

// Background events can shift a record's index between a nightly run and
// a one-seed replay. Use the same categories as the sampler for the plan.
export function recoveryPlanSeed(point: RecoveryPoint): number {
  return point.seed * 8 + (point.kind === 'approval' ? 0 : 3) + Math.min(point.pending, 2);
}

// Sample before observing any follow-up. An approval can coexist with
// another call that hasn't returned, so keep the entire prefix.
export function sampleRecoveryPoints(points: RecoveryPoint[], seed: number, history: readonly WireRecord[]): void {
  if (points.length >= MAX_RECOVERY_POINTS) return;
  const records = history.filter((r) => r['agentId'] === undefined || r['agentId'] === 'main');
  const open = new Set<string>();
  let priorStep = false;
  for (const [index, row] of records.entries()) {
    if (row.type === 'context.clear') {
      priorStep = false;
      open.clear();
    }
    if (row.type === 'context.append_loop_event') {
      const event = row['event'] as LoopRecordedEvent;
      if (event.type === 'step.begin') open.clear();
      if (event.type === 'step.end') {
        open.clear();
        priorStep = true;
      }
      if (event.type === 'tool.call') open.add(event.toolCallId);
      if (event.type === 'tool.result') open.delete(event.toolCallId);
    }
    if (!priorStep || row.type !== 'interaction.request') continue;
    const kind = String(row['kind']);
    if (points.some((p) => p.kind === kind && Math.min(p.pending, 2) === Math.min(open.size, 2))) continue;
    const prefix = records.slice(0, index + 1);
    points.push({
      seed, index, kind, pending: open.size, records: prefix,
    });
    if (points.length >= MAX_RECOVERY_POINTS) return;
  }
}

// Deliberately distinct from markers in the generated history. Count occurrences,
// not messages: multiple user inputs can be serialized into the same message.
export function receipts(texts: readonly string[]): string[] {
  return texts.flatMap((text) => text.match(/\[recovery-\d+\]/g) ?? []);
}

export interface RecoveryTrace extends Omit<RecoveryPoint, 'records'> {
  readonly pressure: boolean;
  readonly steps: readonly string[];
  readonly failures: number;
  readonly mismatch?: { expected: string[]; received: string[] } | undefined;
  readonly path: {
    readonly order: readonly ('undo' | 'fork' | 'steer')[];
    readonly partial: boolean;
    readonly reopenFirst: boolean;
    readonly followFork: boolean;
  };
}

function recoveryDetail(row: RecoveryTrace): string {
  const detail = row.mismatch
    ? `应收 ${row.mismatch.expected.join(' ')}，实收 ${row.mismatch.received.join(' ') || '空'}`
    : '检查失败，详见运行日志';
  return `种子 ${row.seed}，记录 ${row.index}，${row.pressure ? '小' : '普通'}窗口，${row.path.order.join(' → ')}，${detail}`;
}

export function recoveryProblems(traces: readonly RecoveryTrace[]): string[] {
  return traces.filter(row => row.mismatch || row.failures > 0)
    .map(row => 'Kimi 会话恢复失败，' + recoveryDetail(row));
}

// The nightly notifier treats every .json file as a protocol verdict.
// Archive only the synthetic actions and receipts, never the wire history.
export function recoveryNotes(traces: readonly RecoveryTrace[], testFile: string, resultsDir?: string): string[] {
  if (!traces.length) return ['会话恢复探索未遇到可回放的交互记录。'];
  if (resultsDir) {
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(join(resultsDir, 'kimi-recovery.jsonl'), traces.map(row => JSON.stringify(row) + '\n').join(''));
  }
  const failed = traces.filter(row => row.failures > 0);
  const compacted = traces.filter(row => row.steps.includes('compacted')).length;
  const notes = [
    `会话恢复探索共 ${traces.length} 条路径，${compacted} 条实际压缩，${failed.length} 条异常，${recoveryProblems(traces).length} 条阻断。`,
    ...failed.map(recoveryDetail),
  ];
  if (!compacted) notes.push('这批路径未触发压缩，压缩后的恢复仍未验证。');
  for (const seed of new Set(failed.map(row => row.seed))) {
    const env = `RANDOM_SEQUENCES_RECOVERY_NIGHTLY=1 RANDOM_SEQUENCES_RECOVERY_START=${seed} RANDOM_SEQUENCES_RECOVERY_COUNT=1 RANDOM_SEQUENCES_RECOVERY_PRESSURE=1`;
    notes.push(`复跑种子 ${seed} 用 \`${env} pnpm exec vitest run ${testFile} -t 'replays interrupted sequences' --retry=0\``);
  }
  return notes;
}
