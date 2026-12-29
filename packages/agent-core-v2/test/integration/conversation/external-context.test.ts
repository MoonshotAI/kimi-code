import { deferred } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { expect, test as base, vi } from 'vitest';

import { IAcpTurnRunnerService } from '#/agent/acp/acpTurnRunnerService';
import { ContextAppendMessage } from '#/agent/contextMemory/contextFoldEvents';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import {
  IPluginBackendService,
  type IPluginAgentSessionHandle,
  type OpenPluginAgentSessionInput,
} from '#/features/plugin/app/pluginBackendService';
import type {
  PluginAgentCompactResult,
  PluginAgentSteerInput,
  PluginAgentSteerResult,
  PluginAgentTurnInput,
  PluginAgentTurnResult,
} from '#/features/plugin/app/uiContract';
import { APIContextOverflowError } from '#/features/providerCatalog/catalog/errors';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { IAgentTodoService } from '#/features/todo/todoService';

import { appServices, MOCK_PROVIDER, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

interface RecordedAgentCall {
  readonly kind: 'turn' | 'compact' | 'steer';
  readonly sessionId: string;
  readonly providerId: string;
  readonly pluginId: string;
  readonly persistence?: string;
  readonly externalSessionId?: string;
  readonly turn?: Omit<PluginAgentTurnInput, 'signal'>;
  readonly instruction?: string;
  readonly steerInput?: PluginAgentSteerInput;
}

interface ControllerStepContext {
  readonly session: OpenPluginAgentSessionInput;
  readonly signal?: AbortSignal;
}

let calls: RecordedAgentCall[] = [];
let hasSteerFlag = false;
let hasCompactFlag = true;
let sendHandler: (
  turn: Omit<PluginAgentTurnInput, 'signal'>,
  ctx: ControllerStepContext,
) => Promise<PluginAgentTurnResult>;
let compactHandler: (
  instruction: string | undefined,
  ctx: ControllerStepContext,
) => Promise<PluginAgentCompactResult>;
let steerHandler: (
  input: PluginAgentSteerInput,
  ctx: ControllerStepContext,
) => Promise<PluginAgentSteerResult>;
let cancelHandler: ((ctx: { readonly session: OpenPluginAgentSessionInput }) => Promise<void>) | undefined;

const openAgentSession = vi.fn(async (session: OpenPluginAgentSessionInput): Promise<IPluginAgentSessionHandle> => {
  let closed = false;
  return {
    handleId: `h_${calls.length + 1}`,
    pluginId: session.pluginId,
    providerId: session.providerId,
    get hasSteer() {
      return hasSteerFlag;
    },
    get hasCompact() {
      return hasCompactFlag;
    },
    hasCancel: true,
    get isClosed() {
      return closed;
    },
    send: async (turn, signal) => {
      const p = session.persistence ?? session.externalSessionId;
      calls.push({
        kind: 'turn',
        sessionId: session.sessionId,
        providerId: session.providerId,
        pluginId: session.pluginId,
        ...(p !== undefined ? { persistence: p, externalSessionId: p } : {}),
        turn,
      });
      return sendHandler(turn, { session, signal });
    },
    steer: async (steerInput) => {
      calls.push({
        kind: 'steer',
        sessionId: session.sessionId,
        providerId: session.providerId,
        pluginId: session.pluginId,
        steerInput,
      });
      return steerHandler(steerInput, { session });
    },
    compact: async (instruction, signal) => {
      const p = session.persistence ?? session.externalSessionId;
      calls.push({
        kind: 'compact',
        sessionId: session.sessionId,
        providerId: session.providerId,
        pluginId: session.pluginId,
        ...(p !== undefined ? { persistence: p, externalSessionId: p } : {}),
        instruction,
      });
      return compactHandler(instruction, { session, signal });
    },
    cancel: async () => {
      await cancelHandler?.({ session });
    },
    close: async () => {
      closed = true;
    },
  };
});

const test = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    appServices((services) => services.definePartialInstance(IPluginBackendService, { openAgentSession })),
  ),
);

async function setup(agent: TestkitAgentFixtures['agent']) {
  calls = [];
  hasSteerFlag = false;
  hasCompactFlag = true;
  cancelHandler = undefined;
  sendHandler = async () => ({ text: 'ok', stopReason: 'end_turn' });
  compactHandler = async () => ({});
  steerHandler = async () => ({ handled: true });
  openAgentSession.mockClear();

  await agent.restorePersisted();
  const catalog = agent.get(IProviderCatalogService);
  for (const id of ['example', 'small', 'other']) {
    catalog.registerRuntimeProvider({
      id,
      name: id,
      ownerPluginId: 'demo',
      models: [
        { id: 'test', maxContextSize: id === 'small' ? 2048 : 32_000, capabilities: ['thinking'] },
        { id: 'mini', maxContextSize: 2048 },
      ],
    });
  }
  await agent.rpc.setModel({ model: 'example/test' });
  return async (text: string, reason = 'completed') => {
    await agent.rpc.prompt({ input: [{ type: 'text', text }] });
    expect(await agent.untilTurnEnd()).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason }) }),
    );
  };
}

test('native context survives runner restart and manual compaction without replacing conversation history', async ({
  agent,
}) => {
  const prompt = await setup(agent);
  sendHandler = async (_turn, { session }) => {
    session.onEvent({ type: 'usage', inputTokens: 100_000, outputTokens: 400 });
    session.onEvent({ type: 'context_usage', usedTokens: 31_900, maxTokens: 40_000 });
    return { text: 'First reply', persistence: 'original' };
  };
  compactHandler = async (_instruction, { session }) => {
    session.onEvent({ type: 'compaction', status: 'in_progress' });
    session.onEvent({ type: 'compaction', status: 'completed' });
    session.onEvent({ type: 'context_usage', usedTokens: 240, maxTokens: 40_000 });
    return { persistence: 'replacement' };
  };

  await prompt('First question');
  const loop = agent.get(IAgentLoopService);
  expect(calls).toHaveLength(1);
  expect(loop.nativeContext?.usage).toEqual({ usedTokens: 31_900, maxTokens: 40_000 });
  const before = [...loop.rawHistory()];
  const completed = agent.once('compaction.completed');
  await agent.rpc.beginCompaction({});
  await completed;
  expect(loop.rawHistory()).toEqual(before);
  expect(calls[1]).toMatchObject({ kind: 'compact' });
  expect(loop.nativeContext?.usage).toEqual({ usedTokens: 240, maxTokens: 40_000 });

  await agent.get(IAcpTurnRunnerService).closeAll();
  await prompt('Second question');
  expect(calls).toHaveLength(3);
  expect(calls[2]).toMatchObject({
    kind: 'turn',
    persistence: 'replacement',
    externalSessionId: 'replacement',
    turn: expect.objectContaining({ priorContext: '', resetSession: false, persistence: 'replacement' }),
  });
});

test('switches seamlessly across Kimi -> External Agent A -> Kimi -> External Agent B -> External Agent A reusing request.content.messages', async ({
  agent,
  model,
}) => {
  const prompt = await setup(agent);
  const builtInModelId = MOCK_PROVIDER.model;
  calls = [];
  await agent.rpc.setModel({ model: builtInModelId });

  model.script(
    say('Kimi reply-101'),
    say('Kimi reply-303 after Agent A'),
    say('Kimi final summary-606'),
  );

  sendHandler = async (turn) => {
    if (turn.modelId === 'test' && calls.at(-1)?.providerId === 'example') {
      return {
        text: calls.filter((c) => c.providerId === 'example').length === 1 ? 'Agent A reply-202' : 'Agent A reply-505',
        persistence: calls.filter((c) => c.providerId === 'example').length === 1 ? 'agent_a_s1' : 'agent_a_s2',
      };
    }
    return { text: 'Agent B reply-404', persistence: 'agent_b_s1' };
  };

  await prompt('Kimi seed alpha-101');

  await agent.rpc.setModel({ model: 'example/test' });
  await prompt('Ask Agent A step 2');
  expect(calls[0]!.turn).toMatchObject({
    resetSession: true,
    prompt: [{ type: 'text', text: 'Ask Agent A step 2' }],
  });
  expect(calls[0]!.turn!.priorContext).toMatch(/Kimi seed alpha-101[\s\S]*Kimi reply-101/);

  await agent.rpc.setModel({ model: builtInModelId });
  await prompt('Ask Kimi step 3');

  await agent.rpc.setModel({ model: 'other/test' });
  await prompt('Ask Agent B step 4');
  expect(calls[1]!.turn).toMatchObject({
    resetSession: true,
    prompt: [{ type: 'text', text: 'Ask Agent B step 4' }],
  });
  expect(calls[1]!.turn!.priorContext).toMatch(
    /Kimi seed alpha-101[\s\S]*Kimi reply-101[\s\S]*Ask Agent A step 2[\s\S]*Agent A reply-202[\s\S]*Ask Kimi step 3[\s\S]*Kimi reply-303 after Agent A/,
  );

  await agent.rpc.setModel({ model: 'example/test' });
  await prompt('Ask Agent A again step 5');
  expect(calls[2]!.turn).toMatchObject({
    resetSession: true,
    prompt: [{ type: 'text', text: 'Ask Agent A again step 5' }],
  });
  expect(calls[2]!.turn!.priorContext).toMatch(
    /Agent A reply-202[\s\S]*Kimi reply-303 after Agent A[\s\S]*Agent B reply-404/,
  );
  expect(calls).toHaveLength(3);

  await agent.rpc.setModel({ model: builtInModelId });
  await prompt('Final Kimi summary step 6');
});

test('resumes same external agent natively and rebuilds full history once on preflight sessionMissing', async ({
  agent,
}) => {
  const prompt = await setup(agent);
  const queue: Array<() => PluginAgentTurnResult> = [
    () => ({ text: 'original answer', persistence: 'saved_1' }),
    () => ({ sessionMissing: true }),
    () => ({ text: 'restored answer', persistence: 'fresh_2' }),
  ];
  sendHandler = async () => queue.shift()!();

  await prompt('original question');
  await agent.get(IAcpTurnRunnerService).closeAll();
  await prompt('new question');

  expect(calls).toHaveLength(3);
  expect(calls[1]!.turn).toMatchObject({
    resetSession: false,
    priorContext: '',
    persistence: 'saved_1',
    prompt: [{ type: 'text', text: 'new question' }],
  });
  expect(calls[2]!.turn).toMatchObject({
    resetSession: true,
    prompt: [{ type: 'text', text: 'new question' }],
  });
  expect(calls[2]!.turn!.priorContext).toMatch(/original question[\s\S]*original answer/);
});

test('does not resend after output even if the controller reports a missing session', async ({ agent }) => {
  const prompt = await setup(agent);
  let step = 0;
  sendHandler = async (_turn, { session }) => {
    step += 1;
    if (step === 1) return { text: 'done', persistence: 'saved' };
    session.onEvent({ type: 'text', text: 'started' });
    return { sessionMissing: true };
  };
  await prompt('first');
  await prompt('second', 'failed');
  expect(calls).toHaveLength(2);
});

test.for(['small/test', 'example/mini'])(
  'trims over-budget priorContext deterministically for %s without issuing extra LLM compaction requests',
  async (target, { agent }) => {
    const prompt = await setup(agent);
    let turnNum = 0;
    sendHandler = async () => {
      turnNum += 1;
      if (turnNum === 1) return { text: `EARLY_DETAIL ${'alpha '.repeat(1200)}`, persistence: 'p1' };
      if (turnNum === 2) return { text: `MIDDLE_DETAIL ${'beta '.repeat(1200)}`, persistence: 'p1' };
      if (turnNum === 3) return { text: 'LATEST_RETAINED_ANSWER ready for switch', persistence: 'p1' };
      return { text: 'switched target ok', persistence: 'p_small' };
    };

    await prompt('FIRST_REAL_USER_ANCHOR build dual track');
    await prompt('MIDDLE_OMITTED_QUESTION old details');
    await prompt('RECENT_KEPT_QUESTION final check');
    await agent.rpc.setModel({ model: target });
    await prompt('next task on small window');

    expect(calls).toHaveLength(4);
    expect(calls.some((c) => c.sessionId.includes('__compaction_'))).toBe(false);
    const switchedTurn = calls[3]!.turn!;
    expect(switchedTurn.resetSession).toBe(true);
    expect(switchedTurn.prompt).toEqual([{ type: 'text', text: 'next task on small window' }]);
    expect(switchedTurn.priorContext).toContain('FIRST_REAL_USER_ANCHOR build dual track');
    expect(switchedTurn.priorContext).toContain('[...earlier conversation turns omitted to fit context budget...]');
    expect(switchedTurn.priorContext).toContain('RECENT_KEPT_QUESTION final check');
    expect(switchedTurn.priorContext).toContain('LATEST_RETAINED_ANSWER ready for switch');
    expect(switchedTurn.priorContext).not.toContain('MIDDLE_OMITTED_QUESTION old details');
  },
);

test.for(['failed', 'cancelled'] as const)(
  'keeps history and never falls back after native compaction is %s',
  async (status, { agent }) => {
    const prompt = await setup(agent);
    sendHandler = async () => ({ text: 'done', persistence: 'saved' });
    compactHandler = async (_instruction, { session }) => {
      session.onEvent({ type: 'compaction', status });
      return {};
    };
    await prompt('first');
    const loop = agent.get(IAgentLoopService);
    const history = [...loop.rawHistory()];
    const cancelled = agent.once('compaction.cancelled');
    await agent.rpc.beginCompaction({});
    await cancelled;
    expect(loop.rawHistory()).toEqual(history);
    expect(calls).toHaveLength(2);
  },
);

test('uses a separate summary when controller.compact returns unsupported: true', async ({ agent }) => {
  const prompt = await setup(agent);
  sendHandler = async (_turn, { session }) => {
    if (session.sessionId.includes('__compaction_')) {
      return { text: '<summary>Keep item 708.</summary>' };
    }
    return { text: calls.length === 1 ? 'done' : 'continued', persistence: 'saved' };
  };
  compactHandler = async () => ({ unsupported: true });

  await prompt('remember item 708');
  const completed = agent.once('compaction.completed');
  await agent.rpc.beginCompaction({});
  await completed;

  expect(calls[1]).toMatchObject({ kind: 'compact' });
  expect(calls[2]).toMatchObject({ kind: 'turn', turn: expect.objectContaining({ resetSession: true }) });
  expect(calls[2]!.sessionId).toContain('__compaction_');

  await prompt('continue');
  expect(calls[3]!.turn).toMatchObject({ resetSession: true });
  expect(calls[3]!.turn!.priorContext).toContain('Keep item 708.');
  expect(calls).toHaveLength(4);
});

test('falls back to full summary compaction when intervening turns from another provider exist', async ({ agent }) => {
  const prompt = await setup(agent);
  sendHandler = async (_turn, { session }) => {
    if (session.sessionId.includes('__compaction_')) {
      return { text: '<summary>Retained new decision.</summary>' };
    }
    return { text: calls.length === 1 ? 'original answer' : 'new decision', persistence: 'saved' };
  };

  await prompt('first');
  await agent.rpc.setModel({ model: 'other/test' });
  await prompt('second');
  await agent.rpc.setModel({ model: 'example/test' });
  const completed = agent.once('compaction.completed');
  await agent.rpc.beginCompaction({});
  await completed;

  const summaryCall = calls.at(-1)!;
  expect(summaryCall.sessionId).toContain('__compaction_');
  const summaryPrompt = summaryCall.turn!.prompt[0]!;
  expect(summaryPrompt.type === 'text' ? summaryPrompt.text : '').toContain('original answer');
  expect(JSON.stringify(agent.get(IAgentLoopService).rawHistory())).toContain('new decision');
});

test('does not compact or retry native context overflow even after restoring the runner', async ({ agent }) => {
  const prompt = await setup(agent);
  let step = 0;
  sendHandler = async () => {
    step += 1;
    if (step === 1) return { text: 'saved', persistence: 'saved' };
    throw new APIContextOverflowError(400, 'Context length exceeded');
  };
  await prompt('first');
  await agent.get(IAcpTurnRunnerService).closeAll();
  await prompt('next', 'failed');
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ persistence: 'saved', externalSessionId: 'saved' });
});

test('interrupts a running external tool and awaits controller.cancel before ending the turn', async ({ agent }) => {
  await setup(agent);
  let externalSignal: AbortSignal | undefined;
  let cancelFinished = false;
  cancelHandler = async () => {
    await Promise.resolve();
    await Promise.resolve();
    cancelFinished = true;
  };
  sendHandler = async (_turn, { session, signal }) => {
    externalSignal = signal;
    session.onEvent({ type: 'tool', name: 'Bash', id: 'running', input: { CommandLine: 'pwd' }, status: 'in_progress' });
    session.onEvent({ type: 'tool', id: 'running', outputText: 'started', status: 'in_progress' });
    await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve(), { once: true }));
    return { stopReason: 'cancelled' };
  };
  const started = agent.once('tool.updated');
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run the command' }] });
  await started;
  expect(externalSignal?.aborted).toBe(false);
  expect(await agent.rpc.cancel({})).toBe(true);
  await agent.untilTurnEnd();
  expect(externalSignal?.aborted).toBe(true);
  expect(cancelFinished).toBe(true);
  expect(calls).toHaveLength(1);
});

test('isolates persistence across plugins under the same provider id', async ({ agent }) => {
  const prompt = await setup(agent);
  sendHandler = async () => ({
    text: calls.length === 1 ? 'first reply' : 'second reply',
    persistence: calls.length === 1 ? 'previous' : 'new',
  });
  await prompt('first');
  const catalog = agent.get(IProviderCatalogService);
  const existing = catalog.getRuntimeProvider('example')!;
  catalog.unregisterRuntimeProvider('example', 'demo');
  catalog.registerRuntimeProvider({
    ...existing,
    ownerPluginId: 'other-plugin',
  });
  await agent.get(IAcpTurnRunnerService).closeAll();
  await prompt('second');
  expect(calls[1]).toMatchObject({
    pluginId: 'other-plugin',
    turn: expect.objectContaining({ resetSession: true }),
  });
  expect(calls[1]!.persistence).toBeUndefined();
  expect(calls[1]!.turn!.priorContext).toContain('first reply');
});

test('keeps an unanswered task from another provider out of the new prompt and resets with full priorContext', async ({
  agent,
}) => {
  const prompt = await setup(agent);
  let step = 0;
  sendHandler = async () => {
    step += 1;
    if (step === 1) return { text: 'first reply', persistence: 'saved' };
    if (step === 2) throw new Error('Disconnected after submitting the request');
    return { text: 'last reply', persistence: 'saved_rebuilt' };
  };
  await prompt('start');
  await agent.rpc.setModel({ model: 'other/test' });
  await prompt('perform the deployment', 'failed');
  await agent.get(IAcpTurnRunnerService).closeAll();
  await agent.rpc.setModel({ model: 'example/test' });
  await prompt('check status only');

  expect(calls).toHaveLength(3);
  expect(calls[2]!.turn).toMatchObject({
    resetSession: true,
    prompt: [{ type: 'text', text: 'check status only' }],
  });
  expect(calls[2]!.turn!.priorContext).toMatch(/start[\s\S]*first reply[\s\S]*perform the deployment/);
});

test('delivers queued steering messages in order when controller.steer is unavailable', async ({ agent }) => {
  await setup(agent);
  hasSteerFlag = false;
  const release = deferred();
  let step = 0;
  sendHandler = async (_turn, { session }) => {
    step += 1;
    if (step === 1) {
      session.onEvent({ type: 'tool', name: 'Bash', id: 'work', input: { command: 'pwd' }, status: 'in_progress' });
      session.onEvent({ type: 'tool', id: 'work', outputText: 'started', status: 'in_progress' });
      await release.promise;
      session.onEvent({ type: 'tool', id: 'work', status: 'completed', outputText: 'started\ndone' });
      return { text: 'original finished', persistence: 'running' };
    }
    return { text: 'followed both', persistence: 'running' };
  };
  const started = agent.once('tool.updated');
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'original task' }] });
  await started;
  const s1 = await agent.rpc.steer({ input: [{ type: 'text', text: 'first addition' }] });
  const s2 = await agent.rpc.steer({ input: [{ type: 'text', text: 'second addition' }] });
  expect(s1.state).toBe('queued');
  expect(s2.state).toBe('queued');
  release.resolve();
  await agent.get(IAgentLoopService).settled();
  expect(calls).toHaveLength(3);
  expect(calls[1]!.turn!.prompt).toEqual([{ type: 'text', text: 'first addition' }]);
  expect(calls[2]!.turn!.prompt).toEqual([{ type: 'text', text: 'second addition' }]);
});

test('forwards live steering directly to controller.steer within the active turn when implemented', async ({
  agent,
}) => {
  await setup(agent);
  hasSteerFlag = true;
  const release = deferred();
  sendHandler = async (_turn, { session }) => {
    session.onEvent({ type: 'tool', name: 'Bash', id: 'work', input: { command: 'sleep 1' }, status: 'in_progress' });
    session.onEvent({ type: 'tool', id: 'work', outputText: 'running', status: 'in_progress' });
    await release.promise;
    session.onEvent({ type: 'tool', id: 'work', status: 'completed', outputText: 'done' });
    return { text: 'incorporated live steer', persistence: 'steered_sess' };
  };
  steerHandler = async () => {
    release.resolve();
    return { handled: true };
  };

  const started = agent.once('tool.updated');
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'initial task' }] });
  await started;
  await agent.rpc.steer({ input: [{ type: 'text', text: 'live correction' }] });
  await agent.get(IAgentLoopService).settled();

  const turnCalls = calls.filter((c) => c.kind === 'turn');
  const steerCalls = calls.filter((c) => c.kind === 'steer');
  expect(turnCalls).toHaveLength(1);
  expect(steerCalls).toHaveLength(1);
  expect(steerCalls[0]!.steerInput).toEqual({ prompt: [{ type: 'text', text: 'live correction' }] });
});

test('projects session.emit todos and notification into native session state', async ({ agent }) => {
  const prompt = await setup(agent);
  sendHandler = async (_turn, { session }) => {
    session.onEvent({
      type: 'todos',
      items: [{ title: 'Ship controller bridge', status: 'in_progress' }],
    });
    session.onEvent({
      type: 'notification',
      title: 'Subagent finished',
      body: 'Completed background analysis.',
      severity: 'info',
    });
    return { text: 'Done with updates.', persistence: 'saved' };
  };

  const notifications: ContextAppendMessage[] = [];
  const sub = agent.get(IEventBus).subscribe(ContextAppendMessage, (ev) => {
    if (ev.message.origin?.kind === 'task') notifications.push(ev);
  });
  try {
    await prompt('check status');
    await vi.waitFor(() => expect(notifications).toHaveLength(1));
    expect(JSON.stringify(notifications[0]!.message.content)).toContain('Subagent finished');
    expect(agent.get(IAgentTodoService).get()).toEqual([
      { title: 'Ship controller bridge', status: 'in_progress' },
    ]);
  } finally {
    sub.dispose();
  }
});

test('skips a queued plain compact after automatic compaction in turn zero', async ({ agent }) => {
  await setup(agent);
  const started = deferred();
  const release = deferred();
  sendHandler = async (_turn, { session }) => {
    started.resolve();
    await release.promise;
    session.onEvent({ type: 'compaction', status: 'completed' });
    return { text: 'ready', persistence: 'saved' };
  };
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
  await started.promise;
  const service = agent.get(IAgentFullCompactionService);
  service.submitManual({ promptId: 'queued' });
  release.resolve();
  await agent.get(IAgentLoopService).settled();
  await service.settled();
  expect(calls[0]!.turn).toMatchObject({ turnId: 0 });
  expect(calls).toHaveLength(1);
  expect(service.pendingManual).toBeNull();
});

test.for(['Plain handoff', '<summary>Plain handoff'])(
  'accepts a clean summary stop when controller.compact is absent: %s',
  async (text, { agent }) => {
    const prompt = await setup(agent);
    hasCompactFlag = false;
    sendHandler = async (_turn, { session }) => {
      if (session.sessionId.includes('__compaction_')) return { text, stopReason: 'end_turn' };
      return { text: 'reply', persistence: 'saved' };
    };
    await prompt('first');
    await agent.rpc.beginCompaction({});
    await agent.get(IAgentFullCompactionService).settled();
    expect(calls).toHaveLength(2);
    const summary = agent
      .get(IAgentLoopService)
      .rawHistory()
      .find((message) => message.attributes?.origin?.kind === 'compaction_summary');
    expect(JSON.stringify(summary)).toContain('Plain handoff');
    expect(JSON.stringify(summary)).not.toContain('<summary>');
  },
);
