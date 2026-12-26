import type { Cause, LoopEmitted, TurnOutcome } from '@moonshot-ai/core/loop/index';

import { abortError } from '#/_base/utils/abort';
import { ErrorCodes, Error2, fromErrorPayload, isCodedError, isError2, toKimiErrorPayload } from '#/errors';

import type { TurnResult } from './loop';
import type { TurnEndReason } from './turnEvents';

export function isTurnStartingBlocked(outcome: TurnOutcome): outcome is Extract<TurnOutcome, { type: 'blocked' }> {
  return outcome.type === 'blocked' && outcome.at === 'turn.starting';
}

export function turnStartingBlockedError(cause: Cause): Error2 {
  const message = cause.message ?? cause.reason;
  return new Error2(cause.reason === 'blocked' ? ErrorCodes.PROMPT_BLOCKED : ErrorCodes.INTERNAL, message);
}

export function turnOutcomeReason(outcome: TurnOutcome): TurnEndReason {
  switch (outcome.type) {
    case 'done':
      return 'completed';
    case 'aborted':
      return 'cancelled';
    case 'failed':
      return 'failed';
    case 'blocked':
      return 'blocked';
  }
}

export interface CoreTurnEndOverride {
  readonly cancellation?: { readonly reason: unknown };
  readonly steps?: number;
  readonly truncated?: boolean;
}

export function turnResultFromCoreEnded(
  event: Extract<LoopEmitted, { type: 'turn.ended' }>,
  override: CoreTurnEndOverride = {},
): TurnResult {
  const { outcome } = event;
  const steps = override.steps ?? 0;
  if (override.cancellation !== undefined || outcome.type === 'aborted') {
    const reason = override.cancellation?.reason
      ?? (outcome.type === 'aborted' ? outcome.reason : undefined)
      ?? abortError('Turn aborted');
    return { type: 'cancelled', steps, reason };
  }
  if (outcome.type === 'blocked') {
    if (outcome.at === 'turn.starting') {
      const blocked = outcome.cause.reason === 'blocked';
      const error = turnStartingBlockedError(outcome.cause);
      return blocked ? { type: 'blocked', steps: 0, error } : { type: 'failed', steps: 0, error };
    }
    return {
      type: 'failed',
      steps,
      error: new Error2(ErrorCodes.INTERNAL, outcome.cause.message ?? outcome.cause.reason),
    };
  }
  if (outcome.type === 'failed') {
    const failure = outcome.error;
    const error = (isError2(failure) ? failure : undefined)
      ?? (isCodedError(failure) ? fromErrorPayload(toKimiErrorPayload(failure)) : undefined)
      ?? failure
      ?? new Error('Turn failed');
    return { type: 'failed', steps, error };
  }
  return {
    type: 'completed',
    steps,
    truncated: override.truncated === true,
    stopReason: event.stopReason,
  };
}
