import { afterEach, describe, expect, it, vi } from 'vitest';

import { createUserMessage, type FinishInfo, type ToolCall } from '#/llm/message';
import type { LlmOutcome, LlmRunEvent } from '#/llm/response';
import type { LoopToolContext } from '#/loop/create-loop';
import type { Cause } from '#/loop/contract/outcome';
import { createLoop, type LoopEmitted } from '#/loop/index';
import { ToolExecutor } from '#/tool/tool-executor';
import { deferred, done, fullRequester } from './helpers';

type TurnEndedEvent = Extract<LoopEmitted, { type: 'turn.ended' }>;

const call = (id: string, name = 'work'): ToolCall => ({ type: 'function', id, name, arguments: '{}' });
const requestedEvent = (): LlmRunEvent => ({
  type: 'llm.requested',
  provider: 'test',
  model: 'test-model',
  systemPromptHash: 'sys',
  toolsHash: 'tools',
  attempt: 1,
  messageCount: 1,
});

function recordEvents(loop: ReturnType<typeof createLoop>): LoopEmitted[] {
  const events: LoopEmitted[] = [];
  loop.subscribe((event) => events.push(event));
  return events;
}

function turnEnded(events: readonly LoopEmitted[], turnId = 0): TurnEndedEvent {
  const ended = events.find((event): event is TurnEndedEvent => event.type === 'turn.ended' && event.turnId === turnId);
  expect(ended).toBeDefined();
  return ended!;
}

function workExecutor(
  execute: () => Promise<{ content: { type: 'text'; text: string }[]; stopTurn?: boolean; stopTurnReason?: string }> = async () => ({ content: [{ type: 'text', text: 'ok' }] }),
) {
  return new ToolExecutor<LoopToolContext>([{
    name: 'work',
    description: 'work',
    parameters: { type: 'object' },
    execute,
  }]);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('loop turn.ended.durationMs', () => {
  it('counts turn.starting and message.appending hook time from turn creation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const loop = createLoop({
      requester: fullRequester(() => {
        vi.advanceTimersByTime(35);
        return done('reply', { requestId: 'req-1' });
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => {
          vi.advanceTimersByTime(40);
        },
        'message.appending': () => {
          vi.advanceTimersByTime(25);
        },
      },
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'done' });
      expect(turnEnded(events)).toMatchObject({ durationMs: 100 });
      expect(events.find((event) => event.type === 'llm.ended')).toMatchObject({ outcome: { requestId: 'req-1' } });
    } finally {
      await loop.close();
    }
  });

  it('counts turn.starting hook time and proceeds even when the hook returns a blocked verdict', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const cause: Cause = { by: 'prompt', reason: 'blocked', message: 'gate closed' };
    const loop = createLoop({
      requester: fullRequester(() => {
        vi.advanceTimersByTime(35);
        return done('reply', { requestId: 'req-1' });
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => {
          vi.advanceTimersByTime(25);
          return { type: 'blocked', cause } as unknown as void;
        },
      },
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'done' });
      const ended = turnEnded(events);
      expect(ended.outcome).toMatchObject({ type: 'done' });
      expect(ended.durationMs).toBeGreaterThanOrEqual(60);
      expect(ended).not.toHaveProperty('requestId');
      expect(events.find((event) => event.type === 'llm.ended')).toMatchObject({ outcome: { requestId: 'req-1' } });
    } finally {
      await loop.close();
    }
  });

  it('keeps promptOnly durationMs at zero even when starting and appending hooks take time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const loop = createLoop({
      requester: fullRequester(() => {
        throw new Error('promptOnly must not request a model');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => {
          vi.advanceTimersByTime(40);
        },
        'message.appending': () => {
          vi.advanceTimersByTime(25);
        },
      },
    });
    const events = recordEvents(loop);
    try {
      loop.notify(createUserMessage('background done', { promptId: 'np1', promptOnly: true }));
      await loop.waitForIdle();
      expect(turnEnded(events)).toMatchObject({
        outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
        durationMs: 0,
      });
      expect(turnEnded(events)).not.toHaveProperty('requestId');
    } finally {
      await loop.close();
    }
  });
});

describe('loop turn.ended echo removal and step stop facts', () => {
  it.each<{ label: string; finish?: FinishInfo }>([
    { label: 'completed', finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
    { label: 'truncated', finish: { finishReason: 'truncated', rawFinishReason: 'length' } },
    { label: 'tool_calls without calls', finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } },
    { label: 'missing finish' },
  ])('carries no echo fields on turn.ended for normal model finish: $label', async ({ finish }) => {
    const loop = createLoop({
      requester: fullRequester(() => done('reply', { finish })),
      executor: new ToolExecutor([]),
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'done' });
      expect(turnEnded(events)).not.toHaveProperty('stopReason');
    } finally {
      await loop.close();
    }
  });

  it('carries no echo fields on turn.ended after tool steps finish normally', async () => {
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c1')] }) : done('final'))),
      executor: workExecutor(),
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'done' });
      expect(turnEnded(events)).not.toHaveProperty('stopReason');
    } finally {
      await loop.close();
    }
  });

  it.each<{ label: string; cause: Cause; expected: string | undefined }>([
    {
      label: 'with message',
      cause: { by: 'tool', reason: 'stop_turn', message: 'halted by guard' },
      expected: 'halted by guard',
    },
    {
      label: 'without message',
      cause: { by: 'goal', reason: 'stop_turn' },
      expected: undefined,
    },
    {
      label: 'toolDedupe with message',
      cause: { by: 'toolDedupe', reason: 'repeat_breaker', message: 'repeat_breaker' },
      expected: 'repeat_breaker',
    },
    {
      label: 'toolDedupe falls back to reason',
      cause: { by: 'toolDedupe', reason: 'repeat_breaker' },
      expected: 'repeat_breaker',
    },
  ])('keeps stop cause on step.ended without echoing onto turn.ended: $label', async ({ cause }) => {
    const loop = createLoop({
      requester: fullRequester(() => done('reply', { requestId: 'req-1' })),
      executor: new ToolExecutor([]),
      hook: {
        'step.stopping': () => ({ type: 'done', cause }),
      },
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toEqual({ type: 'done', cause });
      const ended = turnEnded(events);
      expect(events.find((event) => event.type === 'step.ended')).toMatchObject({ outcome: { type: 'done', cause } });
      expect(events.find((event) => event.type === 'llm.ended')).toMatchObject({ outcome: { requestId: 'req-1' } });
      expect(ended).not.toHaveProperty('stopReason');
      expect(ended).not.toHaveProperty('requestId');
    } finally {
      await loop.close();
    }
  });

  it.each<{ label: string; reason?: string }>([
    { label: 'with stopTurnReason', reason: 'tool finished early' },
    { label: 'without stopTurnReason', reason: undefined },
  ])('keeps tool stopTurn cause on step.ended without echoing onto turn.ended: $label', async ({ reason }) => {
    const loop = createLoop({
      requester: fullRequester(() => done('', { toolCalls: [call('c1')], requestId: 'req-1' })),
      executor: workExecutor(async () => ({
        content: [{ type: 'text', text: 'done' }],
        stopTurn: true,
        stopTurnReason: reason,
      })),
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'done' });
      const ended = turnEnded(events);
      expect(events.find((event) => event.type === 'step.ended')).toMatchObject({
        outcome: { type: 'done', cause: { by: 'tool', reason: 'stop_turn', ...(reason === undefined ? {} : { message: reason }) } },
      });
      expect(ended).not.toHaveProperty('stopReason');
      expect(ended).not.toHaveProperty('requestId');
    } finally {
      await loop.close();
    }
  });
});

describe('loop llm.ended requestId without turn.ended echo', () => {
  it('reports the final step requestId and does not leak an earlier step id when the final reply has none', async () => {
    for (const finalRequestId of ['req-2', undefined]) {
      let step = 0;
      const loop = createLoop({
        requester: fullRequester(() => (++step === 1
          ? done('', { toolCalls: [call('c1')], requestId: 'req-1' })
          : done('final', { requestId: finalRequestId }))),
        executor: workExecutor(),
      });
      const events = recordEvents(loop);
      try {
        await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'done' });
        const settlements = events.filter((event) => event.type === 'llm.ended').map((event) => event.outcome.requestId);
        expect(settlements).toEqual(['req-1', finalRequestId]);
        expect(turnEnded(events)).not.toHaveProperty('requestId');
      } finally {
        await loop.close();
      }
    }
  });

  it('ignores an intermediate stream requestId delta when the settled failed outcome has none', async () => {
    const loop = createLoop({
      requester: fullRequester((_request, control): LlmOutcome => {
        control.onEvent?.(requestedEvent());
        control.onEvent?.({ type: 'llm.delta.request_id', requestId: 'req-stream-only' });
        return {
          type: 'failed',
          error: { kind: 'connection', message: 'terminated', retryable: false },
        };
      }),
      executor: new ToolExecutor([]),
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'failed' });
      expect(events.find((event) => event.type === 'llm.ended')).toMatchObject({ outcome: { type: 'failed', requestId: undefined } });
      expect(turnEnded(events)).not.toHaveProperty('requestId');
    } finally {
      await loop.close();
    }
  });

  it('preserves the settled failed outcome requestId on llm.ended without turn.ended echo', async () => {
    const loop = createLoop({
      requester: fullRequester((): LlmOutcome => ({
        type: 'failed',
        requestId: 'req-settled-failure',
        error: {
          kind: 'status',
          message: 'Try later',
          statusCode: 503,
          requestId: 'req-error-only',
          retryAfterMs: null,
          headers: { 'x-trace-id': 'trace-503' },
          retryable: true,
        },
      })),
      executor: new ToolExecutor([]),
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'failed' });
      expect(events.find((event) => event.type === 'llm.ended')).toMatchObject({
        outcome: { type: 'failed', requestId: 'req-settled-failure' },
      });
      expect(turnEnded(events)).not.toHaveProperty('requestId');
    } finally {
      await loop.close();
    }
  });

  it('does not leak an earlier step requestId when a later step fails or is blocked before a response id', async () => {
    const blockedCause: Cause = { by: 'guard', reason: 'blocked' };
    for (const mode of ['failed', 'blocked'] as const) {
      let step = 0;
      const loop = createLoop({
        requester: fullRequester(() => (++step === 1
          ? done('', { toolCalls: [call('c1')], requestId: 'req-1' })
          : { type: 'failed', error: { kind: 'connection', message: 'boom', retryable: false } })),
        executor: workExecutor(),
        hook: mode === 'blocked'
          ? {
              'step.starting': (event) => (event.step === 2
                ? { blocked: blockedCause }
                : undefined),
            }
          : undefined,
      });
      const events = recordEvents(loop);
      try {
        await loop.runTurn(createUserMessage('hi'));
        const stepTwoLlmEnds = events.filter((event): event is Extract<LoopEmitted, { type: 'llm.ended' }> => event.type === 'llm.ended' && event.step === 2);
        expect(stepTwoLlmEnds).toHaveLength(mode === 'failed' ? 1 : 0);
        expect(stepTwoLlmEnds.at(-1)?.outcome.requestId).toBeUndefined();
        expect(events.filter((event) => event.type === 'step.ended' && event.step === 2 && event.outcome.type === 'blocked')).toHaveLength(mode === 'blocked' ? 1 : 0);
        expect(turnEnded(events)).not.toHaveProperty('requestId');
      } finally {
        await loop.close();
      }
    }
  });

  it('clears requestId when an in-flight request is aborted after receiving a request id', async () => {
    const requesting = deferred();
    const loop = createLoop({
      requester: fullRequester((_request, control) => {
        control.onEvent?.(requestedEvent());
        control.onEvent?.({ type: 'llm.delta.request_id', requestId: 'req-stopped' });
        requesting.resolve();
        return new Promise<LlmOutcome>((resolve) => {
          control.signal.addEventListener('abort', () => {
            resolve({ type: 'aborted', message: null, reason: control.signal.reason });
          }, { once: true });
        });
      }),
      executor: new ToolExecutor([]),
    });
    const events = recordEvents(loop);
    try {
      const running = loop.runTurn(createUserMessage('hi'));
      await requesting.promise;
      loop.abort('user stop');
      await expect(running).resolves.toMatchObject({ type: 'aborted' });
      expect(turnEnded(events)).toMatchObject({ outcome: { type: 'aborted' } });
      expect(turnEnded(events)).not.toHaveProperty('requestId');
    } finally {
      await loop.close();
    }
  });

  it('preserves durationMs: 0 without echo fields when crash recovery closes an appended promptOnly turn', async () => {
    const message = createUserMessage('background done', { promptId: 'np1', promptOnly: true, origin: { kind: 'task' } });
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      input: {
        messages: [message],
        nextTurnId: 1,
        unfinished: {
          turnId: 0,
          trigger: 'notify',
          step: 0,
          stepUnfinished: false,
          appended: true,
          promptOnly: true,
        },
      },
    });
    const events = recordEvents(loop);
    try {
      await loop.runTurn(createUserMessage('after restart'));
      const recoveredEnd = turnEnded(events, 0);
      expect(recoveredEnd).toMatchObject({
        outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
        durationMs: 0,
      });
      for (const field of ['requestId', 'stopReason', 'promptId', 'promptIds', 'origin']) expect(recoveredEnd).not.toHaveProperty(field);
    } finally {
      await loop.close();
    }
  });
});

describe('loop turn.ended abort and continuation convergence', () => {
  it('emits an aborted outcome and clears requestId when aborted inside a turn.ending hook', async () => {
    const entered = deferred();
    const release = deferred();
    const reason = new Error('user stop');
    const loop = createLoop({
      requester: fullRequester(() => done('reply', { requestId: 'req-ending' })),
      executor: new ToolExecutor([]),
      hook: {
        'turn.ending': async () => {
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events = recordEvents(loop);
    try {
      loop.start();
      const running = loop.runTurn(createUserMessage('hi'));
      await entered.promise;
      loop.abort(reason);
      release.resolve();
      await expect(running).resolves.toEqual({ type: 'aborted', reason });
      expect(turnEnded(events)).toMatchObject({
        outcome: { type: 'aborted', reason },
      });
      expect(turnEnded(events)).not.toHaveProperty('requestId');
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it('reports continuation: turn when an announced turn is continued after abort with uncommitted pending input', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('next')),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async (event) => {
          if (event.item.message.role !== 'user' || event.item.message.attributes?.promptId !== 'task-1') return;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events = recordEvents(loop);
    try {
      loop.start();
      loop.notify(createUserMessage('deferred task', { promptId: 'task-1', origin: { kind: 'task' } }));
      await entered.promise;
      expect(loop.state.inbox.notify).toHaveLength(0);
      loop.abort('system abort', { continue: true });
      release.resolve();
      await loop.waitForIdle();
      expect(turnEnded(events, 0)).toMatchObject({
        outcome: { type: 'aborted', reason: 'system abort' },
        continuation: 'turn',
      });
      expect(turnEnded(events, 1)).toMatchObject({ outcome: { type: 'done' } });
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it('does not report continuation: turn when turn.ending only appends reminders', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('first')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.ending': (event) => {
          event.append(createUserMessage('reminder only'));
        },
      },
    });
    const events = recordEvents(loop);
    try {
      loop.start();
      await loop.runTurn(createUserMessage('hi'));
      expect(turnEnded(events, 0).continuation).toBe('none');
    } finally {
      await loop.close();
    }
  });
});
