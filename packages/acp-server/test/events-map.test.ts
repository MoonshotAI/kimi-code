import type { TurnOutcome } from '@moonshot-ai/core/loop/index';
import { describe, expect, it } from 'vitest';

import { answerForCoreTurnOutcome, answerForTurnEnd, type TurnEndAnswer } from '../src/events-map';

describe('answerForCoreTurnOutcome', () => {
  it.each<[TurnOutcome, TurnEndAnswer]>([
    [{ type: 'done' }, { stopReason: 'end_turn' }],
    [{ type: 'done', cause: { by: 'afterStep', reason: 'max_tokens' } }, { stopReason: 'end_turn' }],
    [{ type: 'aborted' }, { stopReason: 'cancelled' }],
    [{ type: 'aborted', reason: new Error('stop') }, { stopReason: 'cancelled' }],
    [{ type: 'blocked', at: 'turn.starting', cause: { by: 'gate', reason: 'blocked' } }, { stopReason: 'refusal' }],
    [
      { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'hook_failed', message: 'Hook exited 2' } },
      { stopReason: 'refusal' },
    ],
    [{ type: 'blocked', at: 'step.starting', cause: { by: 'step', reason: 'step_hook_failed' } }, { stopReason: 'refusal' }],
  ])('maps %j to %j', (outcome, expected) => {
    expect(answerForCoreTurnOutcome(outcome)).toEqual(expected);
  });

  it('returns refusal when a failed turn carries a provider.filtered error', () => {
    const outcome: TurnOutcome = { type: 'failed', error: new Error('filtered') };
    expect(answerForCoreTurnOutcome(outcome, { code: 'provider.filtered', message: 'filtered' })).toEqual({
      stopReason: 'refusal',
    });
  });

  it('returns authRequired when a failed turn carries an auth error', () => {
    const outcome: TurnOutcome = { type: 'failed', error: new Error('sign in') };
    expect(answerForCoreTurnOutcome(outcome, { code: 'provider.auth_error', message: 'sign in' })).toEqual({
      error: expect.objectContaining({ code: -32000, message: 'Authentication required: sign in' }),
    });
  });

  it('returns an internal RequestError with the error code for other failures', () => {
    const outcome: TurnOutcome = { type: 'failed', error: new Error('boom') };
    expect(answerForCoreTurnOutcome(outcome, { code: 'provider.api_error', message: 'boom' })).toEqual({
      error: expect.objectContaining({ code: -32603, message: 'boom', data: { code: 'provider.api_error' } }),
    });
  });

  it('falls back to a default message when a failed turn has no error payload', () => {
    expect(answerForCoreTurnOutcome({ type: 'failed' })).toEqual({
      error: expect.objectContaining({ code: -32603, message: 'The turn failed.' }),
    });
  });
});

describe('answerForTurnEnd', () => {
  it('preserves max_tokens reporting for the legacy projected turn event stream', () => {
    expect(answerForTurnEnd('completed', undefined, true)).toEqual({ stopReason: 'max_tokens' });
    expect(answerForTurnEnd('completed', undefined, false)).toEqual({ stopReason: 'end_turn' });
  });
});
