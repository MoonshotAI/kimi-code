import { estimateTokens, estimateTokensForMessage, estimateTokensForMessages } from '#/features/tokenCounting/session/tokens';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import summaryPrefixTemplate from './compaction-summary-prefix.md?raw';
import type { ContextMessage, PromptOrigin } from './types';

export const COMPACTION_SUMMARY_PREFIX = summaryPrefixTemplate.trimEnd();
export const COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000;
export const COMPACT_USER_MESSAGE_HEAD_TOKENS = 2_000;
export const COMPACTION_ELISION_VARIANT = 'compaction_elision';
export const COMPACTION_CONTINUATION_VARIANT = 'compaction_continuation';

type MessageLike = ContextMessage;

export interface TokenEstimate {
  readonly text: (text: string) => number;
  readonly message: (message: MessageLike) => number;
  readonly messages: (messages: readonly MessageLike[]) => number;
}

export const defaultTokenEstimate: TokenEstimate = {
  text: estimateTokens,
  message: estimateTokensForMessage,
  messages: estimateTokensForMessages,
};

export interface CompactionUserSelection<T> {
  readonly head: T[];
  readonly tail: T[];
  readonly elided: boolean;
  readonly omittedTokens: number;
}

export interface ContextCompactionShapeInput {
  readonly summary: string;
  readonly legacySummaryMessage?: ContextMessage;
  readonly contextSummary?: string;
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly tokensAfter?: number;
  readonly summaryOutputTokens?: number;
  readonly requestOverheadTokens?: number;
  readonly keptUserMessageCount?: number;
  readonly keptHeadUserMessageCount?: number;
  readonly droppedCount?: number;
  readonly legacyTail?: boolean;
}

export interface ContextCompactionShape {
  readonly summary: string;
  readonly contextSummary: string;
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly keptUserMessageCount: number;
  readonly keptHeadUserMessageCount?: number;
  readonly appendedInjectionCount: number;
  readonly droppedCount?: number;
  readonly messages: readonly ContextMessage[];
}

export function buildContextCompactionShape(
  history: readonly ContextMessage[],
  input: ContextCompactionShapeInput,
  estimate: TokenEstimate = defaultTokenEstimate,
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

  const selection = selectHandoffUserMessages(history, input, estimate);
  const elisionMessage = selection.elided
    ? createCompactionElisionMessage(
        selection.omittedTokens,
        selection.head.length > 0,
        selection.uncoveredOmittedTokens,
      )
    : undefined;
  const keptMessages = elisionMessage === undefined
    ? [...selection.head, ...selection.tail]
    : [...selection.head, elisionMessage, ...selection.tail];
  const contextSummary = input.contextSummary ?? input.summary;
  const continuationMessage = createCompactionContinuationMessage();
  const appendedInjections = history
    .slice(input.compactedCount)
    .filter((message) => message.origin?.kind === 'injection');
  const tokensAfter =
    input.tokensAfter ??
    (input.requestOverheadTokens ?? 0) +
      (input.summaryOutputTokens ?? estimate.text(contextSummary)) +
      estimate.messages([...keptMessages, continuationMessage, ...appendedInjections]);
  const keptUserMessageCount =
    input.keptUserMessageCount ?? selection.head.length + selection.tail.length;
  const keptHeadUserMessageCount =
    input.keptHeadUserMessageCount ?? (selection.elided ? selection.head.length : undefined);

  return {
    summary: input.summary,
    contextSummary,
    compactedCount: input.compactedCount,
    tokensBefore: input.tokensBefore,
    tokensAfter,
    keptUserMessageCount,
    keptHeadUserMessageCount,
    appendedInjectionCount: appendedInjections.length,
    droppedCount: input.droppedCount,
    messages: [
      ...keptMessages,
      createCompactionSummaryMessage(contextSummary),
      continuationMessage,
      ...appendedInjections,
    ],
  };
}

export function buildCompactionSummaryText(summary: string): string {
  const suffix = summary.trim();
  return `${COMPACTION_SUMMARY_PREFIX}\n${suffix.length > 0 ? suffix : '(no summary available)'}`;
}

export function createCompactionSummaryMessage(text: string): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    origin: { kind: 'compaction_summary' },
  };
}

function selectHandoffUserMessages(
  history: readonly ContextMessage[],
  input: ContextCompactionShapeInput,
  estimate: TokenEstimate,
): CompactionUserSelection<ContextMessage> & { readonly uncoveredOmittedTokens: number } {
  const summarizedStart = Math.min(Math.max(input.droppedCount ?? 0, 0), input.compactedCount);
  if (summarizedStart === 0) {
    return {
      ...selectCompactionUserMessages(
        collectCompactableUserMessages(history),
        COMPACT_USER_MESSAGE_MAX_TOKENS,
        COMPACT_USER_MESSAGE_HEAD_TOKENS,
        estimate.message,
      ),
      uncoveredOmittedTokens: 0,
    };
  }

  const unsummarized = selectCompactionUserMessages(
    collectCompactableUserMessages(history.slice(0, summarizedStart)),
    COMPACT_USER_MESSAGE_MAX_TOKENS,
    0,
    estimate.message,
  );
  let unsummarizedKeptTokens = 0;
  for (const message of unsummarized.tail) unsummarizedKeptTokens += estimate.message(message);
  const remainingBudget = Math.max(0, COMPACT_USER_MESSAGE_MAX_TOKENS - unsummarizedKeptTokens);
  const covered = selectCompactionUserMessages(
    collectCompactableUserMessages(history.slice(summarizedStart)),
    remainingBudget,
    Math.min(COMPACT_USER_MESSAGE_HEAD_TOKENS, remainingBudget),
    estimate.message,
  );
  return {
    head: [...unsummarized.tail, ...covered.head],
    tail: covered.tail,
    elided: unsummarized.elided || covered.elided,
    omittedTokens: unsummarized.omittedTokens + covered.omittedTokens,
    uncoveredOmittedTokens: unsummarized.omittedTokens,
  };
}

export function createCompactionElisionMessage(
  omittedTokens: number,
  hasHead = true,
  uncoveredOmittedTokens = 0,
): ContextMessage {
  return {
    role: 'user',
    content: [
      { type: 'text', text: buildCompactionElisionText(omittedTokens, hasHead, uncoveredOmittedTokens) },
    ],
    origin: { kind: 'injection', variant: COMPACTION_ELISION_VARIANT },
  };
}

export function buildCompactionElisionText(
  omittedTokens: number,
  hasHead = true,
  uncoveredOmittedTokens = 0,
): string {
  if (uncoveredOmittedTokens > 0) {
    const coveredOmittedTokens = omittedTokens - uncoveredOmittedTokens;
    const coveredClause =
      coveredOmittedTokens > 0
        ? ` Another roughly ${String(coveredOmittedTokens)} omitted tokens are covered by the compaction summary at the end of the conversation.`
        : '';
    return wrapSystemReminder(
      `Context limits during compaction forced roughly ${String(uncoveredOmittedTokens)} tokens of earlier user messages to be dropped before they could be summarized, so they are not covered by the compaction summary.${coveredClause} Any user messages kept in this context are preserved verbatim.`,
    );
  }
  if (!hasHead) {
    return wrapSystemReminder(
      `Some of this conversation's earlier user messages were omitted here during compaction: roughly ${String(omittedTokens)} tokens of older user input were dropped, and any user messages below this note are the most recent ones kept verbatim. The omitted content is covered by the compaction summary at the end of the conversation.`,
    );
  }
  return wrapSystemReminder(
    `Some of this conversation's user messages were omitted here during compaction: the messages above this note are the oldest user input, the messages below are the most recent, and roughly ${String(omittedTokens)} tokens in between were dropped. The omitted content is covered by the compaction summary at the end of the conversation.`,
  );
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

export function collectCompactableUserMessages<T extends MessageLike>(messages: readonly T[]): T[] {
  return messages.filter(
    (message) => isRealUserInput(message) && !isCompactionSummaryMessage(message),
  );
}

export function isCompactionSummaryMessage(message: MessageLike): boolean {
  return message.origin?.kind === 'compaction_summary';
}

export function isRealUserInput(message: MessageLike): boolean {
  return message.role === 'user' && compactionUserMessageDisposition(message.origin) === 'keep';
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

export function selectCompactionUserMessages<T extends MessageLike>(
  messages: readonly T[],
  maxTokens: number = COMPACT_USER_MESSAGE_MAX_TOKENS,
  headTokens: number = COMPACT_USER_MESSAGE_HEAD_TOKENS,
  estimateMessage: (message: T) => number = estimateTokensForMessage,
): CompactionUserSelection<T> {
  let totalTokens = 0;
  for (const message of messages) {
    totalTokens += estimateMessage(message);
  }
  if (totalTokens <= maxTokens) {
    return { head: [], tail: [...messages], elided: false, omittedTokens: 0 };
  }

  const headBudget = Math.min(Math.max(headTokens, 0), maxTokens);
  const tailBudget = maxTokens - headBudget;
  const tail: T[] = [];
  let tailRemaining = tailBudget;
  let headEndExclusive = messages.length;
  for (let i = messages.length - 1; i >= 0 && tailRemaining > 0; i--) {
    const message = messages[i]!;
    const tokens = estimateMessage(message);
    if (tokens > tailRemaining) break;
    tail.push(message);
    tailRemaining -= tokens;
    headEndExclusive = i;
  }
  tail.reverse();

  const head: T[] = [];
  let headRemaining = headBudget;
  for (const message of messages.slice(0, headEndExclusive)) {
    if (headRemaining <= 0) break;
    const tokens = estimateMessage(message);
    if (tokens > headRemaining) break;
    head.push(message);
    headRemaining -= tokens;
  }

  let keptTokens = 0;
  for (const message of head) keptTokens += estimateMessage(message);
  for (const message of tail) keptTokens += estimateMessage(message);
  return { head, tail, elided: true, omittedTokens: Math.max(0, totalTokens - keptTokens) };
}

function usesLegacyTailShape(input: ContextCompactionShapeInput): boolean {
  return input.legacyTail === true;
}
