import { createMaxStepsExceededError, type LoopTurn } from '@moonshot-ai/core/loop/index';
import { describe, expect, it } from 'vitest';

import { Error2 } from '#/_base/errors/errors';
import { abortError, userCancellationReason } from '#/_base/utils/abort';
import { createMaxStepsExceededError as createLoopMaxStepsError, type TurnResult } from '#/agent/loop/loop';
import { isRecordedTurnEndedEnvelope, turnEndedFactsOf, turnInterruptReason, type TurnInterruptReason } from '#/agent/loop/outcome';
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

describe('turnInterruptReason', () => {
  type InterruptibleTurnResult = Extract<TurnResult, { readonly type: 'cancelled' | 'failed' | 'blocked' }>;

  it.each<[string, InterruptibleTurnResult, TurnInterruptReason]>([
    ['user cancellation', { type: 'cancelled', steps: 1, reason: userCancellationReason() }, 'user_cancelled'],
    ['non-user abort error', { type: 'cancelled', steps: 1, reason: abortError('Steered') }, 'aborted'],
    ['cancelled without reason', { type: 'cancelled', steps: 0, reason: undefined }, 'aborted'],
    ['blocked result', { type: 'blocked', steps: 0, error: new Error2(ErrorCodes.PROMPT_BLOCKED, 'no') }, 'blocked'],
    ['blocked result with internal error', { type: 'blocked', steps: 0, error: createLoopMaxStepsError(5) }, 'blocked'],
    ['max steps exceeded', { type: 'failed', steps: 5, error: createLoopMaxStepsError(5) }, 'max_steps'],
    ['provider filtered Error2', { type: 'failed', steps: 2, error: new Error2(ErrorCodes.PROVIDER_FILTERED, 'filtered') }, 'filtered'],
    ['generic Error2', { type: 'failed', steps: 2, error: new Error2(ErrorCodes.INTERNAL, 'boom') }, 'error'],
    ['plain Error', { type: 'failed', steps: 2, error: new Error('boom') }, 'error'],
    ['non-Error failure', { type: 'failed', steps: 2, error: 'boom' }, 'error'],
    ['missing error', { type: 'failed', steps: 2, error: undefined }, 'error'],
    ['non-Error2 coded object', { type: 'failed', steps: 2, error: { code: ErrorCodes.PROVIDER_FILTERED, message: 'filtered' } }, 'error'],
  ])('maps %s to %s', (_label, result, expected) => {
    expect(turnInterruptReason(result)).toBe(expected);
  });
});

describe('isRecordedTurnEndedEnvelope', () => {
  const turnView = (overrides: Partial<LoopTurn> = {}): LoopTurn => ({
    id: 2,
    kind: 'prompt',
    trigger: 'normal',
    step: 1,
    bypassMaxSteps: false,
    promptOnly: false,
    pending: [],
    starting: false,
    startBlocked: false,
    gatePassed: true,
    promptIds: [],
    ...overrides,
  });

  it('accepts gate-passed and turn.starting-blocked turns and drops unstarted turns', () => {
    expect(isRecordedTurnEndedEnvelope({ type: 'turn.ended', turnId: 2, outcome: { type: 'done' } }, turnView())).toBe(true);
    expect(isRecordedTurnEndedEnvelope(
      { type: 'turn.ended', turnId: 2, outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked' } } },
      turnView({ starting: true, startBlocked: true, gatePassed: false }),
    )).toBe(true);
    expect(isRecordedTurnEndedEnvelope(
      { type: 'turn.ended', turnId: 2, outcome: { type: 'aborted', reason: userCancellationReason() } },
      turnView({ starting: true, gatePassed: false }),
    )).toBe(false);
    expect(isRecordedTurnEndedEnvelope({ type: 'turn.ended', turnId: 2, outcome: { type: 'done' } }, undefined)).toBe(false);
  });
});
