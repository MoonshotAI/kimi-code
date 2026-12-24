import { grandTotal, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import {
  defaultTokenEstimate,
  HEAD_TAIL_V1_RETENTION_STRATEGY_ID,
  isRealUserInput,
  resolveCompactionRetentionStrategy,
  type CompactionRetentionStrategy,
  type TokenEstimate,
} from './compactionRetention';
import summaryPrefixTemplate from './compaction-summary-prefix.md?raw';
import type { ContextMessage } from './types';

export {
  COMPACT_USER_MESSAGE_HEAD_TOKENS,
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  COMPACTION_ELISION_VARIANT,
  COMPACTION_SUFFIX_ELISION_VARIANT,
  HEAD_TAIL_RETENTION_STRATEGY_ID,
  HEAD_TAIL_V1_RETENTION_STRATEGY_ID,
  buildCompactionElisionText,
  carryPrefixToolDeclarations,
  collectCompactableUserMessages,
  compactionUserMessageDisposition,
  createCompactionElisionMessage,
  createCompactionSuffixElisionMessage,
  defaultCompactionRetention,
  defaultTokenEstimate,
  headTailV1Retention,
  isCompactionSummaryMessage,
  isRealUserInput,
  resolveCompactionRetentionStrategy,
  selectCompactionUserMessages,
  truncatePendingUserMessage,
  type CompactionRetentionInput,
  type CompactionRetentionResult,
  type CompactionRetentionStrategy,
  type CompactionUserSelection,
  type TokenEstimate,
} from './compactionRetention';

export const COMPACTION_SUMMARY_PREFIX = summaryPrefixTemplate.trimEnd();
export const POST_COMPACT_PRESERVED_TAIL_NOTE =
  'The messages after this summary are the most recent step from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them.';
export const COMPACTION_CONTINUATION_VARIANT = 'compaction_continuation';

export interface ContextCompactionShapeInput {
  readonly summary: string;
  readonly legacySummaryMessage?: ContextMessage;
  readonly contextSummary?: string;
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly tokensAfter?: number;
  readonly anchorInputTokens?: number;
  readonly keptUserMessageCount?: number;
  readonly keptHeadUserMessageCount?: number;
  readonly droppedCount?: number;
  readonly legacyTail?: boolean;
  readonly postCompactionBudget?: number;
  readonly protectedTailStart?: number;
  readonly retentionStrategy?: string;
}

export interface ContextCompactionShape {
  readonly summary: string;
  readonly contextSummary: string;
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly anchorInputTokens?: number;
  readonly keptUserMessageCount: number;
  readonly keptHeadUserMessageCount?: number;
  readonly appendedInjectionCount: number;
  readonly droppedCount?: number;
  readonly postCompactionBudget?: number;
  readonly protectedTailStart?: number;
  readonly retentionStrategy?: string;
  readonly messages: readonly ContextMessage[];
}

export function buildContextCompactionShape(
  history: readonly ContextMessage[],
  input: ContextCompactionShapeInput,
  estimate: TokenEstimate = defaultTokenEstimate,
  retentionStrategy?: CompactionRetentionStrategy,
): ContextCompactionShape {
  if (usesLegacyTailShape(input)) {
    const contextSummary = input.contextSummary ?? input.summary;
    const messages = [
      input.legacySummaryMessage ?? createCompactionSummaryMessage(contextSummary),
      ...history.slice(input.compactedCount),
    ];
    return {
      summary: input.summary,
      contextSummary,
      compactedCount: input.compactedCount,
      tokensBefore: input.tokensBefore,
      tokensAfter: input.tokensAfter ?? estimate.messages(messages),
      keptUserMessageCount: 0,
      appendedInjectionCount: 0,
      droppedCount: input.droppedCount,
      messages,
    };
  }

  const committed = history.filter((message) => !isAssistantPlaceholder(message));
  const protectedStart = Math.min(
    Math.max(input.protectedTailStart ?? committed.length, input.compactedCount),
    committed.length,
  );
  const retentionHistory = committed.slice(0, protectedStart);
  const exemptTail = committed.slice(protectedStart);
  const contextSummary = input.contextSummary ?? input.summary;
  const summaryMessage = createCompactionSummaryMessage(contextSummary);
  const strategy = retentionStrategy ?? resolveCompactionRetentionStrategy(input.retentionStrategy);
  const retained = strategy.retain({
    history: retentionHistory,
    compactedCount: input.compactedCount,
    droppedCount: input.droppedCount,
    summaryMessage,
    maxTokens: input.postCompactionBudget ?? Number.POSITIVE_INFINITY,
    estimate,
  });
  const isFrozenV1 = strategy.id === HEAD_TAIL_V1_RETENTION_STRATEGY_ID;
  const afterSummary = isFrozenV1
    ? retained.afterSummary
    : retained.afterSummary.map((message) => {
        const withoutUsage =
          input.anchorInputTokens === undefined ? clearRetainedAssistantUsage(message) : message;
        return stripRetainedAssistantThinkingSignatures(withoutUsage);
      });
  const suffix = [...afterSummary, ...exemptTail];
  const keptUserMessageCount = input.keptUserMessageCount ?? retained.keptUserMessageCount;
  const keptHeadUserMessageCount = input.keptHeadUserMessageCount ?? retained.keptHeadUserMessageCount;
  const appendedInjectionCount = suffix.filter((message) => message.origin?.kind === 'injection').length;
  const shared = {
    summary: input.summary,
    contextSummary,
    compactedCount: input.compactedCount,
    tokensBefore: input.tokensBefore,
    keptUserMessageCount,
    keptHeadUserMessageCount,
    appendedInjectionCount,
    droppedCount: input.droppedCount,
    postCompactionBudget: input.postCompactionBudget,
    protectedTailStart: input.protectedTailStart,
    retentionStrategy: input.retentionStrategy,
  };

  if (input.anchorInputTokens !== undefined) {
    const anchorIndex = suffix.findIndex((message) => message.role !== 'system');
    const anchor = anchorIndex >= 0
      ? refreshRetainedAnchor(suffix[anchorIndex], input.anchorInputTokens)
      : undefined;
    const retainedSuffix = anchor === undefined
      ? suffix
      : [...suffix.slice(0, anchorIndex), anchor, ...suffix.slice(anchorIndex + 1)];
    const messages = [...retained.beforeSummary, summaryMessage, ...withContinuationReminder(retainedSuffix)];
    return {
      ...shared,
      tokensAfter: input.tokensAfter ?? projectCompactedTokens(messages, estimate),
      ...(anchor === undefined ? {} : { anchorInputTokens: input.anchorInputTokens }),
      messages,
    };
  }

  const messages = [...retained.beforeSummary, summaryMessage, ...withContinuationReminder(suffix)];
  return {
    ...shared,
    tokensAfter: input.tokensAfter ?? projectCompactedTokens(messages, estimate),
    messages,
  };
}

export function compactionProtectedTailStart(
  history: readonly ContextMessage[],
  originalLength: number,
): number {
  let count = 0;
  const limit = Math.min(Math.max(originalLength, 0), history.length);
  for (let index = 0; index < limit; index++) {
    if (!isAssistantPlaceholder(history[index]!)) count += 1;
  }
  return count;
}

function projectCompactedTokens(
  messages: readonly ContextMessage[],
  estimate: TokenEstimate,
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== 'assistant' || message.usage === undefined) continue;
    const total = grandTotal(message.usage);
    if (!Number.isFinite(total) || total <= 0) continue;
    return total + estimate.messages(messages.slice(i + 1));
  }
  return estimate.messages(messages);
}

function isAssistantPlaceholder(message: ContextMessage): boolean {
  return message.role === 'assistant' && message.partial === true &&
    message.content.length === 0 && message.toolCalls.length === 0;
}

function refreshRetainedAnchor(
  message: ContextMessage | undefined,
  inputTokens: number,
): ContextMessage | undefined {
  if (message?.role !== 'assistant' || message.usage === undefined) return undefined;
  const usage: TokenUsage = {
    inputOther: inputTokens,
    output: message.usage.output,
    inputCacheCreation: 0,
    source: usageSourceOf(message.usage) === 'estimated' ? 'estimated' : 'partial',
  };
  return { ...message, usage };
}

function withContinuationReminder(suffix: readonly ContextMessage[]): ContextMessage[] {
  const lateStart = suffix.findLastIndex((message) => message.role !== 'user') + 1;
  const exchange = suffix.slice(0, lateStart);
  const late = suffix.slice(lateStart);
  if (late.some(isRealUserInput)) return [...suffix];
  if (!isToolExchangeClosed(exchange)) return [...suffix];
  return [...exchange, createCompactionContinuationMessage(), ...late];
}

function isToolExchangeClosed(messages: readonly ContextMessage[]): boolean {
  const index = messages.findLastIndex((message) => message.role === 'assistant');
  const assistant = messages[index];
  if (assistant?.role !== 'assistant') return true;
  const answered = messages.slice(index + 1).filter((message) => message.role === 'tool').length;
  return assistant.toolCalls.length <= answered;
}

function clearRetainedAssistantUsage(message: ContextMessage): ContextMessage {
  if (message.role !== 'assistant' || message.usage === undefined) return message;
  const { usage: _usage, ...rest } = message;
  return rest;
}

function stripRetainedAssistantThinkingSignatures(message: ContextMessage): ContextMessage {
  if (
    message.role !== 'assistant' ||
    !message.content.some(
      (part) => part.type === 'think' && (part.encrypted !== undefined || part.redacted === true),
    )
  ) {
    return message;
  }
  const content: ContextMessage['content'] = [];
  for (const part of message.content) {
    if (part.type !== 'think' || (part.encrypted === undefined && part.redacted !== true)) {
      content.push(part);
      continue;
    }
    if (part.redacted === true || part.think.trim().length === 0) {
      continue;
    }
    const { encrypted: _encrypted, redacted: _redacted, ...unsigned } = part;
    content.push(unsigned);
  }
  return { ...message, content };
}

export function buildCompactionSummaryText(
  summary: string,
  options?: { readonly hasPreservedTail?: boolean },
): string {
  const suffix = summary.trim();
  const base = `${COMPACTION_SUMMARY_PREFIX}\n${suffix.length > 0 ? suffix : '(no summary available)'}`;
  return options?.hasPreservedTail === true
    ? `${base}\n\n${POST_COMPACT_PRESERVED_TAIL_NOTE}`
    : base;
}

export function createCompactionSummaryMessage(text: string): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    origin: { kind: 'compaction_summary' },
  };
}

export function createCompactionContinuationMessage(): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text: buildCompactionContinuationText() }],
    origin: { kind: 'injection', variant: COMPACTION_CONTINUATION_VARIANT },
  };
}

export function buildCompactionContinuationText(): string {
  return wrapSystemReminder(
    'Context compaction is complete — continue the work that was in progress when it began.',
  );
}

function usesLegacyTailShape(input: ContextCompactionShapeInput): boolean {
  return input.legacyTail === true;
}
