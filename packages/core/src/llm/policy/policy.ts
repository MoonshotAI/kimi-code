import { estimateRequestInputTokens } from '#/llm/context-usage';
import type { SettledAssistantMessage, ToolDescription } from '#/llm/message';
import { isAbortError, toLlmErrorMessage } from '#/llm/protocol/errors';
import type { LlmRequest } from '#/llm/request';
import type {
  FinishInfo,
  LlmErrorMessage,
  LlmOutcome,
  LlmRunEvent,
  LlmRunRequested,
  LlmRunStarted,
} from '#/llm/response';
import { onAbort } from '#/utils/abort';
import { sha256Hex } from '#/utils/hash';
import { log } from '#/utils/log';

import {
  createRecoveryLedger,
  createRecoveryMemory,
  proposeFirst,
  type LlmRecovery,
  type LlmRecoveryMemory,
  type LlmRecoveryRecord,
} from './recovery';
import type { LlmResolver } from './resolver';
import {
  isRetryableError,
  readRetryAfterMs,
  resolveMaxAttempts,
  retryBackoffDelay,
  shouldRetry,
  type LlmRetryable,
  type LlmRetryOptions,
} from './retry';
import { runAttempt } from './settle';

export type LlmPolicyList<T> = readonly T[] | (() => readonly T[]);

export interface LlmValidateContext {
  readonly message: SettledAssistantMessage;
  readonly finish: FinishInfo | undefined;
  readonly request: LlmRequest;
}

export type LlmResponseValidator = (ctx: LlmValidateContext) => LlmErrorMessage | undefined;

export interface LlmPolicy {
  readonly resolvers?: LlmPolicyList<LlmResolver>;
  readonly recoveries?: LlmPolicyList<LlmRecovery>;
  readonly retryables?: LlmPolicyList<LlmRetryable>;
  readonly retry?: LlmRetryOptions;
  readonly validate?: LlmResponseValidator;
}

export interface LlmRunControl {
  readonly signal: AbortSignal;
  readonly onAttempt?: (
    request: LlmRequest,
    context: { readonly appliedRecoveries: readonly LlmRecoveryRecord[] },
  ) => void;
  readonly onEvent?: (event: LlmRunEvent) => void;
}

function mergePolicyLists<T>(
  base: LlmPolicyList<T> | undefined,
  extra: LlmPolicyList<T> | undefined,
): LlmPolicyList<T> | undefined {
  if (base === undefined) return extra;
  if (extra === undefined) return base;
  return () => [...listOf(base), ...listOf(extra)];
}

export function mergeLlmPolicies(base: LlmPolicy | undefined, extra: LlmPolicy | undefined): LlmPolicy | undefined {
  if (base === undefined) return extra;
  if (extra === undefined) return base;
  const retry = base.retry === undefined
    ? extra.retry
    : extra.retry === undefined
      ? base.retry
      : { ...base.retry, ...extra.retry };
  const validate = mergeValidators(base.validate, extra.validate);
  return {
    resolvers: mergePolicyLists(base.resolvers, extra.resolvers),
    recoveries: mergePolicyLists(base.recoveries, extra.recoveries),
    retryables: mergePolicyLists(base.retryables, extra.retryables),
    ...(retry === undefined ? {} : { retry }),
    ...(validate === undefined ? {} : { validate }),
  };
}

function mergeValidators(
  base: LlmResponseValidator | undefined,
  extra: LlmResponseValidator | undefined,
): LlmResponseValidator | undefined {
  if (base === undefined) return extra;
  if (extra === undefined) return base;
  return (ctx) => base(ctx) ?? extra(ctx);
}

function rejectionOf(
  request: LlmRequest,
  result: LlmOutcome,
  validate: LlmResponseValidator | undefined,
): Extract<LlmOutcome, { type: 'failed' }> | undefined {
  if (result.type !== 'done' || validate === undefined) return undefined;
  const error = validate({ message: result.message, finish: result.finish, request });
  if (error === undefined) return undefined;
  return { ...result, type: 'failed', error };
}

export interface LlmRequesterExecution {
  readonly recoveries: LlmRecoveryMemory;
}

export function createLlmRequesterExecution(): LlmRequesterExecution {
  return { recoveries: createRecoveryMemory() };
}

function listOf<T>(value: LlmPolicyList<T> | undefined): readonly T[] {
  if (value === undefined) return [];
  return typeof value === 'function' ? value() : value;
}

function delay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    const abortListener = onAbort(signal, finish);
    function finish(): void {
      clearTimeout(timer);
      abortListener[Symbol.dispose]();
      resolve(!signal.aborted);
    }
  });
}

function failedAttemptOf(result: Extract<LlmOutcome, { type: 'failed' }>) {
  return {
    error: result.error,
    message: result.message,
    usage: result.usage,
    headers: result.headers,
    finish: result.finish,
    messageId: result.messageId,
    requestId: result.requestId,
    timing: result.timing,
  };
}

function abortedOf(
  result: Extract<LlmOutcome, { type: 'failed' }>,
  reason: unknown,
): LlmOutcome {
  return {
    type: 'aborted',
    message: result.message ?? null,
    reason,
    usage: result.usage,
    headers: result.headers,
    finish: result.finish,
    messageId: result.messageId,
    requestId: result.requestId,
    timing: result.timing,
  };
}

const toolSignature = ({ name, description, parameters }: ToolDescription) => ({
  name,
  description,
  parameters,
});

export function llmStartedEvent(request: LlmRequest): LlmRunStarted {
  const { model, profile, content } = request;
  const encoder = new TextEncoder();
  const systemPromptHash =
    profile?.systemPrompt === undefined ? undefined : sha256Hex(encoder.encode(profile.systemPrompt));
  const toolsHash =
    profile?.tools === undefined
      ? undefined
      : sha256Hex(
          encoder.encode(
            JSON.stringify(profile.tools.map(toolSignature)),
          ),
        );
  return {
    type: 'llm.started',
    provider: model.spec.provider,
    model: model.spec.name,
    thinkingEffort: model.thinking?.effort,
    thinkingKeep: model.thinking?.keep,
    temperature: model.sampling?.temperature,
    topP: model.sampling?.topP,
    maxOutputTokens: model.maxOutputTokens,
    systemPromptHash,
    toolsHash,
    messageCount: content.messages.length,
  };
}

function requestedKindOf(kind: string | undefined): LlmRunRequested['kind'] {
  if (kind === 'loop' || kind === 'compaction' || kind === 'prediction') return kind;
  return undefined;
}

export function llmRequestedEvent(request: LlmRequest, attempt: number): LlmRunRequested {
  const { maxOutputTokens, ...summary } = llmStartedEvent(request);
  const encoder = new TextEncoder();
  const attributes = request.attributes;
  const kind = requestedKindOf(attributes?.kind);
  const turnStep = attributes?.turnId === undefined
    ? undefined
    : attributes.step === undefined
      ? undefined
      : `${String(attributes.turnId)}.${String(attributes.step)}`;
  const droppedCount = attributes?.logFields?.['droppedCount'];
  return {
    ...summary,
    type: 'llm.requested',
    ...(kind === undefined ? {} : { kind }),
    ...(attributes?.modelAlias === undefined ? {} : { modelAlias: attributes.modelAlias }),
    ...(turnStep === undefined ? {} : { turnStep }),
    ...(typeof droppedCount === 'number' ? { droppedCount } : {}),
    maxTokens: typeof maxOutputTokens === 'number' ? maxOutputTokens : undefined,
    systemPromptHash: summary.systemPromptHash ?? sha256Hex(encoder.encode('')),
    toolsHash: summary.toolsHash ?? sha256Hex(encoder.encode('[]')),
    attempt: String(attempt),
  };
}

export async function runLlmRequest(
  request: LlmRequest,
  control: LlmRunControl,
  execution: LlmRequesterExecution = createLlmRequesterExecution(),
): Promise<LlmOutcome> {
  let outcome: LlmOutcome;
  try {
    const started: LlmRunEvent = llmStartedEvent(request);
    log.info({ ...started }, 'llm event');
    control.onEvent?.(started);
    outcome = await runAttempts(request, control, execution.recoveries);
  } catch (error) {
    if (control.signal.aborted || isAbortError(error)) {
      outcome = { type: 'aborted', message: null, usage: undefined };
    } else {
      const llmError = toLlmErrorMessage(error);
      log.error(
        {
          kind: llmError.kind,
          message: llmError.message,
          provider: request.model.spec.provider,
          model: request.model.spec.name,
        },
        'llm request threw before completion',
      );
      outcome = {
        type: 'failed',
        error: llmError,
        rawError: error,
        diagnostics: request.protocol.base.diagnoseError?.({ error: llmError, rawError: error }),
      };
    }
  }
  const ended: LlmRunEvent = { type: 'llm.ended', outcome };
  log.info({ ...ended }, 'llm event');
  control.onEvent?.(ended);
  return outcome;
}

function formatRetryWait(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0 ? `${hours}h` : `${hours}h ${remainingMinutes}m`;
}

function exhaustedRateLimitError(
  error: LlmErrorMessage,
  attempts: number,
  retryables: readonly LlmRetryable[],
): LlmErrorMessage {
  if (error.kind !== 'rate_limit' || attempts <= 1) return error;
  if (!isRetryableError(error, retryables)) return error;

  const retries = attempts - 1;
  const summary = `Rate limit persisted after ${attempts} attempts (${retries === 1 ? '1 retry' : `${retries} retries`}).`;
  const retryAfterMs = readRetryAfterMs(error);
  const waitHint =
    retryAfterMs === undefined
      ? 'Please wait for the provider rate limit window to reset before retrying.'
      : `Please wait at least ${formatRetryWait(retryAfterMs)} before retrying.`;
  const hint = `${summary} ${waitHint}`;
  return { ...error, message: error.message.length > 0 ? `${error.message}\n${hint}` : hint };
}

/**
 * Drives the attempts of one LLM request.
 *
 * For each attempt, applies recovery and resolvers, calls runAttempt,
 * emits request/retry events, and enforces retry delays, attempt limits,
 * and cancellation.
 *
 * Invariants:
 * - Each attempt settles through an independent accumulator.
 * - Retry partial assistant messages never enter conversation history; only the final outcome can.
 * - Failed-attempt usage never contributes to a successful outcome or session usage.
 * - Retries use Retry-After when provided, otherwise exponential backoff.
 * - Cancellation prevents further attempts, including while waiting for a retry delay.
 * - Final failures may salvage usable assistant text without tool calls.
 *
 * State:
 * buildAttempt(N) -> apply recovery/resolvers -> settle
 *   done/aborted       -> return outcome
 *   done + rejected    -> failed with the validator's error; only recoveries may retry it
 *   failed + recovery  -> record recovery -> emit retry -> wait delayMs -> buildAttempt(1)
 *   failed + retryable -> emit retry -> wait -> buildAttempt(N + 1)
 *   failed + terminal  -> return failed
 *   abort at any point -> return aborted
 */
async function runAttempts(
  request: LlmRequest,
  control: LlmRunControl,
  recoveries: LlmRecoveryMemory,
): Promise<LlmOutcome> {
  const { signal, onEvent } = control;
  const policy = request.policy ?? {};
  const ledger = createRecoveryLedger(recoveries.read(request));
  let attempt = 1;
  const maxAttempts = resolveMaxAttempts(policy.retry);
  while (!signal.aborted) {
    const recoveredRequest = ledger.apply(request);
    let resolvedRequest = recoveredRequest;
    let recoveryRequest = recoveredRequest;
    for (const resolver of listOf(policy.resolvers)) {
      resolvedRequest = await resolver.resolve(resolvedRequest, {
        signal,
        appliedRecoveries: ledger.applied,
        report: (notice) => {
          const event: LlmRunEvent = {
            type: 'llm.notice',
            notice: { ...notice, source: resolver.id },
          };
          log.info({ ...event }, 'llm event');
          onEvent?.(event);
        },
      });
      if (resolver.recoveryRequest === 'resolved') recoveryRequest = resolvedRequest;
      if (signal.aborted) {
        return { type: 'aborted', message: null, usage: undefined };
      }
    }

    if (resolvedRequest.content.usedTokens === undefined) {
      resolvedRequest = {
        ...resolvedRequest,
        content: {
          ...resolvedRequest.content,
          usedTokens: estimateRequestInputTokens(resolvedRequest),
        },
      };
    }

    control.onAttempt?.(resolvedRequest, { appliedRecoveries: ledger.applied });
    const requested: LlmRunEvent = llmRequestedEvent(resolvedRequest, attempt);
    log.info({ ...requested }, 'llm event');
    onEvent?.(requested);
    log.debug(
      {
        attempt,
        maxAttempts,
        provider: resolvedRequest.model.spec.provider,
        model: resolvedRequest.model.spec.name,
        recoveries: ledger.applied.length,
      },
      'llm attempt',
    );
    const settled = await runAttempt(resolvedRequest, { signal, onEvent });
    const rejection = rejectionOf(resolvedRequest, settled, policy.validate);
    const result = rejection ?? settled;
    if (result.type === 'done' || result.type === 'aborted') {
      return result;
    }

    const proposal = await proposeFirst(listOf(policy.recoveries), {
      error: result.error,
      request: recoveryRequest,
      resolvedRequest,
      appliedRecoveries: ledger.applied,
      endpoint: recoveryRequest.endpoint,
      rawError: result.rawError,
      signal,
    });
    if (proposal !== undefined) {
      proposal.beforeNextAttempt?.();
      ledger.record(proposal);
      recoveries.record(request, proposal);
      attempt = 1;
      const retry: LlmRunEvent = {
        type: 'llm.retry',
        reason: 'recovery',
        strategy: proposal.strategy,
        action: proposal.action,
        ...failedAttemptOf(result),
      };
      log.info({ ...retry }, 'llm event');
      onEvent?.(retry);
      if (proposal.delayMs !== undefined && !(await delay(proposal.delayMs, signal))) {
        return abortedOf(result, signal.reason);
      }
      continue;
    }

    if (rejection === undefined && shouldRetry(policy.retry, attempt, result.error, listOf(policy.retryables))) {
      const delayMs = readRetryAfterMs(result.error) ?? retryBackoffDelay(attempt - 1);
      const retry: LlmRunEvent = {
        type: 'llm.retry',
        reason: 'backoff',
        failedAttempt: attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
        ...failedAttemptOf(result),
      };
      log.info({ ...retry }, 'llm event');
      onEvent?.(retry);
      if (!(await delay(delayMs, signal))) {
        return abortedOf(result, signal.reason);
      }
      attempt += 1;
      continue;
    }

    const error = exhaustedRateLimitError(result.error, attempt, listOf(policy.retryables));
    log.error(
      {
        kind: error.kind,
        message: error.message,
        provider: resolvedRequest.model.spec.provider,
        model: resolvedRequest.model.spec.name,
        attempts: attempt,
        recoveries: ledger.applied.length,
        requestId: result.requestId ?? null,
      },
      'llm request failed',
    );
    return error === result.error ? result : { ...result, error };
  }

  return { type: 'aborted', message: null, usage: undefined };
}
