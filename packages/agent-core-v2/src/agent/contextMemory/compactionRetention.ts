import {
  estimateMessagesTokens as estimateTokensForMessages,
  estimateMessageTokens as estimateTokensForMessage,
  estimateTextTokens as estimateTokens,
  truncateTextToTokens,
  USER_TOOL_MESSAGE_ENVELOPE_TOKENS,
} from '@moonshot-ai/core/llm/context-usage';
import {
  createToolMessage,
  isMediaPart,
  mediaKindOfPart,
  mediaPlaceholderText,
  stripPrefixBoundSignatures,
  type ContentPart,
  type Message,
  type ToolMessage,
} from '@moonshot-ai/core/llm/message';
import { isSkillActivationPart } from '@moonshot-ai/core/llm/origin';
import { grandTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { ErrorCodes, Error2 } from '#/errors';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { isUserPromptSubmitHookPart } from './hookParts';
import {
  carryPrefixToolDeclarations,
  isDynamicToolSchemaMessage,
} from './toolDeclarations';
import type { ContextMessage, PromptOrigin } from './types';

export const COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000;
export const COMPACT_USER_MESSAGE_HEAD_TOKENS = 2_000;
export const COMPACTION_CONTINUATION_VARIANT = 'compaction_continuation';
export const COMPACTION_ELISION_VARIANT = 'compaction_elision';
export const COMPACTION_SUFFIX_ELISION_VARIANT = 'compaction_suffix_elision';
export const HEAD_TAIL_V1_RETENTION_STRATEGY_ID = 'head-tail-v1';
export const HEAD_TAIL_V2_RETENTION_STRATEGY_ID = 'head-tail-v2';
export const HEAD_TAIL_RETENTION_STRATEGY_ID = HEAD_TAIL_V2_RETENTION_STRATEGY_ID;
export const POST_COMPACT_PRESERVED_TAIL_NOTE =
  'The messages after this summary are the most recent step from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them.';
export const COMPACTION_TOOL_RESULT_STUB = '[Tool result omitted for compaction]';
export const DEFAULT_MAX_PRESERVED_TAIL_STEPS = 1;
export const MAX_PRESERVED_TAIL_STEP_TOKENS = 15_000;
export const MAX_PRESERVED_TAIL_SUMMARY_RESERVE_TOKENS = 4_096;

const MAX_PRESERVED_TAIL_BUDGET_RATIO = 0.2;
const MAX_PRESERVED_TAIL_SUMMARY_RESERVE_RATIO = 0.25;
const COMPACT_USER_MESSAGE_TAIL_TOKENS = COMPACT_USER_MESSAGE_MAX_TOKENS - COMPACT_USER_MESSAGE_HEAD_TOKENS;
const MIN_TRUNCATED_INPUT_BUDGET_TOKENS = 192;
const TRUNCATION_NOTICE_SLACK_TOKENS = 256;

export interface TokenEstimate {
  readonly text: (text: string) => number;
  readonly message: (message: ContextMessage) => number;
  readonly messages: (messages: readonly ContextMessage[]) => number;
}

export const defaultTokenEstimate: TokenEstimate = {
  text: estimateTokens,
  message: estimateTokensForMessage,
  messages: estimateTokensForMessages,
};

const keepThinkingTokenEstimate: TokenEstimate = {
  text: estimateTokens,
  message: (message) => estimateTokensForMessage(message, { keepThinking: true }),
  messages: (messages) => estimateTokensForMessages(messages, { keepThinking: true }),
};

export function tokenEstimateFor(keepThinking?: boolean): TokenEstimate {
  return keepThinking === true ? keepThinkingTokenEstimate : defaultTokenEstimate;
}

export interface PlanCompactionCutOptions {
  readonly maxPreservedSteps?: number;
  readonly postCompactionBudget?: number;
  readonly estimateMessage?: (message: Message) => number;
  readonly hasDanglingToolCalls?: boolean;
  readonly strategy?: CompactionRetentionStrategy;
}

export interface CompactionCut {
  readonly anchorIndex: number;
  readonly latestUsageIndex: number;
  readonly summaryPrefix: readonly ContextMessage[];
  readonly toolStubs: readonly ToolMessage[];
  readonly compactedCount: number;
  readonly preservedStepCount: number;
}

export interface CompactionUserSelection<T> {
  readonly head: T[];
  readonly tail: T[];
  readonly elided: boolean;
  readonly omittedTokens: number;
}

export interface CompactionRetentionInput {
  readonly history: readonly ContextMessage[];
  readonly compactedCount: number;
  readonly droppedCount?: number;
  readonly preservedStepCount?: number;
  readonly summaryMessage: ContextMessage;
  readonly maxTokens: number;
  readonly estimate: TokenEstimate;
  readonly preserveAssistantUsage?: boolean;
  readonly exemptTail?: readonly ContextMessage[];
}

export interface CompactionRetentionResult {
  readonly beforeSummary: readonly ContextMessage[];
  readonly afterSummary: readonly ContextMessage[];
  readonly keptUserMessageCount: number;
  readonly keptHeadUserMessageCount?: number;
  readonly suffixVerbatim?: boolean;
}

export interface CompactionRetentionStrategy {
  readonly id: string;
  retain(input: CompactionRetentionInput): CompactionRetentionResult;
}

interface MessageSpan<T = ContextMessage> {
  readonly messages: T[];
  readonly usedTokens: number;
  readonly omittedTokens: number;
  readonly omittedCount: number;
}

interface SuffixUnit {
  readonly start: number;
  readonly messages: readonly ContextMessage[];
  readonly tokens: number;
  readonly hasAssistantOrTool: boolean;
  readonly isRealUser: boolean;
}

export const defaultCompactionRetention: CompactionRetentionStrategy = {
  id: HEAD_TAIL_RETENTION_STRATEGY_ID,
  retain: retainHeadTailV2,
};

export const headTailV1Retention: CompactionRetentionStrategy = {
  id: HEAD_TAIL_V1_RETENTION_STRATEGY_ID,
  retain: retainHeadTailV1,
};

const legacyUnversionedRetention: CompactionRetentionStrategy = {
  id: 'legacy-unversioned',
  retain(input) {
    const selection = selectLegacyTruncatedUserMessages(
      collectCompactableUserMessages(input.history.slice(0, input.compactedCount)),
      COMPACT_USER_MESSAGE_MAX_TOKENS,
      COMPACT_USER_MESSAGE_HEAD_TOKENS,
      input.estimate.message,
    );
    const elision = selection.elided ? createCompactionElisionMessage(selection.omittedTokens) : undefined;
    return {
      beforeSummary: elision === undefined
        ? [...selection.head, ...selection.tail]
        : [...selection.head, elision, ...selection.tail],
      afterSummary: input.history.slice(input.compactedCount),
      keptUserMessageCount: selection.head.length + selection.tail.length,
      keptHeadUserMessageCount: selection.elided ? selection.head.length : undefined,
    };
  },
};

export function resolveCompactionRetentionStrategy(id?: string): CompactionRetentionStrategy {
  if (id === HEAD_TAIL_RETENTION_STRATEGY_ID) return defaultCompactionRetention;
  if (id === HEAD_TAIL_V1_RETENTION_STRATEGY_ID) return headTailV1Retention;
  if (id === undefined) return legacyUnversionedRetention;
  throw new Error2(ErrorCodes.STORAGE_DECODE_FAILED, `Unknown compaction retention strategy: ${id}`, {
    details: { retentionStrategy: id },
  });
}

function retainHeadTailV1(input: CompactionRetentionInput): CompactionRetentionResult {
  const prefix = input.history.slice(0, input.compactedCount);
  const suffix = dropLeadingToolResults(input.history.slice(input.compactedCount));
  const droppedCount = Math.min(Math.max(input.droppedCount ?? 0, 0), prefix.length);
  const summaryTokens = input.estimate.message(input.summaryMessage);
  const available = Number.isFinite(input.maxTokens)
    ? Math.max(0, input.maxTokens - summaryTokens)
    : Number.POSITIVE_INFINITY;

  if (droppedCount === 0 && available >= COMPACT_USER_MESSAGE_MAX_TOKENS + input.estimate.messages(suffix)) {
    const selection = selectCompactionUserMessages(
      collectCompactableUserMessages(prefix),
      COMPACT_USER_MESSAGE_MAX_TOKENS,
      COMPACT_USER_MESSAGE_HEAD_TOKENS,
      input.estimate.message,
    );
    return {
      beforeSummary: withUserElision(selection, false),
      afterSummary: suffix,
      keptUserMessageCount: selection.head.length + selection.tail.length,
      keptHeadUserMessageCount: selection.elided ? selection.head.length : undefined,
    };
  }

  const unsummarized = takeUnsummarizedLeadingMessages(
    collectCompactableUserMessages(prefix.slice(0, droppedCount)),
    available,
    input.estimate.message,
  );
  const summarizedUsers = collectCompactableUserMessages(prefix.slice(droppedCount));
  const firstUser = droppedCount === 0 ? summarizedUsers[0] : undefined;
  const laterUsers = firstUser === undefined ? summarizedUsers : summarizedUsers.slice(1);
  const firstUserTokens = firstUser === undefined ? 0 : input.estimate.message(firstUser);
  const head = takePinnedLeadingMessages(
    laterUsers,
    available - unsummarized.usedTokens - firstUserTokens,
    input.estimate.message,
  );
  const headMessages = firstUser === undefined ? head.messages : [firstUser, ...head.messages];
  const headUsedTokens = firstUserTokens + head.usedTokens;
  const suffixSpan = retainSuffixMessagesV1(
    suffix,
    Math.max(0, available - unsummarized.usedTokens - headUsedTokens),
    input.estimate,
  );
  const tail = takeTrailingMessages(
    laterUsers.slice(head.messages.length),
    Math.min(
      COMPACT_USER_MESSAGE_TAIL_TOKENS,
      Math.max(0, available - unsummarized.usedTokens - headUsedTokens - suffixSpan.usedTokens),
    ),
    input.estimate.message,
  );

  const summarizedTotal = sumTokens(summarizedUsers, input.estimate.message);
  const omittedSummarizedTokens = Math.max(0, summarizedTotal - headUsedTokens - tail.usedTokens);
  const omittedCount = unsummarized.omittedCount +
    (laterUsers.length - head.messages.length - tail.messages.length);
  const selection: CompactionUserSelection<ContextMessage> = {
    head: [...unsummarized.messages, ...headMessages],
    tail: tail.messages,
    elided: omittedCount > 0 || unsummarized.omittedTokens + omittedSummarizedTokens > 0,
    omittedTokens: unsummarized.omittedTokens + omittedSummarizedTokens,
  };
  return {
    beforeSummary: withUserElision(selection, unsummarized.omittedCount > 0),
    afterSummary: suffixSpan.messages,
    keptUserMessageCount: selection.head.length + selection.tail.length,
    keptHeadUserMessageCount: selection.elided ? selection.head.length : undefined,
  };
}

function normalizeRetainedAssistantV2(
  message: ContextMessage,
  preserveUsage: boolean,
): ContextMessage {
  if (message.role !== 'assistant') return message;
  let normalized = message;
  if (!preserveUsage && normalized.usage !== undefined) {
    const { usage: _usage, ...rest } = normalized;
    normalized = rest;
  }
  return stripPrefixBoundSignatures(normalized);
}

interface SuffixRetentionSpan {
  readonly messages: readonly ContextMessage[];
  readonly usedTokens: number;
  readonly verbatim: boolean;
}

function retainHeadTailV2(input: CompactionRetentionInput): CompactionRetentionResult {
  const prefix = input.history.slice(0, input.compactedCount);
  const preserveUsage = input.preserveAssistantUsage === true;
  const suffix = dropLeadingToolResults(input.history.slice(input.compactedCount))
    .filter((message) => message.origin?.kind !== 'injection' || message.origin.variant !== COMPACTION_CONTINUATION_VARIANT)
    .map((message) => normalizeRetainedAssistantV2(message, preserveUsage));
  const fullSuffix = prependCarriedToolDeclarations(prefix, suffix);
  const droppedCount = Math.min(Math.max(input.droppedCount ?? 0, 0), prefix.length);
  const { estimate, maxTokens } = input;
  const continuationTokens = continuationIndex([...suffix, ...(input.exemptTail ?? [])]) < 0
    ? 0
    : estimate.message(createCompactionContinuationMessage());
  const available = Math.max(0, maxTokens - estimate.message(input.summaryMessage) - continuationTokens);
  const fullSuffixTokens = estimate.messages(fullSuffix);
  const preserveLeadingExchange = (input.preservedStepCount ?? 0) > 0;

  if (droppedCount === 0 && available >= COMPACT_USER_MESSAGE_MAX_TOKENS + fullSuffixTokens) {
    const selection = selectCompactionUserMessages(
      collectCompactableUserMessages(prefix),
      COMPACT_USER_MESSAGE_MAX_TOKENS,
      COMPACT_USER_MESSAGE_HEAD_TOKENS,
      input.estimate.message,
    );
    const beforeSummary = withUserElision(selection, false);
    if (estimate.messages(beforeSummary) + fullSuffixTokens <= available) {
      return {
        beforeSummary,
        afterSummary: fullSuffix,
        keptUserMessageCount: selection.head.length + selection.tail.length,
        keptHeadUserMessageCount: selection.elided ? selection.head.length : undefined,
        suffixVerbatim: true,
      };
    }
  }

  const unsummarized = takeUnsummarizedLeadingMessages(
    collectCompactableUserMessages(prefix.slice(0, droppedCount)),
    available,
    estimate.message,
  );
  const summarizedUsers = collectCompactableUserMessages(prefix.slice(droppedCount));
  const firstUser = droppedCount === 0 ? summarizedUsers[0] : undefined;
  const laterUsers = firstUser === undefined ? summarizedUsers : summarizedUsers.slice(1);
  const firstUserTokens = firstUser === undefined ? 0 : estimate.message(firstUser);
  const summarizedTotal = sumTokens(summarizedUsers, estimate.message);
  const remaining = available - unsummarized.usedTokens - firstUserTokens;
  const laterTokens = summarizedTotal - firstUserTokens;
  const needsElision = unsummarized.omittedCount > 0 ||
    (laterUsers.length > 0 && laterTokens + fullSuffixTokens > remaining);
  const elisionTokens = needsElision
    ? estimate.message(createCompactionElisionMessage(unsummarized.omittedTokens + laterTokens, {
      hasHead: unsummarized.messages.length > 0 || firstUser !== undefined,
      droppedBeforeSummary: unsummarized.omittedCount > 0,
    }))
    : 0;
  let head: MessageSpan;
  let suffixSpan: SuffixRetentionSpan;
  if (preserveLeadingExchange) {
    const suffixBudget = Math.max(0, remaining - elisionTokens);
    suffixSpan = fullSuffixTokens <= suffixBudget
      ? { messages: fullSuffix, usedTokens: fullSuffixTokens, verbatim: true }
      : trimSuffixMessagesV2(suffix, suffixBudget, estimate, prefix, true);
    const userBudget = Math.max(0, remaining - elisionTokens - suffixSpan.usedTokens);
    head = takeLeadingMessages(
      laterUsers,
      Math.min(COMPACT_USER_MESSAGE_HEAD_TOKENS, userBudget),
      estimate.message,
    );
  } else {
    head = takePinnedLeadingMessages(laterUsers, remaining, estimate.message);
    const suffixBudget = Math.max(0, remaining - elisionTokens - head.usedTokens);
    suffixSpan = fullSuffixTokens <= suffixBudget
      ? { messages: fullSuffix, usedTokens: fullSuffixTokens, verbatim: true }
      : trimSuffixMessagesV2(suffix, suffixBudget, estimate, prefix, false);
  }
  const headMessages = firstUser === undefined ? head.messages : [firstUser, ...head.messages];
  const headUsedTokens = firstUserTokens + head.usedTokens;
  const tailBudget = Math.max(0, remaining - elisionTokens - head.usedTokens - suffixSpan.usedTokens);
  const tail = takeTrailingMessages(
    laterUsers.slice(head.messages.length),
    Math.min(COMPACT_USER_MESSAGE_TAIL_TOKENS, tailBudget),
    estimate.message,
  );

  const omittedSummarizedTokens = Math.max(0, summarizedTotal - headUsedTokens - tail.usedTokens);
  const omittedCount = unsummarized.omittedCount +
    (laterUsers.length - head.messages.length - tail.messages.length);
  const selection: CompactionUserSelection<ContextMessage> = {
    head: [...unsummarized.messages, ...headMessages],
    tail: tail.messages,
    elided: omittedCount > 0 || unsummarized.omittedTokens + omittedSummarizedTokens > 0,
    omittedTokens: unsummarized.omittedTokens + omittedSummarizedTokens,
  };
  const beforeSummary = withUserElision(selection, unsummarized.omittedCount > 0);
  return {
    beforeSummary,
    afterSummary: suffixSpan.messages,
    keptUserMessageCount: selection.head.length + selection.tail.length,
    keptHeadUserMessageCount: selection.elided ? selection.head.length : undefined,
    suffixVerbatim: suffixSpan.verbatim,
  };
}

function withUserElision(
  selection: CompactionUserSelection<ContextMessage>,
  droppedBeforeSummary: boolean,
): ContextMessage[] {
  if (!selection.elided) return [...selection.head, ...selection.tail];
  const elision = createCompactionElisionMessage(selection.omittedTokens, {
    hasHead: selection.head.length > 0,
    droppedBeforeSummary,
  });
  return [...selection.head, elision, ...selection.tail];
}

export function selectCompactionUserMessages<T extends ContextMessage>(
  messages: readonly T[],
  maxTokens: number = COMPACT_USER_MESSAGE_MAX_TOKENS,
  headTokens: number = COMPACT_USER_MESSAGE_HEAD_TOKENS,
  estimateMessage: (message: T) => number = estimateTokensForMessage,
): CompactionUserSelection<T> {
  const [first, ...rest] = messages;
  if (first === undefined) {
    return { head: [], tail: [], elided: false, omittedTokens: 0 };
  }
  const restTotal = sumTokens(rest, estimateMessage);
  if (restTotal <= maxTokens) {
    return { head: [], tail: [first, ...rest], elided: false, omittedTokens: 0 };
  }
  const restHead = takeLeadingMessages(rest, Math.min(Math.max(headTokens, 0), maxTokens), estimateMessage);
  const tail = takeTrailingMessages(
    rest.slice(restHead.messages.length),
    Math.max(0, maxTokens - restHead.usedTokens),
    estimateMessage,
  );
  return {
    head: [first, ...restHead.messages],
    tail: tail.messages,
    elided: true,
    omittedTokens: Math.max(0, restTotal - restHead.usedTokens - tail.usedTokens),
  };
}

function takeLeadingMessages<T extends ContextMessage>(
  messages: readonly T[],
  budget: number,
  estimateMessage: (message: T) => number,
): MessageSpan<T> {
  const kept: T[] = [];
  let usedTokens = 0;
  let index = 0;
  for (; index < messages.length; index++) {
    const tokens = estimateMessage(messages[index]!);
    if (tokens > budget - usedTokens) break;
    kept.push(messages[index]!);
    usedTokens += tokens;
  }
  return {
    messages: kept,
    usedTokens,
    omittedTokens: sumTokens(messages.slice(index), estimateMessage),
    omittedCount: messages.length - index,
  };
}

function takeUnsummarizedLeadingMessages(
  users: readonly ContextMessage[],
  available: number,
  estimateMessage: (message: ContextMessage) => number,
): MessageSpan {
  const first = users[0];
  if (first === undefined) return { messages: [], usedTokens: 0, omittedTokens: 0, omittedCount: 0 };
  const firstTokens = estimateMessage(first);
  const budget = firstTokens <= COMPACT_USER_MESSAGE_HEAD_TOKENS
    ? Math.max(available, firstTokens)
    : available;
  return takeLeadingMessages(users, budget, estimateMessage);
}

function takePinnedLeadingMessages(
  users: readonly ContextMessage[],
  budget: number,
  estimateMessage: (message: ContextMessage) => number,
): MessageSpan {
  const first = users[0];
  if (first === undefined) return { messages: [], usedTokens: 0, omittedTokens: 0, omittedCount: 0 };
  const firstTokens = estimateMessage(first);
  if (firstTokens > COMPACT_USER_MESSAGE_HEAD_TOKENS) {
    return {
      messages: [],
      usedTokens: 0,
      omittedTokens: sumTokens(users, estimateMessage),
      omittedCount: users.length,
    };
  }
  return takeLeadingMessages(
    users,
    Math.min(COMPACT_USER_MESSAGE_HEAD_TOKENS, Math.max(budget, firstTokens)),
    estimateMessage,
  );
}

function takeTrailingMessages<T extends ContextMessage>(
  messages: readonly T[],
  budget: number,
  estimateMessage: (message: T) => number,
): MessageSpan<T> {
  const kept: T[] = [];
  let usedTokens = 0;
  let index = messages.length - 1;
  for (; index >= 0; index--) {
    const tokens = estimateMessage(messages[index]!);
    if (tokens > budget - usedTokens) break;
    kept.push(messages[index]!);
    usedTokens += tokens;
  }
  kept.reverse();
  return {
    messages: kept,
    usedTokens,
    omittedTokens: sumTokens(messages.slice(0, index + 1), estimateMessage),
    omittedCount: index + 1,
  };
}

function retainSuffixMessagesV1(
  suffix: readonly ContextMessage[],
  budget: number,
  estimate: TokenEstimate,
): MessageSpan {
  if (suffix.length === 0) return { messages: [], usedTokens: 0, omittedTokens: 0, omittedCount: 0 };
  if (estimate.messages(suffix) <= budget) {
    return { messages: [...suffix], usedTokens: estimate.messages(suffix), omittedTokens: 0, omittedCount: 0 };
  }

  const units = groupSuffixUnits(suffix, estimate.messages, false);
  let trailingStart = units.length;
  while (trailingStart > 0 && !units[trailingStart - 1]!.hasAssistantOrTool) trailingStart -= 1;
  const trailing = units.slice(trailingStart);
  const primaryIndex = trailing.findLastIndex((unit) => unit.isRealUser);
  const primaryUnitIndex = primaryIndex >= 0 ? trailingStart + primaryIndex : -1;
  const order = [
    ...(primaryUnitIndex >= 0 ? [primaryUnitIndex] : []),
    ...units.map((_, index) => units.length - 1 - index).filter((index) => index !== primaryUnitIndex),
  ];

  const elisionTokens = estimate.message(createCompactionSuffixElisionMessage(estimate.messages(suffix), true));
  const spendable = Math.max(0, budget - elisionTokens);
  const selected = new Map<number, readonly ContextMessage[]>();
  let usedTokens = 0;
  let omittedTokens = 0;
  let omittedCount = 0;
  for (const index of order) {
    const unit = units[index]!;
    const isPrimary = index === primaryUnitIndex;
    const allowance = isPrimary ? budget : spendable;
    if (unit.tokens <= allowance - usedTokens) {
      selected.set(index, unit.messages);
      usedTokens += unit.tokens;
      continue;
    }
    if (isPrimary) {
      const remaining = allowance - usedTokens;
      if (unit.tokens <= remaining + TRUNCATION_NOTICE_SLACK_TOKENS && unit.tokens <= COMPACT_USER_MESSAGE_HEAD_TOKENS) {
        selected.set(index, unit.messages);
        usedTokens += unit.tokens;
        continue;
      }
      const truncated = truncatePendingUserMessage(unit.messages[0]!, remaining, estimate);
      if (truncated !== undefined) {
        const tokens = estimate.message(truncated);
        selected.set(index, [truncated]);
        usedTokens += tokens;
        continue;
      }
    }
    omittedTokens += unit.tokens;
    omittedCount += unit.messages.length;
  }

  const kept: ContextMessage[] = [];
  for (let index = 0; index < units.length; index++) {
    const messages = selected.get(index);
    if (messages !== undefined) kept.push(...messages);
  }
  if (omittedCount === 0) return { messages: kept, usedTokens, omittedTokens: 0, omittedCount: 0 };
  const elision = createCompactionSuffixElisionMessage(omittedTokens, kept.length > 0);
  return {
    messages: [elision, ...kept],
    usedTokens: usedTokens + estimate.message(elision),
    omittedTokens,
    omittedCount,
  };
}

function trimSuffixMessagesV2(
  suffix: readonly ContextMessage[],
  budget: number,
  estimate: TokenEstimate,
  prefix: readonly ContextMessage[],
  preserveLeadingExchange: boolean,
): SuffixRetentionSpan {
  const units = groupSuffixUnits(suffix, estimate.messages, true);
  const leadingExchangeIndex = preserveLeadingExchange && units[0]?.hasAssistantOrTool === true ? 0 : -1;
  let trailingStart = units.length;
  while (trailingStart > 0 && !units[trailingStart - 1]!.hasAssistantOrTool) trailingStart -= 1;
  const trailing = units.slice(trailingStart);
  const primaryIndex = trailing.findLastIndex((unit) => unit.isRealUser);
  const primaryUnitIndex = primaryIndex >= 0 ? trailingStart + primaryIndex : -1;

  const prioritized = new Set<number>();
  const order: number[] = [];
  if (leadingExchangeIndex >= 0) {
    prioritized.add(leadingExchangeIndex);
    order.push(leadingExchangeIndex);
  }
  if (primaryUnitIndex >= 0 && !prioritized.has(primaryUnitIndex)) {
    prioritized.add(primaryUnitIndex);
    order.push(primaryUnitIndex);
  }
  for (let index = units.length - 1; index >= 0; index--) {
    if (!prioritized.has(index)) order.push(index);
  }

  const elisionTokens = estimate.message(createCompactionSuffixElisionMessage(estimate.messages(suffix), true));
  const spendable = units.length === 1 ? budget : Math.max(0, budget - elisionTokens);
  const selected = new Map<number, readonly ContextMessage[]>();
  let usedTokens = 0;
  let carriedTokens = 0;
  let omittedTokens = 0;
  let omittedCount = 0;
  let truncatedPrimary = false;
  const materializeSelectedWith = (candidateIndex: number, candidateMessages: readonly ContextMessage[]): ContextMessage[] => {
    const combined: ContextMessage[] = [];
    for (let i = 0; i < units.length; i++) {
      const entries = i === candidateIndex ? candidateMessages : selected.get(i);
      if (entries !== undefined) combined.push(...entries);
    }
    return combined;
  };
  for (const index of order) {
    const unit = units[index]!;
    const isPrimary = index === primaryUnitIndex;
    const isLeadingExchange = index === leadingExchangeIndex;
    const allowance = (isPrimary || isLeadingExchange) && omittedCount === 0 ? budget : spendable;
    const nextCarriedTokens = unit.hasAssistantOrTool
      ? estimate.messages(carryPrefixToolDeclarations(prefix, materializeSelectedWith(index, unit.messages)))
      : carriedTokens;
    const incrementalCost = unit.tokens + Math.max(0, nextCarriedTokens - carriedTokens);
    if (isLeadingExchange || incrementalCost <= allowance - usedTokens) {
      selected.set(index, unit.messages);
      usedTokens += incrementalCost;
      carriedTokens = nextCarriedTokens;
      continue;
    }
    if (isPrimary) {
      const remaining = Math.max(0, allowance - usedTokens);
      if (unit.tokens <= remaining + TRUNCATION_NOTICE_SLACK_TOKENS && unit.tokens <= COMPACT_USER_MESSAGE_HEAD_TOKENS) {
        selected.set(index, unit.messages);
        usedTokens += unit.tokens;
        continue;
      }
      const truncateBudget = leadingExchangeIndex >= 0
        ? Math.max(remaining, MIN_TRUNCATED_INPUT_BUDGET_TOKENS)
        : remaining;
      const truncated = truncatePendingUserMessage(unit.messages[0]!, truncateBudget, estimate);
      if (truncated !== undefined) {
        const tokens = estimate.message(truncated);
        selected.set(index, [truncated]);
        usedTokens += tokens;
        truncatedPrimary = true;
        continue;
      }
    }
    omittedTokens += unit.tokens;
    omittedCount += unit.messages.length;
  }

  const keptRaw: ContextMessage[] = [];
  for (let index = 0; index < units.length; index++) {
    const entries = selected.get(index);
    if (entries !== undefined) keptRaw.push(...entries);
  }
  const kept = prependCarriedToolDeclarations(prefix, keptRaw);
  const finalTokens = estimate.messages(kept);
  if (omittedCount === 0) {
    return {
      messages: kept,
      usedTokens: finalTokens,
      verbatim: !truncatedPrimary && finalTokens <= budget,
    };
  }
  const elision = createCompactionSuffixElisionMessage(omittedTokens, kept.length > 0);
  return {
    messages: [elision, ...kept],
    usedTokens: finalTokens + estimate.message(elision),
    verbatim: false,
  };
}

function prependCarriedToolDeclarations(
  prefix: readonly ContextMessage[],
  suffix: readonly ContextMessage[],
): ContextMessage[] {
  const carried = carryPrefixToolDeclarations(prefix, suffix);
  return carried.length === 0 ? [...suffix] : [...carried, ...suffix];
}

function groupSuffixUnits(
  suffix: readonly ContextMessage[],
  estimateMessages: (messages: readonly ContextMessage[]) => number,
  groupInlineTools: boolean,
): SuffixUnit[] {
  const units: SuffixUnit[] = [];
  for (let index = 0; index < suffix.length;) {
    const message = suffix[index]!;
    let end = index + 1;
    if (groupInlineTools) {
      end = findAssistantStepEnd(suffix, index);
    } else if (message.role === 'assistant' && message.toolCalls.length > 0) {
      while (end < suffix.length && suffix[end]!.role === 'tool') end += 1;
    }
    const messages = suffix.slice(index, end);
    units.push({
      start: index,
      messages,
      tokens: estimateMessages(messages),
      hasAssistantOrTool: messages.some((entry) => entry.role === 'assistant' || entry.role === 'tool'),
      isRealUser: messages.length === 1 && isRealUserInput(message),
    });
    index = end;
  }
  return units;
}

function dropLeadingToolResults(messages: readonly ContextMessage[]): ContextMessage[] {
  let start = 0;
  while (start < messages.length && messages[start]!.role === 'tool') start += 1;
  return messages.slice(start);
}

function sumTokens<T>(messages: readonly T[], estimateMessage: (message: T) => number): number {
  let total = 0;
  for (const message of messages) total += estimateMessage(message);
  return total;
}

export function createCompactionElisionMessage(
  omittedTokens: number,
  options: { readonly hasHead?: boolean; readonly droppedBeforeSummary?: boolean } = {},
): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text: buildCompactionElisionText(omittedTokens, options) }],
    origin: { kind: 'injection', variant: COMPACTION_ELISION_VARIANT },
  };
}

export function buildCompactionElisionText(
  omittedTokens: number,
  options: { readonly hasHead?: boolean; readonly droppedBeforeSummary?: boolean } = {},
): string {
  const hasHead = options.hasHead ?? true;
  if (options.droppedBeforeSummary === true) {
    return wrapSystemReminder(
      `Some of this conversation's user messages (roughly ${String(omittedTokens)} tokens) were omitted during compaction. Messages dropped before summarization to fit the model window are NOT covered by the summary; the remaining omitted messages are covered by the compaction summary at the end of the conversation.`,
    );
  }
  if (!hasHead) {
    return wrapSystemReminder(
      `Some of this conversation's earlier user messages (roughly ${String(omittedTokens)} tokens) were omitted here during compaction; any messages below this note are the most recent user input. The omitted content is covered by the compaction summary at the end of the conversation.`,
    );
  }
  return wrapSystemReminder(
    `Some of this conversation's user messages were omitted here during compaction: the messages above this note are the oldest user input, the messages below are the most recent, and roughly ${String(omittedTokens)} tokens in between were dropped. The omitted content is covered by the compaction summary at the end of the conversation.`,
  );
}

export function createCompactionSuffixElisionMessage(
  omittedTokens: number,
  hasRetainedBelow = true,
): ContextMessage {
  const ending = hasRetainedBelow
    ? 'the most recent retained input is preserved below.'
    : 'no post-cut messages could be retained within the remaining window.';
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text: wrapSystemReminder(
          `Some messages following the compaction cut point (roughly ${String(omittedTokens)} tokens) were omitted here to fit the model's context window alongside the summary. These omitted messages are NOT covered by the compaction summary; ${ending}`,
        ),
      },
    ],
    origin: { kind: 'injection', variant: COMPACTION_SUFFIX_ELISION_VARIANT },
  };
}

export function truncatePendingUserMessage(
  message: ContextMessage,
  maxTokens: number,
  estimate: TokenEstimate = defaultTokenEstimate,
): ContextMessage | undefined {
  if (maxTokens < MIN_TRUNCATED_INPUT_BUDGET_TOKENS) return undefined;
  const isPreservedPart = (part: ContentPart): boolean => isUserPromptSubmitHookPart(part) || isSkillActivationPart(part);
  const fullText = extractText(message.content.filter((part) => !isPreservedPart(part)));
  const fixedParts: ContentPart[] = [
    ...message.content.filter(isPreservedPart),
    ...message.content
      .filter((part) => isMediaPart(part))
      .map((part): ContentPart => ({ type: 'text', text: mediaPlaceholderText(mediaKindOfPart(part), 'budget') })),
  ];
  if (fullText.length === 0) {
    const fixedOnly: ContextMessage = { ...message, content: fixedParts };
    return estimate.message(fixedOnly) <= maxTokens ? fixedOnly : undefined;
  }
  const marker = buildTruncatedInputNotice(0, fullText.length);
  const envelope = fixedParts.length === 0 ? USER_TOOL_MESSAGE_ENVELOPE_TOKENS : 0;
  const overhead = estimate.messages([{ ...message, content: [...fixedParts, { type: 'text', text: marker }] }]) +
    (fixedParts.length === 0 ? envelope : 0);
  const textBudget = maxTokens - overhead;
  if (textBudget <= 0) return undefined;

  const buildCandidate = (budget: number): ContextMessage => {
    const head = truncateTextToTokens(fullText, Math.ceil(budget / 2));
    const tail = truncateTextToTokens(fullText.slice(head.length), Math.floor(budget / 2), true);
    const omittedChars = fullText.length - head.length - tail.length;
    const omittedTokens = Math.max(0, estimate.text(fullText) - estimate.text(head) - estimate.text(tail));
    const text = `${head}\n${buildTruncatedInputNotice(omittedTokens, omittedChars)}\n${tail}`;
    return { ...message, content: [...fixedParts, { type: 'text', text }] };
  };

  let candidate = buildCandidate(textBudget);
  const candidateTokens = estimate.message(candidate);
  if (candidateTokens > maxTokens) {
    candidate = buildCandidate(textBudget - (candidateTokens - maxTokens) - 1);
  }
  return candidate;
}

function buildTruncatedInputNotice(omittedTokens: number, omittedChars: number): string {
  return wrapSystemReminder(
    `User input trimmed to fit context after compaction: ~${String(omittedTokens)} tokens (${String(omittedChars)} chars) omitted from the middle; media replaced by placeholders. Treat this as an excerpt, not the complete input; full input is in the session transcript.`,
  );
}

function replaceMessageText(message: ContextMessage, text: string): ContextMessage {
  return {
    ...message,
    content: [
      ...message.content.filter((part) => isUserPromptSubmitHookPart(part) || isSkillActivationPart(part)),
      { type: 'text', text },
    ],
  };
}

function selectLegacyTruncatedUserMessages(
  messages: readonly ContextMessage[],
  maxTokens: number,
  headTokens: number,
  estimateMessage: (message: ContextMessage) => number,
): CompactionUserSelection<ContextMessage> {
  const totalTokens = sumTokens(messages, estimateMessage);
  if (totalTokens <= maxTokens) {
    return { head: [], tail: [...messages], elided: false, omittedTokens: 0 };
  }

  const headBudget = Math.min(Math.max(headTokens, 0), maxTokens);
  const tailBudget = maxTokens - headBudget;
  const tail: ContextMessage[] = [];
  let tailRemaining = tailBudget;
  let headEndExclusive = messages.length;
  let tailBoundaryDroppedPrefix: ContextMessage | null = null;
  for (let i = messages.length - 1; i >= 0 && tailRemaining > 0; i--) {
    const message = messages[i]!;
    const tokens = estimateMessage(message);
    if (tokens <= tailRemaining) {
      tail.push(message);
      tailRemaining -= tokens;
      headEndExclusive = i;
      continue;
    }
    const fullText = extractText(message.content);
    const keptSuffix = truncateTextToTokens(fullText, tailRemaining, true);
    tail.push(replaceMessageText(message, keptSuffix));
    headEndExclusive = i;
    const droppedPrefix = fullText.slice(0, fullText.length - keptSuffix.length);
    if (droppedPrefix.length > 0) {
      tailBoundaryDroppedPrefix = replaceMessageText(message, droppedPrefix);
    }
    break;
  }
  tail.reverse();

  const headCandidates = messages.slice(0, headEndExclusive);
  if (tailBoundaryDroppedPrefix !== null) headCandidates.push(tailBoundaryDroppedPrefix);
  const head: ContextMessage[] = [];
  let headRemaining = headBudget;
  for (const message of headCandidates) {
    if (headRemaining <= 0) break;
    const tokens = estimateMessage(message);
    if (tokens <= headRemaining) {
      head.push(message);
      headRemaining -= tokens;
      continue;
    }
    head.push(replaceMessageText(message, truncateTextToTokens(extractText(message.content), headRemaining)));
    break;
  }

  const keptTokens = sumTokens(head, estimateMessage) + sumTokens(tail, estimateMessage);
  return { head, tail, elided: true, omittedTokens: Math.max(0, totalTokens - keptTokens) };
}

function extractText(content: readonly ContentPart[]): string {
  let text = '';
  for (const part of content) {
    if (part.type === 'text') text += part.text;
  }
  return text;
}

export function collectCompactableUserMessages<T extends ContextMessage>(messages: readonly T[]): T[] {
  return messages.filter(
    (message) => isRealUserInput(message) && !isCompactionSummaryMessage(message),
  );
}

export function isCompactionSummaryMessage(message: ContextMessage): boolean {
  return message.origin?.kind === 'compaction_summary';
}

export function isRealUserInput(message: ContextMessage): boolean {
  return message.role === 'user' && compactionUserMessageDisposition(message.origin) === 'keep';
}

export function planCompactionCut(
  messages: readonly ContextMessage[],
  options?: PlanCompactionCutOptions,
): CompactionCut {
  const latestUsageIndex = findLatestAssistantUsageIndex(messages);
  const stepStart = findLatestCommittedAssistantIndex(messages);
  if (stepStart < 0) {
    return {
      anchorIndex: -1,
      latestUsageIndex,
      summaryPrefix: messages,
      toolStubs: [],
      compactedCount: messages.length,
      preservedStepCount: 0,
    };
  }
  const latestStepEnd = findAssistantStepEnd(messages, stepStart);
  const stepExchangeClosed = isStepToolExchangeClosed(messages, stepStart, latestStepEnd);
  if (options?.hasDanglingToolCalls === true || !stepExchangeClosed) {
    if (latestUsageIndex < 0) {
      return {
        anchorIndex: -1,
        latestUsageIndex: -1,
        summaryPrefix: messages,
        toolStubs: [],
        compactedCount: messages.length,
        preservedStepCount: 0,
      };
    }
    return buildInclusiveCompactionCut(messages, latestUsageIndex, latestUsageIndex);
  }

  const maxPreservedSteps = options?.maxPreservedSteps ?? DEFAULT_MAX_PRESERVED_TAIL_STEPS;
  if (
    maxPreservedSteps >= 1 &&
    canPreserveLatestStep(messages, stepStart, latestStepEnd, options)
  ) {
    const summaryPrefix = messages.slice(0, stepStart);
    return {
      anchorIndex: findLatestAssistantUsageIndex(summaryPrefix),
      latestUsageIndex,
      summaryPrefix,
      toolStubs: [],
      compactedCount: stepStart,
      preservedStepCount: 1,
    };
  }

  return buildInclusiveCompactionCut(messages, stepStart, latestUsageIndex, latestStepEnd);
}

function continuationIndex(suffix: readonly ContextMessage[]): number {
  const lateStart = suffix.findLastIndex((message) => message.role !== 'user') + 1;
  if (suffix.slice(lateStart).some(isRealUserInput)) return -1;
  const index = suffix.findLastIndex((message) => message.role === 'assistant');
  return index < 0 || isStepToolExchangeClosed(suffix, index, lateStart) ? lateStart : -1;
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

export function retainCompactionMessages(
  input: CompactionRetentionInput,
  strategy: CompactionRetentionStrategy,
): { readonly retained: CompactionRetentionResult; readonly messages: ContextMessage[] } {
  const retained = strategy.retain(input);
  const suffix = [...retained.afterSummary, ...(input.exemptTail ?? [])];
  const index = continuationIndex(suffix);
  if (index >= 0) suffix.splice(index, 0, createCompactionContinuationMessage());
  const messages = [...retained.beforeSummary, input.summaryMessage, ...suffix];
  return { retained, messages };
}

function buildInclusiveCompactionCut(
  messages: readonly ContextMessage[],
  anchorIndex: number,
  latestUsageIndex: number,
  stepEnd = findAssistantStepEnd(messages, anchorIndex),
): CompactionCut {
  const anchor = messages[anchorIndex]!;
  const toolStubs: ToolMessage[] = [];
  if (anchor.role === 'assistant' && anchor.toolCalls.length > 0) {
    for (const call of anchor.toolCalls) {
      toolStubs.push(createToolMessage(call.id, COMPACTION_TOOL_RESULT_STUB));
    }
  }
  return {
    anchorIndex,
    latestUsageIndex,
    summaryPrefix: messages.slice(0, anchorIndex + 1),
    toolStubs,
    compactedCount: stepEnd,
    preservedStepCount: 0,
  };
}

function canPreserveLatestStep(
  messages: readonly ContextMessage[],
  stepStart: number,
  stepEnd: number,
  options?: PlanCompactionCutOptions,
): boolean {
  const stepAnchor = messages[stepStart];
  if (stepAnchor?.role !== 'assistant' || isPartialAssistant(stepAnchor)) return false;
  const hasEarlierAssistant = messages
    .slice(0, stepStart)
    .some((message) => message.role === 'assistant' && !isPartialAssistant(message));
  if (!hasEarlierAssistant) return false;

  const noTrailingAssistantOrTool = messages
    .slice(stepEnd)
    .every((message) => message.role !== 'assistant' && message.role !== 'tool');
  if (!noTrailingAssistantOrTool) return false;

  const estimateMsg = options?.estimateMessage ?? estimateTokensForMessage;
  const estimate: TokenEstimate = {
    text: estimateTokens,
    message: estimateMsg,
    messages: (entries) => sumTokens(entries, estimateMsg),
  };
  const estimateRetained = (message: ContextMessage): number =>
    estimateMsg(stripPrefixBoundSignatures(message));
  const postBudget = options?.postCompactionBudget;
  const hasFiniteBudget = postBudget !== undefined && Number.isFinite(postBudget);
  const stepBudget = hasFiniteBudget
    ? Math.min(MAX_PRESERVED_TAIL_STEP_TOKENS, Math.floor(postBudget * MAX_PRESERVED_TAIL_BUDGET_RATIO))
    : MAX_PRESERVED_TAIL_STEP_TOKENS;
  if (stepBudget <= 0) return false;

  let stepTokens = 0;
  for (let i = stepStart; i < stepEnd; i++) {
    stepTokens += estimateRetained(messages[i]!);
    if (stepTokens > stepBudget) return false;
  }
  for (let i = stepEnd; i < messages.length; i++) {
    const trailing = messages[i]!;
    if (isDynamicToolSchemaMessage(trailing)) {
      stepTokens += estimateRetained(trailing);
      if (stepTokens > stepBudget) return false;
    }
  }
  const carried = carryPrefixToolDeclarations(
    messages.slice(0, stepStart),
    messages.slice(stepStart),
  );
  for (const declaration of carried) {
    stepTokens += estimateRetained(declaration);
    if (stepTokens > stepBudget) return false;
  }

  if (!hasFiniteBudget) return true;

  const summaryReserve = Math.min(
    MAX_PRESERVED_TAIL_SUMMARY_RESERVE_TOKENS,
    Math.floor(postBudget * MAX_PRESERVED_TAIL_SUMMARY_RESERVE_RATIO),
  );
  const placeholderSummary: ContextMessage = {
    role: 'user',
    content: [{ type: 'text', text: 'summary' }],
    origin: { kind: 'compaction_summary' },
  };
  const reservedBudget = Math.max(0, postBudget - summaryReserve) + estimate.message(placeholderSummary);
  const { retained, messages: retainedMessages } = retainCompactionMessages({
    history: messages,
    compactedCount: stepStart,
    preservedStepCount: 1,
    summaryMessage: placeholderSummary,
    maxTokens: reservedBudget,
    estimate,
  }, options?.strategy ?? defaultCompactionRetention);
  return retained.suffixVerbatim === true && estimate.messages(retainedMessages) <= reservedBudget;
}

function findAssistantStepEnd(messages: readonly ContextMessage[], stepStart: number): number {
  const anchor = messages[stepStart]!;
  let stepEnd = stepStart + 1;
  if (anchor.role === 'assistant' && anchor.toolCalls.length > 0) {
    while (stepEnd < messages.length && messages[stepEnd]!.role === 'tool') stepEnd += 1;
    while (stepEnd < messages.length && isDynamicToolSchemaMessage(messages[stepEnd]!)) stepEnd += 1;
  }
  return stepEnd;
}

function isStepToolExchangeClosed(
  messages: readonly ContextMessage[],
  stepStart: number,
  stepEnd = messages.length,
): boolean {
  const stepAnchor = messages[stepStart];
  if (stepAnchor?.role !== 'assistant' || stepAnchor.toolCalls.length === 0) return true;
  const answeredIds = new Set<string>();
  for (let i = stepStart + 1; i < stepEnd; i++) {
    const entry = messages[i]!;
    if (entry.role === 'tool') answeredIds.add(entry.toolCallId);
  }
  return stepAnchor.toolCalls.every((call) => answeredIds.has(call.id));
}

function isPartialAssistant(message: Message): boolean {
  if (message.role !== 'assistant') return false;
  return (message as ContextMessage).partial === true || message.attributes?.partial === true;
}

export function findLatestCommittedAssistantIndex(messages: readonly Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'assistant' && !isPartialAssistant(messages[i]!)) return i;
  }
  return -1;
}

export function findLatestAssistantUsageIndex(messages: readonly Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (assistantUsageTotal(messages[i]!) !== undefined) return i;
  }
  return -1;
}

export function assistantUsageOf(message: Message): TokenUsage | undefined {
  if (message.role !== 'assistant') return undefined;
  return (message as ContextMessage).usage ?? message.attributes?.usage;
}

export function assistantUsageTotal(message: Message): number | undefined {
  if (message.role !== 'assistant' || isPartialAssistant(message)) return undefined;
  const usage = assistantUsageOf(message);
  if (usage === undefined) return undefined;
  const total = grandTotal(usage);
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

export function compactionUserMessageDisposition(
  origin: PromptOrigin | undefined,
): 'keep' | 'drop' {
  if (origin === undefined) return 'keep';
  switch (origin.kind) {
    case 'user':
      return 'keep';
    case 'skill_activation':
    case 'plugin_command':
      return origin.trigger === 'user-slash' ? 'keep' : 'drop';
    case 'injection':
    case 'shell_command':
    case 'compaction_summary':
    case 'system_trigger':
    case 'task':
    case 'cron_job':
    case 'cron_missed':
    case 'hook_result':
    case 'retry':
      return 'drop';
    default: {
      const _exhaustive: never = origin;
      return 'drop';
    }
  }
}
