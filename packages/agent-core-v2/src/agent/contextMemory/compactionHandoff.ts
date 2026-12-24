import { grandTotal, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import {
  POST_COMPACT_PRESERVED_TAIL_NOTE,
  resolveCompactionRetentionStrategy,
  retainCompactionMessages,
  tokenEstimateFor,
  type CompactionRetentionStrategy,
  type TokenEstimate,
} from './compactionRetention';
import summaryPrefixTemplate from './compaction-summary-prefix.md?raw';
import type { ContextMessage } from './types';

export {
  carryPrefixToolDeclarations,
  findAssistantStepEnd,
  isStepToolExchangeClosed,
} from './toolDeclarations';

export {
  assistantUsageOf,
  assistantUsageTotal,
  buildCompactionContinuationText,
  COMPACTION_CONTINUATION_VARIANT,
  createCompactionContinuationMessage,
  COMPACT_USER_MESSAGE_HEAD_TOKENS,
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  COMPACTION_ELISION_VARIANT,
  COMPACTION_SUFFIX_ELISION_VARIANT,
  COMPACTION_TOOL_RESULT_STUB,
  DEFAULT_MAX_PRESERVED_TAIL_STEPS,
  findLatestAssistantUsageIndex,
  findLatestCommittedAssistantIndex,
  HEAD_TAIL_RETENTION_STRATEGY_ID,
  HEAD_TAIL_V1_RETENTION_STRATEGY_ID,
  HEAD_TAIL_V2_RETENTION_STRATEGY_ID,
  MAX_PRESERVED_TAIL_BUDGET_RATIO,
  MAX_PRESERVED_TAIL_STEP_TOKENS,
  MAX_PRESERVED_TAIL_SUMMARY_RESERVE_RATIO,
  MAX_PRESERVED_TAIL_SUMMARY_RESERVE_TOKENS,
  POST_COMPACT_PRESERVED_TAIL_NOTE,
  buildCompactionElisionText,
  collectCompactableUserMessages,
  compactionUserMessageDisposition,
  createCompactionElisionMessage,
  createCompactionSuffixElisionMessage,
  defaultCompactionRetention,
  defaultTokenEstimate,
  headTailV1Retention,
  isCompactionSummaryMessage,
  isRealUserInput,
  keepThinkingTokenEstimate,
  planCompactionCut,
  resolveCompactionRetentionStrategy,
  selectCompactionUserMessages,
  tokenEstimateFor,
  truncatePendingUserMessage,
  type CompactionCut,
  type CompactionRetentionInput,
  type CompactionRetentionResult,
  type CompactionRetentionStrategy,
  type CompactionUserSelection,
  type PlanCompactionCutOptions,
  type TokenEstimate,
} from './compactionRetention';

export const COMPACTION_SUMMARY_PREFIX = summaryPrefixTemplate.trimEnd();

export interface ContextCompactionShapeInput {
  readonly summary: string;
  readonly legacySummaryMessage?: ContextMessage;
  readonly contextSummary?: string;
  readonly compactedCount: number;
  readonly preservedStepCount?: number;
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
  readonly keepThinking?: boolean;
}

export interface ContextCompactionShape {
  readonly summary: string;
  readonly contextSummary: string;
  readonly compactedCount: number;
  readonly preservedStepCount?: number;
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
  readonly keepThinking?: boolean;
  readonly messages: readonly ContextMessage[];
}

export function buildContextCompactionShape(
  history: readonly ContextMessage[],
  input: ContextCompactionShapeInput,
  estimate?: TokenEstimate,
  retentionStrategy?: CompactionRetentionStrategy,
): ContextCompactionShape {
  const resolvedEstimate = estimate ?? tokenEstimateFor(input.keepThinking);
  if (input.legacyTail === true) {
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
      tokensAfter: input.tokensAfter ?? resolvedEstimate.messages(messages),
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
  const preservedStepCount = input.preservedStepCount ?? 0;
  const { retained, messages } = retainCompactionMessages({
    history: retentionHistory,
    compactedCount: input.compactedCount,
    droppedCount: input.droppedCount,
    preservedStepCount,
    summaryMessage,
    maxTokens: input.postCompactionBudget ?? Number.POSITIVE_INFINITY,
    estimate: resolvedEstimate,
    preserveAssistantUsage: input.anchorInputTokens !== undefined,
    exemptTail,
  }, strategy);
  const originalPostCut = new Set(committed.slice(input.compactedCount));
  const keptUserMessageCount = input.keptUserMessageCount ?? retained.keptUserMessageCount;
  const keptHeadUserMessageCount = input.keptHeadUserMessageCount ?? retained.keptHeadUserMessageCount;
  const appendedInjectionCount = messages.filter(
    (message) => originalPostCut.has(message) && message.origin?.kind === 'injection',
  ).length;
  let anchorInputTokens: number | undefined;
  if (input.anchorInputTokens !== undefined) {
    const anchorIndex = messages.findIndex((message, index) =>
      index > retained.beforeSummary.length && message.role !== 'system',
    );
    const anchor = refreshRetainedAnchor(messages[anchorIndex], input.anchorInputTokens);
    if (anchor !== undefined) {
      messages[anchorIndex] = anchor;
      anchorInputTokens = input.anchorInputTokens;
    }
  }

  return {
    summary: input.summary,
    contextSummary,
    compactedCount: input.compactedCount,
    ...(input.preservedStepCount !== undefined && input.preservedStepCount > 0
      ? { preservedStepCount: input.preservedStepCount }
      : {}),
    tokensBefore: input.tokensBefore,
    keptUserMessageCount,
    keptHeadUserMessageCount,
    appendedInjectionCount,
    droppedCount: input.droppedCount,
    postCompactionBudget: input.postCompactionBudget,
    protectedTailStart: input.protectedTailStart,
    retentionStrategy: input.retentionStrategy,
    ...(input.keepThinking === true ? { keepThinking: true } : {}),
    tokensAfter: input.tokensAfter ?? projectCompactedTokens(messages, resolvedEstimate),
    ...(anchorInputTokens === undefined ? {} : { anchorInputTokens }),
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
