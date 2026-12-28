import {
  llmRequestedEvent,
  type LlmPolicy,
  type LlmPolicyList,
  type LlmRunControl,
} from '@moonshot-ai/core/llm/policy/policy';
import { createRecoveryLedger, proposeFirst, type LlmRecoveryMemory } from '@moonshot-ai/core/llm/policy/recovery';
import { readRetryAfterMs, resolveMaxAttempts, retryBackoffDelay, shouldRetry } from '@moonshot-ai/core/llm/policy/retry';
import { isAbortError, toLlmErrorMessage } from '@moonshot-ai/core/llm/protocol/errors';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';

function listOf<T>(value: LlmPolicyList<T> | undefined): readonly T[] {
  return value === undefined ? [] : typeof value === 'function' ? value() : value;
}

function applyResponseValidation(request: LlmRequest, settled: LlmOutcome, policy: LlmPolicy): LlmOutcome {
  if (settled.type !== 'done' || policy.validate === undefined) return settled;
  const validationError = policy.validate({ message: settled.message, finish: settled.finish, request });
  return validationError === undefined ? settled : { ...settled, type: 'failed', error: validationError };
}

function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve(!signal.aborted);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function toSettledFailure(error: unknown, signal: AbortSignal): LlmOutcome {
  if (signal.aborted || isAbortError(error)) return { type: 'aborted', message: null, usage: undefined, reason: signal.reason };
  return { type: 'failed', error: toLlmErrorMessage(error), rawError: error };
}

export async function runExternalRequestPolicy(
  request: LlmRequest,
  control: LlmRunControl,
  recoveries: LlmRecoveryMemory,
  runAttemptFn: (attemptRequest: LlmRequest, control: LlmRunControl) => Promise<LlmOutcome>,
): Promise<LlmOutcome> {
  const policy = request.policy ?? {};
  const ledger = createRecoveryLedger(recoveries.read(request));
  const maxAttempts = resolveMaxAttempts(policy.retry);
  let attempt = 1;

  while (!control.signal.aborted) {
    const attemptRequest = ledger.apply(request);
    control.onAttempt?.(attemptRequest, { appliedRecoveries: ledger.applied });
    control.onEvent?.(llmRequestedEvent(attemptRequest, attempt));

    let settled: LlmOutcome;
    try {
      settled = await runAttemptFn(attemptRequest, control);
    } catch (error) {
      settled = toSettledFailure(error, control.signal);
    }
    const outcome = applyResponseValidation(attemptRequest, settled, policy);
    if (outcome.type === 'done' || outcome.type === 'aborted') return outcome;
    const rejected = outcome !== settled;

    const proposal = await proposeFirst(listOf(policy.recoveries), {
      error: outcome.error,
      request: attemptRequest,
      resolvedRequest: attemptRequest,
      appliedRecoveries: ledger.applied,
      endpoint: attemptRequest.endpoint,
      rawError: outcome.rawError,
      signal: control.signal,
    });

    if (proposal === undefined) {
      if (rejected || !shouldRetry(policy.retry, attempt, outcome.error, listOf(policy.retryables))) return outcome;
      const delayMs = readRetryAfterMs(outcome.error) ?? retryBackoffDelay(attempt - 1);
      control.onEvent?.({
        type: 'llm.retry',
        reason: 'backoff',
        error: outcome.error,
        usage: outcome.usage,
        requestId: outcome.requestId,
        failedAttempt: attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
      });
      if (!(await sleepUnlessAborted(delayMs, control.signal))) {
        return { type: 'aborted', message: null, usage: undefined, reason: control.signal.reason };
      }
      attempt += 1;
      continue;
    }

    proposal.beforeNextAttempt?.();
    ledger.record(proposal);
    recoveries.record(request, proposal);
    attempt = 1;
    control.onEvent?.({
      type: 'llm.retry',
      reason: 'recovery',
      strategy: proposal.strategy,
      action: proposal.action,
      error: outcome.error,
      usage: outcome.usage,
      requestId: outcome.requestId,
    });
    if (proposal.delayMs !== undefined && !(await sleepUnlessAborted(proposal.delayMs, control.signal))) {
      return { type: 'aborted', message: null, usage: undefined, reason: control.signal.reason };
    }
  }

  return { type: 'aborted', message: null, usage: undefined, reason: control.signal.reason };
}
