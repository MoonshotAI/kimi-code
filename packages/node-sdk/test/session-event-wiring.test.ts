import { describe, expect, it } from 'vitest';

import type { UserMessage } from '@moonshot-ai/core/llm/message';

import type { Event } from '#/index';
import {
  Error2,
  ErrorCodes,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentScopeContext,
  IEventBus,
  ISessionRequestAttributionService,
  ISessionTokenCountingService,
  ISessionUsageService,
  MAIN_AGENT_ID,
  makeAgentScopeContext,
  type ISessionScopeHandle,
} from '@moonshot-ai/agent-core-v2';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

import { readStatusModelContext, SessionEventWiring, type SessionEventSink } from '#/v2/session-wiring';

type FakeBusEvent = { type: string } & Record<string, unknown>;

class FakeAgentBus {
  private handlers: Array<{ type?: string; fn: (e: FakeBusEvent) => void }> = [];
  subscribe(
    typeOrHandler: string | { readonly type: string } | ((e: FakeBusEvent) => void),
    maybeHandler?: (e: FakeBusEvent) => void,
  ): { dispose(): void } {
    const entry = typeof typeOrHandler === 'function' && !('type' in typeOrHandler)
      ? { fn: typeOrHandler as (e: FakeBusEvent) => void }
      : {
          type: typeof typeOrHandler === 'string'
            ? typeOrHandler
            : (typeOrHandler as { readonly type: string }).type,
          fn: maybeHandler!,
        };
    this.handlers.push(entry);
    return {
      dispose: () => {
        const i = this.handlers.indexOf(entry);
        if (i >= 0) this.handlers.splice(i, 1);
      },
    };
  }
  emit(e: FakeBusEvent): void {
    for (const h of [...this.handlers]) {
      if (h.type === undefined || h.type === e.type) h.fn(e);
    }
  }
}

class FakeAgentHandle {
  readonly kind = 2;
  readonly bus = new FakeAgentBus();
  readonly accessor;
  readonly context;
  private readonly services = new Map<unknown, unknown>();
  constructor(readonly id: string, inbox?: { readonly normal?: readonly UserMessage[]; readonly notify?: readonly UserMessage[] }) {
    const scopeContext = makeAgentScopeContext({ agentId: id, agentScope: `agents/${id}` });
    this.context = scopeContext.agentContext;
    this.services.set(IAgentScopeContext, scopeContext);
    this.services.set(IEventBus, this.bus);
    if (inbox !== undefined) {
      const normal = inbox.normal ?? [];
      const notify = inbox.notify ?? [];
      this.services.set(IAgentLoopService, {
        loop: { state: { status: 'running', inbox: { normal, notify, remind: [] } } },
        snapshot: () => ({ queue: normal }),
        promptSnapshot: () => undefined,
      });
    }
    this.accessor = {
      get: (token: unknown) => this.services.get(token),
    };
  }
  set(token: unknown, service: unknown): void {
    this.services.set(token, service);
  }
  dispose(): void {}
}

function makeSession(agents: FakeAgentHandle[]): ISessionScopeHandle {
  const lifecycle = {
    list: () => agents.map((agent) => agent.context),
    get: (agentId: string) => agents.find((agent) => agent.id === agentId)?.context,
    handleOf: (agentId: string) => agents.find((agent) => agent.id === agentId),
    onDidCreate: () => ({ dispose: () => {} }),
    onDidClose: () => ({ dispose: () => {} }),
  };
  const accessor = {
    get: (token: unknown): unknown => {
      if (token === IAgentLifecycleService) return lifecycle;
      return undefined;
    },
  };
  return { id: 's1', kind: 1, accessor, dispose: () => {} } as unknown as ISessionScopeHandle;
}

function collectingSink(): { sink: SessionEventSink; events: Event[] } {
  const events: Event[] = [];
  return {
    events,
    sink: {
      receiveEvent: (event) => {
        events.push(event);
      },
      requestApproval: () => Promise.resolve('cancelled' as never),
      requestQuestion: () => Promise.resolve(null),
      toolCall: () => Promise.resolve({ output: 'not supported', isError: true }),
    },
  };
}

const USAGE = {
  total: { inputOther: 1, output: 2, inputCacheRead: 0, inputCacheCreation: 0 },
};

function bindStatusServices(agent: FakeAgentHandle, model: string): void {
  agent.set(ISessionTokenCountingService, { statusSize: () => 10 });
  agent.set(IAgentLoopService, {
    getModel: () => model,
    resolveModelContext: () => ({ model: { maxContextSize: 128_000 } }),
    rawHistory: () => [],
    snapshot: () => ({}),
  });
  agent.set(ISessionUsageService, { status: () => USAGE });
}

describe('SessionEventWiring status snapshot fold', () => {
  it('folds a consistent usage + context + model snapshot into every status event', () => {
    const sub = new FakeAgentHandle('agent-1');
    bindStatusServices(sub, 'sub-model');
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    const steerInput = [
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
      { type: 'audio_url', audioUrl: { url: 'https://example.com/a.mp3' } },
      { type: 'video_url', videoUrl: { url: 'ms://video-1', id: 'video-1' } },
    ];
    try {
      sub.bus.emit({ type: 'agent.status.updated', usage: USAGE });
      sub.bus.emit({
        type: 'step.started',
        agentId: 'agent-1',
        time: 1_700_000_000_122,
        turnId: 1,
        step: 1,
        stepId: 'step-1',
      });
      sub.bus.emit({
        type: 'llm.delta.part',
        agentId: 'agent-1',
        time: 1_700_000_000_123,
        turnId: 1,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Hi' },
      });
      sub.bus.emit({
        type: 'tool.result',
        output: [
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
          { type: 'custom', source: { kind: 'inline' } },
        ],
      });
      sub.bus.emit({ type: 'turn.steer', input: steerInput });
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(7);
    expect(events[0]).toMatchObject({
      type: 'agent.status.updated',
      sessionId: 's1',
      agentId: 'agent-1',
      usage: USAGE,
      contextTokens: 10,
      maxContextTokens: 128_000,
      contextUsage: 10 / 128_000,
      model: 'sub-model',
    });
    expect(events[1]).toEqual({
      type: 'turn.prompt',
      time: 1_700_000_000_122,
      sessionId: 's1',
      agentId: 'agent-1',
      turnId: 1,
      input: [],
      origin: { kind: 'user' },
      trigger: 'continue',
    });
    expect(events[2]).toMatchObject({
      type: 'turn.started',
      sessionId: 's1',
      agentId: 'agent-1',
      turnId: 1,
      origin: { kind: 'user' },
    });
    expect(events[3]).toMatchObject({
      type: 'turn.step.started',
      sessionId: 's1',
      agentId: 'agent-1',
      turnId: 1,
      step: 1,
      stepId: 'step-1',
    });
    expect(events[4]).toMatchObject({
      type: 'assistant.delta',
      delta: 'Hi',
      time: 1_700_000_000_123,
    });
    expect(events[4]).not.toHaveProperty('model');
    expect(events[5]).toMatchObject({
      type: 'tool.result',
      sessionId: 's1',
      agentId: 'agent-1',
      output: [
        { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
        { type: 'custom', source: { kind: 'inline' } },
      ],
    });
    expect(events[6]).toMatchObject({ type: 'turn.steer', input: steerInput });
    expect(JSON.stringify(events[6])).not.toContain('"source"');
  });

  const emitLoop = (sub: FakeAgentHandle, event: FakeBusEvent, time = 100): void => {
    sub.bus.emit({ ...event, agentId: sub.id, time });
  };

  it.each(['blocked', 'failed'] as const)('forwards prompt.queued and prompt.completed(%s) so clients can track prompts', async (reason) => {
    const queued: UserMessage[] = [];
    const sub = new FakeAgentHandle('agent-1', { normal: queued });
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      queued.push({ role: 'user', content: [{ type: 'text', text: 'queued' }], attributes: { promptId: 'prompt-1' } });
      emitLoop(sub, {
        type: 'prompt.submitted',
        message: { role: 'user', content: [{ type: 'text', text: 'queued' }], attributes: { promptId: 'prompt-1' } },
      });
      emitLoop(sub, {
        type: 'turn.ended',
        turnId: 0,
        outcome: reason === 'blocked'
          ? { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'no' } }
          : { type: 'failed', error: new Error('boom') },
        promptIds: ['prompt-1'],
        continuation: 'none',
      });
      await Promise.resolve();
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      type: 'prompt.submitted',
      sessionId: 's1',
      agentId: 'agent-1',
      promptId: 'prompt-1',
      status: 'queued',
    });
    expect(events[1]).toMatchObject({
      type: 'prompt.queued',
      sessionId: 's1',
      agentId: 'agent-1',
      promptId: 'prompt-1',
      queueLength: 1,
    });
    expect(events[2]).toMatchObject({
      type: 'prompt.completed',
      sessionId: 's1',
      agentId: 'agent-1',
      promptId: 'prompt-1',
      reason,
    });
  });

  it('forwards prompt.submitted and prompt.aborted so hosts can settle a prompt cancelled before its turn', async () => {
    const sub = new FakeAgentHandle('agent-1');
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      emitLoop(sub, {
        type: 'prompt.submitted',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'hello' }],
          attributes: { promptId: 'prompt-1', userMessageId: 'prompt-1', origin: { kind: 'user' }, createdAt: '2026-01-01T00:00:00.000Z' },
        },
      });
      emitLoop(sub, { type: 'prompt.canceled', promptId: 'prompt-1', canceled: true }, 1000);
      await Promise.resolve();
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: 'prompt.submitted',
      sessionId: 's1',
      agentId: 'agent-1',
      promptId: 'prompt-1',
      status: 'running',
    });
    expect(events[1]).toMatchObject({
      type: 'prompt.aborted',
      sessionId: 's1',
      agentId: 'agent-1',
      promptId: 'prompt-1',
    });
  });

  it('projects prompt.submitted and prompt.queued media parts into the public MessageContent shape', () => {
    const queued: UserMessage[] = [];
    const sub = new FakeAgentHandle('agent-1', { normal: queued });
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      queued.push({ role: 'user', content: [{ type: 'video_url', videoUrl: { url: 'https://example.com/clip.mp4', name: 'clip.mp4' } }], attributes: { promptId: 'prompt-video' } });
      emitLoop(sub, {
        type: 'prompt.submitted',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'look at these' },
            { type: 'image_url', imageUrl: { url: 'kimi-file://file_123', name: 'photo.png' } },
            { type: 'image_url', imageUrl: { url: 'data:image/png;base64,aGVsbG8=' } },
          ],
          attributes: { promptId: 'prompt-media', userMessageId: 'prompt-media', origin: { kind: 'user' }, createdAt: '2026-01-01T00:00:00.000Z' },
        },
      });
      emitLoop(sub, {
        type: 'prompt.submitted',
        message: {
          role: 'user',
          content: [{ type: 'video_url', videoUrl: { url: 'https://example.com/clip.mp4', name: 'clip.mp4' } }],
          attributes: { promptId: 'prompt-video' },
        },
      });
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      type: 'prompt.submitted',
      promptId: 'prompt-media',
      content: [
        { type: 'text', text: 'look at these' },
        { type: 'image', source: { kind: 'session_media', file_id: 'file_123' }, name: 'photo.png' },
        { type: 'image', source: { kind: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      ],
    });
    expect(events[2]).toMatchObject({
      type: 'prompt.queued',
      promptId: 'prompt-video',
      content: [
        { type: 'video', source: { kind: 'url', url: 'https://example.com/clip.mp4' }, name: 'clip.mp4' },
      ],
    });
  });

  it('keeps prompt.completed(completed) on the internal bus', () => {
    const reason = 'completed';
    const sub = new FakeAgentHandle('agent-1');
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      sub.bus.emit({
        type: 'prompt.completed',
        promptId: 'prompt-1',
        finishedAt: '2026-01-01T00:00:00.000Z',
        reason,
      });
    } finally {
      wiring.dispose();
    }

    expect(events).toEqual([]);
  });

  it('passes status events through unchanged when the agent services are incomplete', () => {
    const sub = new FakeAgentHandle('agent-1');
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      sub.bus.emit({ type: 'agent.status.updated', usage: USAGE });
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'agent.status.updated', usage: USAGE });
    expect(events[0]).not.toHaveProperty('model');
  });

  it('forwards turn.prompt and strips the internal promptAttachments field from turn.started', () => {
    const sub = new FakeAgentHandle('agent-1');
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      emitLoop(sub, {
        type: 'turn.starting',
        turnId: 1,
        trigger: 'notify',
        promptIds: ['prompt-1'],
        origin: { kind: 'task', taskId: 'task_1' },
      });
      emitLoop(sub, {
        type: 'turn.started',
        turnId: 1,
        trigger: 'notify',
        promptIds: ['prompt-1'],
        origin: { kind: 'task', taskId: 'task_1' },
      });
      emitLoop(sub, {
        type: 'message.appended',
        turnId: 1,
        source: 'notify',
        promptId: 'prompt-1',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'describe this' },
            { type: 'text', text: '<notification>internal only</notification>' },
            { type: 'image_url', imageUrl: { url: 'kimi-file://f_1' } },
          ],
          attributes: { promptId: 'prompt-1', origin: { kind: 'task', taskId: 'task_1' } },
        },
      });
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: 'turn.prompt',
      turnId: 1,
      sessionId: 's1',
      agentId: 'agent-1',
      promptId: 'prompt-1',
      input: [
        { type: 'text', text: 'describe this' },
        { type: 'text', text: '<notification>internal only</notification>' },
        { type: 'image_url', imageUrl: { url: 'kimi-file://f_1' } },
      ],
      origin: { kind: 'task', taskId: 'task_1' },
      trigger: 'notify',
    });
    expect(events[1]).toMatchObject({
      type: 'turn.started',
      turnId: 1,
      sessionId: 's1',
      agentId: 'agent-1',
      promptId: 'prompt-1',
      origin: { kind: 'task', taskId: 'task_1' },
      prompt: 'describe this<notification>internal only</notification>',
    });
    expect(events[1]).not.toHaveProperty('promptAttachments');
  });

  it('projects flat Core loop turn lifecycle, retries, and stream deltas without leaking raw Core loop frames', async () => {
    const sub = new FakeAgentHandle('agent-1');
    sub.set(ISessionRequestAttributionService, {
      turnSummary: () => ({
        requestId: 'req-1',
        replyModel: { provider: 'openai', model: 'mock-model' },
        modelSteps: [{ step: 1, role: 'step', model: 'mock-model', provider: 'openai', isKfc: false }],
      }),
    });
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    const emitCore = (event: FakeBusEvent, time = 100): void => {
      sub.bus.emit({ ...event, agentId: 'agent-1', time });
    };
    try {
      emitCore({
        type: 'turn.starting',
        turnId: 5,
        trigger: 'normal',
        origin: { kind: 'user' },
        promptIds: ['blocked-prompt'],
      });
      emitCore({
        type: 'turn.started',
        turnId: 5,
        trigger: 'normal',
        startBlocked: true,
        origin: { kind: 'user' },
        promptIds: ['blocked-prompt'],
      });
      emitCore({
        type: 'message.appended',
        turnId: 5,
        source: 'normal',
        promptId: 'blocked-prompt',
        blocked: true,
        message: {
          role: 'user',
          content: [],
          attributes: { promptId: 'blocked-prompt', origin: { kind: 'user' }, blocked: true },
        },
      });
      emitCore({
        type: 'turn.ended',
        turnId: 5,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'Policy gate' } },
        promptIds: ['blocked-prompt'],
        durationMs: 0,
        continuation: 'none',
      });
      await Promise.resolve();
      expect(events.map((event) => event.type)).toEqual(['turn.started', 'turn.ended', 'prompt.completed']);
      expect(events[0]).toMatchObject({ type: 'turn.started', turnId: 5, promptId: 'blocked-prompt', origin: { kind: 'user' } });
      expect(events[0]).not.toHaveProperty('prompt');
      expect(events[1]).toMatchObject({
        type: 'turn.ended',
        turnId: 5,
        reason: 'blocked',
        error: { code: 'prompt.blocked', message: 'Policy gate' },
        continuation: 'none',
        promptIds: ['blocked-prompt'],
      });
      events.length = 0;

      emitCore({
        type: 'turn.starting',
        promptIds: ['prompt-1'],
        turnId: 1,
        trigger: 'normal',
        origin: { kind: 'user' },
      });
      emitCore({
        type: 'turn.started',
        promptIds: ['prompt-1'],
        turnId: 1,
        trigger: 'normal',
        origin: { kind: 'user' },
      });
      expect(events).toEqual([]);
      emitCore({
        type: 'message.appended',
        turnId: 1,
        source: 'normal',
        promptId: 'prompt-1',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'describe this' },
            {
              type: 'text',
              text: '<hook_result hook_event="UserPromptSubmit">hidden</hook_result>',
              meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
            },
          ],
          attributes: { promptId: 'prompt-1', origin: { kind: 'user' } },
        },
      }, 101);
      emitCore({ type: 'step.started', turnId: 1, step: 1, stepId: 'step-uuid-1' }, 101);
      emitCore({
        type: 'llm.delta.part',
        turnId: 1,
        step: 1,
        block: 0,
        part: { type: 'think', think: 'planning' },
      }, 102);
      emitCore({
        type: 'llm.delta.part',
        turnId: 1,
        step: 1,
        block: 1,
        part: { type: 'text', text: 'Hello' },
      }, 103);
      emitCore({
        type: 'llm.delta.part',
        turnId: 1,
        step: 1,
        part: { type: 'function', id: 'call-1', name: 'Bash', arguments: '{"cmd":', _streamIndex: 0 },
      }, 104);
      emitCore({
        type: 'llm.delta.part',
        turnId: 1,
        step: 1,
        part: { type: 'tool_call_part', toolCallId: 'call-1', index: 0, argumentsPart: '"ls"}' },
      }, 105);
      emitCore({
        type: 'llm.retry',
        turnId: 1,
        step: 1,
        reason: 'backoff',
        error: { kind: 'rate_limit', message: 'slow down', statusCode: 429 },
        failedAttempt: 1,
        nextAttempt: 2,
        maxAttempts: 5,
        delayMs: 25,
      }, 106);
      emitCore({ type: 'llm.requested', turnId: 1, step: 1 }, 107);
      emitCore({
        type: 'turn.ended',
        turnId: 1,
        outcome: { type: 'done' },
        promptIds: ['prompt-1'],
        durationMs: 42,
        continuation: 'none',
      }, 108);
    } finally {
      wiring.dispose();
    }

    expect(events.some((event) => event.type === ('turn.starting' as never) || event.type === ('prompt.canceled' as never))).toBe(false);
    expect(events.some((event) => event.type === ('llm.delta.part' as never) || event.type === ('llm.retry' as never) || event.type === ('message.appended' as never))).toBe(false);
    expect(events.map((event) => event.type)).toEqual([
      'turn.prompt',
      'turn.started',
      'turn.step.started',
      'thinking.delta',
      'assistant.delta',
      'tool.call.delta',
      'tool.call.delta',
      'turn.step.stream_reset',
      'turn.step.retrying',
      'turn.step.started',
      'turn.ended',
    ]);
    expect(events[0]).toEqual({
      type: 'turn.prompt',
      time: 101,
      sessionId: 's1',
      agentId: 'agent-1',
      turnId: 1,
      promptId: 'prompt-1',
      origin: { kind: 'user' },
      input: [
        { type: 'text', text: 'describe this' },
        {
          type: 'text',
          text: '<hook_result hook_event="UserPromptSubmit">hidden</hook_result>',
          meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
        },
      ],
      trigger: 'normal',
    });
    expect(events[1]).toEqual({
      type: 'turn.started',
      time: 101,
      sessionId: 's1',
      agentId: 'agent-1',
      turnId: 1,
      promptId: 'prompt-1',
      origin: { kind: 'user' },
      prompt: 'describe this',
    });
    expect(events[2]).toMatchObject({ type: 'turn.step.started', stepId: 'step-uuid-1' });
    expect(events[5]).toMatchObject({ toolCallId: 'call-1', name: 'Bash', argumentsPart: '{"cmd":' });
    expect(events[6]).toMatchObject({ toolCallId: 'call-1', argumentsPart: '"ls"}' });
    expect(events[7]).toMatchObject({ type: 'turn.step.stream_reset', step: 1, stepId: 'step-uuid-1' });
    expect(events[8]).toMatchObject({
      type: 'turn.step.retrying',
      failedAttempt: 1,
      nextAttempt: 2,
      maxAttempts: 5,
      delayMs: 25,
      errorName: 'rate_limit',
      errorMessage: 'slow down',
      statusCode: 429,
      stepId: 'step-uuid-1',
    });
    expect(events[9]).toMatchObject({ type: 'turn.step.started', step: 1, stepId: 'step-uuid-1' });
    expect(events[10]).toEqual({
      type: 'turn.ended',
      time: 108,
      sessionId: 's1',
      agentId: 'agent-1',
      turnId: 1,
      reason: 'completed',
      durationMs: 42,
      requestId: 'req-1',
      replyModel: { provider: 'openai', model: 'mock-model' },
      modelSteps: [{ step: 1, role: 'step', model: 'mock-model', provider: 'openai', isKfc: false }],
      continuation: 'none',
    });
  });

  it('seeds an already-running turn on attach so mid-turn subscribers receive deltas without a spurious turn.started', () => {
    const sub = new FakeAgentHandle('agent-1');
    sub.set(IAgentLoopService, {
      rawHistory: () => [],
      snapshot: () => ({
        state: 'running',
        activeTurnId: 7,
        queue: [],
        notificationCount: 0,
        paused: false,
        hasPendingRequests: true,
        turn: {
          turnId: 7,
          phase: 'running',
          step: 1,
          stepId: 'step-7-1',
          ending: false,
          activeToolCalls: [],
        },
      }),
    });
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      expect(events).toEqual([]);
      sub.bus.emit({
        type: 'llm.delta.part',
        agentId: 'agent-1',
        time: 200,
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'mid' },
      });
      sub.bus.emit({
        type: 'step.started',
        agentId: 'agent-1',
        time: 201,
        turnId: 7,
        step: 2,
        stepId: 'step-7-2',
      });
      sub.bus.emit({
        type: 'turn.ended',
        agentId: 'agent-1',
        time: 202,
        promptIds: [],
        turnId: 7,
        outcome: { type: 'done' },
        durationMs: 10,
      });
    } finally {
      wiring.dispose();
    }

    expect(events).toEqual([
      {
        type: 'assistant.delta',
        time: 200,
        sessionId: 's1',
        agentId: 'agent-1',
        turnId: 7,
        delta: 'mid',
        block: 0,
      },
      {
        type: 'turn.step.started',
        time: 201,
        sessionId: 's1',
        agentId: 'agent-1',
        turnId: 7,
        step: 2,
        stepId: 'step-7-2',
      },
      {
        type: 'turn.ended',
        time: 202,
        sessionId: 's1',
        agentId: 'agent-1',
        turnId: 7,
        reason: 'completed',
        durationMs: 10,
      },
    ]);
  });

  it('falls back to the default model context window when the main agent model was removed from config', () => {
    const main = new FakeAgentHandle(MAIN_AGENT_ID);
    main.set(ISessionTokenCountingService, { statusSize: () => 10 });
    main.set(IAgentLoopService, {
      getModel: () => 'removed',
      resolveModelContext: () => {
        throw new Error2(ErrorCodes.CONFIG_INVALID, 'Model "removed" is not configured in config.toml.', {
          details: { model: 'removed' },
        });
      },
      snapshot: () => ({}),
    });
    main.set(ISessionUsageService, { status: () => USAGE });
    main.set(IProviderCatalogService, {
      getDefaultModelId: () => 'fallback',
      get: () => ({ spec: { maxInputSize: 64_000, maxContextSize: 128_000 } }),
    });
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([main]), sink);
    try {
      main.bus.emit({ type: 'agent.status.updated', usage: USAGE });
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'agent.status.updated',
      sessionId: 's1',
      agentId: MAIN_AGENT_ID,
      usage: USAGE,
      contextTokens: 10,
      maxContextTokens: 64_000,
      contextUsage: 10 / 64_000,
      model: 'removed',
    });
  });

  it('reads zero max context tokens when the removed main agent model has no default fallback', () => {
    const main = new FakeAgentHandle(MAIN_AGENT_ID);
    main.set(IAgentLoopService, {
      getModel: () => 'removed',
      resolveModelContext: () => {
        throw new Error2(ErrorCodes.CONFIG_INVALID, 'Model "removed" is not configured in config.toml.', {
          details: { model: 'removed' },
        });
      },
    });

    expect(readStatusModelContext(main as never)).toEqual({
      modelAlias: 'removed',
      maxContextTokens: 0,
    });
  });

  it('falls back to the default model context window when a subagent model was removed from config', () => {
    const sub = new FakeAgentHandle('agent-1');
    bindStatusServices(sub, 'legacy-provider/retired-model');
    sub.set(IAgentLoopService, {
      getModel: () => 'legacy-provider/retired-model',
      resolveModelContext: () => {
        throw new Error2(ErrorCodes.CONFIG_INVALID, 'Model "legacy-provider/retired-model" is not configured in config.toml.', {
          details: { model: 'legacy-provider/retired-model' },
        });
      },
      snapshot: () => ({}),
    });
    sub.set(IProviderCatalogService, {
      getDefaultModelId: () => 'fallback',
      get: () => ({ spec: { maxInputSize: 64_000, maxContextSize: 128_000 } }),
    });
    const { sink, events } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([sub]), sink);
    try {
      sub.bus.emit({ type: 'agent.status.updated', usage: USAGE });
    } finally {
      wiring.dispose();
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'agent.status.updated',
      sessionId: 's1',
      agentId: 'agent-1',
      usage: USAGE,
      contextTokens: 10,
      maxContextTokens: 64_000,
      contextUsage: 10 / 64_000,
      model: 'legacy-provider/retired-model',
    });
  });

  it('keeps rejecting model configuration errors other than a removed model or provider', () => {
    const main = new FakeAgentHandle(MAIN_AGENT_ID);
    bindStatusServices(main, 'broken');
    main.set(IAgentLoopService, {
      getModel: () => 'broken',
      resolveModelContext: () => {
        throw new Error2(ErrorCodes.CONFIG_INVALID, 'provider settings are invalid', {
          details: { model: 'broken' },
        });
      },
      snapshot: () => ({}),
    });
    const sub = new FakeAgentHandle('agent-1');
    bindStatusServices(sub, 'broken');
    sub.set(IAgentLoopService, {
      getModel: () => 'broken',
      resolveModelContext: () => {
        throw new Error2(ErrorCodes.CONFIG_INVALID, 'provider settings are invalid', {
          details: { model: 'broken' },
        });
      },
      snapshot: () => ({}),
    });
    const { sink } = collectingSink();
    const wiring = new SessionEventWiring(makeSession([main, sub]), sink);
    try {
      expect(() => main.bus.emit({ type: 'agent.status.updated', usage: USAGE })).toThrow(
        'provider settings are invalid',
      );
      expect(() => sub.bus.emit({ type: 'agent.status.updated', usage: USAGE })).toThrow(
        'provider settings are invalid',
      );
    } finally {
      wiring.dispose();
    }
  });
});
