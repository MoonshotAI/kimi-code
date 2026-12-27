import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { TurnTrigger } from '@moonshot-ai/core/loop/contract/inbox';
import {
  ContextAppendLoopEvent,
  ContextApplyCompaction,
  ContextClear,
  ContextUndo,
} from '#/agent/contextMemory/contextEvents';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { TurnEnded, TurnPrompt, TurnSteer } from '#/agent/loop/turnOps';
import type { ReplayableStateMeta } from '#/state/state';
import type { WireRecord } from '#/wire/record';
import { WireTurnClock } from '#/wire/turnClock';
import type { WireLine } from '#/wire/tree/tree';

import type { SentPrompt } from './undo';
import {
  isUndoAnchorTurnPrompt,
  isValidUndoCount,
  type TurnPromptAnchorInput,
} from './undoAnchor';

export const UNDO_PROTOCOL_EVENTS = [
  ContextAppendLoopEvent,
  TurnPrompt,
  TurnSteer,
  TurnEnded,
  ContextApplyCompaction,
  ContextClear,
  ContextUndo,
] as const;

export function withLegacyUndoCheckpoints<S>(
  undoable: boolean,
  folds: ReplayableStateMeta<S>['folds'],
): ReplayableStateMeta<S>['folds'] {
  if (!undoable || folds.has(ContextUndo)) return folds;
  const expanded = new Map(folds);
  const domainPrompt = expanded.get(TurnPrompt);
  expanded.set(TurnPrompt, (state, event: TurnPrompt, ctx) => {
    if (ctx.silent && isUndoAnchorTurnPrompt(event)) {
      ctx.checkpoint();
    }
    return domainPrompt?.(state, event, ctx);
  });
  for (const cls of [ContextApplyCompaction, ContextClear]) {
    const domain = expanded.get(cls);
    expanded.set(cls, (state, event: ContextApplyCompaction | ContextClear, ctx) => {
      ctx.clearCheckpoints();
      return domain?.(state, event, ctx);
    });
  }
  expanded.set(ContextUndo, (state, event: ContextUndo, ctx) => {
    if (!isValidUndoCount(event.count)) return;
    ctx.undoToCheckpoint(event.count);
  });
  return expanded;
}

export interface TurnUndoAnchor {
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin?: PromptOrigin;
  readonly input: readonly ContentPart[];
  readonly index: number;
  readonly cutIndex: number;
}

export interface TurnUndoProjection {
  readonly anchors: readonly TurnUndoAnchor[];
  readonly stoppedAtCompaction: boolean;
}

export interface TurnUndoCut {
  readonly index: number;
  readonly line: number;
  readonly anchor: TurnUndoAnchor;
}

export interface TurnUndoCutResult extends TurnUndoProjection {
  readonly cut?: TurnUndoCut;
}

export function projectTurnUndo(
  records: readonly WireLine[],
  pairedLegacyUndoLines: ReadonlySet<number> = new Set(),
): TurnUndoProjection {
  let anchors: TurnUndoAnchor[] = [];
  let stoppedAtCompaction = false;
  const clock = new WireTurnClock();
  for (let index = 0; index < records.length; index++) {
    const { record, line } = records[index]!;
    if (record.type === 'context.clear') {
      anchors = [];
      stoppedAtCompaction = false;
      continue;
    }
    if (record.type === 'context.apply_compaction') {
      anchors = [];
      stoppedAtCompaction = true;
      continue;
    }
    if (record.type === 'context.undo') {
      if (pairedLegacyUndoLines.has(line)) continue;
      const count = record['count'];
      if (typeof count !== 'number' || !isValidUndoCount(count) || count > anchors.length) continue;
      anchors = anchors.slice(0, anchors.length - count);
      continue;
    }
    if (record.type === 'turn.cancel') {
      const turnId = record['turnId'];
      if (record['target'] !== undefined && typeof turnId === 'number') clock.cancelQueued(turnId);
      continue;
    }
    if (record.type === 'turn.steer') {
      const turnId = clock.assignSteer();
      const promptIds = record['promptIds'];
      const promptId = typeof record['messageId'] === 'string'
        ? record['messageId']
        : Array.isArray(promptIds) && typeof promptIds[0] === 'string' ? promptIds[0] : undefined;
      const prompt = {
        origin: record['origin'] as PromptOrigin | undefined,
        trigger: 'notify' as const,
        input: Array.isArray(record['input']) ? record['input'] as readonly ContentPart[] : [],
        promptId,
      };
      if (!isUndoAnchorTurnPrompt(prompt)) continue;
      anchors.push({
        turnId,
        promptId,
        origin: prompt.origin,
        input: prompt.input,
        index,
        cutIndex: promptOwnedRecordStart(records, index, promptId),
      });
      continue;
    }
    if (record.type !== 'turn.prompt') continue;
    const explicitTurnId = record['turnId'];
    const turnId = clock.assignPrompt(typeof explicitTurnId === 'number' ? explicitTurnId : undefined);
    const prompt = turnPromptInput(record);
    if (!isUndoAnchorTurnPrompt(prompt)) continue;
    const promptId = prompt.promptId;
    anchors.push({
      turnId,
      promptId,
      origin: prompt.origin,
      input: prompt.input ?? [],
      index,
      cutIndex: promptOwnedRecordStart(records, index, promptId),
    });
  }
  return { anchors, stoppedAtCompaction };
}

export function projectSentPrompts(
  records: readonly WireLine[],
  pairedLegacyUndoLines: ReadonlySet<number> = new Set(),
): readonly SentPrompt[] {
  const ended = (record: WireRecord): boolean => record.type === 'turn.ended';
  const sent = projectTurnUndo(records, pairedLegacyUndoLines).anchors.map(({ index, promptId }) => {
    const end = records.slice(index).find(({ record }) => ended(record))?.record;
    const failed = end?.['reason'] === 'failed';
    const message = asRecord(end?.['error'])?.['message'];
    const prompt: SentPrompt = {
      promptId,
      outcome: end === undefined ? 'open' : failed ? 'failed' : 'ended',
      error: failed && typeof message === 'string' ? message : undefined,
    };
    return { index, prompt };
  });
  const started = new Set<unknown>();
  let boundary = 0;
  records.forEach(({ record }, index) => {
    if (record.type === 'context.clear' || record.type === 'context.apply_compaction') boundary = index;
    if (record.type === 'turn.prompt') started.add(record['promptId']);
  });
  records.forEach(({ record }, index) => {
    if (index < boundary || !ended(record) || record['reason'] !== 'blocked') return;
    const promptIds = Array.isArray(record['promptIds']) ? record['promptIds'] as readonly unknown[] : [];
    const promptId = promptIds.find((id): id is string => typeof id === 'string');
    if (promptId === undefined || started.has(promptId)) return;
    sent.push({ index, prompt: { promptId, outcome: 'blocked' } });
  });
  return sent.toSorted((a, b) => a.index - b.index).map(({ prompt }) => prompt);
}

export function cutTurnUndo(
  records: readonly WireLine[],
  pairedLegacyUndoLines: ReadonlySet<number>,
  count: number,
): TurnUndoCutResult {
  const projection = projectTurnUndo(records, pairedLegacyUndoLines);
  if (!isValidUndoCount(count)) return projection;
  const anchor = projection.anchors[projection.anchors.length - count];
  if (anchor === undefined) return projection;
  return {
    ...projection,
    cut: {
      index: anchor.cutIndex,
      line: records[anchor.cutIndex]!.line - 1,
      anchor,
    },
  };
}

export function wireLinesOf(records: readonly WireRecord[]): WireLine[] {
  return records.map((record, index) => ({ record, line: index + 1 }));
}

function turnPromptInput(record: WireRecord): TurnPromptAnchorInput {
  const origin = record['origin'];
  const trigger = record['trigger'];
  const input = record['input'];
  const promptId = record['promptId'];
  return {
    origin: origin as PromptOrigin | undefined,
    trigger: trigger as TurnTrigger | undefined,
    input: Array.isArray(input) ? input as readonly ContentPart[] : [],
    promptId: typeof promptId === 'string' ? promptId : undefined,
  };
}

function promptOwnedRecordStart(
  records: readonly WireLine[],
  index: number,
  promptId: string | undefined,
): number {
  if (promptId === undefined) return index;
  let start = index;
  let includedInjection = false;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const record = records[cursor]!.record;
    if (record.type !== 'context.append_message') continue;
    const message = asRecord(record['message']);
    const origin = asRecord(message?.['origin']);
    const ownedMessage = message?.['id'] === promptId && message['role'] === 'user';
    const ownedInjection = origin?.['kind'] === 'injection' && origin['ownerPromptId'] === promptId;
    if (ownedMessage && includedInjection) break;
    if (!ownedMessage && !ownedInjection) break;
    start = cursor;
    includedInjection ||= ownedInjection;
  }
  return start;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
