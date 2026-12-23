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
import { activeChain, AGENT_SWITCHED_TYPE, parseTree, type WireLine } from '#/wire/tree/tree';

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
  readonly cutIndex: number;
  readonly cutLine: number;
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

export function projectActiveUndo(entries: readonly WireLine[]): TurnUndoProjection {
  return createUndoProjection(entries).snapshot();
}

export function createUndoProjection(lines: readonly WireLine[]) {
  const tree = parseTree(lines, lines.at(-1)?.line ?? 0);
  return foldUndo(activeChain(lines, tree), tree.pairedLegacyUndoLines);
}

export function projectTurnUndo(
  records: readonly WireLine[],
  pairedLegacyUndoLines: ReadonlySet<number> = new Set(),
): TurnUndoProjection {
  return foldUndo(records, pairedLegacyUndoLines).snapshot();
}

type CutPosition = Pick<TurnUndoAnchor, 'cutIndex' | 'cutLine'>;

function foldUndo(records: readonly WireLine[], pairedLegacyUndoLines: ReadonlySet<number>) {
  const anchors: TurnUndoAnchor[] = [];
  let stoppedAtCompaction = false;
  const clock = new WireTurnClock();
  let length = 0;
  const owned = new Map<string, CutPosition>();
  let injections: { owner: string; start: CutPosition } | undefined;

  function append({ record, line }: WireLine): void {
    if (record.type === AGENT_SWITCHED_TYPE) throw new Error('Rebuild undo projection after branch switch');
    const index = length++;
    if (record.type === 'context.append_message') {
      const message = asRecord(record['message']);
      const origin = asRecord(message?.['origin']);
      const id = message?.['role'] === 'user' ? message['id'] : undefined;
      const owner = origin?.['kind'] === 'injection' ? origin['ownerPromptId'] : undefined;
      const here = { cutIndex: index, cutLine: line - 1 };
      const userStart = typeof id === 'string' ? owned.get(id) ?? here : undefined;
      const start = injections !== undefined && injections.owner === owner ? injections.start : here;
      owned.clear();
      if (typeof id === 'string' && userStart !== undefined) owned.set(id, userStart);
      if (typeof owner === 'string') owned.set(owner, start);
      injections = typeof owner === 'string' && owner !== id ? { owner, start } : undefined;
      return;
    }
    if (record.type === 'context.clear' || record.type === 'context.apply_compaction') {
      anchors.length = 0;
      stoppedAtCompaction = record.type === 'context.apply_compaction';
      return;
    }
    if (record.type === 'context.undo') {
      if (pairedLegacyUndoLines.has(line)) return;
      const count = record['count'];
      if (typeof count === 'number' && isValidUndoCount(count) && count <= anchors.length) anchors.length -= count;
      return;
    }
    if (record.type === 'turn.cancel') {
      const turnId = record['turnId'];
      if (record['target'] !== undefined && typeof turnId === 'number') clock.cancelQueued(turnId);
      return;
    }
    if (record.type !== 'turn.prompt' && record.type !== 'turn.steer') return;
    const explicitTurnId = record['turnId'];
    const turnId = record.type === 'turn.steer'
      ? clock.assignSteer()
      : clock.assignPrompt(typeof explicitTurnId === 'number' ? explicitTurnId : undefined);
    const prompt = turnPromptInput(record);
    if (!isUndoAnchorTurnPrompt(prompt)) return;
    const promptId = prompt.promptId;
    const start = promptId === undefined ? undefined : owned.get(promptId);
    anchors.push({
      turnId,
      promptId,
      origin: prompt.origin,
      input: prompt.input ?? [],
      cutIndex: start?.cutIndex ?? index,
      cutLine: start?.cutLine ?? line - 1,
    });
  }
  for (const line of records) append(line);
  return { append, snapshot: (): TurnUndoProjection => ({ anchors: anchors.slice(), stoppedAtCompaction }) };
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
      line: anchor.cutLine,
      anchor,
    },
  };
}

export function wireLinesOf(records: readonly WireRecord[]): WireLine[] {
  return records.map((record, index) => ({ record, line: index + 1 }));
}

function turnPromptInput(record: WireRecord): TurnPromptAnchorInput {
  const origin = record['origin'];
  const steer = record.type === 'turn.steer';
  const trigger = steer ? 'notify' : record['trigger'];
  const input = record['input'];
  const promptIds = record['promptIds'];
  const promptId: unknown = !steer ? record['promptId'] : typeof record['messageId'] === 'string'
    ? record['messageId']
    : Array.isArray(promptIds) ? promptIds[0] : undefined;
  return {
    origin: origin as PromptOrigin | undefined,
    trigger: trigger as TurnTrigger | undefined,
    input: Array.isArray(input) ? input as readonly ContentPart[] : [],
    promptId: typeof promptId === 'string' ? promptId : undefined,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
