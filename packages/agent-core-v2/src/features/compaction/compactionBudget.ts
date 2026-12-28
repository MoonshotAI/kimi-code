import { createToolMessage, type Message, type ToolMessage } from '@moonshot-ai/core/llm/message';
import { grandTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { isRealUserInput, messagePromptOrigin } from '#/agent/contextMemory/types';

export const COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO = 0.02;
export const COMPACTION_TOOL_RESULT_STUB = '[Tool result omitted for compaction]';

export interface CompactionCut {
  readonly anchorIndex: number;
  readonly anchor?: Message;
  readonly summaryPrefix: readonly Message[];
  readonly toolStubs: readonly ToolMessage[];
  readonly compactedCount: number;
}

export interface HistoryTokenProfile {
  readonly estimateMessage: (message: Message) => number;
  readonly estimateRequest: (messages: readonly Message[]) => number;
}

export function planCompactionCut(messages: readonly Message[]): CompactionCut {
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
    anchor,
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
    .every((message) => isRealUserInput(message) || messagePromptOrigin(message)?.kind === 'injection');
}

export function compactionRequestUsedTokens(input: {
  readonly anchorUsage: TokenUsage | undefined;
  readonly toolStubTokens: number;
  readonly instructionTokens: number;
  readonly estimatedRequestTokens: number;
  readonly maxTokens: number;
  readonly droppedCount: number;
}): number | undefined {
  if (!Number.isFinite(input.maxTokens) || input.maxTokens <= 0) return undefined;
  const margin = Math.ceil(input.maxTokens * COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO);
  if (input.droppedCount === 0 && input.anchorUsage !== undefined) {
    const measuredTotal = grandTotal(input.anchorUsage);
    if (Number.isFinite(measuredTotal) && measuredTotal > 0) {
      return measuredTotal + input.toolStubTokens + input.instructionTokens + margin;
    }
  }
  if (!Number.isFinite(input.estimatedRequestTokens)) return undefined;
  return input.estimatedRequestTokens + margin;
}

export function assistantUsageOf(message: Message | undefined): TokenUsage | undefined {
  if (message?.role !== 'assistant') return undefined;
  return message.attributes?.usage;
}

export function assistantUsageTotal(message: Message): number | undefined {
  if (message.role !== 'assistant' || message.attributes?.partial === true) return undefined;
  const usage = assistantUsageOf(message);
  if (usage === undefined) return undefined;
  const total = grandTotal(usage);
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

export function findLatestAssistantUsageIndex(messages: readonly Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (assistantUsageTotal(messages[i]!) !== undefined) return i;
  }
  return -1;
}

export function latestAssistantUsageTotal(messages: readonly Message[]): number | undefined {
  const index = findLatestAssistantUsageIndex(messages);
  return index >= 0 ? assistantUsageTotal(messages[index]!) : undefined;
}

export function usageAnchoredRequestTokens(
  messages: readonly Message[],
  estimateMessages: (tail: readonly Message[]) => number,
): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const usageTokens = assistantUsageTotal(messages[i]!);
    if (usageTokens !== undefined) {
      return usageTokens + estimateMessages(messages.slice(i + 1));
    }
  }
  return undefined;
}

export function buildHistoryTokenProfile(
  history: readonly Message[],
  baseOverheadTokens: number,
  estimateBase: (message: Message) => number,
): HistoryTokenProfile {
  const weights = history.map((message) => estimateBase(message));
  const anchors: { index: number; tokens: number }[] = [];
  for (let i = 0; i < history.length; i++) {
    const tokens = assistantUsageTotal(history[i]!);
    if (tokens !== undefined) anchors.push({ index: i, tokens });
  }
  if (anchors.length === 0) {
    return {
      estimateMessage: estimateBase,
      estimateRequest: (messages) => {
        let total = baseOverheadTokens;
        for (const message of messages) total += estimateBase(message);
        return total;
      },
    };
  }

  for (let k = anchors.length - 2; k >= 0; k--) {
    if (anchors[k]!.tokens > anchors[k + 1]!.tokens) {
      anchors[k]!.tokens = anchors[k + 1]!.tokens;
    }
  }

  let prevIndex = -1;
  let prevTokens = baseOverheadTokens;
  for (const { index, tokens } of anchors) {
    let spanEstimate = 0;
    for (let j = prevIndex + 1; j <= index; j++) spanEstimate += weights[j]!;
    const measuredDelta = tokens - prevTokens;
    if (measuredDelta > spanEstimate) {
      distributeExcessTokens(
        weights,
        prevIndex + 1,
        index,
        spanEstimate,
        measuredDelta - spanEstimate,
      );
    }
    prevIndex = index;
    prevTokens = tokens;
  }

  const byMessage = new Map<Message, number>();
  for (let i = 0; i < history.length; i++) byMessage.set(history[i]!, weights[i]!);
  const estimateMessage = (message: Message): number =>
    byMessage.get(message) ?? estimateBase(message);
  return {
    estimateMessage,
    estimateRequest: (messages) => {
      let total = baseOverheadTokens;
      for (const message of messages) total += estimateMessage(message);
      return total;
    },
  };
}

function distributeExcessTokens(
  weights: number[],
  start: number,
  end: number,
  spanEstimate: number,
  excess: number,
): void {
  if (excess <= 0 || start > end) return;
  if (spanEstimate <= 0) {
    weights[end] = (weights[end] ?? 0) + excess;
    return;
  }
  const baseSlice = weights.slice(start, end + 1);
  let distributed = 0;
  for (let j = start; j <= end; j++) {
    const add = Math.floor((excess * baseSlice[j - start]!) / spanEstimate);
    weights[j] = weights[j]! + add;
    distributed += add;
  }
  weights[end] = weights[end]! + (excess - distributed);
}
