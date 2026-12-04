import { estimateUsedContextTokens } from '#/llm/context-usage';
import {
  createSystemMessage,
  TOOL_ARGUMENT_CORRECTION_ORIGIN,
  type SystemMessage,
  type ToolDescription,
} from '#/llm/message';
import { isAbortError, toLlmErrorMessage } from '#/llm/protocol/errors';
import type { LlmRequest } from '#/llm/request';
import type {
  LlmOutcome,
  LlmProviderErrorDetails,
  LlmRunEvent,
  LlmRunRequested,
  LlmRunStarted,
} from '#/llm/response';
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
  readRetryAfterMs,
  resolveMaxAttempts,
  retryBackoffDelay,
  shouldRetry,
  type LlmRetryable,
  type LlmRetryOptions,
} from './retry';
import { runAttempt } from './settle';

export type LlmPolicyList<T> = readonly T[] | (() => readonly T[]);

export interface LlmPolicy {
  readonly resolvers?: LlmPolicyList<LlmResolver>;
  readonly recoveries?: LlmPolicyList<LlmRecovery>;
  readonly retryables?: LlmPolicyList<LlmRetryable>;
  readonly retry?: LlmRetryOptions;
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
  return {
    resolvers: mergePolicyLists(base.resolvers, extra.resolvers),
    recoveries: mergePolicyLists(base.recoveries, extra.recoveries),
    retryables: mergePolicyLists(base.retryables, extra.retryables),
    ...(retry === undefined ? {} : { retry }),
  };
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

function providerErrorDetailsOf(rawError: unknown): LlmProviderErrorDetails | undefined {
  if (typeof rawError !== 'object' || rawError === null) return undefined;
  const body = (rawError as { error?: unknown }).error;
  if (typeof body !== 'object' || body === null) return undefined;
  const { param, code } = body as { param?: unknown; code?: unknown };
  const details: { param?: string; code?: string } = {
    ...(typeof param === 'string' ? { param } : {}),
    ...(typeof code === 'string' ? { code } : {}),
  };
  return details.param !== undefined || details.code !== undefined ? details : undefined;
}

function delay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    const onAbort = () => {
      clearTimeout(timer);
      finish();
    };
    function finish() {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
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

/**
 * Drives the attempts of one LLM request.
 *
 * For each attempt, applies recovery and resolvers, adds any temporary correction,
 * calls runAttempt, emits request/retry events, and enforces retry delays,
 * attempt limits, and cancellation.
 *
 * Invariants:
 * - Each attempt settles through an independent accumulator.
 * - Retry partial assistant messages never enter conversation history; only the final outcome can.
 * - Failed-attempt usage never contributes to a successful outcome or session usage.
 * - Invalid tool calls never execute; corrections use only a temporary SystemMessage.
 * - Bounded invalid-argument retries are immediate; infinite retries use Retry-After or backoff.
 * - Cancellation prevents further attempts, including while waiting for a retry delay.
 * - Final non-invalid failures may be salvaged; invalid-argument failures retain no text.
 *
 * State:
 * buildAttempt(N) -> apply recovery/resolvers -> settle
 *   done/aborted       -> return outcome
 *   failed + recovery  -> record recovery -> emit retry -> buildAttempt(1)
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
  // Currently only set for invalid tool-call arguments to guide the next generation.
  let toolArgumentCorrectionMessage: SystemMessage | undefined;
  const maxAttempts = resolveMaxAttempts(policy.retry);
  while (!signal.aborted) {
    const requestForAttempt = toolArgumentCorrectionMessage === undefined
      ? request
      : {
          ...request,
          content: {
            ...request.content,
            messages: [...request.content.messages, toolArgumentCorrectionMessage],
          },
        };
    const recoveredRequest = ledger.apply(requestForAttempt);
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
          usedTokens: estimateUsedContextTokens(resolvedRequest.content.messages, resolvedRequest.profile),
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
    const result = await runAttempt(resolvedRequest, { signal, onEvent });
    if (result.type === 'done' || result.type === 'aborted') {
      return result;
    }
    // Invalid arguments set a temporary correction. It survives transient failures
    // without a salvaged message and is cleared when another failure has output.
    if (result.error.kind === 'invalid_tool_arguments') {
      toolArgumentCorrectionMessage = createSystemMessage(result.error.message, {
        origin: { kind: TOOL_ARGUMENT_CORRECTION_ORIGIN },
      });
    } else if (result.message !== undefined) {
      toolArgumentCorrectionMessage = undefined;
    }

    const attemptFields = {
      error: result.error,
      message: result.message,
      usage: result.usage,
      headers: result.headers,
      finish: result.finish,
      messageId: result.messageId,
      requestId: result.requestId,
      timing: result.timing,
    };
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
      const providerError = providerErrorDetailsOf(result.rawError);
      const retry: LlmRunEvent = {
        ...attemptFields,
        type: 'llm.retry',
        reason: 'recovery',
        strategy: proposal.strategy,
        action: proposal.action,
        ...(providerError !== undefined ? { providerError } : {}),
      };
      log.info({ ...retry }, 'llm event');
      onEvent?.(retry);
      continue;
    }

    if (shouldRetry(policy.retry, attempt, result.error, listOf(policy.retryables))) {
      const invalidToolArguments = result.error.kind === 'invalid_tool_arguments';
      const delayMs = invalidToolArguments && policy.retry?.infiniteRetry !== true
        ? 0
        : (readRetryAfterMs(result.error) ?? retryBackoffDelay(attempt - 1));
      const retry: LlmRunEvent = {
        ...attemptFields,
        type: 'llm.retry',
        reason: invalidToolArguments ? 'invalid_tool_arguments' : 'backoff',
        failedAttempt: attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
      };
      log.info({ ...retry }, 'llm event');
      onEvent?.(retry);
      if (!(await delay(delayMs, signal))) {
        return abortedOf(result, signal.reason);
      }
      attempt += 1;
      continue;
    }

    log.error(
      {
        kind: result.error.kind,
        message: result.error.message,
        provider: resolvedRequest.model.spec.provider,
        model: resolvedRequest.model.spec.name,
        attempts: attempt,
        recoveries: ledger.applied.length,
        requestId: result.requestId ?? null,
      },
      'llm request failed',
    );
    return result;
  }

  return { type: 'aborted', message: null, usage: undefined };
}
