import type { Cause, StepOutcome, TurnOutcome } from '@moonshot-ai/core/loop/index';

import { CoreErrors } from '#/_base/errors/codes';
import { Error2 } from '#/_base/errors/errors';
import { PromptErrors } from '#/agent/prompt/errors';

export type TurnEndReason = 'completed' | 'cancelled' | 'failed' | 'blocked';

export function isTurnStartingBlocked(outcome: TurnOutcome): outcome is Extract<TurnOutcome, { type: 'blocked' }> {
  return outcome.type === 'blocked' && outcome.at === 'turn.starting';
}

export function stepStopReason(outcome: StepOutcome): string | undefined {
  if (outcome.type !== 'done' || outcome.cause === undefined) return undefined;
  if (outcome.cause.reason === 'stop_turn') return outcome.cause.message;
  if (outcome.cause.by === 'toolDedupe') return outcome.cause.message ?? outcome.cause.reason;
  return undefined;
}

export function turnStartingBlockedError(cause: Cause): Error2 {
  const message = cause.message ?? cause.reason;
  return new Error2(cause.reason === 'blocked' ? PromptErrors.codes.PROMPT_BLOCKED : CoreErrors.codes.INTERNAL, message);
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
