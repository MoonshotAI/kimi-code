import type { Cause, TurnOutcome } from '@moonshot-ai/core/loop/index';

import { ErrorCodes, Error2 } from '#/errors';

export type TurnEndReason = 'completed' | 'cancelled' | 'failed' | 'blocked';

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
