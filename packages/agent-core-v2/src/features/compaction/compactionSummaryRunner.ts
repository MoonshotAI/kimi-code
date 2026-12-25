import { estimateMessageTokens } from '@moonshot-ai/core/llm/context-usage';
import {
  createToolMessage,
  createUserMessage,
  isVacuousContentPart,
  type AssistantMessage,
  type Message,
  type ToolMessage,
} from '@moonshot-ai/core/llm/message';
import type { LlmResponseValidator } from '@moonshot-ai/core/llm/policy/policy';
import type { LlmRecovery } from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmRequestModel } from '@moonshot-ai/core/llm/request';
import {
  llmErrorRequestId,
  type FinishInfo,
  type LlmErrorMessage,
  type LlmOutcome,
} from '@moonshot-ai/core/llm/response';
import { usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import { retryBackoffDelay } from '#/_base/utils/retry';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { historyFromContextPreservingToolNotes } from '#/agent/loop/history';
import type { ProfileModelContext } from '#/agent/profile/profile';
import { ErrorCodes, isCodedError } from '#/errors';
import {
  APIContextOverflowError,
  APIStatusError,
  errorDiagnostics,
  errorFromLlmMessage,
  isLlmErrorMessage,
  isRetryableGenerateError,
} from '#/features/providerCatalog/catalog/errors';

import { buildHistoryTokenProfile, compactionRequestUsedTokens } from './compactionBudget';
import { renderCompactionInstruction } from './compactionInstruction';

export const MAX_COMPACTION_RETRY_ATTEMPTS = 5;
const DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS = 128 * 1024;
const OVERFLOW_CONTEXT_SAFETY_RATIO = 0.85;
const OVERFLOW_STATUS_RECOVERY_RATIO = 0.5;
const MAX_COMPACTION_OVERFLOW_SHRINK_ATTEMPTS = 3;
const COMPACTION_OVERFLOW_SHRINK_RATIOS = [0.7, 0.5, 0.35] as const;
const MAX_COMPACTION_SUMMARY_CORRECTIONS = 1;
const MAX_SUMMARY_WRAPPER_OVERHEAD_CHARS = 32;
const COMPACTION_TOOL_CALL_REJECTION_TEXT =
  '<system>ERROR: Tool execution is disabled during context compaction.</system>\nDo NOT call any tools. Every message before the compaction prompt is historical conversation to summarize — do NOT answer or execute it. Output ONLY the complete handoff summary wrapped in <summary>...</summary> tags.';
const COMPACTION_INVALID_SUMMARY_RETRY_TEXT =
  'Your previous reply did not contain a valid <summary>...</summary> block. Every message before the compaction prompt is historical conversation to summarize — do NOT answer or execute it, and do NOT call any tools. Output ONLY the complete handoff summary wrapped in <summary>...</summary> tags.';

interface SummaryRequest {
  readonly messages: Message[];
  readonly estimatedTokens: number;
  readonly usedTokens: number | undefined;
  readonly squeezedByWindow: boolean;
}

type ParsedCompactionSummary =
  | { readonly ok: true; readonly summary: string; readonly rawText: string }
  | { readonly ok: false; readonly reason: 'empty' | 'tool_calls' | 'malformed_summary' };

export interface CompactionSummaryProgress {
  retryCount: number;
  thinkingEffort: ProfileModelContext['thinkingLevel'];
}

export interface CompactionSummaryRunInput {
  readonly requester: FullLoopLlmRequester;
  readonly signal: AbortSignal;
  readonly customInstruction?: string;
  readonly originTurnId?: number;
  readonly anchorIndex: number;
  readonly anchor?: ContextMessage;
  readonly prefixToSummarize: readonly ContextMessage[];
  readonly toolStubs: readonly ToolMessage[];
  readonly toolStubTokens: number;
  readonly tokensBefore: number;
  readonly baseOverheadTokens: number;
  readonly estimateMessage: (message: Message) => number;
  readonly estimateMessages: (messages: readonly Message[]) => number;
  readonly resolveModelContext: () => ProfileModelContext;
  readonly resolveMaxOutputTokens: (maxOutputSize?: number) => LlmRequestModel['maxOutputTokens'];
  readonly getEffectiveMaxContextTokens: () => number;
  readonly observeContextOverflow: (estimatedRequestTokens: number) => void;
  readonly onRequestId: (requestId: string) => void;
  readonly progress: CompactionSummaryProgress;
}

export interface CompactionSummaryRunResult {
  readonly summary: string;
  readonly summaryOutputTokens?: number;
  readonly usage: TokenUsage | null;
  readonly requestId?: string;
  readonly droppedCount: number;
}

export class CompactionTruncatedError extends Error {
  constructor() {
    super('Compaction response was truncated before producing a complete summary.');
    this.name = 'CompactionTruncatedError';
  }
}

export class CompactionInvalidSummaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompactionInvalidSummaryError';
  }
}

export async function runCompactionSummaryRequest(
  input: CompactionSummaryRunInput,
): Promise<CompactionSummaryRunResult> {
  const { signal, progress } = input;
  const resolvedModel = input.resolveModelContext();
  progress.thinkingEffort = resolvedModel.thinkingLevel;
  const maxContextTokens = resolvedModel.model.maxContextSize ?? 0;
  const defaultCompactionCap =
    maxContextTokens > 0
      ? Math.min(maxContextTokens, DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS)
      : undefined;
  const compactionMaxOutputSize = resolvedModel.maxOutputSize ?? defaultCompactionCap;

  const instruction = renderCompactionInstruction({ customInstruction: input.customInstruction });
  const maxAttempts = resolvedModel.compactionMaxAttempts ?? MAX_COMPACTION_RETRY_ATTEMPTS;
  let historyForModel: readonly ContextMessage[] = input.prefixToSummarize;
  let droppedCount = 0;
  let shrinkCount = 0;
  let attemptsUsed = 1;
  const instructionMessage = createUserMessage(instruction);
  const instructionTokens = input.estimateMessage(instructionMessage);
  const tokenProfile = buildHistoryTokenProfile(
    input.prefixToSummarize,
    input.baseOverheadTokens,
    input.estimateMessage,
  );

  const measureSummaryRequest = (messagesToCompact: readonly ContextMessage[]): SummaryRequest => {
    const activeToolStubs =
      input.anchorIndex >= 0 && messagesToCompact.at(-1) === input.anchor ? input.toolStubs : [];
    const messages: Message[] = [...messagesToCompact, ...activeToolStubs, instructionMessage];
    const profiledRequestTokens = tokenProfile.estimateRequest(messages);
    const activeToolStubTokens =
      activeToolStubs.length === input.toolStubs.length
        ? input.toolStubTokens
        : input.estimateMessages(activeToolStubs);
    const estimatedTokens =
      messagesToCompact.length === input.prefixToSummarize.length
        ? Math.max(
            input.tokensBefore + activeToolStubTokens + instructionTokens,
            profiledRequestTokens,
          )
        : profiledRequestTokens;
    const usedTokens = compactionRequestUsedTokens({
      anchorUsage: input.anchor?.usage,
      toolStubTokens: activeToolStubTokens,
      instructionTokens,
      estimatedRequestTokens: estimatedTokens,
      maxTokens: input.getEffectiveMaxContextTokens(),
      droppedCount,
    });
    const squeezedByWindow =
      maxContextTokens > 0 &&
      usedTokens !== undefined &&
      compactionMaxOutputSize !== undefined &&
      maxContextTokens - usedTokens < compactionMaxOutputSize;
    return {
      messages: historyFromContextPreservingToolNotes(messages),
      estimatedTokens,
      usedTokens,
      squeezedByWindow,
    };
  };

  let summaryRequest = measureSummaryRequest(historyForModel);

  const truncation: LlmErrorMessage = {
    kind: 'provider',
    message: new CompactionTruncatedError().message,
    retryable: false,
  };
  const rejections = new WeakSet<LlmErrorMessage>();
  const invalidResponses = new WeakMap<
    LlmErrorMessage,
    {
      readonly message: AssistantMessage;
      readonly reason: 'tool_calls' | 'malformed_summary';
    }
  >();
  let correctionCount = 0;
  const validate: LlmResponseValidator = ({ message, finish }) => {
    if (finish?.finishReason === 'truncated') return truncation;
    const parsed = parseCompactionSummary(message, finish);
    if (parsed.ok) return undefined;
    if (parsed.reason === 'empty') {
      const empty: LlmErrorMessage = {
        kind: 'empty_response',
        message: 'The compaction response did not contain a non-empty summary.',
        finishReason: null,
        rawFinishReason: null,
        retryable: true,
      };
      rejections.add(empty);
      return empty;
    }
    const invalid: LlmErrorMessage = {
      kind: 'provider',
      name: 'CompactionInvalidSummaryError',
      message:
        parsed.reason === 'tool_calls'
          ? 'Compaction response attempted to call tools instead of producing a summary.'
          : 'Compaction response did not contain a valid <summary>...</summary> block.',
      retryable: false,
    };
    invalidResponses.set(invalid, { message, reason: parsed.reason });
    return invalid;
  };
  const recovery: LlmRecovery = {
    propose: (ctx) => {
      if (signal.aborted) return undefined;
      const error = ctx.error;
      const isContextOverflow = shouldRecoverFromContextOverflow(
        error,
        summaryRequest.estimatedTokens,
        input.getEffectiveMaxContextTokens(),
      );
      const truncatedForLackOfRoom =
        summaryRequest.squeezedByWindow &&
        (error === truncation ||
          (error.kind === 'empty_response' &&
            (error.finishReason === 'truncated' || error.rawFinishReason === 'length')));
      if (isContextOverflow || truncatedForLackOfRoom) {
        if (isContextOverflow) input.observeContextOverflow(summaryRequest.estimatedTokens);
        if (
          shrinkCount >= MAX_COMPACTION_OVERFLOW_SHRINK_ATTEMPTS ||
          attemptsUsed >= maxAttempts ||
          historyForModel.length <= 1
        ) {
          return undefined;
        }
        const shrunk = shrinkCompactionHistoryAfterOverflow(
          historyForModel,
          shrinkCount + 1,
          tokenProfile.estimateMessage,
        );
        if (shrunk.length === 0) return undefined;
        droppedCount += historyForModel.length - shrunk.length;
        historyForModel = shrunk;
        shrinkCount += 1;
        attemptsUsed += 1;
        progress.retryCount = 0;
        correctionCount = 0;
        summaryRequest = measureSummaryRequest(historyForModel);
        const next = summaryRequest;
        const nextDroppedCount = droppedCount;
        return {
          strategy: 'compaction',
          action: 'shrink',
          rewrite: (request) => ({
            ...request,
            content: { ...request.content, messages: next.messages, usedTokens: next.usedTokens },
            attributes: {
              ...request.attributes,
              logFields: { ...request.attributes?.logFields, droppedCount: nextDroppedCount },
            },
          }),
        };
      }
      const invalidResponse = invalidResponses.get(error);
      if (invalidResponse !== undefined) {
        if (
          correctionCount >= MAX_COMPACTION_SUMMARY_CORRECTIONS ||
          attemptsUsed >= maxAttempts
        ) {
          return undefined;
        }
        const followUpMessages = buildCompactionCorrectionMessages(
          invalidResponse.message,
          invalidResponse.reason,
        );
        const followUpTokens = input.estimateMessages(followUpMessages);
        const nextEstimatedTokens = summaryRequest.estimatedTokens + followUpTokens;
        const nextUsedTokens =
          summaryRequest.usedTokens === undefined
            ? undefined
            : summaryRequest.usedTokens + followUpTokens;
        const nextSqueezedByWindow =
          maxContextTokens > 0 &&
          nextUsedTokens !== undefined &&
          compactionMaxOutputSize !== undefined &&
          maxContextTokens - nextUsedTokens < compactionMaxOutputSize;
        summaryRequest = {
          messages: [...summaryRequest.messages, ...followUpMessages],
          estimatedTokens: nextEstimatedTokens,
          usedTokens: nextUsedTokens,
          squeezedByWindow: nextSqueezedByWindow,
        };
        correctionCount += 1;
        attemptsUsed += 1;
        progress.retryCount += 1;
        return {
          strategy: 'compaction',
          action:
            invalidResponse.reason === 'tool_calls'
              ? 'reject_tool_calls'
              : 'reject_invalid_summary',
          rewrite: (request) => ({
            ...request,
            content: {
              ...request.content,
              messages: [...request.content.messages, ...followUpMessages],
              usedTokens:
                request.content.usedTokens === undefined
                  ? nextUsedTokens
                  : request.content.usedTokens + followUpTokens,
            },
          }),
        };
      }
      if (error === truncation) return undefined;
      if (!rejections.has(error) && ctx.request.policy?.retry?.infiniteRetry === true) {
        return undefined;
      }
      if (attemptsUsed >= maxAttempts) return undefined;
      if (!isRetryableGenerateError(errorFromLlmMessage(error))) return undefined;
      attemptsUsed += 1;
      const delayMs = retryBackoffDelay(progress.retryCount);
      progress.retryCount += 1;
      return { strategy: 'compaction', action: 'retry', delayMs };
    },
  };

  progress.thinkingEffort = input.resolveModelContext().thinkingLevel;
  const outcome = await input.requester
    .with({
      model: { maxOutputTokens: input.resolveMaxOutputTokens(compactionMaxOutputSize) },
      content: { messages: summaryRequest.messages, usedTokens: summaryRequest.usedTokens },
      attributes: {
        kind: 'compaction',
        turnId: input.originTurnId,
        logFields: { droppedCount },
        promptCacheProbe: 'compaction',
      },
      policy: { retry: { maxAttemptsPerStep: 1 }, recoveries: [recovery], validate },
    })
    .generate(
      {},
      {
        signal,
        onEvent: (event) => {
          if (event.type === 'llm.delta.request_id') input.onRequestId(event.requestId);
        },
      },
    );
  if (outcome.requestId !== undefined) {
    input.onRequestId(outcome.requestId);
  }
  if (outcome.type === 'failed') {
    if (outcome.error === truncation) throw new CompactionTruncatedError();
    if (invalidResponses.has(outcome.error)) {
      throw new CompactionInvalidSummaryError(outcome.error.message);
    }
    throw errorFromLlmMessage(outcome.error, outcome.diagnostics);
  }
  if (outcome.type === 'aborted') {
    const message =
      outcome.reason instanceof Error ? outcome.reason.message : 'The operation was aborted.';
    throw new DOMException(message, 'AbortError');
  }
  progress.thinkingEffort = input.resolveModelContext().thinkingLevel;
  return {
    ...collectSummary(outcome, progress.thinkingEffort),
    droppedCount,
  };
}

export function shouldRecoverFromContextOverflow(
  error: unknown,
  estimatedRequestTokens: number,
  effectiveMaxContextTokens: number,
): boolean {
  if (isCodedError(error) && error.code === ErrorCodes.CONTEXT_OVERFLOW) return true;
  if (isLlmErrorMessage(error)) {
    if (error.kind === 'context_overflow') return true;
    if (
      (error.kind !== 'status' && error.kind !== 'request_too_large') ||
      error.statusCode !== 413
    ) {
      return false;
    }
    return (
      effectiveMaxContextTokens > 0 &&
      estimatedRequestTokens >= effectiveMaxContextTokens * OVERFLOW_STATUS_RECOVERY_RATIO
    );
  }
  const statusError = findAPIStatusError(error);
  if (statusError instanceof APIContextOverflowError) return true;
  if (statusError === undefined || statusError.statusCode !== 413) return false;
  return (
    effectiveMaxContextTokens > 0 &&
    estimatedRequestTokens >= effectiveMaxContextTokens * OVERFLOW_STATUS_RECOVERY_RATIO
  );
}

export function computeObservedMaxContextTokens(
  estimatedRequestTokens: number,
  currentEffectiveMax: number,
): number | undefined {
  if (!Number.isFinite(estimatedRequestTokens) || estimatedRequestTokens <= 0) return undefined;
  const observed = Math.max(
    1,
    Math.floor(estimatedRequestTokens * OVERFLOW_CONTEXT_SAFETY_RATIO),
  );
  if (currentEffectiveMax > 0 && observed >= currentEffectiveMax) return undefined;
  return observed;
}

export function findCompactionRequestId(error: unknown): string | undefined {
  const diagnostics = errorDiagnostics(error);
  const diagnosticRequestId = diagnostics?.['requestId'];
  if (typeof diagnosticRequestId === 'string') return diagnosticRequestId;
  if (isLlmErrorMessage(error)) {
    const requestId = llmErrorRequestId(error);
    if (requestId !== undefined) return requestId;
  }
  return findAPIStatusError(error)?.requestId ?? undefined;
}

export function shrinkCompactionHistoryAfterOverflow<T extends Message>(
  messages: readonly T[],
  attempt: number,
  estimateMessage: (message: T) => number = estimateMessageTokens,
): T[] {
  if (messages.length <= 1) return messages.slice();
  const ratio = COMPACTION_OVERFLOW_SHRINK_RATIOS[
    Math.min(attempt - 1, COMPACTION_OVERFLOW_SHRINK_RATIOS.length - 1)
  ]!;
  let totalTokens = 0;
  for (const message of messages) totalTokens += estimateMessage(message);
  const tokenBudget = Math.floor(totalTokens * ratio);
  return takeRecentMessagesWithinTokenBudget(messages, tokenBudget, estimateMessage);
}

function takeRecentMessagesWithinTokenBudget<T extends Message>(
  messages: readonly T[],
  tokenBudget: number,
  estimateMessage: (message: T) => number = estimateMessageTokens,
): T[] {
  let start = messages.length;
  let tokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const messageTokens = estimateMessage(messages[i]!);
    if (tokens + messageTokens > tokenBudget) break;
    tokens += messageTokens;
    start = i;
  }
  if (start === 0) start = 1;
  return dropLeadingToolResults(messages.slice(start));
}

function dropLeadingToolResults<T extends { readonly role: string }>(messages: readonly T[]): T[] {
  let start = 0;
  while (start < messages.length && messages[start]!.role === 'tool') {
    start += 1;
  }
  return messages.slice(start);
}

function findAPIStatusError(error: unknown): APIStatusError | undefined {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current !== undefined && current !== null && !seen.has(current)) {
    if (current instanceof APIStatusError) return current;
    seen.add(current);
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

function parseCompactionSummary(
  message: AssistantMessage,
  finish: FinishInfo | undefined,
): ParsedCompactionSummary {
  if (message.toolCalls.length > 0 || finish?.finishReason === 'tool_calls') {
    return { ok: false, reason: 'tool_calls' };
  }
  const rawText = message.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('')
    .trim();
  if (rawText.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  const leadingOpen = /^<summary>\s*/i.exec(rawText);
  if (leadingOpen !== null) {
    const lastClose = findLastClosingSummaryTag(rawText, leadingOpen[0].length);
    if (lastClose < 0) return { ok: false, reason: 'malformed_summary' };
    const summary = rawText.slice(leadingOpen[0].length, lastClose).trim();
    if (summary.length === 0) return { ok: false, reason: 'malformed_summary' };
    return { ok: true, summary, rawText };
  }
  const trailingClose = /<\/summary>$/i.exec(rawText);
  if (trailingClose !== null) {
    const lineOpen = /(?:^|\r?\n)[ \t]*<summary>\s*/i.exec(rawText);
    if (lineOpen !== null && lineOpen.index + lineOpen[0].length <= trailingClose.index) {
      const summary = rawText
        .slice(lineOpen.index + lineOpen[0].length, trailingClose.index)
        .trim();
      if (summary.length === 0) return { ok: false, reason: 'malformed_summary' };
      return { ok: true, summary, rawText };
    }
  }
  const standaloneOpen = /\r?\n<summary>[ \t]*(?:\r?\n|$)/i.exec(rawText);
  if (
    standaloneOpen !== null &&
    !isInsideMarkdownFence(rawText, standaloneOpen.index) &&
    findLastClosingSummaryTag(rawText, standaloneOpen.index + standaloneOpen[0].length) < 0
  ) {
    return { ok: false, reason: 'malformed_summary' };
  }
  return { ok: true, summary: rawText, rawText };
}

function findLastClosingSummaryTag(text: string, fromIndex: number): number {
  const index = text.toLowerCase().lastIndexOf('</summary>');
  return index >= fromIndex ? index : -1;
}

function isInsideMarkdownFence(text: string, position: number): boolean {
  const fences = text.slice(0, position).match(/^ {0,3}(?:```|~~~)/gm);
  return fences !== null && fences.length % 2 === 1;
}

function buildCompactionCorrectionMessages(
  message: AssistantMessage,
  reason: 'tool_calls' | 'malformed_summary',
): Message[] {
  if (reason === 'tool_calls' && message.toolCalls.length > 0) {
    return [
      message,
      ...message.toolCalls.map((call) =>
        createToolMessage(call.id, COMPACTION_TOOL_CALL_REJECTION_TEXT, { isError: true }),
      ),
    ];
  }
  const hasAssistantContent = message.content.some((part) => !isVacuousContentPart(part));
  return hasAssistantContent
    ? [message, createUserMessage(COMPACTION_INVALID_SUMMARY_RETRY_TEXT)]
    : [createUserMessage(COMPACTION_INVALID_SUMMARY_RETRY_TEXT)];
}

function collectSummary(
  outcome: Extract<LlmOutcome, { type: 'done' }>,
  thinkingEffort: ProfileModelContext['thinkingLevel'],
): Omit<CompactionSummaryRunResult, 'droppedCount'> {
  const hasThinking =
    thinkingEffort !== 'off' || outcome.message.content.some((part) => part.type === 'think');
  const parsed = parseCompactionSummary(outcome.message, outcome.finish);
  const summary = parsed.ok ? parsed.summary : '';
  const wrapperOverheadChars = parsed.ok ? parsed.rawText.length - parsed.summary.length : 0;
  const summaryOutputTokens =
    !hasThinking &&
    usageSourceOf(outcome.usage) === 'remote' &&
    wrapperOverheadChars <= MAX_SUMMARY_WRAPPER_OVERHEAD_CHARS
      ? outcome.usage.output
      : undefined;

  return {
    summary,
    summaryOutputTokens,
    usage: usageSourceOf(outcome.usage) === 'remote' ? outcome.usage : null,
    requestId: outcome.requestId,
  };
}
