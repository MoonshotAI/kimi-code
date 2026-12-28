import { createUserMessage, type Message, type UserMessage } from '@moonshot-ai/core/llm/message';
import { grandTotal, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import {
  defaultTokenEstimate,
  isRealUserInput,
  resolveCompactionRetentionStrategy,
  type CompactionRetentionStrategy,
  type TokenEstimate,
} from './compactionRetention';
import summaryPrefixTemplate from './compaction-summary-prefix.md?raw';
import type { PromptOrigin } from './types';

export {
  COMPACT_USER_MESSAGE_HEAD_TOKENS,
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  COMPACTION_ELISION_VARIANT,
  COMPACTION_SUFFIX_ELISION_VARIANT,
  HEAD_TAIL_RETENTION_STRATEGY_ID,
  buildCompactionElisionText,
  collectCompactableUserMessages,
  compactionUserMessageDisposition,
  createCompactionElisionMessage,
  createCompactionSuffixElisionMessage,
  defaultCompactionRetention,
  defaultTokenEstimate,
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
export const COMPACTION_CONTINUATION_VARIANT = 'compaction_continuation';

export interface ContextCompactionShapeInput {
  readonly summary: string;
  readonly legacySummaryMessage?: Message;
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
  readonly messages: readonly Message[];
}

export function buildContextCompactionShape(
  history: readonly Message[],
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
  const suffix = [...retained.afterSummary, ...exemptTail];
  const keptUserMessageCount = input.keptUserMessageCount ?? retained.keptUserMessageCount;
  const keptHeadUserMessageCount = input.keptHeadUserMessageCount ?? retained.keptHeadUserMessageCount;
  const appendedInjectionCount = suffix.filter(
    (message) => (message.attributes?.origin as PromptOrigin | undefined)?.kind === 'injection',
  ).length;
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
    const anchor = refreshRetainedAnchor(suffix[0], input.anchorInputTokens);
    const retainedSuffix = anchor === undefined ? suffix : [anchor, ...suffix.slice(1)];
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
  history: readonly Message[],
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
  messages: readonly Message[],
  estimate: TokenEstimate,
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const usage = assistantUsageOf(messages[i]!);
    if (usage === undefined) continue;
    const total = grandTotal(usage);
    if (!Number.isFinite(total) || total <= 0) continue;
    return total + estimate.messages(messages.slice(i + 1));
  }
  return estimate.messages(messages);
}

function isAssistantPlaceholder(message: Message): boolean {
  return message.role === 'assistant' && message.attributes?.partial === true &&
    message.content.length === 0 && message.toolCalls.length === 0;
}

function refreshRetainedAnchor(
  message: Message | undefined,
  inputTokens: number,
): Message | undefined {
  if (message?.role !== 'assistant') return undefined;
  const currentUsage = assistantUsageOf(message);
  if (currentUsage === undefined) return undefined;
  const usage: TokenUsage = {
    inputOther: inputTokens,
    output: currentUsage.output,
    inputCacheCreation: 0,
    source: usageSourceOf(currentUsage) === 'estimated' ? 'estimated' : 'partial',
  };
  return { ...message, attributes: { ...message.attributes, usage } };
}

function assistantUsageOf(message: Message): TokenUsage | undefined {
  if (message.role !== 'assistant') return undefined;
  return message.attributes?.usage;
}

function withContinuationReminder(suffix: readonly Message[]): Message[] {
  const lateStart = suffix.findLastIndex((message) => message.role !== 'user') + 1;
  const exchange = suffix.slice(0, lateStart);
  const late = suffix.slice(lateStart);
  if (late.some(isRealUserInput)) return [...suffix];
  if (!isToolExchangeClosed(exchange)) return [...suffix];
  return [...exchange, createCompactionContinuationMessage(), ...late];
}

function isToolExchangeClosed(messages: readonly Message[]): boolean {
  const index = messages.findLastIndex((message) => message.role === 'assistant');
  const assistant = messages[index];
  if (assistant?.role !== 'assistant') return true;
  const answered = messages.slice(index + 1).filter((message) => message.role === 'tool').length;
  return assistant.toolCalls.length <= answered;
}

export function buildCompactionSummaryText(summary: string): string {
  const suffix = summary.trim();
  return `${COMPACTION_SUMMARY_PREFIX}\n${suffix.length > 0 ? suffix : '(no summary available)'}`;
}

export function createCompactionSummaryMessage(text: string): UserMessage {
  return createUserMessage(text, { origin: { kind: 'compaction_summary' } });
}

export function createCompactionContinuationMessage(): UserMessage {
  return createUserMessage(
    buildCompactionContinuationText(),
    { origin: { kind: 'injection', variant: COMPACTION_CONTINUATION_VARIANT } as PromptOrigin },
  );
}

export function buildCompactionContinuationText(): string {
  return wrapSystemReminder(
    'Context compaction is complete — continue the work that was in progress when it began.',
  );
}

export function buildCompactionLiveSuffixNoteText(): string {
  return wrapSystemReminder(
    'The messages immediately following this summary executed while the summary was being prepared in the background and are not reflected above. Treat them as already completed steps that happened after the summary cutoff — do not repeat actions they already performed.',
  );
}

function usesLegacyTailShape(input: ContextCompactionShapeInput): boolean {
  return input.legacyTail === true;
}
