import { estimateMessageTokens } from '@moonshot-ai/core/llm/context-usage';
import {
  createToolMessage,
  createUserMessage,
  isVacuousContentPart,
  type AssistantMessage,
  type Message,
} from '@moonshot-ai/core/llm/message';
import type { LlmResponseValidator } from '@moonshot-ai/core/llm/policy/policy';
import type { LlmRecovery } from '@moonshot-ai/core/llm/policy/recovery';
import {
  llmErrorRequestId,
  type FinishInfo,
  type LlmErrorMessage,
  type LlmOutcome,
} from '@moonshot-ai/core/llm/response';
import { usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { renderPrompt } from '#/_base/utils/render-prompt';
import { retryBackoffDelay } from '#/_base/utils/retry';
import type { IAgentLoopService } from '#/agent/loop/loop';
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
import type { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';

import {
  assistantUsageOf,
  buildHistoryTokenProfile,
  compactionRequestUsedTokens,
  type CompactionCut,
} from './compactionBudget';
import compactionInstructionTemplate from './compaction-instruction.md?raw';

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
  readonly loopService: Pick<
    IAgentLoopService,
    'requester' | 'resolveModelContext' | 'resolveMaxOutputTokens'
  >;
  readonly tokenCounting: Pick<
    ISessionTokenCountingService,
    'estimateMessage' | 'estimateMessages'
  >;
  readonly signal: AbortSignal;
  readonly cut: CompactionCut;
  readonly tokensBefore: number;
  readonly baseOverheadTokens: number;
  readonly effectiveMaxContextTokens: () => number;
  readonly customInstruction?: string;
  readonly originTurnId?: number;
  readonly onOverflow: (estimatedRequestTokens: number) => void;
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

export function renderCompactionInstruction(input: {
  readonly customInstruction?: string;
}): string {
  const customInstruction = input.customInstruction?.trim() ?? '';
  return renderPrompt(compactionInstructionTemplate, {
    custom_instruction_block:
      customInstruction.length > 0 ? `\nOptional user instruction:\n${customInstruction}\n` : '',
  }).trimEnd();
}

export async function runCompactionSummaryRequest(
  input: CompactionSummaryRunInput,
): Promise<CompactionSummaryRunResult> {
  const { loopService, tokenCounting, cut, signal, progress } = input;
  const resolvedModel = loopService.resolveModelContext();
  progress.thinkingEffort = resolvedModel.thinkingLevel;
  const maxContextTokens = resolvedModel.model.maxContextSize ?? 0;
  const defaultCompactionCap =
    maxContextTokens > 0
      ? Math.min(maxContextTokens, DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS)
      : undefined;
  const compactionMaxOutputSize = resolvedModel.maxOutputSize ?? defaultCompactionCap;
  const maxAttempts = resolvedModel.compactionMaxAttempts ?? MAX_COMPACTION_RETRY_ATTEMPTS;

  const instructionMessage = createUserMessage(
    renderCompactionInstruction({ customInstruction: input.customInstruction }),
  );
  const instructionTokens = tokenCounting.estimateMessage(instructionMessage);
  const toolStubTokens = tokenCounting.estimateMessages(cut.toolStubs);
  const tokenProfile = buildHistoryTokenProfile(
    cut.summaryPrefix,
    input.baseOverheadTokens,
    (message) => tokenCounting.estimateMessage(message),
  );

  let historyForModel = cut.summaryPrefix;
  let droppedCount = 0;
  let shrinkCount = 0;
  let correctionCount = 0;
  let attemptsUsed = 1;

  const isWindowSqueezed = (usedTokens: number | undefined): boolean =>
    maxContextTokens > 0 &&
    usedTokens !== undefined &&
    compactionMaxOutputSize !== undefined &&
    maxContextTokens - usedTokens < compactionMaxOutputSize;

  const measureSummaryRequest = (messagesToCompact: readonly Message[]): SummaryRequest => {
    const activeToolStubs =
      cut.anchorIndex >= 0 && messagesToCompact.at(-1) === cut.anchor ? cut.toolStubs : [];
    const messages: Message[] = [...messagesToCompact, ...activeToolStubs, instructionMessage];
    const profiledRequestTokens = tokenProfile.estimateRequest(messages);
    const activeToolStubTokens =
      activeToolStubs.length === cut.toolStubs.length
        ? toolStubTokens
        : tokenCounting.estimateMessages(activeToolStubs);
    const estimatedTokens =
      messagesToCompact.length === cut.summaryPrefix.length
        ? Math.max(
            input.tokensBefore + activeToolStubTokens + instructionTokens,
            profiledRequestTokens,
          )
        : profiledRequestTokens;
    const usedTokens = compactionRequestUsedTokens({
      anchorUsage: assistantUsageOf(cut.anchor),
      toolStubTokens: activeToolStubTokens,
      instructionTokens,
      estimatedRequestTokens: estimatedTokens,
      maxTokens: input.effectiveMaxContextTokens(),
      droppedCount,
    });
    return {
      messages,
      estimatedTokens,
      usedTokens,
      squeezedByWindow: isWindowSqueezed(usedTokens),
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
        input.effectiveMaxContextTokens(),
      );
      const truncatedForLackOfRoom =
        summaryRequest.squeezedByWindow &&
        (error === truncation ||
          (error.kind === 'empty_response' &&
            (error.finishReason === 'truncated' || error.rawFinishReason === 'length')));
      if (isContextOverflow || truncatedForLackOfRoom) {
        if (isContextOverflow) input.onOverflow(summaryRequest.estimatedTokens);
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
        if (correctionCount >= MAX_COMPACTION_SUMMARY_CORRECTIONS || attemptsUsed >= maxAttempts) {
          return undefined;
        }
        const followUpMessages = buildCompactionCorrectionMessages(
          invalidResponse.message,
          invalidResponse.reason,
        );
        const followUpTokens = tokenCounting.estimateMessages(followUpMessages);
        const nextUsedTokens =
          summaryRequest.usedTokens === undefined
            ? undefined
            : summaryRequest.usedTokens + followUpTokens;
        summaryRequest = {
          messages: [...summaryRequest.messages, ...followUpMessages],
          estimatedTokens: summaryRequest.estimatedTokens + followUpTokens,
          usedTokens: nextUsedTokens,
          squeezedByWindow: isWindowSqueezed(nextUsedTokens),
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

  progress.thinkingEffort = loopService.resolveModelContext().thinkingLevel;
  const outcome = await loopService.requester
    .with({
      model: { maxOutputTokens: loopService.resolveMaxOutputTokens(compactionMaxOutputSize) },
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
  if (outcome.requestId !== undefined) input.onRequestId(outcome.requestId);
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
  progress.thinkingEffort = loopService.resolveModelContext().thinkingLevel;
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
  return currentEffectiveMax > 0 && observed >= currentEffectiveMax ? undefined : observed;
}

export function findCompactionRequestId(error: unknown): string | undefined {
  const diagnosticRequestId = errorDiagnostics(error)?.['requestId'];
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
  let start = messages.length;
  let tokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const messageTokens = estimateMessage(messages[i]!);
    if (tokens + messageTokens > tokenBudget) break;
    tokens += messageTokens;
    start = i;
  }
  if (start === 0) start = 1;
  while (start < messages.length && messages[start]!.role === 'tool') start += 1;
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
  if (rawText.length === 0) return { ok: false, reason: 'empty' };

  const leadingOpen = /^<summary>\s*/i.exec(rawText);
  if (leadingOpen !== null) {
    const lastClose = findLastClosingSummaryTag(rawText, leadingOpen[0].length);
    if (lastClose < 0) return { ok: false, reason: 'malformed_summary' };
    const summary = rawText.slice(leadingOpen[0].length, lastClose).trim();
    return summary.length === 0
      ? { ok: false, reason: 'malformed_summary' }
      : { ok: true, summary, rawText };
  }
  const trailingClose = /<\/summary>$/i.exec(rawText);
  if (trailingClose !== null) {
    const lineOpen = /(?:^|\r?\n)[ \t]*<summary>\s*/i.exec(rawText);
    if (lineOpen !== null && lineOpen.index + lineOpen[0].length <= trailingClose.index) {
      const summary = rawText
        .slice(lineOpen.index + lineOpen[0].length, trailingClose.index)
        .trim();
      return summary.length === 0
        ? { ok: false, reason: 'malformed_summary' }
        : { ok: true, summary, rawText };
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
  return message.content.some((part) => !isVacuousContentPart(part))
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
  const isRemote = usageSourceOf(outcome.usage) === 'remote';
  return {
    summary,
    summaryOutputTokens:
      !hasThinking && isRemote && wrapperOverheadChars <= MAX_SUMMARY_WRAPPER_OVERHEAD_CHARS
        ? outcome.usage.output
        : undefined,
    usage: isRemote ? outcome.usage : null,
    requestId: outcome.requestId,
  };
}
