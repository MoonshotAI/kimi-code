import {
  ContextAppendLoopEvent,
  ContextApplyCompaction,
  ContextClear,
  ContextUndo,
} from '#/agent/contextMemory/contextEvents';
import { TurnEnded, TurnPrompt, TurnSteer } from '#/agent/loop/turnOps';
import type { ReplayableStateMeta } from '#/state/state';

import { isUndoAnchorTurnPrompt, isValidUndoCount } from './undoAnchor';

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

