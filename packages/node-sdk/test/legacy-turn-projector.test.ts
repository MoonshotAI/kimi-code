import { describe, expect, it } from 'vitest';

import { createUserMessage, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { SessionRequestAttributionService, type AgentLoopBusEvent } from '@moonshot-ai/agent-core-v2';
import { EventBusService } from '@moonshot-ai/agent-core-v2/app/event/eventBusService';
import type { AgentActivityTurnSnapshot, LoopSnapshot } from '@moonshot-ai/agent-core-v2/agent/loop/loop';
import { stubAgentContext } from '../../agent-core-v2/test/agent/agentContext/stubs';
import {
  subscribeLegacyTurnEvents,
  type LegacyTurnProjectorOptions,
  type ProjectedTurnEvent,
} from '#/v2/legacyTurnProjector';

describe('subscribeLegacyTurnEvents', () => {
  function activeSnapshot(turn: AgentActivityTurnSnapshot): LoopSnapshot {
    return {
      state: 'running',
      activeTurnId: turn.turnId,
      queue: [],
      notificationCount: 0,
      paused: false,
      hasPendingRequests: true,
      turn,
    };
  }

  function setupProjector(
    options: Partial<LegacyTurnProjectorOptions> = {},
  ) {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const events: ProjectedTurnEvent[] = [];
    let fallbackResumedMessage: UserMessage | undefined;
    const subscription = subscribeLegacyTurnEvents(bus, {
      agentId: 'main',
      resumedMessage: () => fallbackResumedMessage,
      ...options,
      onEvent: (event) => events.push(event),
    });
    const emit = (event: LoopEmitted, time = 100): void => {
      const frame: AgentLoopBusEvent = { ...event, agentId: 'main', time };
      bus.publish(frame, agent);
    };
    return {
      bus,
      events,
      emit,
      setResumedMessage: (message: UserMessage) => { fallbackResumedMessage = message; },
      dispose: () => {
        subscription.dispose();
        bus.dispose();
      },
    };
  }

  it('emits turn.prompt before turn.started for promptOnly and continue turns but never on turn.resumed', () => {
    const fallback: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'earlier prompt' }],
      attributes: { promptId: 'fallback-id', origin: { kind: 'user' } },
    };
    const queued: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'queued prompt' }],
      attributes: { promptId: 'queued-id', origin: { kind: 'user' } },
    };
    const projector = setupProjector();
    try {
      projector.setResumedMessage(fallback);
      projector.emit({ type: 'turn.resumed', trigger: 'normal', promptIds: [], turnId: 4, step: 2, origin: { kind: 'user' } });
      projector.emit({ type: 'step.started', turnId: 4, step: 2, stepId: 's4-2' });
      projector.emit({ type: 'turn.ended', turnId: 4, outcome: { type: 'done' }, promptIds: ['fallback-id'] });

      projector.emit({ type: 'turn.starting', promptIds: ['queued-id'], turnId: 5, trigger: 'normal', origin: { kind: 'user' } });
      projector.emit({ type: 'turn.started', promptIds: ['queued-id'], turnId: 5, trigger: 'normal', promptOnly: true, origin: { kind: 'user' } });
      projector.emit({ type: 'message.appended', turnId: 5, source: 'normal', promptId: 'queued-id', message: queued });
      projector.emit({ type: 'turn.ended', turnId: 5, outcome: { type: 'done' }, promptIds: ['queued-id'] });

      projector.emit({ type: 'turn.starting', promptIds: [], turnId: 6, trigger: 'continue' });
      projector.emit({ type: 'turn.started', promptIds: [], turnId: 6, trigger: 'continue' });
      projector.emit({ type: 'step.started', turnId: 6, step: 1, stepId: 's6-1' });
      projector.emit({ type: 'turn.ended', turnId: 6, outcome: { type: 'done' }, promptIds: [] });
    } finally {
      projector.dispose();
    }

    expect(
      projector.events.map((event) =>
        event.type === 'turn.step.started' ? `${event.type}:${String(event.turnId)}:${String(event.step)}` : `${event.type}:${String(event.turnId)}`,
      ),
    ).toEqual([
      'turn.started:4',
      'turn.step.started:4:2',
      'turn.ended:4',
      'turn.prompt:5',
      'turn.started:5',
      'turn.ended:5',
      'turn.prompt:6',
      'turn.started:6',
      'turn.step.started:6:1',
      'turn.ended:6',
    ]);
    expect(projector.events.filter((event) => event.type === 'turn.prompt')).toEqual([
      {
        type: 'turn.prompt',
        time: 100,
        agentId: 'main',
        turnId: 5,
        promptId: 'queued-id',
        origin: { kind: 'user' },
        input: [{ type: 'text', text: 'queued prompt' }],
        trigger: 'normal',
      },
      {
        type: 'turn.prompt',
        time: 100,
        agentId: 'main',
        turnId: 6,
        origin: { kind: 'user' },
        input: [],
        trigger: 'continue',
      },
    ]);
    expect(projector.events[0]).toMatchObject({
      type: 'turn.started',
      turnId: 4,
      promptId: 'fallback-id',
      prompt: 'earlier prompt',
    });
    expect(projector.events[7]).toMatchObject({
      type: 'turn.started',
      turnId: 6,
      origin: { kind: 'user' },
    });
    expect(projector.events[7]).not.toHaveProperty('promptId');
    expect(projector.events[7]).not.toHaveProperty('prompt');
  });

  it('seeds a mid-turn streaming subscription so deltas and later steps flow without turn.prompt or turn.started', () => {
    const projector = setupProjector({
      snapshot: () =>
        activeSnapshot({
          turnId: 9,
          phase: 'running',
          step: 1,
          stepId: 's9-1',
          ending: false,
          activeToolCalls: [],
        }),
    });
    try {
      expect(projector.events).toEqual([]);
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        block: 0,
        part: { type: 'think', think: 'planning' },
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        block: 1,
        part: { type: 'text', text: 'working' },
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        part: { type: 'function', id: 'call-1', name: 'Glob', arguments: '{"pattern":', _streamIndex: 0 },
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        part: { type: 'tool_call_part', index: 0, toolCallId: 'call-1', argumentsPart: '"*.ts"}' },
      });
      projector.emit({ type: 'step.started', turnId: 9, step: 2, stepId: 's9-2' });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'done' },
      });
      projector.emit({ type: 'turn.ended', turnId: 9, outcome: { type: 'done' } });
    } finally {
      projector.dispose();
    }

    expect(projector.events.map((event) => event.type)).toEqual([
      'thinking.delta',
      'assistant.delta',
      'tool.call.delta',
      'tool.call.delta',
      'turn.step.started',
      'assistant.delta',
      'turn.ended',
    ]);
    expect(projector.events[0]).toMatchObject({ turnId: 9, delta: 'planning', block: 0 });
    expect(projector.events[1]).toMatchObject({ turnId: 9, delta: 'working', block: 1 });
    expect(projector.events[2]).toMatchObject({ toolCallId: 'call-1', name: 'Glob', argumentsPart: '{"pattern":' });
    expect(projector.events[3]).toMatchObject({ toolCallId: 'call-1', argumentsPart: '"*.ts"}' });
    expect(projector.events[4]).toMatchObject({ turnId: 9, step: 2, stepId: 's9-2' });
    expect(projector.events[6]).toMatchObject({ turnId: 9, reason: 'completed' });
  });

  it('seeds a retrying turn so the retry llm.requested reuses the stepId without a spurious turn.started', () => {
    const projector = setupProjector({
      snapshot: () =>
        activeSnapshot({
          turnId: 3,
          phase: 'retrying',
          step: 2,
          stepId: 's3-2',
          ending: false,
          retry: { failedAttempt: 1, nextAttempt: 2, maxAttempts: 3, delayMs: 5 },
          activeToolCalls: [],
        }),
    });
    try {
      projector.emit({
        type: 'llm.requested',
        turnId: 3,
        step: 2,
        provider: 'openai',
        model: 'mock-model',
        systemPromptHash: 'sys',
        toolsHash: 'tools',
        messageCount: 2,
        attempt: 1,
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 3,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'recovered' },
      });
      projector.emit({ type: 'turn.ended', turnId: 3, outcome: { type: 'done' } });
    } finally {
      projector.dispose();
    }

    expect(projector.events.map((event) => event.type)).toEqual([
      'turn.step.started',
      'assistant.delta',
      'turn.ended',
    ]);
    expect(projector.events[0]).toMatchObject({ turnId: 3, step: 2, stepId: 's3-2' });
    expect(projector.events[1]).toMatchObject({ turnId: 3, delta: 'recovered' });
  });

  it('seeds step usage, timing, and finish reasons from the attach snapshot for an in-flight tool step', () => {
    const usage = { inputOther: 120, output: 34, inputCacheRead: 56, inputCacheCreation: 8 };
    const projector = setupProjector({
      snapshot: () =>
        activeSnapshot({
          turnId: 5,
          phase: 'tool_call',
          step: 1,
          stepId: 's5-1',
          ending: false,
          activeToolCalls: [{ toolCallId: 'call-1', name: 'Bash' }],
          usage,
          timing: {
            firstTokenLatencyMs: 42,
            streamDurationMs: 150,
            serverDecodeMs: 90,
            clientConsumeMs: 12,
          },
          providerFinishReason: 'tool_calls',
          rawFinishReason: 'tool_calls',
        }),
    });
    try {
      projector.emit({
        type: 'tool.ended',
        turnId: 5,
        step: 1,
        toolCallId: 'call-1',
        outcome: {
          type: 'succeeded',
          output: 'ok',
        },
        detached: false,
      });
    } finally {
      projector.dispose();
    }

    expect(projector.events).toEqual([
      {
        type: 'turn.step.completed',
        time: 100,
        agentId: 'main',
        turnId: 5,
        step: 1,
        stepId: 's5-1',
        usage,
        finishReason: 'tool_calls',
        llmFirstTokenLatencyMs: 42,
        llmStreamDurationMs: 150,
        llmRequestBuildMs: undefined,
        llmServerFirstTokenMs: undefined,
        llmServerDecodeMs: 90,
        llmClientConsumeMs: 12,
        llmClientBlockedMs: undefined,
        providerFinishReason: 'tool_calls',
        rawFinishReason: 'tool_calls',
      },
    ]);
  });

  it('preserves core durationMs and stopReason on a promptOnly fallback turn.ended', () => {
    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.starting', turnId: 0, trigger: 'notify', promptIds: ['np1'] });
      projector.emit({
        type: 'turn.started',
        promptIds: ['np1'],
        turnId: 0,
        trigger: 'notify',
        promptOnly: true,
      });
      projector.emit({
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
        promptIds: ['np1'],
        durationMs: 0,
        continuation: 'none',
      });
    } finally {
      projector.dispose();
    }

    expect(projector.events.filter((event) => event.type === 'turn.ended')).toEqual([
      {
        type: 'turn.ended',
        time: 100,
        agentId: 'main',
        turnId: 0,
        reason: 'completed',
        durationMs: 0,
        stopReason: 'prompt_only',
        requestId: undefined,
        continuation: 'none',
      },
    ]);
  });

  it('suppresses replyModel on cancelled turn.ended projections', () => {
    const projector = setupProjector({
      turnSummary: () => ({
        replyModel: { provider: 'openai', model: 'mock-model' },
        modelSteps: [{ step: 1, role: 'step', model: 'mock-model', provider: 'openai', isKfc: false }],
      }),
    });
    try {
      projector.emit({
        type: 'turn.started',
        promptIds: ['p1'],
        turnId: 2,
        trigger: 'normal',
      });
      projector.emit({
        type: 'step.started',
        turnId: 2,
        step: 1,
        stepId: 's2-1',
      });
      projector.emit({
        type: 'turn.ended',
        turnId: 2,
        outcome: { type: 'aborted', reason: 'user_cancelled' },
      });
    } finally {
      projector.dispose();
    }

    expect(projector.events.filter((event) => event.type === 'turn.ended')).toEqual([
      expect.objectContaining({
        type: 'turn.ended',
        turnId: 2,
        reason: 'cancelled',
        replyModel: undefined,
      }),
    ]);
  });

  it('clears replyModel on aborted turns in SessionRequestAttributionService', () => {
    const attribution = new SessionRequestAttributionService();
    try {
      attribution.noteModel('main', 1, 1, { model: 'm1', provider: 'openai', isKfc: false });
      attribution.observe('main', { type: 'turn.started', turnId: 1, trigger: 'normal', promptIds: ['p1'] });
      attribution.observe('main', { type: 'step.started', turnId: 1, step: 1, stepId: 's1' });
      attribution.observe('main', { type: 'llm.delta.request_id', turnId: 1, step: 1, requestId: 'req-1' });
      attribution.observe('main', {
        type: 'message.appended',
        turnId: 1,
        step: 1,
        source: 'llm',
        message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }], toolCalls: [], attributes: { model: { provider: 'openai', model: 'm1' } } },
      });
      attribution.observe('main', { type: 'turn.ended', turnId: 1, outcome: { type: 'aborted', reason: 'user_cancelled' } });
      expect(attribution.turnSummary('main', 1)?.replyModel).toBeUndefined();
    } finally {
      attribution.dispose();
    }
  });

  it('emits turn.prompt, turn.started, and turn.ended for a continue turn committed by step.started', () => {
    const aborted = setupProjector();
    const blocked = setupProjector();
    try {
      aborted.emit({ type: 'turn.starting', turnId: 10, trigger: 'continue', promptIds: [] }, 100);
      aborted.emit({ type: 'turn.started', turnId: 10, trigger: 'continue', promptIds: [] }, 100);
      aborted.emit({ type: 'step.started', turnId: 10, step: 1, stepId: 's10-1' }, 105);
      aborted.emit(
        { type: 'turn.ended', turnId: 10, outcome: { type: 'aborted', reason: 'user_cancelled' }, promptIds: [] },
        110,
      );
      expect(aborted.events.map((event) => event.type)).toEqual(['turn.prompt', 'turn.started', 'turn.step.started', 'turn.ended']);
      expect(aborted.events[0]).toMatchObject({ type: 'turn.prompt', turnId: 10, trigger: 'continue', input: [] });
      expect(aborted.events[1]).toMatchObject({ type: 'turn.started', turnId: 10 });
      expect(aborted.events[3]).toMatchObject({ type: 'turn.ended', turnId: 10, reason: 'cancelled' });

      blocked.emit({ type: 'turn.starting', turnId: 11, trigger: 'continue', promptIds: [] }, 200);
      blocked.emit({ type: 'turn.started', turnId: 11, trigger: 'continue', promptIds: [] }, 200);
      blocked.emit({ type: 'step.starting', turnId: 11, step: 1, stepId: 's11-1' }, 205);
      blocked.emit({ type: 'step.started', turnId: 11, step: 1, stepId: 's11-1', startBlocked: true }, 205);
      blocked.emit(
        {
          type: 'step.ended',
          turnId: 11,
          step: 1,
          outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'hook', reason: 'blocked', message: 'stopped before step' } },
        },
        206,
      );
      blocked.emit(
        {
          type: 'turn.ended',
          turnId: 11,
          outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'hook', reason: 'blocked', message: 'stopped before step' } },
          promptIds: [],
        },
        210,
      );
      expect(blocked.events.map((event) => event.type)).toEqual([
        'turn.prompt',
        'turn.started',
        'turn.step.started',
        'turn.step.interrupted',
        'turn.ended',
      ]);
      expect(blocked.events[0]).toMatchObject({ type: 'turn.prompt', turnId: 11, trigger: 'continue', input: [] });
      expect(blocked.events[1]).toMatchObject({ type: 'turn.started', turnId: 11 });
      expect(blocked.events[4]).toMatchObject({
        type: 'turn.ended',
        turnId: 11,
        reason: 'failed',
        error: expect.objectContaining({ message: 'stopped before step' }),
      });
    } finally {
      aborted.dispose();
      blocked.dispose();
    }
  });

  it('emits no v1 events when a continue turn ends at step.starting without a commitment frame', () => {
    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.starting', turnId: 16, trigger: 'continue', promptIds: [] }, 100);
      projector.emit({ type: 'turn.started', turnId: 16, trigger: 'continue', promptIds: [] }, 100);
      projector.emit({ type: 'step.starting', turnId: 16, step: 1, stepId: 's16-1' }, 105);
      projector.emit(
        {
          type: 'turn.ended',
          turnId: 16,
          outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'hook', reason: 'blocked', message: 'stopped before step' } },
          promptIds: [],
        },
        110,
      );
      expect(projector.events).toEqual([]);
    } finally {
      projector.dispose();
    }
  });

  it('emits no v1 events when an un-gated turn aborts before turn.starting completes', () => {
    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.starting', turnId: 12, trigger: 'normal', promptIds: ['p12'], origin: { kind: 'user' } }, 100);
      projector.emit({ type: 'prompt.canceled', promptId: 'p12', canceled: true }, 105);
      projector.emit({ type: 'turn.started', turnId: 12, trigger: 'normal', promptIds: ['p12'], origin: { kind: 'user' } }, 110);
      projector.emit(
        { type: 'turn.ended', turnId: 12, outcome: { type: 'aborted', reason: 'user_cancelled' }, promptIds: [] },
        110,
      );

      projector.emit({ type: 'turn.starting', turnId: 17, trigger: 'notify', promptIds: ['n17'] }, 120);
      projector.emit({ type: 'prompt.canceled', promptId: 'n17', canceled: true }, 125);
      projector.emit({ type: 'turn.started', turnId: 17, trigger: 'notify', promptOnly: true, promptIds: ['n17'] }, 130);
      projector.emit(
        { type: 'turn.ended', turnId: 17, outcome: { type: 'aborted', reason: 'user_cancelled' }, promptIds: [] },
        130,
      );
      expect(projector.events).toEqual([]);
    } finally {
      projector.dispose();
    }
  });

  it('emits no v1 events when a turn aborts in message.appending before its first commit', () => {
    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.starting', turnId: 18, trigger: 'normal', promptIds: ['p18'], origin: { kind: 'user' } }, 100);
      projector.emit({ type: 'turn.started', turnId: 18, trigger: 'normal', promptIds: ['p18'], origin: { kind: 'user' } }, 101);
      projector.emit({ type: 'prompt.canceled', promptId: 'p18', canceled: true }, 102);
      projector.emit(
        { type: 'turn.ended', turnId: 18, outcome: { type: 'aborted', reason: 'user_cancelled' }, promptIds: [] },
        103,
      );
      expect(projector.events).toEqual([]);
    } finally {
      projector.dispose();
    }
  });

  it('omits origin on startBlocked turns and uses turn.ended promptIds ownership for promptId', () => {
    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.starting', turnId: 13, trigger: 'notify', promptIds: ['task-note-13'], origin: { kind: 'task' } }, 100);
      projector.emit({ type: 'turn.started', turnId: 13, trigger: 'notify', startBlocked: true, promptIds: [], origin: { kind: 'task' } }, 105);
      projector.emit(
        {
          type: 'turn.ended',
          turnId: 13,
          outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'wait' } },
          promptIds: [],
        },
        110,
      );

      projector.emit({ type: 'turn.starting', turnId: 14, trigger: 'normal', promptIds: ['p-plugin-14'], origin: { kind: 'plugin_command' } }, 200);
      projector.emit({ type: 'turn.started', turnId: 14, trigger: 'normal', startBlocked: true, promptIds: ['p-plugin-14'], origin: { kind: 'plugin_command' } }, 205);
      projector.emit(
        {
          type: 'turn.ended',
          turnId: 14,
          outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'error', message: 'hook boom' } },
          promptIds: ['p-plugin-14'],
        },
        210,
      );

      const started13 = projector.events.find((event) => event.type === 'turn.started' && event.turnId === 13);
      expect(started13).toBeDefined();
      expect(started13).toMatchObject({ origin: { kind: 'user' } });
      expect(started13).not.toHaveProperty('promptId');

      const started14 = projector.events.find((event) => event.type === 'turn.started' && event.turnId === 14);
      expect(started14).toMatchObject({ type: 'turn.started', turnId: 14, promptId: 'p-plugin-14' });
      expect(started14).toMatchObject({ origin: { kind: 'user' } });
    } finally {
      projector.dispose();
    }
  });

  it('ignores synthetic blocked message.appended events so turn.ended emits the legacy blocked frames', () => {
    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.starting', turnId: 15, trigger: 'normal', promptIds: ['p-blocked-15'], origin: { kind: 'user' } }, 100);
      projector.emit({ type: 'turn.started', turnId: 15, trigger: 'normal', startBlocked: true, promptIds: ['p-blocked-15'], origin: { kind: 'user' } }, 100);
      projector.emit({
        type: 'message.appended',
        turnId: 15,
        source: 'normal',
        promptId: 'p-blocked-15',
        blocked: true,
        message: createUserMessage([], { promptId: 'p-blocked-15', origin: { kind: 'user' }, blocked: true }),
      }, 105);
      expect(projector.events).toEqual([]);

      projector.emit({
        type: 'turn.ended',
        turnId: 15,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'denied' } },
        promptIds: ['p-blocked-15'],
      }, 110);

      expect(projector.events.map((event) => event.type)).toEqual(['turn.started', 'turn.ended']);
      expect(projector.events[0]).toMatchObject({ type: 'turn.started', turnId: 15, promptId: 'p-blocked-15', origin: { kind: 'user' } });
      expect(projector.events[0]).not.toHaveProperty('prompt');
      expect(projector.events[1]).toMatchObject({ type: 'turn.ended', turnId: 15, reason: 'blocked', promptIds: ['p-blocked-15'] });
    } finally {
      projector.dispose();
    }
  });
});
