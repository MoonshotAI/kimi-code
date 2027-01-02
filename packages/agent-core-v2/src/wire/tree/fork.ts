import { isContextMessage } from '../v1x/compactionRecord1x';
import { cutTurnUndo } from '../v1x/undo1x';
import { isWireTurnClockOnly, markWireTurnClockOnly } from '#/wire/turnInput';
import type { WireRecord } from '#/wire/record';

import { activeChain, AGENT_SWITCHED_TYPE, parseTree, type WireLine, type WireTree } from './tree';

export type ForkLineFailure = 'compaction_boundary' | 'insufficient';

export class ForkLineError extends Error {
  constructor(
    readonly reason: ForkLineFailure,
    readonly available: number,
  ) {
    super(reason);
    this.name = 'ForkLineError';
  }
}

export function computeForkLine(
  chain: readonly WireLine[],
  turns: number,
  pairedLegacyUndoLines: ReadonlySet<number> = new Set(),
): number {
  const result = cutTurnUndo(chain, turns, pairedLegacyUndoLines);
  if (result.cut !== undefined) return result.cut.line;
  if (result.stoppedAtCompaction) {
    throw new ForkLineError('compaction_boundary', result.anchors.length);
  }
  throw new ForkLineError('insufficient', result.anchors.length);
}

export function restorableChain(
  entries: readonly WireLine[],
  tree: WireTree,
): WireLine[] {
  const chain = activeChain(entries, tree).filter(({ record, line }) => {
    if (record.type === 'context.undone') return false;
    if (record.type === 'context.undo' && tree.pairedLegacyUndoLines.has(line)) return false;
    return true;
  });
  const survivingChain: WireLine[] = [];
  const clockOnlyPrompts: WireLine[] = [];
  for (const entry of chain) {
    if (entry.record.type !== 'context.undo') {
      survivingChain.push(entry);
      continue;
    }
    const count = entry.record['count'];
    if (typeof count !== 'number') continue;
    const result = cutTurnUndo(survivingChain, count);
    if (result.cut === undefined) continue;
    const removed = survivingChain.splice(result.cut.index);
    const keptPromptIds = new Set(survivingChain.flatMap((item) =>
      item.record.type === 'turn.prompt' && typeof item.record['promptId'] === 'string' ? [item.record['promptId']] : [],
    ));
    for (const item of removed) {
      if (item.record.type === 'turn.prompt') {
        clockOnlyPrompts.push({ ...item, record: markWireTurnClockOnly(item.record) });
        continue;
      }
      if (item.record.type !== 'context.append_message') continue;
      const message = item.record['message'];
      if (!isContextMessage(message)) continue;
      const origin = message.origin;
      if (origin?.kind !== 'injection') continue;
      if (origin.ownerPromptId === undefined || keptPromptIds.has(origin.ownerPromptId)) survivingChain.push(item);
    }
  }
  let unconsumedPromptIndex = -1;
  for (let index = 0; index < survivingChain.length; index++) {
    const record = survivingChain[index]!.record;
    if (record.type === 'turn.prompt') {
      if (isWireTurnClockOnly(record)) continue;
      if (unconsumedPromptIndex >= 0) {
        const ghost = survivingChain[unconsumedPromptIndex]!;
        survivingChain[unconsumedPromptIndex] = { ...ghost, record: markWireTurnClockOnly(ghost.record) };
      }
      unconsumedPromptIndex = index;
      continue;
    }
    if (
      record.type === 'context.append_message' ||
      record.type === 'context.append_loop_event' ||
      record.type === 'turn.ended' ||
      record.type === 'turn.steer' ||
      record.type === 'context.apply_compaction' ||
      record.type === 'context.clear'
    ) {
      unconsumedPromptIndex = -1;
    }
  }
  const chainLines = new Set(survivingChain.map((entry) => entry.line));
  const survivingPromptIds = new Set<string>();
  for (const { record } of survivingChain) {
    if (record.type !== 'turn.prompt') continue;
    const promptId = record['promptId'];
    if (typeof promptId === 'string') survivingPromptIds.add(promptId);
  }
  const reIncluded: WireLine[] = [...clockOnlyPrompts];
  for (const entry of entries) {
    if (chainLines.has(entry.line) || clockOnlyPrompts.some((item) => item.line === entry.line)) continue;
    if (entry.record.type === 'turn.prompt') {
      reIncluded.push({ ...entry, record: markWireTurnClockOnly(entry.record) });
      continue;
    }
    if (entry.record.type !== 'context.append_message') continue;
    const message = entry.record['message'];
    if (!isContextMessage(message)) continue;
    const origin = message.origin;
    if (origin?.kind !== 'injection') continue;
    if (origin.ownerPromptId === undefined || survivingPromptIds.has(origin.ownerPromptId)) {
      reIncluded.push(entry);
    }
  }
  return [...survivingChain, ...reIncluded].toSorted((a, b) => a.line - b.line);
}

export function flattenChain(records: readonly WireRecord[]): WireRecord[] {
  const entries: WireLine[] = records.map((record, index) => ({ record, line: index + 1 }));
  return restorableChain(entries, parseTree(entries, entries.length)).map(({ record }) => record);
}

export interface UndoSwitchRecords {
  readonly switched: WireRecord;
  readonly legacyUndo: WireRecord;
  readonly undone: WireRecord;
}

export function buildUndoSwitchRecords(input: {
  readonly agentId: string;
  readonly branch: string;
  readonly reason: string;
  readonly base: { readonly branch: string; readonly line: number };
  readonly turns: number;
  readonly edgeLine: number;
  readonly fromTurnId?: number;
  readonly time: number;
}): UndoSwitchRecords {
  const { agentId, branch, reason, base, turns, edgeLine, fromTurnId, time } = input;
  return {
    switched: {
      type: AGENT_SWITCHED_TYPE,
      agentId,
      branch,
      reason,
      base,
      turns,
      legacyUndoLine: edgeLine + 1,
      time,
    },
    legacyUndo: { type: 'context.undo', agentId, count: turns, time },
    undone: { type: 'context.undone', agentId, turns, fromTurnId, time },
  };
}
