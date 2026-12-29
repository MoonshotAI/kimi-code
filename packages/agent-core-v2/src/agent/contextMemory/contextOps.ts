import { contextFromHistoryEntry, historyFromContextPreservingToolNotes, readContextCompactionShapeInput } from '#/wire/v1x/index';

import { buildContextCompactionShape } from './compactionHandoff';
import type { ContextApplyCompactionPayload } from './contextFoldEvents';
import { foldBeforeCompaction, resetFold } from './loopEventFold';
import type { ContextMessage } from './types';

export { readContextCompactionShapeInput } from '#/wire/v1x/index';

interface UnknownRecord {
  readonly [key: string]: unknown;
}

type ContextCompactionRecord = ContextApplyCompactionPayload | UnknownRecord;

export function applyContextCompactionRecord(
  state: readonly ContextMessage[],
  record: ContextCompactionRecord,
): readonly ContextMessage[] {
  const input = readContextCompactionShapeInput(record);
  const history = historyFromContextPreservingToolNotes(foldBeforeCompaction(state));
  const result = buildContextCompactionShape(history, input);
  return resetFold(result.messages.map((message) => contextFromHistoryEntry(message)));
}

export type UndoUnavailableReason =
  | 'empty'
  | 'compaction_boundary'
  | 'insufficient';

export type UndoPrecheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: UndoUnavailableReason;
      readonly requested: number;
      readonly undoable: number;
    };

export function formatUndoUnavailableMessage(
  precheck: Extract<UndoPrecheck, { ok: false }>,
): string {
  switch (precheck.reason) {
    case 'empty':
      return 'Nothing to undo: no user message to undo';
    case 'compaction_boundary':
      return 'Nothing to undo: would cross a compaction boundary';
    case 'insufficient':
      return `Nothing to undo: only ${precheck.undoable} of ${precheck.requested} requested turn(s) available`;
  }
}
