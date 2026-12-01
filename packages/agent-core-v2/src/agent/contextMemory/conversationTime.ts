import { registerUndoableProtocol } from '#/state/state';

import {
  ContextAppendMessage,
  ContextApplyCompaction,
  ContextClear,
  ContextUndo,
} from './contextEvents';
import type { ContextMessage } from './types';

export function markInTurnOrigin<T extends { readonly kind: string }>(
  origin: T,
): T & { readonly inTurn: true } {
  return { ...origin, inTurn: true };
}

export function isUndoAnchorOrigin(origin: ContextMessage['origin']): boolean {
  if (origin !== undefined && 'inTurn' in origin && origin.inTurn === true) return false;
  if (origin === undefined || origin.kind === 'user') return true;
  return (
    (origin.kind === 'skill_activation' || origin.kind === 'plugin_command') &&
    origin.trigger === 'user-slash'
  );
}

export function isUndoAnchor(message: ContextMessage): boolean {
  if (message.role !== 'user') return false;
  return isUndoAnchorOrigin(message.origin);
}

export function isPromptOwnedInjection(message: ContextMessage, prompt: ContextMessage): boolean {
  const origin = message.origin;
  return (
    origin?.kind === 'injection' &&
    origin.ownerPromptId !== undefined &&
    origin.ownerPromptId === prompt.id
  );
}

export function isValidUndoCount(count: number): boolean {
  return Number.isSafeInteger(count) && count > 0;
}

export function latestUserPromptText(history: readonly ContextMessage[]): string {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message?.role !== 'user') continue;
    const kind = message.origin?.kind;
    if (kind === 'injection' || kind === 'compaction_summary') continue;
    const parts: string[] = [];
    for (const part of message.content ?? []) {
      if (part.type === 'text' && part.text.length > 0) parts.push(part.text);
    }
    if (parts.length > 0) return parts.join('\n');
  }
  return '';
}

registerUndoableProtocol({
  events: {
    appendMessage: ContextAppendMessage,
    applyCompaction: ContextApplyCompaction,
    clear: ContextClear,
    undo: ContextUndo,
  },
  isUndoAnchor: (message) => isUndoAnchor(message as ContextMessage),
  isValidUndoCount,
});
