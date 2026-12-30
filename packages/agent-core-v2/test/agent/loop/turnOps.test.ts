import { produce } from 'immer';
import { describe, expect, it } from 'vitest';

import { abortError, userCancellationReason } from '#/_base/utils/abort';
import {
  ContextAppendLoopEvent,
  ContextApplyCompaction,
  ContextClear,
  ContextUndo,
} from '#/agent/contextMemory/contextEvents';
import { createMaxStepsExceededError, type TurnResult } from '#/agent/loop/loop';
import type { Event2, Event2Class } from '#/app/event/event2';
import { ErrorCodes, Error2 } from '#/errors';
import type { FoldContext } from '#/state/state';
import {
  TurnCancel,
  TurnEnded,
  turnInterruptReason,
  turnKey,
  TurnPrompt,
  type TurnInterruptReason,
  type TurnModelState,
} from '#/agent/loop/turnOps';

const foldContext: FoldContext = {
  silent: false,
  checkpoint: () => {},
  clearCheckpoints: () => {},
  undoToCheckpoint: () => {},
  emit: () => {},
};

function fold(s: TurnModelState, event: Event2): TurnModelState {
  const entry = turnKey.replayable.folds.get(event.constructor as Event2Class);
  if (entry === undefined) throw new Error(`turn model fold not registered for '${event.type}'`);
  return produce(s, (draft) => entry(draft, event, foldContext) as void);
}

function foldLoopEvent(s: TurnModelState, turnId: string): TurnModelState {
  return fold(s, new ContextAppendLoopEvent({ agentId: 'main', event: { type: 'step.begin', uuid: 'step-0', turnId } }));
}

describe('turnKey lastEnded', () => {
  it('keeps the stored outcome across prompts and queued cancels', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 0, reason: 'failed', durationMs: 10 }));
    expect(s.lastEnded).toMatchObject({ turnId: 0, reason: 'failed' });
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    expect(s.lastEnded?.reason).toBe('failed');
    s = fold(s, new TurnCancel({ agentId: 'main', turnId: 1, target: 'queued' }));
    expect(s.lastEnded?.reason).toBe('failed');
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 1, reason: 'completed' }));
    expect(s.lastEnded).toMatchObject({ turnId: 1, reason: 'completed' });
  });

  it('clears the stored outcome once a newer turn starts producing', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 0, reason: 'failed' }));
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = foldLoopEvent(s, '1');
    expect(s.lastEnded).toBeUndefined();
  });

  it('keeps the stored outcome on the same turn’s own events', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = foldLoopEvent(s, '0');
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }));
    s = foldLoopEvent(s, '0');
    expect(s.lastEnded?.reason).toBe('completed');
  });

  it('clears the stored outcome when an undo rewinds the turn it describes', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed', durationMs: 10 }));
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 1, reason: 'cancelled', durationMs: 10 }));
    expect(s.lastEnded?.reason).toBe('cancelled');
    s = fold(s, new ContextUndo({ agentId: 'main', count: 1 }));
    expect(s.anchorTurnIds).toEqual([0]);
    expect(s.lastEnded).toBeUndefined();
  });

  it('keeps the stored outcome when an undo rewinds only later turns', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed', durationMs: 10 }));
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new ContextUndo({ agentId: 'main', count: 1 }));
    expect(s.lastEnded).toMatchObject({ turnId: 0, reason: 'completed' });
  });

  it('clears the stored outcome when the undo count exceeds the tracked anchors', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnEnded({ agentId: 'main', turnId: 0, reason: 'cancelled', durationMs: 10 }));
    s = fold(s, new ContextUndo({ agentId: 'main', count: 2 }));
    expect(s.anchorTurnIds).toEqual([]);
    expect(s.lastEnded).toBeUndefined();
  });

  it('starts without a stored outcome', () => {
    expect(turnKey.initial().lastEnded).toBeUndefined();
  });
});

describe('turnKey anchorTurnIds', () => {
  const cronOrigin = {
    kind: 'cron_job',
    jobId: 'j1',
    cron: '0 9 * * *',
    recurring: true,
    coalescedCount: 0,
    stale: false,
  } as const;

  it('records undo-anchor prompt turns and skips non-anchor turns', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: cronOrigin }));
    s = fold(
      s,
      new TurnPrompt({
        agentId: 'main',
        input: [],
        trigger: 'normal',
        origin: {
          kind: 'plugin_command',
          activationId: 'a1',
          pluginId: 'p',
          commandName: 'c',
          trigger: 'user-slash',
        },
      }),
    );
    expect(s.anchorTurnIds).toEqual([0, 2]);
  });

  it('assigns the consumed id before cancelled-queued skips', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnCancel({ agentId: 'main', turnId: 1, target: 'queued' }));
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    expect(s.anchorTurnIds).toEqual([0, 2]);
  });

  it('drops trailing anchors on context.undo and resets on compaction and clear', () => {
    let s = turnKey.initial();
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new ContextUndo({ agentId: 'main', count: 1 }));
    expect(s.anchorTurnIds).toEqual([0]);

    s = fold(
      s,
      new ContextApplyCompaction({ agentId: 'main', summary: 'summary', compactedCount: 2 }),
    );
    expect(s.anchorTurnIds).toEqual([]);

    s = fold(s, new TurnPrompt({ agentId: 'main', input: [], trigger: 'normal', origin: { kind: 'user' } }));
    s = fold(s, new ContextClear({ agentId: 'main' }));
    expect(s.anchorTurnIds).toEqual([]);
  });
});

describe('TurnEnded serialization', () => {
  it('emits the op record shape without the bus-only interruptReason', () => {
    const event = new TurnEnded(
      {
        agentId: 'main',
        turnId: 3,
        reason: 'cancelled',
        durationMs: 12,
        interruptReason: 'user_cancelled',
      },
      42,
    );
    expect(event.serialize()).toEqual({
      type: 'turn.ended',
      agentId: 'main',
      turnId: 3,
      reason: 'cancelled',
      durationMs: 12,
      time: 42,
    });
  });

  it('omits absent optional fields from the record', () => {
    const event = new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }, 7);
    expect(event.serialize()).toEqual({
      type: 'turn.ended',
      agentId: 'main',
      turnId: 0,
      reason: 'completed',
      time: 7,
    });
  });
});

describe('turnInterruptReason', () => {
  type InterruptibleTurnResult = Extract<TurnResult, { readonly type: 'cancelled' | 'failed' | 'blocked' }>;

  it.each<[string, InterruptibleTurnResult, TurnInterruptReason]>([
    ['user cancellation', { type: 'cancelled', steps: 1, reason: userCancellationReason() }, 'user_cancelled'],
    ['non-user abort error', { type: 'cancelled', steps: 1, reason: abortError('Steered') }, 'aborted'],
    ['cancelled without reason', { type: 'cancelled', steps: 0, reason: undefined }, 'aborted'],
    ['blocked result', { type: 'blocked', steps: 0, error: new Error2(ErrorCodes.PROMPT_BLOCKED, 'no') }, 'blocked'],
    ['blocked result with internal error', { type: 'blocked', steps: 0, error: createMaxStepsExceededError(5) }, 'blocked'],
    ['max steps exceeded', { type: 'failed', steps: 5, error: createMaxStepsExceededError(5) }, 'max_steps'],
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
