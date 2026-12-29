import { createMaxStepsExceededError } from '@moonshot-ai/core/loop/index';
import { describe, expect, it } from 'vitest';

import { userCancellationReason } from '#/_base/utils/abort';
import { turnEndedFactsOf } from '#/agent/loop/outcome';
import { ErrorCodes } from '#/errors';

describe('turnEndedFactsOf', () => {
  it('keeps requestId and durationMs on completed turns without interruptReason', () => {
    expect(turnEndedFactsOf({ type: 'turn.ended', turnId: 3, outcome: { type: 'done' }, durationMs: 42 }, 'req_1')).toEqual({
      turnId: 3,
      reason: 'completed',
      durationMs: 42,
      requestId: 'req_1',
    });
  });

  it('suppresses requestId on user-cancelled turns and reports user_cancelled', () => {
    expect(turnEndedFactsOf(
      { type: 'turn.ended', turnId: 4, outcome: { type: 'aborted', reason: userCancellationReason() }, durationMs: 7 },
      'req_ignored',
    )).toEqual({
      turnId: 4,
      reason: 'cancelled',
      interruptReason: 'user_cancelled',
      durationMs: 7,
    });
  });

  it('normalizes core max-steps failures to max_steps with loop.max_steps_exceeded', () => {
    const facts = turnEndedFactsOf(
      { type: 'turn.ended', turnId: 5, outcome: { type: 'failed', error: createMaxStepsExceededError(2) }, durationMs: 15 },
      'req_2',
    );
    expect(facts).toMatchObject({
      turnId: 5,
      reason: 'failed',
      interruptReason: 'max_steps',
      durationMs: 15,
      requestId: 'req_2',
      error: { code: 'loop.max_steps_exceeded' },
    });
  });

  it('maps turn.starting hook blocks to blocked with prompt.blocked and no requestId', () => {
    expect(turnEndedFactsOf(
      { type: 'turn.ended', turnId: 6, outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'no' } } },
      'req_ignored',
    )).toMatchObject({
      turnId: 6,
      reason: 'blocked',
      interruptReason: 'blocked',
      error: { code: ErrorCodes.PROMPT_BLOCKED, message: 'no' },
    });
    expect('requestId' in turnEndedFactsOf(
      { type: 'turn.ended', turnId: 6, outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked' } } },
      'req_ignored',
    )).toBe(false);
  });
});
