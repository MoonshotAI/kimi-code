import { createControlledPromise } from '@antfu/utils';
import { batch, call, finishWith, held, httpError, reply, say, streamError, think, withUsage, type ReplyStep } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import { abortError } from '#/_base/utils/abort';

import type { ContentPart, Message, ToolCall } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { emptyUsage } from '@moonshot-ai/core/llm/usage';
import type { LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import { ContextAppendMessage } from '#/agent/contextMemory/contextEvents';
import { IAgentLoopService, isMaxStepsExceededError } from '#/agent/loop/loop';
import { ErrorCodes, isError2 } from '#/errors';
import { LOOP_CONTROL_SECTION } from '#/agent/loop/configSection';
import { CoreLoopEvent, onCoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { LoopJournal, restoreLoopJournal } from '#/agent/loop/journal';
import { IConfigService } from '#/app/config/config';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { IWireService } from '#/wire/wire';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { subscribeLegacyTurnEvents } from '#/agent/loop/legacyTurnEventProjector';
import type {
  TurnStepCompletedPayload,
  TurnStepRetryingPayload,
  TurnStepStartedPayload,
  TurnStepStreamResetPayload,
} from '#/agent/loop/turnEvents';
import { TurnCancel, type TurnEndedPayload } from '#/agent/loop/turnOps';
import { InterruptionCancellationRequested } from '#/features/interruptionReminder/interruptionReminderOps';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { PromptAborted, PromptCompleted, PromptStarted, PromptSubmitted } from '#/agent/prompt/promptEvents';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';
import type { ProcessTaskInfo } from '#/features/task/agent/types';

import {
  configServices,
  createTestAgent,
  InMemoryWireRecordPersistence,
  permissionModeServices,
  lastModelInput,
  modelInputs,
  useTestkitModel,
  useTestkitModels,
  testkitAgentFixtures,
  wireRecordPersistenceServices,
  type TestAgentContext,
  type TestkitAgentFixtures,
} from '../../harness';
import { submitPromptTurn, waitForPrompt } from './stubs';
import { setClock } from '@moonshot-ai/core/utils/clock';

describe('core LoopService integration', () => {
  const model = useTestkitModel();
  const newModel = useTestkitModels();
  let ctx: TestAgentContext;

  beforeEach(async () => {
    ctx = createTestAgent({ model: model() });
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('runs text-only turns without rebinding initialized tools through the real RPC path', async () => {
    const loop = ctx.get(IAgentLoopService);
    const baseline = ctx.get(IAgentToolActivationService).activeToolDescriptions();
    loop.update({ activeToolNames: [] });
    loop.update({ activeToolNames: ['Read'] });
    model().script(reply(think('reasoning'), say('answer')));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();

    const firstTools = model().request(0).view.tools;
    expect(firstTools.map((tool) => tool.name)).toEqual(baseline.flatMap((tool) =>
      tool.deferred === true || tool.name === 'select_tools' || tool.name === 'ReadMediaFile' ? [] : [tool.name]));
    expect(JSON.stringify(model().requests()[0])).toContain('"Hello"');
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({
        type: '[wire]',
        event: 'context.append_loop_event',
        args: expect.objectContaining({
          event: expect.objectContaining({ type: 'step.end', llmFirstTokenLatencyMs: expect.any(Number) }),
        }),
      }),
    );
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({ type: '[wire]', event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );

    loop.update({ activeToolNames: [] });
    model().script(say('after updates'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello again' }] });
    await ctx.untilTurnEnd();
    expect(model().request(1).view.tools).toEqual(firstTools);
  });

  it('previews unresolved request content while the real request applies resolvers', async () => {
    await ctx.dispose();
    ctx = createTestAgent({ model: model() });
    ctx.configure({ modelCapabilities: {
      image_in: false,
      video_in: false,
      audio_in: false,
      thinking: false,
      tool_use: true,
      maxContextSize: 128_000,
      dynamically_loaded_tools: true,
    } });
    const deferredTool: AgentCoreTool<Record<string, unknown>> = stubNativeTool({
  name: 'DeferredPreview',
  description: 'Deferred preview tool.',
  parameters: { type: 'object', properties: {} },
  prepared: { description: 'Deferred preview tool.', approvalRule: 'DeferredPreview' },
  execute: async () => ({ output: 'ok' }),
});
    ctx.get(IAgentToolRegistryService)
      .register(deferredTool, { source: 'mcp', disclosure: 'deferred' });
    await ctx.restorePersisted();
    const loop = ctx.get(IAgentLoopService);
    const assistant = (content: ContentPart[], id: string, name: string): Message => ({
      role: 'assistant',
      content,
      toolCalls: [{ type: 'function', id, name, arguments: '{}' }],
      attributes: { usage: emptyUsage() },
    });
    loop.replaceHistory([
      { role: 'user', content: [{ type: 'text', text: 'run it' }] },
      assistant([{ type: 'text', text: 'Running.' }, { type: 'text', text: ' ' }], 'call_bash', 'Bash'),
      { role: 'user', content: [{ type: 'text', text: 'sent while the tool ran' }] },
      {
        role: 'tool',
        toolCallId: 'call_bash',
        content: [{ type: 'text', text: 'ok' }],
        attributes: { durationMs: 1500, note: 'Output truncated.' },
      },
      assistant([{ type: 'text', text: 'Reading.' }], 'call_read', 'Read'),
      {
        role: 'tool',
        toolCallId: 'call_read',
        content: [{ type: 'text', text: 'missing file' }],
        attributes: { isError: true },
      },
      assistant([{ type: 'text', text: 'Looking.' }], 'call_media', 'ReadMediaFile'),
      { role: 'tool', toolCallId: 'call_media', content: [{ type: 'text', text: '<image path="/tmp/shot.png"></image>' }] },
      assistant([{ type: 'text', text: 'Trying again.' }], 'call_lost', 'Bash'),
      { role: 'user', content: [{ type: 'text', text: 'continue' }] },
    ], 'fork');
    const preview = loop.previewRequestContent();

    expect(preview.systemPrompt).toBe(loop.getSystemPrompt());
    expect(preview.tools).toBe(loop.baselineTools());
    expect(preview.tools.find((tool) => tool.name === 'DeferredPreview')?.deferred).toBe(true);
    expect(preview.tools.some((tool) => tool.name === 'ReadMediaFile')).toBe(true);
    expect(preview.messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'run it' }],
    });
    const previewBash = preview.messages[1];
    expect(previewBash?.role === 'assistant' ? previewBash.toolCalls.map((call) => call.id) : []).toEqual([
      'call_bash',
    ]);
    expect(preview.messages[3]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_bash',
      attributes: { durationMs: 1500, note: 'Output truncated.' },
    });
    expect(preview.messages[8]).toBe(loop.rawHistory()[8]);
    const replacedOpen = loop.history()[8];
    expect(replacedOpen?.role === 'assistant' ? replacedOpen.toolCalls.map((call: ToolCall) => call.id) : []).toEqual([
      'call_lost',
    ]);

    model().script(say('done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'next' }] });
    await ctx.untilTurnEnd();

    const sent = model().requests().at(-1)!.view;
    const sentOpen = sent.messages[8];
    expect(sentOpen?.role === 'assistant' ? sentOpen.calls : []).toEqual([]);
    const rawOpen = loop.rawHistory()[8];
    expect(rawOpen?.role === 'assistant' ? rawOpen.toolCalls.map((call) => call.id) : []).toEqual([
      'call_lost',
    ]);
    const sentToolNames = sent.tools.map((tool) => tool.name);
    expect(sentToolNames).not.toContain('DeferredPreview');
    expect(sentToolNames).not.toContain('ReadMediaFile');
    expect(sent.messages[0]?.parts).toContainEqual({
      type: 'text',
      text: expect.stringContaining('<tools_added>\nDeferredPreview\n</tools_added>'),
    });
    expect([...sent.messages[0]!.text.matchAll(/<tools_added>\n([\s\S]*?)\n<\/tools_added>/g)].map((match) => match[1])).toEqual(['DeferredPreview']);
    expect([...sent.messages[0]!.text.matchAll(/<tools_removed>\n([\s\S]*?)\n<\/tools_removed>/g)]).toEqual([]);
    expect(sent.messages.length).toBeGreaterThan(preview.messages.length);
  });

  it('executes a tool batch and continues with a second core step', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    setClock(() => Date.now());
    const subscription = ctx.get(IAgentToolExecutorService).registerHook({
      beforeExecute: () => {
        now.mockReturnValue(100);
      },
    });
    const truncation = ctx.get(IAgentToolResultTruncationService);
    const truncate = truncation.truncateForModel.bind(truncation);
    const finalizer = vi.spyOn(truncation, 'truncateForModel').mockImplementation(async (input) => {
      now.mockReturnValue(250);
      return truncate(input);
    });
    try {
      const lookupCall = call('Lookup', { query: 'moon' }, { id: 'call_lookup', invalid: true });
      const lookupTool = stubNativeTool<{ query: string }>({
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        prepare: ({ args }) => args.query === 'sun'
          ? { type: 'synthetic', prepared: { approvalRule: 'Lookup' }, result: failedToolReturn('synthetic-result') }
          : { type: 'execute', prepared: { approvalRule: 'Lookup' } },
        execute: async (toolCtx) => {
          toolCtx.write('live-output\n');
          now.mockReturnValue(150);
          return { output: 'lookup-result' };
        },
      });
      await ctx.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 0 });
      ctx.get(IAgentLoopService).update({ activeToolNames: ['Lookup'] });
      ctx.get(IAgentToolRegistryService).register(lookupTool);
      model().script(reply(say('I will look it up.'), lookupCall));
      model().script(say('The lookup result is lookup-result.'));

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });
      await ctx.untilApproval(true);
      await ctx.untilTurnEnd();

      expect(model().requests()).toHaveLength(2);
      expect(model().request(0).tools).not.toContain('Lookup');
      expect(JSON.stringify(modelInputs(model()))).toContain('lookup-result');
      expect(ctx.allEvents).toContainEqual(
        expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
      );
      const outputEvent = ctx.allEvents.find((entry) =>
        entry.event === 'tool.updated' &&
        (entry.args as { toolCallId?: string; output?: unknown }).toolCallId === 'call_lookup' &&
        (entry.args as { output?: unknown }).output !== undefined,
      );
      const taskId = (outputEvent?.args as { taskId: string }).taskId;
      const output = await ctx.get(IAgentTaskOutputService).readTaskOutputSnapshot(taskId, 100);
      expect(output).toMatchObject({ outputSizeBytes: 12, preview: 'live-output\n' });
      expect(output?.outputPath).toContain(`/agents/main/tasks/${taskId}/output.log`);

      const syntheticCall = call('Lookup', { query: 'sun' }, { id: 'call_synthetic', invalid: true });
      model().script(reply(say('I will use a synthetic result.'), syntheticCall));
      model().script(say('The synthetic result is synthetic-result.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up sun' }] });
      await ctx.untilTurnEnd();
      expect(model().request(2).tools).not.toContain('Lookup');
      const records = await ctx.persistedWireRecords();
      const resultFor = (toolCallId: string) => records.find((record) => {
        if (record.type !== 'context.append_loop_event') return false;
        const event = record['event'] as LoopRecordedEvent;
        return event.type === 'tool.result' && event.toolCallId === toolCallId;
      });
      expect(resultFor('call_lookup')).toMatchObject({
        event: {
          type: 'tool.result',
          result: { output: 'lookup-result', durationMs: 50 },
        },
      });
      expect(resultFor('call_synthetic')).toMatchObject({
        event: {
          type: 'tool.result',
          result: { output: 'synthetic-result', durationMs: 0 },
        },
      });
      expect(ctx.get(IAgentToolExecutorService).handlers()).toEqual([]);
    } finally {
      subscription.dispose();
      finalizer.mockRestore();
      setClock();
      now.mockRestore();
    }
  });

  it('serializes queued prompts in FIFO order with one active turn', async () => {
    const loop = ctx.get(IAgentLoopService);
    const events: string[] = [];
    const subscription = subscribeLegacyTurnEvents(ctx.get(IEventBus), {
      agentId: 'main',
      onEvent: (event) => {
        if (event.type === 'turn.started' || event.type === 'turn.ended') {
          events.push(`${event.type}:${event.turnId}`);
        }
      },
    });
    model().script(say('one'));
    model().script(say('two'));
    model().script(say('three'));

    const first = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'first' }] }).turn;
    const second = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'second' }] }).turn;
    const third = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'third' }] }).turn;
    await Promise.all([first.result, second.result, third.result]);
    subscription.dispose();

    expect(events).toEqual([
      'turn.started:0',
      'turn.ended:0',
      'turn.started:1',
      'turn.ended:1',
      'turn.started:2',
      'turn.ended:2',
    ]);
    expect(model().requests()).toHaveLength(3);
  });

  it('retries a failed step through a step.stopping recovery verdict', async () => {
    const loop = ctx.get(IAgentLoopService);
    const seen: unknown[] = [];
    loop.addLoopHook({
      id: 'test-recovery',
      point: 'step.stopping',
      onFailure: 'block',
      hook: (hookCtx) => {
        if (hookCtx.draft.type !== 'failed') return undefined;
        seen.push(hookCtx.draft.error);
        model().script(say('Recovered.'));
        return { type: 'continue', cause: { by: 'test-recovery', reason: 'retry' } };
      },
    });

    await ctx.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 1 });
    model().script(httpError(500, { message: 'step failed' }));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();

    expect(seen).toHaveLength(1);
    expect(model().requests()).toHaveLength(2);
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
  });

  it('maps the max-steps failure and bypasses the notified turn’s first step', async () => {
    const loop = ctx.get(IAgentLoopService);
    await ctx.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 1 });
    const lookupCall = (id: string): ReplyStep => call('Lookup', { query: 'moon' }, { id, invalid: true });
    const lookupTool: AgentCoreTool<{ query: string }> = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});
    ctx.get(IAgentLoopService).update({ activeToolNames: ['Lookup'] });
    ctx.get(IAgentToolRegistryService).register(lookupTool);
    loop.addLoopHook({
      id: 'ordinary-notify',
      point: 'step.stopping',
      blocking: false,
      hook: (hookCtx) => {
        if (hookCtx.turnId !== 0 || hookCtx.step !== 1) return;
        loop.notify({
          message: { role: 'user', content: [{ type: 'text', text: 'ordinary continuation' }] },
        });
      },
    });
    loop.addLoopHook({
      id: 'bypass-notify',
      point: 'step.stopping',
      blocking: false,
      hook: (hookCtx) => {
        if (hookCtx.turnId !== 1 || hookCtx.step !== 1) return;
        loop.notify({
          message: { role: 'user', content: [{ type: 'text', text: 'bypass continuation' }] },
          bypassMaxSteps: true,
        });
      },
    });
    model().script(reply(say('first answer'), lookupCall('call_first')));
    model().script(say('ordinary answer'));
    model().script(reply(say('bypass tool'), lookupCall('call_bypass')));
    model().script(say('bypass answer'));

    const firstTurnCoreEnds: LoopEmitted[] = [];
    const coreSubscription = ctx.get(IEventBus).subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.event.type !== 'step.ended' && envelope.event.type !== 'turn.ended') return;
      if (envelope.event.turnId === 0) firstTurnCoreEnds.push(envelope.event);
    });
    const { turn } = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'hello' }],
    });
    await ctx.untilApproval(true);
    const firstResult = await turn.result;
    expect(firstResult).toMatchObject({
      type: 'failed',
      steps: 1,
      error: {
        code: 'loop.max_steps_exceeded',
        name: 'LoopError',
        message: 'Turn exceeded maxSteps=1. If max_steps_per_turn is too small, raise it in config.toml (loop_control.max_steps_per_turn), or run "/update-config" to update it, then "/reload".',
        details: { maxSteps: 1 },
      },
    });
    expect(firstResult.type === 'failed' && isError2(firstResult.error)).toBe(true);
    expect(firstResult.type === 'failed' && isMaxStepsExceededError(firstResult.error)).toBe(true);
    expect(firstTurnCoreEnds).toMatchObject([
      {
        type: 'step.ended',
        turnId: 0,
        step: 1,
        outcome: {
          type: 'blocked',
          at: 'step.continuing',
          cause: { by: 'max-steps', reason: 'max_steps', details: { maxSteps: 1 } },
        },
      },
      {
        type: 'turn.ended', promptIds: [expect.any(String)],
        turnId: 0,
        outcome: {
          type: 'failed',
          error: {
            code: 'loop.max_steps_exceeded',
            name: 'LoopError',
            message: 'Turn exceeded maxSteps=1. If max_steps_per_turn is too small, raise it in config.toml (loop_control.max_steps_per_turn), or run "/update-config" to update it, then "/reload".',
            details: { maxSteps: 1 },
            retryable: false,
          },
        },
      },
    ]);
    coreSubscription.dispose();
    await ctx.untilApproval(true);
    await loop.settled();

    expect(model().requests()).toHaveLength(4);
    expect(model().requests().map((request) => request.tools.includes('Lookup'))).toEqual([false, false, false, false]);
    const bypassSteps = ctx.allEvents
      .filter((event) => event.type === '[rpc]' && event.event === 'core.loop.event')
      .map((event) => (event.args as unknown as CoreLoopEvent).event)
      .filter((event): event is Extract<LoopEmitted, { type: 'step.started' }> =>
        event.type === 'step.started' && event.turnId === 2,
      )
      .map((event) => event.step);
    expect(bypassSteps).toEqual([1, 2]);
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({ type: '[wire]', event: 'turn.ended', args: expect.objectContaining({ turnId: 2, reason: 'completed' }) }),
    );
  });

  it('closes a blocked notification turn with an empty prompt id list and keeps the notification pending', async () => {
    const loop = ctx.get(IAgentLoopService);
    let blockNotify = true;
    loop.addLoopHook({
      id: 'test-notify-gate',
      point: 'turn.starting',
      hook: (event) => {
        if (!blockNotify || !event.pending.some((item) => item.kind === 'notify')) return undefined;
        blockNotify = false;
        return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked', message: 'not now' } };
      },
    });
    const ended: CoreLoopEvent[] = [];
    const subscription = ctx.get(IEventBus).subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.event.type === 'turn.ended') ended.push(envelope);
    });
    try {
      loop.notify({ message: { role: 'user', id: 'seed-blocked', content: [{ type: 'text', text: 'wake up' }] } });
      await vi.waitFor(() => expect(ended).toHaveLength(1));
      await ctx.get(IEventDispatcher).flush();
      expect(ended[0]!.committed).toMatchObject({ reason: 'blocked', error: { code: 'prompt.blocked', message: 'not now' }, promptIds: [] });
      expect(loop.promptSnapshot('seed-blocked')?.state).not.toMatch(/^(blocked|failed|cancelled|completed)$/);
    } finally {
      subscription.dispose();
    }
    const blockedTurnId = (ended[0]!.event as Extract<LoopEmitted, { type: 'turn.ended' }>).turnId;
    expect(ctx.allEvents).not.toContainEqual(
      expect.objectContaining({ type: '[wire]', event: 'turn.prompt', args: expect.objectContaining({ turnId: blockedTurnId }) }),
    );
  });

  it('settles a notification-seeded turn and its prompt waiter', async () => {
    const loop = ctx.get(IAgentLoopService);
    model().script(say('seeded answer'));
    loop.notify({
      message: {
        role: 'user',
        id: 'seed-1',
        content: [{ type: 'text', text: 'wake up' }],
      },
    });

    const lifecycle: string[] = [];
    const subscriptions = [
      ctx.get(IEventBus).subscribe(PromptCompleted, (event) => lifecycle.push(event.type)),
      onCoreLoopEvent(ctx.get(IEventBus), 'turn.ended', (event) => lifecycle.push(event.type)),
    ];
    await vi.waitFor(() => {
      expect(loop.promptSnapshot('seed-1')).toBeDefined();
    });
    await expect(waitForPrompt(loop, 'seed-1', 'settled')).resolves.toMatchObject({ state: 'completed' });
    await loop.settled();
    expect(lifecycle).toEqual(['turn.ended', 'prompt.completed']);
    for (const subscription of subscriptions) subscription.dispose();
  });

  it('honors step.stopping done verdict without starting another LLM step', async () => {
    const loop = ctx.get(IAgentLoopService);
    loop.addLoopHook({
      id: 'test-stop',
      point: 'step.stopping',
      onFailure: 'block',
      hook: () => ({ type: 'done', cause: { by: 'test-stop', reason: 'stop_turn' } }),
    });
    model().script(say('First answer.'));

    const { turn } = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'hello' }],
    });
    await expect(turn.result).resolves.toEqual({ type: 'completed', steps: 1, truncated: false });
    expect(model().requests()).toHaveLength(1);
  });

  it('distinguishes prompt blocked and gate failure while applying hookParts on success', async () => {
    const loop = ctx.get(IAgentLoopService);
    loop.addLoopHook({
      id: 'test-gate',
      point: 'turn.starting',
      hook: (event) => {
        const normal = event.pending.find((item) => item.kind === 'normal');
        const text = normal?.message.content[0];
        const value = text?.type === 'text' ? text.text : '';
        if (value === 'block') return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } };
        if (value === 'fail') {
          return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'gate_failed', message: 'gate exploded' } };
        }
        return undefined;
      },
    });
    loop.addLoopHook({
      id: 'test-gate-prefix',
      point: 'message.appending',
      hook: (event) => {
        if (event.item.kind !== 'normal') return undefined;
        return { message: { ...event.item.message, content: [{ type: 'text' as const, text: 'hook-prefix' }, ...event.item.message.content] } };
      },
    });

    const blocked = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'block' }],
      attributes: { promptId: 'blocked' },
    });
    await expect(waitForPrompt(loop, blocked.id, 'settled')).resolves.toMatchObject({ state: 'blocked' });
    const failed = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'fail' }],
      attributes: { promptId: 'failed' },
    });
    await expect(waitForPrompt(loop, failed.id, 'settled')).resolves.toMatchObject({ state: 'failed' });

    model().script(say('allowed'));
    const allowed = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'allowed' }],
      attributes: { promptId: 'allowed' },
    });
    const allowedCompletion = await waitForPrompt(loop, allowed.id, 'settled');
    expect(allowedCompletion).toMatchObject({ state: 'completed' });
    expect(model().requests()).toHaveLength(1);
    expect(JSON.stringify(lastModelInput(model()))).toContain('hook-prefix');
  });

  it('publishes the turn.ended of a gate-blocked or gate-failed turn exactly once, after its TurnEnded commit', async () => {
    const loop = ctx.get(IAgentLoopService);
    loop.addLoopHook({
      id: 'test-gate',
      point: 'turn.starting',
      hook: (event) => {
        const normal = event.pending.find((item) => item.kind === 'normal');
        const text = normal?.message.content[0];
        const value = text?.type === 'text' ? text.text : '';
        if (value === 'block') return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked', message: 'no secrets' } };
        return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'gate_failed', message: 'gate exploded' } };
      },
    });
    const ended: CoreLoopEvent[] = [];
    const subscription = ctx.get(IEventBus).subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.event.type === 'turn.ended') ended.push(envelope);
    });
    try {
      const blocked = loop.submit({ role: 'user', content: [{ type: 'text', text: 'block' }], attributes: { promptId: 'blocked' } });
      await expect(waitForPrompt(loop, blocked.id, 'settled')).resolves.toMatchObject({ state: 'blocked' });
      const failed = loop.submit({ role: 'user', content: [{ type: 'text', text: 'fail' }], attributes: { promptId: 'failed' } });
      await expect(waitForPrompt(loop, failed.id, 'settled')).resolves.toMatchObject({ state: 'failed' });
      await ctx.get(IEventDispatcher).flush();
    } finally {
      subscription.dispose();
    }

    expect(ended.map((envelope) => envelope.committed)).toEqual([
      expect.objectContaining({ reason: 'blocked', error: expect.objectContaining({ code: 'prompt.blocked', message: 'no secrets' }), promptIds: ['blocked'] }),
      expect.objectContaining({ reason: 'failed', error: expect.objectContaining({ message: 'gate exploded' }), promptIds: ['failed'] }),
    ]);
    expect(model().requests()).toHaveLength(0);
  });

  it('resets the same core loop after undo with continuous turn ids and history revision', async () => {
    model().script(say('first'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
    await ctx.untilTurnEnd();
    model().script(say('second'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
    await ctx.untilTurnEnd();

    const loop = ctx.get(IAgentLoopService);
    const core = (loop as unknown as { loop: { historyRevision: number } }).loop;
    const previousRevision = core.historyRevision;
    const begin = vi.spyOn(ctx.get(ISessionRunGate), 'begin');
    const acquire = vi.spyOn(ctx.get(ISessionRunGate), 'acquire');
    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.get(IAgentConversationUndoService).undo(1);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect((loop as unknown as { loop: { historyRevision: number } }).loop).toBe(core);
    expect(core.historyRevision).toBeGreaterThan(previousRevision);
    model().script(say('third'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'third' }] });
    await ctx.untilTurnEnd();

    const started = ctx.allEvents.filter(
      (event) => event.type === '[wire]' && event.event === 'turn.prompt',
    );
    expect(started.map((event) => (event.args as { turnId: number }).turnId)).toEqual([0, 1, 2]);
    expect(ctx.context.history().some((message) => message.content.some((part) => part.type === 'text' && part.text === 'second'))).toBe(false);
  });

  it('keeps full compaction on the independent side-request path and uses the new history next step', async () => {
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'old user two', 'old assistant two', 40);
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 120);
    const compacted = new Promise<void>((resolve) => {
      ctx.emitter.once('full_compaction.complete', () => resolve());
    });
    const completed = ctx.once('compaction.completed');
    model().lane('compaction').script(say('Compacted summary.'));
    await ctx.rpc.beginCompaction({ instruction: 'Keep the important test facts.' });
    await compacted;
    await completed;

    model().script(say('after compaction'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await ctx.untilTurnEnd();

    expect(JSON.stringify(modelInputs(model()))).toContain('Compacted summary.');
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
  });

  it('steers a queued prompt into the next turn and settles both waiters', async () => {
    const loop = ctx.get(IAgentLoopService);
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      loop.addLoopHook({
        id: 'hold-first-step',
        point: 'step.starting',
        hook: async (hookCtx) => {
          if (hookCtx.turnId !== 0 || hookCtx.step !== 1) return;
          resolve();
          await new Promise<void>((done) => {
            release = done;
          });
        },
      });
    });
    const first = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      attributes: { promptId: 'first' },
    });
    await started;
    const second = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'second' }],
      attributes: { promptId: 'second' },
    });
    await loop.steer([second.id]);
    model().script(say('first answer'));
    model().script(say('steered answer'));
    release();

    await expect(waitForPrompt(loop, first.id, 'settled')).resolves.toMatchObject({ state: 'completed' });
    await expect(waitForPrompt(loop, second.id, 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model().requests()).toHaveLength(2);
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({ event: 'prompt.steered', args: expect.objectContaining({ promptIds: ['second'] }) }),
    );
  });

  it('cancels the active turn and explicitly continues queued work', async () => {
    const loop = ctx.get(IAgentLoopService);
    const started = new Promise<void>((resolve) => {
      loop.addLoopHook({
        id: 'hold-active',
        point: 'step.starting',
        hook: async (hookCtx, signal) => {
          if (hookCtx.turnId !== 0) return;
          resolve();
          await new Promise<void>((done) => {
            signal.addEventListener('abort', () => done(), { once: true });
          });
        },
      });
    });
    const first = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      attributes: { promptId: 'first' },
    }).turn;
    const second = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'second' }],
      attributes: { promptId: 'second' },
    }).turn;
    await started;

    expect(loop.cancel({ turnId: 0 }, 'stop')).toBe(true);
    model().script(say('second answer'));
    await expect(first.result).resolves.toMatchObject({ type: 'cancelled' });
    await expect(second.result).resolves.toMatchObject({ type: 'completed' });
    expect(model().requests()).toHaveLength(1);
  });

  it('holds admissions during quiescence and drains them on release', async () => {
    const loop = ctx.get(IAgentLoopService);
    const lease = loop.loop.tryAcquireHold('quiescence');
    expect(lease).toBeDefined();
    const held = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'held' }],
      attributes: { promptId: 'held' },
    }).turn;

    expect(loop.snapshot().paused).toBe(true);
    expect(model().requests()).toHaveLength(0);
    model().script(say('released'));
    lease?.dispose();
    await expect(held.result).resolves.toMatchObject({ type: 'completed' });
    expect(loop.snapshot().paused).toBe(false);
  });

  it('restores an interrupted public Wire turn without resuming Core-only unfinished state', async () => {
    const originalModel = newModel();
    const original = createTestAgent({ model: originalModel });
    await original.restorePersisted();
    const workTool: AgentCoreTool = stubNativeTool({
  name: 'Work',
  description: 'Pretend to work.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Work' },
  execute: () => new Promise(() => {}),
});
    original.get(IAgentLoopService).update({ activeToolNames: ['Work'] });
    original.get(IAgentToolRegistryService).register(workTool);
    originalModel.script(reply(say('working'), call('Work', {}, { id: 'call-work', invalid: true })));
    await original.rpc.prompt({ input: [{ type: 'text', text: 'interrupted' }] });
    await original.untilApproval(true);
    expect(originalModel.requests().length).toBeGreaterThan(0);
    expect(originalModel.request(0).tools).not.toContain('Work');
    const records = await original.persistedWireRecords();

    const resumedModel = newModel();
    const resumed = createTestAgent({ model: resumedModel }, wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)));
    await ctx.dispose();
    ctx = resumed;
    await resumed.restorePersisted();

    expect(resumedModel.requests()).toHaveLength(0);
    expect(resumed.get(IAgentLoopService).history()).toContainEqual(
      expect.objectContaining({ role: 'tool', toolCallId: 'call-work', isError: true }),
    );
    resumedModel.script(say('fresh answer'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'fresh prompt' }] });
    await resumed.untilTurnEnd();

    const started = resumed.allEvents
      .filter((event) => event.type === '[rpc]' && event.event === 'core.loop.event')
      .map((event) => (event.args as unknown as CoreLoopEvent).event)
      .filter((event) => event.type === 'turn.started');
    expect(started.map((event) => event.turnId)).toEqual([1]);
    expect(resumed.allEvents).toContainEqual(
      expect.objectContaining({
        type: '[rpc]',
        event: 'core.loop.event',
        args: expect.objectContaining({
          committed: expect.objectContaining({ turnId: 1, reason: 'completed' }),
        }),
      }),
    );
    await original.dispose();
  });

  it('closes after the final LLM outcome and persists the FIFO tail', async () => {
    const subjectModel = newModel();
    const subject = createTestAgent({ model: subjectModel });
    await subject.restorePersisted();
    try {
      const loop = subject.get(IAgentLoopService);
      const started = createControlledPromise<void>();
      const release = createControlledPromise<void>();
      loop.addLoopHook({
        id: 'hold-close',
        point: 'step.starting',
        hook: async (hookCtx) => {
          if (hookCtx.turnId !== 0) return;
          started.resolve();
          await release;
        },
      });
      const first = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'first' }],
        attributes: { promptId: 'first' },
      });
      const second = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'second' }],
        attributes: { promptId: 'second' },
      });
      const firstCompletion = waitForPrompt(loop, first.id, 'settled');
      const secondCompletion = waitForPrompt(loop, second.id, 'settled');
      await started;

      let closed = false;
      const closing = loop.close().then(() => {
        closed = true;
      });
      await Promise.resolve();
      expect(closed).toBe(false);
      release.resolve();
      await closing;

      await expect(firstCompletion).resolves.toMatchObject({ state: 'cancelled' });
      await expect(secondCompletion).resolves.toMatchObject({ state: 'cancelled' });
      expect(subjectModel.requests()).toHaveLength(0);
      const records = await subject.persistedWireRecords();
      expect(records.some((record) =>
        record.type === 'context.append_loop_event' &&
        (record['event'] as { type?: unknown } | undefined)?.type === 'step.end'
      )).toBe(true);
      expect(records.some((record) => record.type === 'turn.ended')).toBe(true);
    } finally {
      await subject.dispose();
    }
  });

  it('reuses the same close promise and rejects new work', async () => {
    const subjectModel = newModel();
    const subject = createTestAgent({ model: subjectModel });
    await subject.restorePersisted();
    try {
      const loop = subject.get(IAgentLoopService);
      const first = loop.close();
      const second = loop.close();

      expect(second).toBe(first);
      await Promise.all([first, second]);
      expect(() => loop.submit({ role: 'user', content: [] })).toThrow();
    } finally {
      await subject.dispose();
    }
  });

  it('cancels parked work without starting it when quiescence is released after close', async () => {
    const subjectModel = newModel();
    const subject = createTestAgent({ model: subjectModel });
    await subject.restorePersisted();
    try {
      const loop = subject.get(IAgentLoopService);
      const lease = loop.loop.tryAcquireHold('quiescence');
      const parked = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'parked' }],
        attributes: { promptId: 'parked' },
      });

      await loop.close();
      lease?.dispose();

      expect(loop.promptSnapshot(parked.id)).toMatchObject({ id: 'parked', state: 'cancelled' });
      expect(subjectModel.requests()).toHaveLength(0);
      expect(loop.snapshot().queue).toHaveLength(0);
    } finally {
      await subject.dispose();
    }
  });

  it('publishes detached task lifecycle once with model acknowledgements and final metadata', async () => {
    const run = async (closeWhileRunning: boolean, completionError?: Error): Promise<void> => {
      const subjectModel = newModel();
      const subject = createTestAgent({ model: subjectModel });
      await subject.restorePersisted();
      const gate = createControlledPromise<void>();
      try {
        const loop = subject.get(IAgentLoopService);
        const promptLifecycle: string[] = [];
        const eventBus = subject.get(IEventBus);
        eventBus.subscribe(PromptSubmitted, (event) => promptLifecycle.push(`submitted:${event.promptId}`));
        eventBus.subscribe(PromptStarted, (event) => promptLifecycle.push(`started:${event.promptId}`));
        eventBus.subscribe(PromptCompleted, (event) => promptLifecycle.push(`completed:${event.promptId}`));
        const detached = createControlledPromise<void>();
        let processInfo: ProcessTaskInfo & { stopCode?: string } = {
          taskId: 'task-process',
          description: 'process work',
          status: 'running',
          detached: false,
          startedAt: 100,
          endedAt: null,
          kind: 'process',
          command: 'sleep 1',
          pid: 123,
          exitCode: null,
        };
        const workTool = stubNativeTool({
          name: 'Work',
          description: 'Complete background work.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          prepared: {
            approvalRule: 'Work',
            stop: ({ abandon }) => {
              abandon();
            },
          },
          execute: async (toolCtx) => {
            const taskId = toolCtx.taskId;
            processInfo = { ...processInfo, taskId, detached: true };
            const fields = (): void => {
              toolCtx.set({
                task: {
                  kind: 'process',
                  description: processInfo.description,
                  command: processInfo.command,
                  pid: processInfo.pid,
                  exitCode: processInfo.exitCode,
                  parentToolCallId: toolCtx.call.id,
                  stopReason: processInfo.stopReason,
                  stopCode: processInfo.stopCode,
                  timedOut: processInfo.status === 'timed_out' || undefined,
                },
              });
            };
            fields();
            toolCtx.onDetach(() => ({
              content: [{ type: 'text', text: `background task_id=${taskId}` }],
            }));
            toolCtx.detach(`background task_id=${taskId}`);
            detached.resolve();
            await gate;
            fields();
            toolCtx.write(completionError?.message ?? 'background-result');
            return {
              output: completionError?.message ?? 'background-result',
              isError: completionError !== undefined || processInfo.status === 'timed_out' || undefined,
            };
          },
        });
        subject.get(IAgentLoopService).update({ activeToolNames: ['Work'] });
        subject.get(IAgentToolRegistryService).register(workTool);
        subjectModel.script(reply(say('working'), call('Work', {}, { id: 'process-call', invalid: true })));
        if (!closeWhileRunning) {
          subjectModel.script(say('detached'));
          subjectModel.script(say('async finished'));
        }
        const submitted = loop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'start work' }],
          attributes: { promptId: 'work' },
        });
        await subject.untilApproval(true);
        await detached;
        expect(subjectModel.request(0).tools).not.toContain('Work');
        const toolExecutor = subject.get(IAgentToolExecutorService);
        const handler = toolExecutor.handlerForCall('process-call')!;
        const taskId = handler.taskId;
        expect(taskId).toBeDefined();
        const stop = vi.spyOn(handler, 'stop');
        if (closeWhileRunning) {
          await loop.close();
          expect(stop).toHaveBeenCalled();
        } else {
          if (completionError === undefined) {
            processInfo = {
              ...processInfo,
              status: 'timed_out',
              endedAt: 500,
              exitCode: 124,
              stopReason: 'deadline',
              stopCode: 'TASK_TIMEOUT',
            };
          }
          await expect(waitForPrompt(loop, submitted.id, 'settled')).resolves.toMatchObject({ state: 'completed' });
          subjectModel.expectCacheBreak('undo rewrites the history', { at: 'history' });
          await subject.get(IAgentConversationUndoService).undo(1);
          expect(stop).not.toHaveBeenCalled();
          gate.resolve();
          await subjectModel.waitForRequest((request) => request.index === 2);
          expect(subjectModel.requests()).toHaveLength(3);
          expect(stop).not.toHaveBeenCalled();
          await loop.settled();
          await loop.close();
        }
        await vi.waitFor(() => {
          expect(subject.allEvents.filter((event) => event.type === '[rpc]' && event.event === 'task.terminated')).toHaveLength(1);
        });

        const records = await subject.persistedWireRecords();
        const toolResults = records
          .filter((record) => record.type === 'context.append_loop_event')
          .map((record) => record['event'] as LoopRecordedEvent)
          .filter((event): event is Extract<LoopRecordedEvent, { type: 'tool.result' }> => event.type === 'tool.result');
        expect(toolResults).toHaveLength(1);
        expect(toolResults[0]?.result).not.toHaveProperty('durationMs');
        const started = records.filter((record) => record.type === 'task.started').map((record) => record['info']);
        const terminated = records.filter((record) => record.type === 'task.terminated').map((record) => record['info']);
        expect(started).toEqual([
          expect.objectContaining({ taskId, status: 'running', detached: true, startedAt: expect.any(Number), endedAt: null, exitCode: null }),
        ]);
        if (closeWhileRunning) {
          expect(terminated).toEqual([
            expect.objectContaining({ taskId, status: 'killed', startedAt: expect.any(Number), endedAt: expect.any(Number) }),
          ]);
        } else if (completionError !== undefined) {
          expect(terminated).toEqual([
            expect.objectContaining({ taskId, status: 'failed', startedAt: expect.any(Number), endedAt: expect.any(Number) }),
          ]);
        } else {
          expect(terminated).toEqual([
            expect.objectContaining({ taskId, status: 'timed_out', startedAt: expect.any(Number), endedAt: expect.any(Number), exitCode: 124, stopReason: 'deadline', stopCode: 'TASK_TIMEOUT' }),
          ]);
        }
        expect(toolExecutor.handlerForCall('process-call')).toBeUndefined();
        expect(toolExecutor.handler(taskId!)).toBeUndefined();
        expect(toolExecutor.handlers()).toEqual([]);
        const bookkeeping = toolExecutor as unknown as {
          readonly taskIdsByCall: Map<string, string[]>;
          readonly batches: Map<string, { handlers: number }>;
        };
        expect(bookkeeping.taskIdsByCall.has('process-call')).toBe(false);
        expect(bookkeeping.batches.size).toBe(0);
        expect(subject.allEvents.filter((event) => event.type === '[rpc]' && event.event === 'task.started')).toHaveLength(1);
        expect(records.every((record) =>
          !record.type.startsWith('agent.') ||
          (!closeWhileRunning && record.type === 'agent.switched' && record['reason'] === 'undo')
        )).toBe(true);
        if (!closeWhileRunning) {
          const taskPrompt = records.find((record) =>
            record.type === 'turn.prompt' && (record['origin'] as { kind?: string }).kind === 'task'
          );
          const taskPromptId = (taskPrompt?.['origin'] as { readonly notificationId?: string } | undefined)?.notificationId;
          expect(taskPromptId).toEqual(expect.any(String));
          expect(promptLifecycle.filter((entry) => entry.endsWith(`:${taskPromptId}`))).toEqual([
            `submitted:${taskPromptId}`,
            `started:${taskPromptId}`,
            `completed:${taskPromptId}`,
          ]);
          const recordsText = JSON.stringify(records);
          const status = completionError === undefined ? processInfo.status : 'failed';
          expect(recordsText).toContain(`type=\\"task.${status}\\"`);
          expect(recordsText).toContain('source_kind=\\"background_task\\"');
          expect(recordsText).toContain('Wall time:');
          expect(recordsText).toContain('<output-preview');
          expect(recordsText).not.toContain('[async tool');
          expect(records.some((record) =>
            record.type === 'turn.prompt' &&
            (record['origin'] as { kind?: string; taskId?: string }).kind === 'task' &&
            (record['origin'] as { taskId?: string }).taskId === taskId
          )).toBe(true);
          expect(JSON.stringify(modelInputs(subjectModel))).toContain('<output-preview');
          expect(JSON.stringify(records)).toContain('async finished');
          if (completionError !== undefined) {
            expect(JSON.stringify(records)).toContain(`task:${taskId}:failed`);
            expect(records.some((record) => record.type === 'turn.prompt' && (record['origin'] as { status?: string }).status === 'failed')).toBe(true);
          } else {
            expect(JSON.stringify(records)).toContain('deadline');
          }
        } else {
          expect(records.some((record) => record.type === 'turn.prompt' && (record['origin'] as { kind?: string } | undefined)?.kind === 'task')).toBe(false);
        }
      } finally {
        gate.resolve();
        (subject as unknown as { root: { dispose(): void } }).root.dispose();
      }
    };

    await run(false);
    await run(true);
    await run(false, new Error('completion factory blew up'));
    await run(true, new Error('completion factory blew up'));
  });

  it('waits for loop close before disposing an adopted agent scope', async () => {
    const subjectModel = newModel();
    const subject = createTestAgent({ model: subjectModel });
    await subject.restorePersisted();
    const loop = subject.get(IAgentLoopService);
    const handle = subject.get(IAgentLifecycleService).handleOf('main');
    if (handle === undefined) throw new Error('missing adopted agent handle');
    const closeStarted = createControlledPromise<void>();
    const releaseClose = createControlledPromise<void>();
    const close = loop.close.bind(loop);
    loop.close = () => {
      closeStarted.resolve();
      return close().then(() => releaseClose);
    };

    const disposing = Promise.resolve(handle.dispose());
    await closeStarted;
    expect(handle.accessor.get(IAgentScopeContext).agentId).toBe('main');
    releaseClose.resolve();
    await disposing;

    expect(() => handle.accessor.get(IAgentScopeContext)).toThrow();
    (subject as unknown as { root: { dispose(): void } }).root.dispose();
  });
});

const testkitTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

testkitTest(
  'passes aborted drafts to step.stopping without treating them as normal step completions',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const finished: number[] = [];
    loop.addLoopHook({
      id: 'observe-finish',
      point: 'step.stopping',
      blocking: false,
      hook: (hookCtx) => {
        if (hookCtx.draft.type === 'aborted' || hookCtx.draft.type === 'failed') return;
        finished.push(hookCtx.step);
      },
    });
    const started = new Promise<void>((resolve) => {
      loop.addLoopHook({
        id: 'hold-active',
        point: 'step.starting',
        hook: async (hookCtx, signal) => {
          if (hookCtx.turnId !== 0) return;
          resolve();
          await new Promise<void>((done) => {
            signal.addEventListener('abort', () => done(), { once: true });
          });
        },
      });
    });
    const first = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      attributes: { promptId: 'first' },
    }).turn;
    await started;

    expect(loop.cancel({ turnId: 0 }, 'stop')).toBe(true);
    await expect(first.result).resolves.toMatchObject({ type: 'cancelled' });
    expect(finished).toEqual([]);

    model.script(say('second answer'));
    const second = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'second' }],
      attributes: { promptId: 'second' },
    }).turn;
    await expect(second.result).resolves.toMatchObject({ type: 'completed' });
    expect(finished).toEqual([1]);
  },
);

testkitTest(
  'restores persisted baseline tools verbatim across policy changes and persists forked subagent baselines',
  async ({ agent, model }) => {
    const alpha: AgentCoreTool = stubNativeTool({
  name: 'Alpha',
  description: 'Alpha persisted schema.',
  parameters: { type: 'object', properties: { a: { type: 'string' } } },
  prepared: { approvalRule: 'Alpha' },
  execute: async () => ({ output: 'a' }),
});
    const beta: AgentCoreTool = stubNativeTool({
  name: 'Beta',
  description: 'Beta persisted schema.',
  parameters: { type: 'object', properties: { b: { type: 'string' } } },
  prepared: { approvalRule: 'Beta' },
  execute: async () => ({ output: 'b' }),
});
    agent.get(IAgentToolRegistryService).register(alpha);
    agent.get(IAgentToolRegistryService).register(beta);
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    await loop.open();
    const parentBaseline = structuredClone(loop.baselineTools());

    const childContext = await agent.get(IAgentLifecycleService).fork(agent.agentContext, { agentId: 'child-baseline' });
    const childHandle = agent.get(IAgentLifecycleService).handleOf(childContext.agentId)!;
    const childLoop = childHandle.accessor.get(IAgentLoopService);
    expect(childLoop.baselineTools()).toEqual(parentBaseline);
    const childWire = childHandle.accessor.get(IWireService);
    await childWire.flush();
    const childRecords = childWire.readRestoreChains().journal;
    expect(childRecords.filter((record) => record.type === 'tools.settled')).toHaveLength(1);
    const childLoopRecords = childWire.readLoopChain().map(({ record }) => record);
    expect(restoreLoopJournal(childLoopRecords).input.profile?.tools).toEqual(parentBaseline);

    model.script(say('seed'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'seed' }] });
    await agent.untilTurnEnd();
    const mainRecords = await agent.persistedWireRecords();
    expect(mainRecords.some((record) => record.type === 'tools.settled')).toBe(true);
    expect(mainRecords.some((record) => record.type === 'tool_select.initialized')).toBe(true);
    const baseConfig = structuredClone(agent.get(IConfigService).getAll());
    const disabledConfig = configServices(() => ({ ...baseConfig, tools: { disabled: ['Beta'] } }) as never);

    const resumed = createTestAgent(
      wireRecordPersistenceServices(new InMemoryWireRecordPersistence(mainRecords)),
      disabledConfig,
    );
    const legacy = createTestAgent(
      wireRecordPersistenceServices(new InMemoryWireRecordPersistence(
        mainRecords.filter((record) => record.type !== 'tools.settled'),
      )),
      disabledConfig,
    );
    try {
      await resumed.restorePersisted();
      expect(resumed.get(IAgentLoopService).baselineTools()).toEqual(parentBaseline);

      await legacy.restorePersisted();
      expect(legacy.get(IAgentLoopService).baselineTools()).toEqual(
        parentBaseline.filter((tool) => tool.name !== 'Beta'),
      );
    } finally {
      await resumed.dispose();
      await legacy.dispose();
    }
  },
);

testkitTest(
  'persists the pre-resolver baseline once on the first turn and restores it over registry changes',
  async ({ agent, model }) => {
    const lookupV1: AgentCoreTool<{ query: string }> = stubNativeTool({
  name: 'Lookup',
  description: 'Original lookup schema.',
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'v1' }),
});
    agent.get(IAgentToolRegistryService).register(lookupV1);
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    await loop.open();
    const baseline = structuredClone(loop.baselineTools());

    const beforeAnyTurn = await agent.persistedWireRecords();
    expect(beforeAnyTurn.filter((record) => record.type === 'tools.settled')).toHaveLength(0);

    model.script(say('first'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
    await agent.untilTurnEnd();
    expect((await agent.persistedWireRecords()).filter((record) => record.type === 'tools.settled')).toHaveLength(1);

    model.script(say('second'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
    await agent.untilTurnEnd();

    const records = await agent.persistedWireRecords();
    expect(records.filter((record) => record.type === 'tools.settled')).toHaveLength(1);

    const persistence = new InMemoryWireRecordPersistence(records);
    const resumed = createTestAgent(wireRecordPersistenceServices(persistence), { model });
    try {
      const lookupV2: AgentCoreTool = stubNativeTool({
  name: 'Lookup',
  description: 'Rewritten lookup schema from current registry.',
  parameters: { type: 'object', properties: { renamed: { type: 'number' } } },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'v2' }),
});
      const lateTool: AgentCoreTool = stubNativeTool({
  name: 'LateTool',
  description: 'Registered only in the new process.',
  parameters: { type: 'object', properties: {} },
  prepared: { approvalRule: 'LateTool' },
  execute: async () => ({ output: 'late' }),
});
      await resumed.wire.open();
      resumed.get(IAgentToolRegistryService).register(lookupV2);
      resumed.get(IAgentToolRegistryService).register(lateTool);
      await resumed.get(IConfigService).set('tools', { disabled: ['LateTool'] });
      await resumed.restorePersisted();

      const resumedLoop = resumed.get(IAgentLoopService);
      expect(resumedLoop.baselineTools()).toEqual(baseline);
      expect(resumedLoop.previewRequestContent().tools).toEqual(baseline);

      model.script(say('resumed answer'));
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
      await resumed.untilTurnEnd();

      const outbound = model.requests('main').at(-1)!.view.tools;
      expect(outbound.find((tool) => tool.name === 'Lookup')).toMatchObject({
        description: 'Original lookup schema.',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      });
      expect(outbound.some((tool) => tool.name === 'LateTool')).toBe(false);
      await resumed.get(IWireService).flush();
      expect(persistence.records.filter((record) => record.type === 'tools.settled')).toHaveLength(1);
    } finally {
      await resumed.dispose();
    }
  },
);

testkitTest(
  'keeps settled baselines intact across restarts under new disables while execution policy still vetoes calls',
  async ({ agent, model }) => {
    const alpha: AgentCoreTool = stubNativeTool({
  name: 'Alpha',
  description: 'Alpha schema.',
  parameters: { type: 'object', properties: {} },
  prepared: { approvalRule: 'Alpha' },
  execute: async () => ({ output: 'a' }),
});
    const echo: AgentCoreTool = stubNativeTool({
  name: 'mcp__srv__echo',
  description: 'Echo schema.',
  parameters: { type: 'object', properties: {} },
  prepared: { approvalRule: 'mcp__srv__echo' },
  execute: async () => ({ output: 'echo' }),
});
    agent.get(IAgentToolRegistryService).register(alpha);
    agent.get(IAgentToolRegistryService).register(echo, { source: 'mcp' });
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    await loop.open();
    const baseline = structuredClone(loop.baselineTools());

    model.script(say('seed'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'seed' }] });
    await agent.untilTurnEnd();

    loop.update({ disallowedTools: ['Alpha', 'mcp__srv__*'] });
    expect(loop.baselineTools()).toEqual(baseline);
    await agent.dispatcher.flush();

    const records = await agent.persistedWireRecords();
    expect(records.filter((record) => record.type === 'tools.settled')).toHaveLength(1);
    const persistence = new InMemoryWireRecordPersistence(records);
    const resumed = createTestAgent(wireRecordPersistenceServices(persistence), { model });
    try {
      await resumed.wire.open();
      resumed.get(IAgentToolRegistryService).register(alpha);
      resumed.get(IAgentToolRegistryService).register(echo, { source: 'mcp' });
      await resumed.get(IConfigService).set('tools', { disabled: ['Alpha', 'mcp__srv__*'] });
      await resumed.restorePersisted();
      await resumed.rpc.setPermission({ mode: 'yolo' });

      const resumedLoop = resumed.get(IAgentLoopService);
      expect(resumedLoop.baselineTools()).toEqual(baseline);
      expect(resumedLoop.previewRequestContent().tools).toEqual(baseline);

      model.script(
        call('Alpha', {}, { id: 'call-alpha' }),
        call('mcp__srv__echo', {}, { id: 'call-echo' }),
        say('after calls'),
      );
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'call both tools' }] });
      await resumed.untilTurnEnd();

      const outboundNames = model.requests('main')[1]!.view.tools.map((tool) => tool.name);
      expect(outboundNames).toContain('Alpha');
      expect(outboundNames).toContain('mcp__srv__echo');

      const toolResults = resumedLoop.history().filter((message) => message.role === 'tool');
      expect(toolResults).toHaveLength(2);
      for (const result of toolResults) {
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain('is disabled by the active tool policy');
      }

      await resumed.get(IWireService).flush();
      expect(persistence.records.filter((record) => record.type === 'tools.settled')).toHaveLength(1);
    } finally {
      await resumed.dispose();
    }
  },
);

const pairedTestkitTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

pairedTestkitTest(
  'aligns history, request preview, and the next turn request after a partially answered tool batch fails',
  async ({ agent, model }) => {
    const loop = agent.get(IAgentLoopService);
    const makeTool = (name: string): AgentCoreTool<{ value: string }> => stubNativeTool<{ value: string }>({
      name,
      description: `${name} test tool`,
      parameters: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
        additionalProperties: false,
      },
      execute: ({ args }) => ({ output: `${name}:${args.value}`, note: `${name} note` }),
    });
    agent.get(IAgentToolRegistryService).register(makeTool('PairOk'));
    agent.get(IAgentToolRegistryService).register(makeTool('PairFail'));
    loop.addActiveTool('PairOk');
    loop.addActiveTool('PairFail');
    const hook = agent.get(IAgentToolExecutorService).registerHook({
      beforeExecute: (hookCtx) => {
        if (hookCtx.call.name === 'PairFail') throw new Error('PairFail rejected before execute');
      },
    });
    try {
      model.script(
        batch(
          call('PairOk', { value: 'kept' }, { id: 'call_pair_ok', text: 'Running both.' }),
          call('PairFail', { value: 'dangling' }, { id: 'call_pair_dangling' }),
        ),
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'run pair' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(
        expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'failed' }) }),
      );
    } finally {
      hook.dispose();
    }

    const raw = loop.rawHistory();
    expect(raw.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
    expect(raw[1]?.role === 'assistant' ? raw[1].toolCalls.map((entry) => entry.id) : []).toEqual([
      'call_pair_ok',
      'call_pair_dangling',
    ]);

    const history = loop.history();
    expect(loop.history()).toBe(history);
    expect(history[1]?.role === 'assistant' ? history[1].toolCalls.map((entry) => entry.id) : []).toEqual([
      'call_pair_ok',
    ]);
    expect(history[2]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_pair_ok',
      note: 'PairOk note',
      durationMs: expect.any(Number),
    });

    const preview = loop.previewRequestContent().messages;
    expect(preview).toHaveLength(raw.length);
    expect(preview[1]).not.toBe(raw[1]);
    expect(preview[1]?.role === 'assistant' ? preview[1].toolCalls.map((entry) => entry.id) : []).toEqual([
      'call_pair_ok',
    ]);
    expect(preview[2]).toBe(raw[2]);

    model.script(say('continued after failed batch'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await agent.untilTurnEnd();

    const nextMessages = model.requests('main')[1]!.view.messages;
    expect(nextMessages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(nextMessages[1]?.calls.map((entry) => entry.id)).toEqual(['call_pair_ok']);
    expect(nextMessages[2]).toMatchObject({ role: 'tool', callId: 'call_pair_ok' });
    expect(nextMessages.some((message) => message.callId === 'call_pair_dangling')).toBe(false);
    expect(loop.rawHistory()[1]).toBe(raw[1]);
    const historyAfter = loop.history()[1];
    expect(historyAfter?.role === 'assistant' ? historyAfter.toolCalls.map((entry) => entry.id) : []).toEqual([
      'call_pair_ok',
    ]);
  },
);

testkitTest(
  'converges step.starting failures and aborts into core turn.ended without changing step.ended or wire finishReason',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const bus = agent.get(IEventBus);
    const hookError = new Error('before step exploded');
    const abortReason = abortError('before step aborted');
    let mode: 'fail' | 'abort' | 'pass' = 'fail';
    const hook = loop.addLoopHook({
      id: 'test-before-step-terminal',
      point: 'step.starting',
      onFailure: 'block',
      hook: () => {
        if (mode === 'pass') return;
        throw mode === 'fail' ? hookError : abortReason;
      },
    });
    const coreSteps: Array<Extract<LoopEmitted, { type: 'step.ended' }>> = [];
    const coreEnds: Array<Extract<LoopEmitted, { type: 'turn.ended' }>> = [];
    const v2Ends: TurnEndedPayload[] = [];
    bus.subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.event.type === 'step.ended') coreSteps.push(envelope.event);
      if (envelope.event.type === 'turn.ended') coreEnds.push(envelope.event);
      if (envelope.committed !== undefined) v2Ends.push(envelope.committed);
    });
    try {
      const failed = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'fail before step' }] }).turn;
      await expect(failed.result).resolves.toEqual({ type: 'failed', steps: 1, error: hookError });
      mode = 'abort';
      const aborted = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'abort before step' }] }).turn;
      await expect(aborted.result).resolves.toEqual({ type: 'cancelled', steps: 1, reason: abortReason });
      mode = 'pass';
      model.script(say('recovered after step hooks'));
      const recovered = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'pass before step' }] }).turn;
      await expect(recovered.result).resolves.toEqual({ type: 'completed', steps: 1, truncated: false });
      await loop.settled();

      expect(model.requests('main')).toHaveLength(1);
      expect(coreSteps).toHaveLength(3);
      expect(coreSteps[0]!.outcome.type).toBe('blocked');
      expect(coreSteps[1]!.outcome.type).toBe('blocked');
      expect(coreSteps[2]!.outcome.type).toBe('done');
      expect(coreEnds).toHaveLength(3);
      expect(coreEnds[0]!.outcome).toEqual({ type: 'failed', error: hookError });
      expect(coreEnds[1]!.outcome).toEqual({ type: 'aborted', reason: abortReason });
      expect(coreEnds[2]!.outcome.type).toBe('done');
      expect(v2Ends.map((event) => event.reason)).toEqual(['failed', 'cancelled', 'completed']);
      expect(v2Ends[0]!.error).toMatchObject({ code: 'internal', message: 'before step exploded' });

      const records = await agent.persistedWireRecords();
      const stepEnds = records
        .filter((record) => record.type === 'context.append_loop_event')
        .map((record) => record['event'] as LoopRecordedEvent)
        .filter((event) => event.type === 'step.end');
      expect(stepEnds.map((event) => event.finishReason)).toEqual(['error', 'error', 'end_turn']);
      await agent.expectResumeMatches();
    } finally {
      hook.dispose();
    }
  },
);

testkitTest(
  'converges step.stopping failures and aborts into core turn.ended while preserving filtered and end_turn step.finishReason',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const bus = agent.get(IEventBus);
    const hookError = new Error('after step exploded');
    const abortReason = abortError('after step aborted');
    let mode: 'fail' | 'abort' = 'fail';
    const hook = loop.addLoopHook({
      id: 'test-after-step-terminal',
      point: 'step.stopping',
      onFailure: 'block',
      hook: () => {
        throw mode === 'fail' ? hookError : abortReason;
      },
    });
    const coreSteps: Array<Extract<LoopEmitted, { type: 'step.ended' }>> = [];
    const coreEnds: Array<Extract<LoopEmitted, { type: 'turn.ended' }>> = [];
    const v2Ends: TurnEndedPayload[] = [];
    bus.subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.event.type === 'step.ended') coreSteps.push(envelope.event);
      if (envelope.event.type === 'turn.ended') coreEnds.push(envelope.event);
      if (envelope.committed !== undefined) v2Ends.push(envelope.committed);
    });
    try {
      model.script(finishWith('filtered', say('partial')));
      const failed = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'fail after step' }] }).turn;
      await expect(failed.result).resolves.toEqual({ type: 'failed', steps: 1, error: hookError });
      mode = 'abort';
      model.script(say('complete text'));
      const aborted = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'abort after step' }] }).turn;
      await expect(aborted.result).resolves.toEqual({ type: 'cancelled', steps: 1, reason: abortReason });
      await loop.settled();

      expect(coreSteps).toHaveLength(2);
      for (const step of coreSteps) {
        expect(step.outcome).toMatchObject({ type: 'done', cause: { by: 'test-after-step-terminal', reason: 'step_hook_failed' } });
      }
      expect(coreEnds).toHaveLength(2);
      expect(coreEnds[0]!.outcome).toEqual({ type: 'failed', error: hookError });
      expect(coreEnds[1]!.outcome).toEqual({ type: 'aborted', reason: abortReason });
      expect(v2Ends.map((event) => event.reason)).toEqual(['failed', 'cancelled']);
      expect(v2Ends[0]!.error).toMatchObject({ code: 'internal', message: 'after step exploded' });

      const records = await agent.persistedWireRecords();
      const stepEnds = records
        .filter((record) => record.type === 'context.append_loop_event')
        .map((record) => record['event'] as LoopRecordedEvent)
        .filter((event) => event.type === 'step.end');
      expect(stepEnds.map((event) => event.finishReason)).toEqual(['filtered', 'end_turn']);
      await agent.expectResumeMatches();
    } finally {
      hook.dispose();
    }
  },
);

testkitTest(
  'converges step recovery failures and aborts into core turn.ended with the handler reason',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const bus = agent.get(IEventBus);
    await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 1 });
    const handlerError = new Error('recovery exploded');
    const abortReason = abortError('recovery aborted');
    let mode: 'fail' | 'abort' = 'fail';
    const registration = loop.addLoopHook({
      id: 'test-handler-terminal',
      point: 'step.stopping',
      onFailure: 'block',
      hook: (event) => {
        if (event.draft.type !== 'failed') return undefined;
        throw mode === 'fail' ? handlerError : abortReason;
      },
    });
    const coreEnds: Array<Extract<LoopEmitted, { type: 'turn.ended' }>> = [];
    const v2Ends: TurnEndedPayload[] = [];
    bus.subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.event.type === 'turn.ended') coreEnds.push(envelope.event);
      if (envelope.committed !== undefined) v2Ends.push(envelope.committed);
    });
    try {
      model.script(httpError(400, { message: 'bad request one' }), httpError(400, { message: 'bad request two' }));
      const failed = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'fail recovery' }] }).turn;
      await expect(failed.result).resolves.toEqual({ type: 'failed', steps: 1, error: handlerError });
      mode = 'abort';
      const aborted = submitPromptTurn(loop, { role: 'user', content: [{ type: 'text', text: 'abort recovery' }] }).turn;
      await expect(aborted.result).resolves.toEqual({ type: 'cancelled', steps: 1, reason: abortReason });
      await loop.settled();

      expect(coreEnds).toHaveLength(2);
      expect(coreEnds[0]!.outcome).toEqual({ type: 'failed', error: handlerError });
      expect(coreEnds[1]!.outcome).toEqual({ type: 'aborted', reason: abortReason });
      expect(v2Ends.map((event) => event.reason)).toEqual(['failed', 'cancelled']);
      expect(v2Ends[0]!.error).toMatchObject({ code: 'internal', message: 'recovery exploded' });
      await agent.expectResumeMatches();
    } finally {
      registration.dispose();
    }
  },
);

testkitTest(
  'publishes streaming core events before journal append and publishes turn.ended at the durable commit boundary',
  async ({ agent, model }) => {
    const bus = agent.get(IEventBus);
    const sessionBus = agent.get(ISessionEventBus);
    const wire = agent.get(IWireService);
    const agentId = agent.get(IAgentScopeContext).agentId;
    const originalAppend = LoopJournal.prototype.append;
    const journalSpy = vi.spyOn(LoopJournal.prototype, 'append').mockImplementation(function (
      this: LoopJournal,
      event: LoopEmitted,
    ) {
      originalAppend.call(this, event);
    });
    const wireAppendSpy = vi.spyOn(wire, 'append');
    const wireAppendRecordSpy = vi.spyOn(wire, 'appendRecord');
    const observed: Array<{
      readonly type: LoopEmitted['type'];
      readonly journalCalls: number;
      readonly wireCalls: number;
      readonly journaledTypes: readonly LoopEmitted['type'][];
      readonly wireJson: string;
    }> = [];
    const sessionObserved: CoreLoopEvent[] = [];
    const ended: Array<Extract<LoopEmitted, { type: 'turn.ended' }>> = [];
    const turnStarted: Array<Extract<LoopEmitted, { type: 'turn.started' }>> = [];
    const stepStarted: Array<Extract<LoopEmitted, { type: 'step.started' }>> = [];
    try {
      bus.subscribe(CoreLoopEvent, (envelope) => {
        expect(envelope.agentId).toBe(agentId);
        observed.push({
          type: envelope.event.type,
          journalCalls: journalSpy.mock.calls.length,
          wireCalls: wireAppendSpy.mock.calls.length + wireAppendRecordSpy.mock.calls.length,
          journaledTypes: journalSpy.mock.calls.map(([event]) => event.type),
          wireJson: JSON.stringify([
            ...wireAppendSpy.mock.calls.map(([record]) => record),
            ...wireAppendRecordSpy.mock.calls.map(([record]) => record),
          ]),
        });
        if (envelope.event.type === 'turn.started') turnStarted.push(envelope.event);
        if (envelope.event.type === 'step.started') stepStarted.push(envelope.event);
      });
      sessionBus.onAgent(agent.agentContext, CoreLoopEvent, (envelope) => {
        sessionObserved.push(envelope);
      });
      onCoreLoopEvent(bus, 'turn.ended', (event, envelope) => {
        expect(envelope.agentId).toBe(agentId);
        ended.push(event);
      });

      model.script(withUsage({ input: 12, output: 4 }, say(['hello', ' world'])));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi core bus' }] });
      await agent.untilTurnEnd();

      const types = observed.map((entry) => entry.type);
      expect(types).toEqual(sessionObserved.map((envelope) => envelope.event.type));
      const backbone = types.filter((type) =>
        type === 'turn.started' ||
        type === 'step.started' ||
        type === 'llm.started' ||
        type === 'llm.requested' ||
        type === 'llm.ended' ||
        type === 'step.ended' ||
        type === 'turn.ended',
      );
      expect(backbone).toEqual([
        'turn.started',
        'step.started',
        'llm.started',
        'llm.requested',
        'llm.ended',
        'step.ended',
        'turn.ended',
      ]);

      for (const [index, entry] of observed.entries()) {
        if (entry.type === 'turn.ended') continue;
        expect(entry.journaledTypes).toEqual(types.slice(0, index));
      }
      expect(observed[0]).toMatchObject({ type: 'prompt.submitted', journalCalls: 0, wireCalls: 0 });
      const stepObservation = observed.find((entry) => entry.type === 'step.started')!;
      expect(stepObservation.wireJson).not.toContain('"step.begin"');
      const endedObservation = observed.find((entry) => entry.type === 'turn.ended')!;
      expect(endedObservation.journaledTypes).not.toContain('turn.ended');
      expect(endedObservation.wireJson).toContain('"turn.ended"');
      expect(endedObservation.wireJson).not.toContain('"prompt.completed"');

      expect(turnStarted).toHaveLength(1);
      expect(turnStarted[0]!.message?.content).toEqual([{ type: 'text', text: 'hi core bus' }]);
      expect(stepStarted).toHaveLength(1);
      expect(ended).toHaveLength(1);
      expect(ended[0]).toMatchObject({
        turnId: 0,
        outcome: { type: 'done' },
        durationMs: expect.any(Number),
      });
      expect(Object.hasOwn(ended[0]!, 'requestId')).toBe(true);
      expect(Object.hasOwn(ended[0]!, 'stopReason')).toBe(true);
    } finally {
      journalSpy.mockRestore();
      wireAppendSpy.mockRestore();
      wireAppendRecordSpy.mockRestore();
    }
  },
);

testkitTest(
  'unifies step.started stepId across projection and a single durable step pair across retries',
  async ({ agent, model }) => {
    const bus = agent.get(IEventBus);
    const coreSteps: Array<Extract<LoopEmitted, { type: 'step.started' }>> = [];
    const projectionSteps: TurnStepStartedPayload[] = [];
    const resets: TurnStepStreamResetPayload[] = [];
    const retries: TurnStepRetryingPayload[] = [];
    const completed: TurnStepCompletedPayload[] = [];
    onCoreLoopEvent(bus, 'step.started', (event) => {
      coreSteps.push(event);
    });
    subscribeLegacyTurnEvents(bus, {
      agentId: 'main',
      onEvent: (event) => {
        if (event.type === 'turn.step.started') projectionSteps.push(event);
        if (event.type === 'turn.step.stream_reset') resets.push(event);
        if (event.type === 'turn.step.retrying') retries.push(event);
        if (event.type === 'turn.step.completed') completed.push(event);
      },
    });

    model.script(
      streamError(say('partial-429'), { status: 429, message: 'rate limited', retryAfterMs: 1 }),
      httpError(503, { message: 'unavailable', retryAfterMs: 1 }),
      say('recovered after retries'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'retry please' }] });
    await agent.untilTurnEnd();
    await agent.get(IWireService).flush();

    expect(coreSteps).toHaveLength(1);
    const stepId = coreSteps[0]!.stepId;
    expect(stepId).toEqual(expect.any(String));
    expect(projectionSteps.map((event) => event.stepId)).toEqual([stepId, stepId, stepId]);
    expect(resets.map((event) => event.stepId)).toEqual([stepId, stepId]);
    expect(retries.map((event) => event.stepId)).toEqual([stepId, stepId]);
    expect(completed.map((event) => event.stepId)).toEqual([stepId]);

    const records = await agent.persistedWireRecords();
    const loopEvents = records
      .filter((record) => record.type === 'context.append_loop_event')
      .map((record) => record['event'] as LoopRecordedEvent);
    const begins = loopEvents.filter((event) => event.type === 'step.begin');
    const ends = loopEvents.filter((event) => event.type === 'step.end');
    const parts = loopEvents.filter((event) => event.type === 'content.part');

    expect(begins).toMatchObject([{ uuid: stepId, turnId: '0', step: 1 }]);
    expect(ends).toMatchObject([{ uuid: stepId, finishReason: 'end_turn' }]);
    expect(parts).toMatchObject([{ stepUuid: stepId }]);
    expect(parts.every((part) => part.type !== 'content.part' || part.part.type !== 'text' || part.part.text !== 'partial-429')).toBe(true);
  },
);
testkitTest(
  'persists setup reminders before step.begin so a wire 1.5 rollback keeps request history order',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    let injected = false;
    loop.addLoopHook({
      id: 'inject-setup-reminder',
      point: 'step.starting',
      hook: () => {
        if (injected) return;
        injected = true;
        loop.remind({ role: 'user', content: [{ type: 'text', text: '<setup-reminder>' }] });
      },
    });

    model.script(say('answer after reminder'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
    await agent.untilTurnEnd();
    await agent.get(IWireService).flush();

    const records = await agent.persistedWireRecords();
    const reminderIndex = records.findIndex(
      (record) => record.type === 'context.append_message' && JSON.stringify(record['message']).includes('<setup-reminder>'),
    );
    const stepBeginIndex = records.findIndex(
      (record) => record.type === 'context.append_loop_event' && (record['event'] as LoopRecordedEvent).type === 'step.begin',
    );
    expect(reminderIndex).toBeGreaterThan(-1);
    expect(stepBeginIndex).toBeGreaterThan(-1);
    expect(reminderIndex).toBeLessThan(stepBeginIndex);

    const legacyHistory: Array<{ role: string; text: string }> = [];
    let openAssistant: { role: string; text: string } | undefined;
    for (const record of records) {
      if (record.type === 'context.append_message') {
        const message = record['message'] as { role: string; content: Array<{ type: string; text?: string }> };
        legacyHistory.push({
          role: message.role,
          text: message.content.filter((part) => part.type === 'text').map((part) => part.text ?? '').join(''),
        });
      } else if (record.type === 'context.append_loop_event') {
        const event = record['event'] as LoopRecordedEvent;
        if (event.type === 'step.begin') {
          openAssistant = { role: 'assistant', text: '' };
          legacyHistory.push(openAssistant);
        } else if (event.type === 'content.part' && event.part.type === 'text' && openAssistant !== undefined) {
          openAssistant.text += event.part.text;
        } else if (event.type === 'step.end') {
          openAssistant = undefined;
        }
      }
    }
    expect(legacyHistory).toEqual([
      { role: 'user', text: 'hello' },
      { role: 'user', text: '<setup-reminder>' },
      { role: 'assistant', text: 'answer after reminder' },
    ]);
  },
);

testkitTest(
  'settles queued prompt cancellation from core prompt.canceled and enforces PROMPT_NOT_FOUND',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const aborted: string[] = [];
    agent.get(IEventBus).subscribe(PromptAborted, (event) => aborted.push(event.promptId));
    model.script(held('queued-active', say('first answer')), say('tail answer'));

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      attributes: { promptId: 'p_first', origin: { kind: 'user' } },
    });
    await model.hold('queued-active').reached();
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'queued' }],
      attributes: { promptId: 'p_queued', origin: { kind: 'user' } },
    });
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'tail' }],
      attributes: { promptId: 'p_tail', origin: { kind: 'user' } },
    });
    expect(loop.cancel({ promptId: 'p_queued' })).toBe(true);
    await expect(waitForPrompt(loop, 'p_queued', 'launched')).resolves.toBeUndefined();
    await expect(waitForPrompt(loop, 'p_queued', 'settled')).resolves.toEqual({
      promptId: 'p_queued',
      result: undefined,
      state: 'cancelled',
    });
    expect(loop.promptSnapshot('p_queued')?.state).toBe('cancelled');
    expect(aborted).toEqual(['p_queued']);
    expect(() => loop.cancel({ promptId: 'p_queued' })).toThrow(
      expect.objectContaining({ code: ErrorCodes.PROMPT_NOT_FOUND }),
    );
    expect(() => loop.cancel({ promptId: 'p_unknown' })).toThrow(
      expect.objectContaining({ code: ErrorCodes.PROMPT_NOT_FOUND }),
    );

    model.hold('queued-active').release();
    await expect(waitForPrompt(loop, 'p_first', 'settled')).resolves.toMatchObject({ state: 'completed' });
    await expect(waitForPrompt(loop, 'p_tail', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(() => loop.cancel({ promptId: 'p_first' })).toThrow(
      expect.objectContaining({ code: ErrorCodes.PROMPT_NOT_FOUND }),
    );
    expect(model.requests('main').map((request) => request.userTextsSinceReply.at(-1))).toEqual(['first', 'tail']);
    expect(aborted).toEqual(['p_queued']);
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'commits TurnCancel before PromptAborted and clears per-turn bookkeeping on starting-window cancel',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const internals = loop as unknown as {
      prompts: {
        hasPendingTurns(): boolean;
        pending(turnId: number): unknown;
      };
    };
    const entered = createControlledPromise<void>();
    const gate = loop.addLoopHook({
      id: 'hold-starting-prompt',
      point: 'turn.starting',
      hook: async (event, signal) => {
        const normal = event.pending.find((item) => item.kind === 'normal');
        if (normal?.message.attributes?.promptId !== 'p_starting') return undefined;
        entered.resolve();
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return undefined;
      },
    });
    try {
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'starting prompt' }],
        attributes: { promptId: 'p_starting', origin: { kind: 'user' } },
      });
      await entered;
      expect(internals.prompts.hasPendingTurns()).toBe(true);
      expect(internals.prompts.pending(0)).toBeDefined();

      const wireTypes: string[] = [];
      const wire = agent.get(IWireService);
      const appendRecord = wire.appendRecord.bind(wire);
      const wireSpy = vi.spyOn(wire, 'appendRecord').mockImplementation((record, dehydrate) => {
        wireTypes.push(record.type);
        return appendRecord(record, dehydrate);
      });
      expect(loop.cancel({ promptId: 'p_starting' })).toBe(true);
      wireSpy.mockRestore();

      expect(wireTypes).toEqual(['turn.cancel', 'prompt.aborted']);
      await expect(waitForPrompt(loop, 'p_starting', 'launched')).resolves.toBeUndefined();
      await expect(waitForPrompt(loop, 'p_starting', 'settled')).resolves.toEqual({
        promptId: 'p_starting',
        result: undefined,
        state: 'cancelled',
      });
      expect(internals.prompts.hasPendingTurns()).toBe(false);
      expect(internals.prompts.pending(0)).toBeUndefined();

      model.script(say('survivor answer'));
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'survivor prompt' }],
        attributes: { promptId: 'p_survivor', origin: { kind: 'user' } },
      });
      await expect(waitForPrompt(loop, 'p_survivor', 'settled')).resolves.toMatchObject({ state: 'completed' });
      expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['survivor prompt']);
      await agent.expectResumeMatches();
    } finally {
      gate.dispose();
    }
  },
);

testkitTest(
  'settles prompts and notifications cancelled or dropped while gated before the first turn',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const preStartGate = loop.loop.acquireGate();
    expect(loop.loop.state.gated).toBe(true);
    const aborted: string[] = [];
    agent.get(IEventBus).subscribe(PromptAborted, (event) => aborted.push(event.promptId));

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'parked before start' }],
      attributes: { promptId: 'p_parked', origin: { kind: 'user' } },
    });
    expect(loop.cancel({ promptId: 'p_parked' })).toBe(true);
    await expect(waitForPrompt(loop, 'p_parked', 'launched')).resolves.toBeUndefined();
    await expect(waitForPrompt(loop, 'p_parked', 'settled')).resolves.toEqual({
      promptId: 'p_parked',
      result: undefined,
      state: 'cancelled',
    });
    expect(() => loop.cancel({ promptId: 'p_parked' })).toThrow(
      expect.objectContaining({ code: ErrorCodes.PROMPT_NOT_FOUND }),
    );

    const onDrop = vi.fn();
    const note = loop.notify({
      message: { role: 'user', id: 'n_parked', content: [{ type: 'text', text: 'parked notification' }] },
      onDrop,
    });
    note.drop();
    expect(note.dropped).toBe(true);
    expect(onDrop).toHaveBeenCalledOnce();
    await expect(waitForPrompt(loop, 'n_parked', 'launched')).resolves.toBeUndefined();
    await expect(waitForPrompt(loop, 'n_parked', 'settled')).resolves.toEqual({
      promptId: 'n_parked',
      result: undefined,
      state: 'cancelled',
    });
    expect(aborted).toEqual(['p_parked', 'n_parked']);

    preStartGate?.dispose();
    await agent.restorePersisted();
    model.script(say('live answer'));
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'live prompt' }],
      attributes: { promptId: 'p_live', origin: { kind: 'user' } },
    });
    await expect(waitForPrompt(loop, 'p_live', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['live prompt']);
    const records = await agent.persistedWireRecords();
    const prompts = records.filter((record) => record.type === 'turn.prompt');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ promptId: 'p_live', turnId: 0 });
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'settles a queued notification waiter and emits PromptAborted when dropped before materialization',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const aborted: string[] = [];
    agent.get(IEventBus).subscribe(PromptAborted, (event) => aborted.push(event.promptId));
    model.script(held('notify-blocker', say('blocker answer')), say('tail answer'));

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'blocker' }],
      attributes: { promptId: 'p_blocker', origin: { kind: 'user' } },
    });
    await model.hold('notify-blocker').reached();
    const onDrop = vi.fn();
    const note = loop.notify({
      message: { role: 'user', id: 'n_drop', content: [{ type: 'text', text: 'drop before consume' }] },
      onDrop,
    });
    note.drop();

    expect(note.dropped).toBe(true);
    expect(onDrop).toHaveBeenCalledOnce();
    await expect(waitForPrompt(loop, 'n_drop', 'launched')).resolves.toBeUndefined();
    await expect(waitForPrompt(loop, 'n_drop', 'settled')).resolves.toEqual({
      promptId: 'n_drop',
      result: undefined,
      state: 'cancelled',
    });
    expect(aborted).toEqual(['n_drop']);

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'tail' }],
      attributes: { promptId: 'p_tail', origin: { kind: 'user' } },
    });
    model.hold('notify-blocker').release();
    await expect(waitForPrompt(loop, 'p_blocker', 'settled')).resolves.toMatchObject({ state: 'completed' });
    await expect(waitForPrompt(loop, 'p_tail', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model.requests('main').map((request) => request.userTextsSinceReply.at(-1))).toEqual(['blocker', 'tail']);
    expect(aborted).toEqual(['n_drop']);
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'returns false when cancelling a stale Turn handle or non-active turnId',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    model.script(say('first answer'), held('stale-second', say('second answer')));

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      attributes: { promptId: 'p_first', origin: { kind: 'user' } },
    });
    const firstTurn = await waitForPrompt(loop, 'p_first', 'launched');
    await waitForPrompt(loop, 'p_first', 'settled');
    expect(firstTurn?.id).toBe(0);

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'second' }],
      attributes: { promptId: 'p_second', origin: { kind: 'user' } },
    });
    await model.hold('stale-second').reached();
    const secondTurn = await waitForPrompt(loop, 'p_second', 'launched');
    expect(secondTurn?.id).toBe(1);

    expect(firstTurn!.cancel()).toBe(false);
    expect(loop.cancel({ turnId: 0 })).toBe(false);
    expect(secondTurn!.signal.aborted).toBe(false);
    expect(loop.snapshot()).toMatchObject({ state: 'running', activeTurnId: 1 });

    model.hold('stale-second').release();
    await expect(secondTurn!.result).resolves.toMatchObject({ type: 'completed' });
    expect(secondTurn!.cancel()).toBe(false);
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'delegates skill queue cancellation and interruption reminders to TurnCancel exactly once',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const dispatcher = agent.get(IEventDispatcher);
    const turnCancels: TurnCancel[] = [];
    const reminders: number[] = [];
    const aborted: string[] = [];
    dispatcher.onDidCommit(TurnCancel, (event) => turnCancels.push(event));
    dispatcher.onDidCommit(InterruptionCancellationRequested, (event) => reminders.push(event.turnId));
    agent.get(IEventBus).subscribe(PromptAborted, (event) => aborted.push(event.promptId));
    const skillOrigin = {
      kind: 'skill_activation',
      activationId: 'act_cancel',
      skillName: 'queued-skill',
      trigger: 'model-tool',
    } as const satisfies PromptOrigin;
    model.script(held('user-cancel-active', say('unreached')), say('explicit answer'));

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'active user prompt' }],
      attributes: { promptId: 'p_active', origin: { kind: 'user' } },
    });
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'queued skill' }],
      attributes: { promptId: 'p_skill', origin: skillOrigin },
    });
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'explicit follow up' }],
      attributes: { promptId: 'p_explicit', origin: { kind: 'user' } },
    });
    await model.hold('user-cancel-active').reached();
    const activeTurn = await waitForPrompt(loop, 'p_active', 'launched');

    expect(loop.cancel()).toBe(true);
    expect(loop.snapshot().turn?.ending).toBe(true);
    expect(loop.cancel()).toBe(true);

    expect(turnCancels).toHaveLength(1);
    expect(turnCancels[0]).toMatchObject({ turnId: 0, target: 'active', reason: 'user_cancelled' });
    expect(reminders).toEqual([0]);
    expect(aborted).toEqual(['p_skill']);
    await expect(waitForPrompt(loop, 'p_skill', 'settled')).resolves.toEqual({
      promptId: 'p_skill',
      result: undefined,
      state: 'cancelled',
    });
    await expect(activeTurn!.result).resolves.toMatchObject({ type: 'cancelled' });
    await expect(waitForPrompt(loop, 'p_explicit', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(aborted).toEqual(['p_skill', 'p_active']);
    expect(turnCancels).toHaveLength(1);
    expect(reminders).toEqual([0]);

    model.script(
      held('programmatic-active', say('unreached programmatic')),
      say('skill answer'),
    );
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'programmatic active' }],
      attributes: { promptId: 'p_prog', origin: { kind: 'user' } },
    });
    const keptSkillOrigin = { ...skillOrigin, activationId: 'act_kept' };
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'kept skill' }],
      attributes: { promptId: 'p_skill_kept', origin: keptSkillOrigin },
    });
    await model.hold('programmatic-active').reached();
    expect(loop.cancel(undefined, abortError('programmatic stop'))).toBe(true);
    await expect(waitForPrompt(loop, 'p_prog', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
    await expect(waitForPrompt(loop, 'p_skill_kept', 'settled')).resolves.toMatchObject({ state: 'completed' });

    expect(reminders).toEqual([0]);
    expect(turnCancels).toHaveLength(2);
    expect(turnCancels[1]).toMatchObject({ turnId: 2, target: 'active', reason: 'aborted' });
    expect(aborted).toEqual(['p_skill', 'p_active', 'p_prog']);
    expect(model.requests('main')).toHaveLength(4);
    await agent.expectResumeMatches();
  },
);
testkitTest(
  'derives prompt wait modes and re-entrant waits from loop events without missing synchronous transitions',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const bus = agent.get(IEventBus);
    model.script(held('wait-modes', say('mode answer')));

    const reentrantLaunched: Array<Promise<unknown>> = [];
    const reentrantCompleted: Array<Promise<unknown>> = [];
    bus.subscribe(PromptStarted, (event) => {
      if (event.promptId !== 'p_modes') return;
      reentrantLaunched.push(waitForPrompt(loop, 'p_modes', 'launched'));
      reentrantLaunched.push(waitForPrompt(loop, 'p_modes', 'launched-or-completed'));
    });
    bus.subscribe(PromptCompleted, (event) => {
      if (event.promptId !== 'p_modes') return;
      reentrantCompleted.push(waitForPrompt(loop, 'p_modes', 'completed'));
      reentrantCompleted.push(waitForPrompt(loop, 'p_modes', 'settled'));
    });

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'modes' }],
      attributes: { promptId: 'p_modes', origin: { kind: 'user' } },
    });
    const launched = await waitForPrompt(loop, 'p_modes', 'launched');
    expect(launched?.id).toBe(0);
    expect(reentrantLaunched).toHaveLength(2);
    await expect(reentrantLaunched[0]).resolves.toMatchObject({ id: 0 });
    await expect(reentrantLaunched[1]).resolves.toMatchObject({
      turn: { id: 0 },
      snapshot: { id: 'p_modes', turnId: 0 },
    });

    await model.hold('wait-modes').reached();
    let completedEarly = false;
    const completedWait = waitForPrompt(loop, 'p_modes', 'completed').then((outcome) => {
      completedEarly = true;
      return outcome;
    });
    await Promise.resolve();
    expect(completedEarly).toBe(false);

    model.hold('wait-modes').release();
    await expect(completedWait).resolves.toMatchObject({
      promptId: 'p_modes',
      state: 'completed',
      result: { type: 'completed' },
    });
    await expect(waitForPrompt(loop, 'p_modes', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(reentrantCompleted).toHaveLength(2);
    await expect(reentrantCompleted[0]).resolves.toMatchObject({ state: 'completed' });
    await expect(reentrantCompleted[1]).resolves.toMatchObject({ state: 'completed' });
    expect(loop.promptSnapshot('p_modes')).toMatchObject({
      id: 'p_modes',
      state: 'completed',
      turnId: 0,
      result: { type: 'completed' },
    });
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'settles prompt snapshots earlier while loop.settled waits for durable record flushes',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const wire = agent.get(IWireService);
    model.script(say('flushed answer'));

    const flushGate = createControlledPromise<void>();
    const originalFlush = wire.flush.bind(wire);
    let holdFlush = false;
    const flushSpy = vi.spyOn(wire, 'flush').mockImplementation(async () => {
      if (holdFlush) await flushGate;
      await originalFlush();
    });
    try {
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'flush me' }],
        attributes: { promptId: 'p_flush', origin: { kind: 'user' } },
      });
      await waitForPrompt(loop, 'p_flush', 'launched');
      holdFlush = true;

      await expect(waitForPrompt(loop, 'p_flush', 'completed')).resolves.toMatchObject({ state: 'completed' });
      let settledResolved = false;
      const settledWait = loop.settled().then(() => {
        settledResolved = true;
      });
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(settledResolved).toBe(false);
      expect(flushSpy).toHaveBeenCalled();

      flushGate.resolve();
      await settledWait;
      expect(loop.promptSnapshot('p_flush')).toMatchObject({ id: 'p_flush', state: 'completed' });
      const records = await agent.persistedWireRecords();
      expect(records.some((record) => record.type === 'turn.ended' && record['turnId'] === 0)).toBe(true);
      expect(records.some((record) => record.type === 'prompt.completed' && record['promptId'] === 'p_flush')).toBe(true);
    } finally {
      flushGate.resolve();
      flushSpy.mockRestore();
    }
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'aborts only the prompt snapshot waiter on signal abort and settles starting-window retraction with turnId reuse',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const internals = loop as unknown as {
      prompts: { cancel(id: string): boolean; hasPendingTurns(): boolean };
    };
    const bus = agent.get(IEventBus);
    const coreEvents: LoopEmitted[] = [];
    bus.subscribe(CoreLoopEvent, (envelope) => coreEvents.push(envelope.event));
    model.script(held('waiter-abort', say('kept running')), say('survivor reused'));

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'keep running' }],
      attributes: { promptId: 'p_wait', origin: { kind: 'user' } },
    });
    await model.hold('waiter-abort').reached();
    const controller = new AbortController();
    const abortedWait = waitForPrompt(loop, 'p_wait', 'settled', { signal: controller.signal });
    controller.abort();
    await expect(abortedWait).rejects.toMatchObject({ name: 'AbortError' });
    expect(loop.promptSnapshot('p_wait')?.state).toBe('running');
    expect(loop.snapshot().turn?.ending).toBe(false);

    model.hold('waiter-abort').release();
    await expect(waitForPrompt(loop, 'p_wait', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(internals.prompts.cancel('p_wait')).toBe(false);
    expect(loop.promptSnapshot('p_wait')?.state).toBe('completed');

    const startingEntered = createControlledPromise<void>();
    const gate = loop.addLoopHook({
      id: 'hold-retract',
      point: 'turn.starting',
      hook: async (event, signal) => {
        const normal = event.pending.find((item) => item.kind === 'normal');
        if (normal?.message.attributes?.promptId !== 'p_retract') return undefined;
        startingEntered.resolve();
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return undefined;
      },
    });
    try {
      const baselineEnds = coreEvents.filter((event) => event.type === 'turn.ended').length;
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'retracted in starting window' }],
        attributes: { promptId: 'p_retract', origin: { kind: 'user' } },
      });
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'survivor' }],
        attributes: { promptId: 'p_survivor', origin: { kind: 'user' } },
      });
      await startingEntered;
      expect(internals.prompts.hasPendingTurns()).toBe(true);

      const raceOutcome = waitForPrompt(loop, 'p_retract', 'launched-or-completed');
      expect(loop.cancel({ promptId: 'p_retract' })).toBe(true);
      await expect(waitForPrompt(loop, 'p_retract', 'launched')).resolves.toBeUndefined();
      await expect(waitForPrompt(loop, 'p_retract', 'settled')).resolves.toEqual({
        promptId: 'p_retract',
        state: 'cancelled',
        result: undefined,
      });
      await expect(raceOutcome).resolves.toMatchObject({
        snapshot: { id: 'p_retract', state: 'cancelled' },
      });

      const survivorTurn = await waitForPrompt(loop, 'p_survivor', 'launched');
      expect(survivorTurn?.id).toBe(1);
      await expect(waitForPrompt(loop, 'p_survivor', 'settled')).resolves.toMatchObject({ state: 'completed' });
      expect(internals.prompts.hasPendingTurns()).toBe(false);

      const afterCancel = coreEvents.slice(baselineEnds);
      expect(afterCancel.some((event) => event.type === 'turn.ended' && event.outcome.type === 'aborted')).toBe(false);
      const records = await agent.persistedWireRecords();
      expect(records).toContainEqual(expect.objectContaining({ type: 'turn.cancel', turnId: 1, target: 'queued' }));
      expect(records.filter((record) => record.type === 'turn.prompt').map((record) => [record['promptId'], record['turnId']])).toEqual([
        ['p_wait', 0],
        ['p_survivor', 1],
      ]);
      expect(model.requests('main').map((request) => request.userTextsSinceReply.at(-1))).toEqual(['keep running', 'survivor']);
      await agent.expectResumeMatches();
    } finally {
      gate.dispose();
    }
  },
);
testkitTest(
  'keeps parked reminders passive on a newly opened held loop until the first prompt',
  async ({ agent, model }) => {
    const loop = agent.get(IAgentLoopService);
    loop.remind({ role: 'user', content: [{ type: 'text', text: '<system-reminder>unstarted-note</system-reminder>' }] });
    expect(loop.snapshot().state).toBe('idle');
    expect(loop.snapshot().hasPendingRequests).toBe(false);
    expect(loop.rawHistory()).toHaveLength(0);

    await agent.restorePersisted();
    const hold = loop.loop.tryAcquireHold('quiescence');
    expect(hold).toBeDefined();
    hold!.dispose();
    expect(model.requests('main')).toHaveLength(0);

    model.script(say('first answer'));
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'first question' }],
      attributes: { promptId: 'p_first', origin: { kind: 'user' } },
    });
    await expect(waitForPrompt(loop, 'p_first', 'settled')).resolves.toMatchObject({ state: 'completed' });
    await loop.settled();
    expect(model.requests('main')).toHaveLength(1);
    expect(model.requests('main')[0]!.texts('user').join('\n')).toContain('unstarted-note');
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'allows continueTurn after cancellation with a parked reminder and delivers it on the continued turn',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    model.script(held('cancel-stream', say(['partial ', 'tail']), 1), say('resumed after cancel'));
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'stream until cancelled' }],
      attributes: { promptId: 'p_cancel', origin: { kind: 'user' } },
    });
    await model.hold('cancel-stream').reached();
    expect(loop.cancel()).toBe(true);
    await expect(waitForPrompt(loop, 'p_cancel', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
    model.hold('cancel-stream').release();

    loop.remind({ role: 'user', content: [{ type: 'text', text: '<system-reminder>after-cancel-note</system-reminder>' }] });
    expect(loop.snapshot().hasPendingRequests).toBe(false);
    const hold = loop.loop.tryAcquireHold('quiescence');
    expect(hold).toBeDefined();
    hold!.dispose();
    expect(() => loop.continueTurn()).not.toThrow();
    await loop.settled();
    expect(model.requests('main')).toHaveLength(2);
    expect(model.requests('main')[1]!.texts('user').join('\n')).toContain('after-cancel-note');
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'grants quiescence after a gate-blocked prompt with a parked reminder and delivers it on the next prompt',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const gate = loop.addLoopHook({
      id: 'block-gate',
      point: 'turn.starting',
      hook: (event) => {
        const hit = event.pending.some((item) => item.kind === 'normal' && item.message.content.some((part) => part.type === 'text' && part.text.includes('BLOCK_ME')));
        return hit ? { type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } } : undefined;
      },
    });
    try {
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'BLOCK_ME' }],
        attributes: { promptId: 'p_blocked', origin: { kind: 'user' } },
      });
      await expect(waitForPrompt(loop, 'p_blocked', 'settled')).resolves.toMatchObject({ state: 'blocked' });
      await loop.settled();
      expect(model.requests('main')).toHaveLength(0);

      loop.remind({ role: 'user', content: [{ type: 'text', text: '<system-reminder>after-block-note</system-reminder>' }] });
      expect(loop.snapshot().hasPendingRequests).toBe(false);
      const hold = loop.loop.tryAcquireHold('quiescence');
      expect(hold).toBeDefined();
      hold!.dispose();

      model.script(say('after gate'));
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'normal question' }],
        attributes: { promptId: 'p_after', origin: { kind: 'user' } },
      });
      await expect(waitForPrompt(loop, 'p_after', 'settled')).resolves.toMatchObject({ state: 'completed' });
      expect(model.requests('main')).toHaveLength(1);
      expect(model.requests('main')[0]!.texts('user').join('\n')).toContain('after-block-note');
      await agent.expectResumeMatches();
    } finally {
      gate.dispose();
    }
  },
);

testkitTest(
  'rejects quiescence for queued normal and unheld notify triggers while granting it for parked prompt-only notifications',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    await loop.open();
    model.script(say('queued reply'), say('after gated notify'), say('after parked notify'));

    const hold = loop.loop.tryAcquireHold('quiescence');
    expect(hold).toBeDefined();
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'queued while held' }],
      attributes: { promptId: 'p_held', origin: { kind: 'user' } },
    });
    expect(loop.snapshot().state).toBe('idle');
    expect(loop.snapshot().hasPendingRequests).toBe(true);
    expect(loop.loop.tryAcquireHold('quiescence')).toBeUndefined();
    hold!.dispose();
    await expect(waitForPrompt(loop, 'p_held', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model.requests('main')).toHaveLength(1);

    const gate = loop.loop.acquireGate()!;
    loop.notify({
      role: 'user',
      content: [{ type: 'text', text: 'gated active notify' }],
      attributes: { promptId: 'n_gated' },
    });
    await loop.loop.waitForIdle();
    expect(loop.loop.state.held).toBe(false);
    expect(loop.loop.tryAcquireHold('quiescence')).toBeUndefined();
    gate.dispose();
    await expect(waitForPrompt(loop, 'n_gated', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model.requests('main')).toHaveLength(2);

    loop.loop.recordNotification({
      role: 'user',
      content: [{ type: 'text', text: 'parked notify trigger' }],
      attributes: { promptId: 'n_parked' },
    });
    await loop.loop.waitForIdle();
    expect(loop.loop.state.held).toBe(true);
    expect(loop.snapshot().hasPendingRequests).toBe(true);
    const parkedHold = loop.loop.tryAcquireHold('quiescence');
    expect(parkedHold).toBeDefined();
    parkedHold!.dispose();
    expect(loop.loop.state.held).toBe(true);
    expect(loop.loop.state.inbox.notify).toHaveLength(1);

    loop.notify({
      role: 'user',
      content: [{ type: 'text', text: 'wake after parked notify' }],
      attributes: { promptId: 'n_wake' },
    });
    await expect(waitForPrompt(loop, 'n_wake', 'settled')).resolves.toMatchObject({ state: 'completed' });
    await loop.settled();
    expect(model.requests('main')).toHaveLength(3);
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'persists non-held reminders to wire before settled resolves',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    model.script(say('turn one'), say('turn two'));
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'first turn' }],
      attributes: { promptId: 'p_one', origin: { kind: 'user' } },
    });
    await expect(waitForPrompt(loop, 'p_one', 'settled')).resolves.toMatchObject({ state: 'completed' });

    loop.remind({ role: 'user', content: [{ type: 'text', text: '<system-reminder>unheld-flush-note</system-reminder>' }] });
    await loop.settled();
    expect(JSON.stringify(loop.rawHistory())).toContain('unheld-flush-note');
    const wireBeforeNext = await agent.persistedWireRecords();
    expect(wireBeforeNext.some((record) =>
      record.type === 'context.append_message' && JSON.stringify(record).includes('unheld-flush-note')
    )).toBe(true);

    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'second turn' }],
      attributes: { promptId: 'p_two', origin: { kind: 'user' } },
    });
    await expect(waitForPrompt(loop, 'p_two', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model.requests('main')[1]!.texts('user').join('\n')).toContain('unheld-flush-note');
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'publishes streaming and committed turn.ended events while wire appends are held, then persists in order on release',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const wire = agent.get(IWireService);
    const bus = agent.get(IEventBus);

    const published: string[] = [];
    let notifyTurnEnded: (() => void) | undefined;
    const committedTurnEnded = new Promise<void>((resolve) => {
      notifyTurnEnded = resolve;
    });
    bus.subscribe(CoreLoopEvent, (envelope) => {
      published.push(envelope.event.type);
      if (envelope.event.type === 'turn.ended') notifyTurnEnded?.();
    });

    const heldWrites: Array<() => void> = [];
    const originalAppendRecord = wire.appendRecord.bind(wire);
    let gating = true;
    wire.appendRecord = (record, dehydrate) => {
      if (!gating) {
        originalAppendRecord(record, dehydrate);
        return;
      }
      heldWrites.push(() => originalAppendRecord(record, dehydrate));
    };

    try {
      model.script(withUsage({ input: 48, output: 10 }, say(['immediate ', 'passthrough reply'])));
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'check passthrough under held wire' }],
        attributes: { promptId: 'p_delay', origin: { kind: 'user' } },
      });
      await committedTurnEnded;

      expect(published).toContain('llm.delta.part');
      expect(published.filter((type) => type === 'turn.ended')).toHaveLength(1);
      expect(published.indexOf('llm.delta.part')).toBeLessThan(published.indexOf('turn.ended'));
      expect(heldWrites.length).toBeGreaterThan(0);
      const persistedDuringHold = await agent.persistedWireRecords();
      expect(persistedDuringHold.some((record) => record.type === 'turn.ended')).toBe(false);
    } finally {
      gating = false;
      wire.appendRecord = originalAppendRecord;
      for (const write of heldWrites.splice(0)) write();
    }

    await expect(waitForPrompt(loop, 'p_delay', 'settled')).resolves.toMatchObject({ state: 'completed' });
    await loop.settled();
    await agent.wire.flush();
    const persisted = await agent.persistedWireRecords();
    const types = persisted.map((record) => record.type);
    expect(types).toContain('turn.ended');
    expect(types.indexOf('turn.ended')).toBeLessThan(types.indexOf('prompt.completed'));
    expect(published.filter((type) => type === 'turn.ended')).toHaveLength(1);
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'quiesceAndClose cancels queued and active turns and converges hung turns without negative timeouts',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const bus = agent.get(IEventBus);
    const aborted: string[] = [];
    bus.subscribe(PromptAborted, (event) => aborted.push(event.promptId));
    const delays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: (...args: never[]) => void, timeout?: number, ...args: never[]) => {
      if (typeof timeout === 'number') delays.push(timeout);
      return originalSetTimeout(handler, timeout, ...args);
    }) as unknown as typeof setTimeout);
    try {
      model.script(held('close-active', say('partial')));
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'active' }],
        attributes: { promptId: 'p_active', origin: { kind: 'user' } },
      });
      await model.hold('close-active').reached();
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'queued' }],
        attributes: { promptId: 'p_queued', origin: { kind: 'user' } },
      });
      await loop.quiesceAndClose({ reason: abortError('Agent removed'), timeoutMs: 1_000 });
      await expect(waitForPrompt(loop, 'p_active', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
      await expect(waitForPrompt(loop, 'p_queued', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
      expect(aborted).toEqual(['p_queued', 'p_active']);
      expect(await agent.persistedWireRecords()).toContainEqual(
        expect.objectContaining({ type: 'turn.cancel', target: 'active', turnId: 0 }),
      );
      expect(() => loop.submit({ role: 'user', content: [{ type: 'text', text: 'late' }] })).toThrow();
      expect(delays.every((delay) => delay >= 0)).toBe(true);
      model.hold('close-active').release();

      const hung = createTestAgent();
      try {
        await hung.restorePersisted();
        const hungLoop = hung.get(IAgentLoopService);
        hungLoop.addLoopHook({
          id: 'hang-forever',
          point: 'step.starting',
          hook: () => new Promise(() => {}),
        });
        hungLoop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'hung' }],
          attributes: { promptId: 'p_hung', origin: { kind: 'user' } },
        });
        await vi.waitFor(() => {
          expect(hungLoop.snapshot().state).toBe('running');
        });
        const started = Date.now();
        await hungLoop.quiesceAndClose({ reason: abortError('Agent removed'), timeoutMs: 20 });
        expect(Date.now() - started).toBeLessThan(1_500);
        expect(delays.every((delay) => delay >= 0)).toBe(true);
      } finally {
        await hung.dispose();
      }
    } finally {
      timerSpy.mockRestore();
    }
  },
);

testkitTest(
  'allows a second undo after a parked reminder and flushes reminders into manual compaction',
  async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const undo = agent.get(IAgentConversationUndoService);
    model.script(say('answer one'), say('answer two'), say('answer three'));
    model.lane('compaction').script(say('compaction summary'));
    const ask = async (promptId: string, text: string) => {
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text }],
        attributes: { promptId, origin: { kind: 'user' } },
      });
      await expect(waitForPrompt(loop, promptId, 'settled')).resolves.toMatchObject({ state: 'completed' });
    };
    await ask('p_u1', 'question one');
    await ask('p_u2', 'question two');
    model.expectCacheBreak('first undo rewrites the history', { at: 'history' });
    await undo.undo(1);

    loop.remind({ role: 'user', content: [{ type: 'text', text: '<system-reminder>after-first-undo</system-reminder>' }] });
    expect(loop.snapshot().hasPendingRequests).toBe(false);
    await expect(undo.undo(1)).resolves.toBe(1);
    expect(JSON.stringify(loop.history())).toContain('after-first-undo');

    await ask('p_u3', 'question three');
    expect(model.requests('main')[2]!.texts('user').join('\n')).toContain('after-first-undo');

    loop.remind({ role: 'user', content: [{ type: 'text', text: '<system-reminder>before-compact</system-reminder>' }] });
    const compaction = agent.get(IAgentFullCompactionService);
    expect(compaction.begin({ source: 'manual' })).toBe(true);
    await compaction.compacting?.promise;
    await loop.settled();
    expect(model.requests('compaction')).toHaveLength(1);
    expect(model.requests('compaction')[0]!.texts('user').join('\n')).toContain('after-first-undo');
    expect(model.requests('compaction')[0]!.texts('user').join('\n')).not.toContain('before-compact');
    expect(JSON.stringify(loop.history())).toContain('before-compact');
    const records = await agent.persistedWireRecords();
    expect(records.some((record) => record.type === 'context.apply_compaction')).toBe(true);
    await agent.expectResumeMatches();
  },
);

testkitTest(
  'does not publish CoreLoopEvent after the agent context is deactivated while still journaling',
  async ({ agent }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const sessionBus = agent.get(ISessionEventBus);
    const published: string[] = [];
    sessionBus.subscribe(CoreLoopEvent, (event) => { published.push(event.event.type); });

    const inactive = vi.spyOn(sessionBus, 'isAgentActive').mockReturnValue(false);
    try {
      loop.remind({ role: 'user', content: [{ type: 'text', text: 'late reminder' }] });
      loop.flushReminders();
    } finally {
      inactive.mockRestore();
    }

    expect(published).toEqual([]);
    expect(JSON.stringify(loop.history())).toContain('late reminder');
    await agent.get(IWireService).flush();
    const records = await agent.persistedWireRecords();
    expect(records.some((record) => record.type === 'context.append_message')).toBe(true);
  },
);


describe('AgentLoopService open barrier and single construction', () => {
  const model = useTestkitModel();

  it('runs beforeOpen tasks concurrently without ordering guarantees and constructs the core loop after all settle', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    try {
      const loop = ctx.get(IAgentLoopService);
      const first = createControlledPromise<void>();
      const second = createControlledPromise<void>();
      const order: string[] = [];
      loop.beforeOpen('slow-first', async () => {
        order.push('first:enter');
        await first;
        order.push('first:exit');
      });
      loop.beforeOpen('fast-second', async () => {
        order.push('second:enter');
        await second;
        order.push('second:exit');
      });

      model().script(say('ok'));
      expect(loop.opened).toBe(false);
      expect(loop.snapshot()).toMatchObject({ state: 'idle', queue: [], hasPendingRequests: false });
      expect(() => loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'early' }],
        attributes: { promptId: 'p_early', origin: { kind: 'user' } },
      })).toThrow('Agent loop is not opened');

      const starting = loop.open();
      await vi.waitFor(() => expect(order).toEqual(['first:enter', 'second:enter']));
      second.resolve();
      await vi.waitFor(() => expect(order).toEqual(['first:enter', 'second:enter', 'second:exit']));
      expect(loop.opened).toBe(false);
      expect(model().requests()).toHaveLength(0);

      first.resolve();
      await starting;
      expect(loop.opened).toBe(true);
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'hi' }],
        attributes: { promptId: 'p1', origin: { kind: 'user' } },
      });
      const launched = waitForPrompt(loop, 'p1', 'launched');
      await expect(launched).resolves.toMatchObject({ id: 0 });
      await loop.settled();
      expect(order).toEqual(['first:enter', 'second:enter', 'second:exit', 'first:exit']);
      expect(model().requests('main').map((request) => request.firstUserText)).toEqual(['hi']);
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('rejects submit and sendNow before open without queuing them', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    const gate = createControlledPromise<void>();
    try {
      const loop = ctx.get(IAgentLoopService);
      loop.beforeOpen('hold', () => gate);
      model().script(say('ok'));

      expect(loop.opened).toBe(false);
      expect(loop.canDispatchImmediately()).toBe(false);
      const message = {
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'early' }],
        attributes: { promptId: 'p_early', origin: { kind: 'user' as const } },
      };
      expect(() => loop.submit(message)).toThrow('Agent loop is not opened');
      expect(() => loop.sendNow(message)).toThrow('Agent loop is not opened');
      expect(loop.promptSnapshot('p_early')).toBeUndefined();
      expect(loop.snapshot().queue).toEqual([]);

      const starting = loop.open();
      expect(loop.canDispatchImmediately()).toBe(false);
      expect(model().requests()).toHaveLength(0);
      gate.resolve();
      await starting;
      expect(loop.submit(message).acceptedAs).toBe('turn');
      await loop.settled();
      expect(model().requests('main').map((request) => request.firstUserText)).toEqual(['early']);
      await ctx.expectResumeMatches();
    } finally {
      gate.resolve();
      await ctx.dispose();
    }
  });

  it('starts the first prompt as a turn without parking it in inbox.normal once opened', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    const gate = createControlledPromise<void>();
    try {
      const loop = ctx.get(IAgentLoopService);
      loop.beforeOpen('hold', () => gate);
      model().script(held('first-turn', say('first')), say('second'));

      const starting = loop.open();
      expect(loop.canDispatchImmediately()).toBe(false);
      gate.resolve();
      await starting;
      expect(loop.canDispatchImmediately()).toBe(true);

      const first = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'first' }],
        attributes: { promptId: 'p_first', origin: { kind: 'user' } },
      });
      expect(first.acceptedAs).toBe('turn');
      expect(loop.loop.state.inbox.normal).toHaveLength(0);
      expect(loop.loop.state.status).toBe('running');

      const second = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'second' }],
        attributes: { promptId: 'p_second', origin: { kind: 'user' } },
      });
      expect(second.acceptedAs).toBe('queue');
      expect(loop.loop.state.inbox.normal.map((entry) => entry.attributes?.promptId)).toEqual(['p_second']);
      expect(loop.moveQueued('p_second', 'p_first')).toBe(false);

      model().hold('first-turn').release();
      await loop.settled();
      expect(model().requests('main').map((request) => request.userTextsSinceReply.at(-1))).toEqual(['first', 'second']);
      await ctx.expectResumeMatches();
    } finally {
      gate.resolve();
      await ctx.dispose();
    }
  });

  it('preserves restored unanswered tool calls in history and preview before the loop opens', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    try {
      await ctx.dispatcher.dispatch(new ContextAppendMessage({
        agentId: 'main',
        message: {
          role: 'assistant',
          content: [],
          toolCalls: [{ type: 'function', id: 'call_select', name: 'select_tools', arguments: '{"names":["Read"]}' }],
        },
      }));
      await ctx.dispatcher.restore();
      const loop = ctx.get(IAgentLoopService);
      const toolNames = (messages: readonly { role: string; toolCalls?: readonly { name: string }[] }[]): string[] =>
        messages.flatMap((message) => message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => call.name) : []);
      expect(loop.opened).toBe(false);
      expect(toolNames(loop.history())).toEqual(['select_tools']);
      expect(toolNames(loop.previewRequestContent().messages)).toEqual(['select_tools']);

      await loop.open();
      expect(loop.opened).toBe(true);
      expect(toolNames(loop.history())).toEqual(['select_tools']);
      expect(toolNames(loop.previewRequestContent().messages)).toEqual(['select_tools']);
    } finally {
      await ctx.dispose();
    }
  });

  it('rejects duplicate ids and registrations after open enters the barrier', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    const gate = createControlledPromise<void>();
    try {
      const loop = ctx.get(IAgentLoopService);
      loop.beforeOpen('dup', () => {});
      expect(() => loop.beforeOpen('dup', () => {})).toThrow('duplicate beforeOpen registration "dup"');
      loop.beforeOpen('hold', () => gate);
      const starting = loop.open();
      expect(() => loop.beforeOpen('late', () => {})).toThrow('beforeOpen("late") must be registered before loop open');
      gate.resolve();
      await starting;
      expect(() => loop.beforeOpen('after', () => {})).toThrow('beforeOpen("after") must be registered before loop open');
      await ctx.expectResumeMatches();
    } finally {
      gate.resolve();
      await ctx.dispose();
    }
  });

  it('disposes a registered beforeOpen task before open', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    try {
      const loop = ctx.get(IAgentLoopService);
      const task = vi.fn();
      loop.beforeOpen('disposed', task).dispose();
      await loop.open();
      expect(task).not.toHaveBeenCalled();
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('fails open without constructing the core loop when a beforeOpen task rejects', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    try {
      const loop = ctx.get(IAgentLoopService);
      loop.beforeOpen('bad', async () => {
        throw new Error('barrier boom');
      });
      await expect(loop.open()).rejects.toThrow('barrier boom');
      expect(loop.opened).toBe(false);
      expect(() => loop.loop).toThrow('Agent loop is not opened');
      expect(() => loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'parked' }],
        attributes: { promptId: 'p_parked', origin: { kind: 'user' } },
      })).toThrow('Agent loop is not opened');
      expect(loop.settledTools()).toBeUndefined();
      expect(model().requests()).toHaveLength(0);
    } finally {
      await ctx.dispose();
    }
  });

  it('waits for every barrier task to settle on failure and latches the failure across open calls', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    const slow = createControlledPromise<void>();
    const order: string[] = [];
    const slowTask = vi.fn(async () => {
      order.push('slow:enter');
      await slow;
      order.push('slow:exit');
    });
    const badTask = vi.fn(async () => {
      order.push('bad:enter');
      throw new Error('barrier boom');
    });
    try {
      const loop = ctx.get(IAgentLoopService);
      loop.beforeOpen('slow', slowTask);
      loop.beforeOpen('bad', badTask);
      await ctx.dispatcher.restore();

      const first = loop.open().catch((error: unknown) => {
        order.push('open:rejected');
        throw error;
      });
      await vi.waitFor(() => expect(order).toEqual(['slow:enter', 'bad:enter']));
      expect(loop.opened).toBe(false);

      slow.resolve();
      await expect(first).rejects.toThrow('barrier boom');
      expect(order).toEqual(['slow:enter', 'bad:enter', 'slow:exit', 'open:rejected']);
      expect(loop.opened).toBe(false);
      expect(loop.settledTools()).toBeUndefined();
      expect(model().requests()).toHaveLength(0);

      await expect(loop.open()).rejects.toThrow('barrier boom');
      expect(slowTask).toHaveBeenCalledTimes(1);
      expect(badTask).toHaveBeenCalledTimes(1);

      await loop.close();
      expect(() => loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'after failure' }],
        attributes: { promptId: 'p_after_failure', origin: { kind: 'user' } },
      })).toThrow(/disposed/i);
      expect(() => loop.tryAcquireHold('quiescence')).toThrow(/disposed/i);
      expect(slowTask).toHaveBeenCalledTimes(1);
      expect(badTask).toHaveBeenCalledTimes(1);
      expect(loop.opened).toBe(false);
      expect(model().requests()).toHaveLength(0);
    } finally {
      slow.resolve();
      await ctx.dispose();
    }
  });

  it('abandons loop construction when the loop closes while the beforeOpen barrier is pending', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    const gate = createControlledPromise<void>();
    try {
      const loop = ctx.get(IAgentLoopService);
      loop.beforeOpen('pending', () => gate);
      const starting = loop.open();
      const closing = loop.close();
      gate.resolve();
      await expect(starting).rejects.toThrow(/disposed/i);
      await closing;
      expect(loop.opened).toBe(false);
      expect(model().requests()).toHaveLength(0);
    } finally {
      gate.resolve();
      await ctx.dispose();
    }
  });

  it('applies pre-open prompt changes at construction and records live prompt changes after open', async () => {
    const ctx = createTestAgent({ model: model(), autoStart: false });
    await ctx.open();
    try {
      const loop = ctx.get(IAgentLoopService);
      loop.update({ systemPrompt: 'updated before open' });

      await ctx.restorePersisted();
      expect(loop.opened).toBe(true);
      expect(loop.loop.state.profile.systemPrompt).toBe('updated before open');
      expect(loop.rawHistory()).toBe(loop.loop.state.messages);
      const coreEvents: LoopEmitted[] = [];
      loop.loop.subscribe((event) => coreEvents.push(event));
      expect(loop.settledTools()).toBe(loop.loop.state.profile.tools);
      model().script(say('first'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await ctx.untilTurnEnd();
      expect(model().request(0).view.system).toBe('updated before open');
      expect(coreEvents.some((event) => event.type === 'system_prompt.settled')).toBe(false);

      loop.update({ systemPrompt: 'changed live' });
      expect(coreEvents.filter((event) => event.type === 'system_prompt.settled')).toEqual([
        expect.objectContaining({ type: 'system_prompt.settled', systemPrompt: 'changed live' }),
      ]);
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });
});
