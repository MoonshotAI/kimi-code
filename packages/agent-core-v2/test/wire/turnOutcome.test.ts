import { describe, expect, it } from 'vitest';

import type { Cause, TurnOutcome } from '@moonshot-ai/core/loop/index';
import { ErrorCodes, Error2, toKimiErrorPayload } from '#/errors';
import {
  isTurnStartingBlocked,
  turnOutcomeReason,
  turnStartingBlockedError,
} from '#/wire/turnOutcome';

describe('turnOutcomeReason', () => {
  it.each<[TurnOutcome, ReturnType<typeof turnOutcomeReason>]>([
    [{ type: 'done' }, 'completed'],
    [{ type: 'done', cause: { by: 'afterStep', reason: 'stop_turn' } }, 'completed'],
    [{ type: 'aborted' }, 'cancelled'],
    [{ type: 'aborted', reason: new Error('stop') }, 'cancelled'],
    [{ type: 'failed' }, 'failed'],
    [{ type: 'failed', error: new Error('boom') }, 'failed'],
    [{ type: 'blocked', at: 'turn.starting', cause: { by: 'gate', reason: 'blocked' } }, 'blocked'],
    [{ type: 'blocked', at: 'step.starting', cause: { by: 'step', reason: 'step_hook_failed' } }, 'blocked'],
  ])('maps %j to %s', (outcome, expected) => {
    expect(turnOutcomeReason(outcome)).toBe(expected);
  });

  it('returns blocked for a turn.starting hook failure while toKimiErrorPayload uses internal', () => {
    const outcome: TurnOutcome = {
      type: 'blocked',
      at: 'turn.starting',
      cause: { by: 'hook', reason: 'hook_failed', message: 'hook crashed' },
    };
    expect(turnOutcomeReason(outcome)).toBe('blocked');
    expect(toKimiErrorPayload(turnStartingBlockedError(outcome.cause)).code).toBe('internal');
  });
});

describe('isTurnStartingBlocked', () => {
  it.each<[TurnOutcome, boolean]>([
    [{ type: 'blocked', at: 'turn.starting', cause: { by: 'gate', reason: 'blocked' } }, true],
    [{ type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'hook_failed' } }, true],
    [{ type: 'blocked', at: 'step.starting', cause: { by: 'step', reason: 'blocked' } }, false],
    [{ type: 'blocked', at: 'step.stopping', cause: { by: 'step', reason: 'blocked' } }, false],
    [{ type: 'blocked', at: 'step.continuing', cause: { by: 'step', reason: 'blocked' } }, false],
    [{ type: 'done' }, false],
    [{ type: 'failed', error: new Error('boom') }, false],
    [{ type: 'aborted' }, false],
  ])('classifies %j as turn.starting blocked=%s', (outcome, expected) => {
    expect(isTurnStartingBlocked(outcome)).toBe(expected);
  });
});

describe('turnStartingBlockedError', () => {
  it('maps a user-rule block to prompt.blocked Error2 and preserves it after serialization', () => {
    const error = turnStartingBlockedError({ by: 'gate', reason: 'blocked', message: 'Blocked by rule' });
    expect(error).toBeInstanceOf(Error2);
    expect(error.code).toBe(ErrorCodes.PROMPT_BLOCKED);
    expect(error.message).toBe('Blocked by rule');
    expect(toKimiErrorPayload(error)).toEqual({
      code: 'prompt.blocked',
      message: 'Blocked by rule',
      name: 'Error2',
      details: undefined,
      retryable: false,
    });
  });

  it('falls back to cause.reason when a user-rule block has no message', () => {
    const error = turnStartingBlockedError({ by: 'gate', reason: 'blocked' });
    expect(toKimiErrorPayload(error)).toEqual({
      code: 'prompt.blocked',
      message: 'blocked',
      name: 'Error2',
      details: undefined,
      retryable: false,
    });
  });

  it('maps a hook failure during turn.starting to internal Error2 and preserves it after serialization', () => {
    const error = turnStartingBlockedError({ by: 'hook', reason: 'hook_failed', message: 'Hook exited 2' });
    expect(error).toBeInstanceOf(Error2);
    expect(error.code).toBe(ErrorCodes.INTERNAL);
    expect(error.message).toBe('Hook exited 2');
    expect(toKimiErrorPayload(error)).toEqual({
      code: 'internal',
      message: 'Hook exited 2',
      name: 'Error2',
      details: undefined,
      retryable: false,
    });
  });

  it('falls back to cause.reason when a hook failure has no message', () => {
    const cause: Cause = { by: 'hook', reason: 'hook_failed' };
    const error = turnStartingBlockedError(cause);
    expect(toKimiErrorPayload(error)).toEqual({
      code: 'internal',
      message: 'hook_failed',
      name: 'Error2',
      details: undefined,
      retryable: false,
    });
  });
});
