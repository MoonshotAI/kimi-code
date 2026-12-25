import { createToolMessage, type Message, type ToolMessage } from '@moonshot-ai/core/llm/message';
import { isRealUserInput, type ContextMessage } from '#/agent/contextMemory/types';
import { contextFromHistoryEntry } from '#/agent/loop/history';

import { findLatestAssistantUsageIndex } from './compactionBudget';

export const COMPACTION_TOOL_RESULT_STUB = '[Tool result omitted for compaction]';

export interface CompactionCut {
  readonly anchorIndex: number;
  readonly summaryPrefix: readonly ContextMessage[];
  readonly toolStubs: readonly ToolMessage[];
  readonly compactedCount: number;
}

export function planCompactionCut(messages: readonly ContextMessage[]): CompactionCut {
  const anchorIndex = findLatestAssistantUsageIndex(messages);
  if (anchorIndex < 0) {
    return {
      anchorIndex: -1,
      summaryPrefix: messages,
      toolStubs: [],
      compactedCount: messages.length,
    };
  }
  const anchor = messages[anchorIndex]!;
  let compactedCount = anchorIndex + 1;
  const toolStubs: ToolMessage[] = [];
  if (anchor.role === 'assistant' && anchor.toolCalls.length > 0) {
    while (compactedCount < messages.length && messages[compactedCount]!.role === 'tool') {
      compactedCount += 1;
    }
    for (const call of anchor.toolCalls) {
      toolStubs.push(createToolMessage(call.id, COMPACTION_TOOL_RESULT_STUB));
    }
  }
  return {
    anchorIndex,
    summaryPrefix: messages.slice(0, anchorIndex + 1),
    toolStubs,
    compactedCount,
  };
}

export function historySafeToCompact(
  current: readonly Message[],
  original: readonly Message[],
): boolean {
  if (current.length < original.length) return false;
  if (!original.every((message, index) => message === current[index])) return false;
  return current
    .slice(original.length)
    .map((message) => contextFromHistoryEntry(message))
    .every((message) => isRealUserInput(message) || message.origin?.kind === 'injection');
}
