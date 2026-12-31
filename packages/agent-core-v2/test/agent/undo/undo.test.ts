import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { httpError, say, type StepFactory } from '@moonshot-ai/testkit/model';
import { appendContext, compactContext } from '../contextMemory/stubs';

import { type IDisposable } from '#/_base/di/lifecycle';
import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { IAgentConversationUndoParticipantRegistry } from '#/agent/contextMemory/conversationUndoParticipants';
import { IAgentChangeNotifierService } from '#/features/agentProfile/changeNotifier/changeNotifier';
import {
  ChangeNotifierSnapshotEvent,
  changeNotifierSnapshotKey,
} from '#/features/agentProfile/changeNotifier/changeNotifierOps';
import { ContextApplyCompaction, ContextClear } from '#/agent/contextMemory/contextFoldEvents';
import { isUndoAnchorTurnPrompt } from '#/wire/v1x/undo1x';
import { userPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { TurnPromptRecord } from '#/wire/v1x/loopRecords';
import { IAgentPlanService } from '#/features/plan/plan';
import { planKey } from '#/features/plan/planOps';
import { IAgentTaskService } from '#/features/task/agent/task';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { installControlledTask, startControlledTaskInLoop } from '../../features/task/stubs';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { ContextUndone } from '#/agent/undo/undoService';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IEventBus } from '#/app/event/eventBus';
import { ErrorCodes } from '#/errors';
import { APIRequestTooLargeError, APIStatusError } from '#/features/providerCatalog/catalog/errors';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { ToolsUpdateStore } from '#/features/todo/todoOps';
import type { TodoItem } from '#/features/todo/todoItem';
import { IAgentTodoService } from '#/features/todo/todoService';
import type { DurableAgentRuntimeParticipant } from '#/state/eventDispatcher';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { WIRE_PROTOCOL_VERSION } from '#/wire/migration/migration';
import type { WireRecord } from '#/wire/record';
import { IWireService } from '#/wire/wire';

import {
  InMemoryWireRecordPersistence,
  createTestAgent,
  execEnvServices,
  openTestAgent,
  sessionService,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentOptions,
} from '../../harness';
import { submitPromptTurn } from '../loop/stubs';
import { createFakeHostFs } from '../../tools/fixtures/fake-exec';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { ITelemetryService } from '#/app/telemetry/telemetry';

describe('AgentConversationUndoService', () => {
  let ctx: TestAgentContext;
  let records: TelemetryRecord[];
  const model = useTestkitModel();

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  async function setup(options: TestAgentOptions = {}, beforeStart?: (ctx: TestAgentContext) => void) {
    records = [];
    ctx = await openTestAgent(
      { ...options, model: model() },
      telemetryServices(recordingTelemetry(records)),
      execEnvServices({ hostFs: createFakeHostFs({ mkdir: async () => {} }) }),
    );
    ctx.get(IAgentLoopService);
    beforeStart?.(ctx);
    await ctx.restorePersisted();
    return ctx;
  }

  it('clears request attribution for undone turns when the loop resets', async () => {
    await setup();
    const agentId = 'main';
    const attribution = ctx.get(ISessionRequestAttributionService);
    const loop = ctx.get(IAgentLoopService);
    model().script(say('first answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
    await loop.settled();
    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
    await loop.settled();
    expect(attribution.turnSummary(agentId, 0)).toBeDefined();
    expect(attribution.turnSummary(agentId, 1)).toBeDefined();

    await ctx.get(IAgentConversationUndoService).undo(1);

    expect(attribution.turnSummary(agentId, 0)).toBeDefined();
    expect(attribution.turnSummary(agentId, 1)).toBeUndefined();
    expect(attribution.modelStep(agentId, 1, 1)).toBeUndefined();
  });

  it('runs transcript reconciliation after restored messages are persisted', async () => {
    await setup();
    ctx.appendTurnExchange('kept', 'answer');
    ctx.appendTurnExchange('removed', 'answer');
    const participants = ctx.get(IAgentConversationUndoParticipantRegistry);
    const observed: string[] = [];
    let restored = false;
    let persisted = false;
    const wire = ctx.get(IWireService);
    const originalFlush = wire.flush.bind(wire);
    const flush = vi.spyOn(wire, 'flush').mockImplementation(async () => {
      await originalFlush();
      if (restored) persisted = true;
    });
    participants.register({
      id: 'test.transcript',
      phase: 'after-flush',
      reconcileAfterUndo: async () => {
        observed.push(persisted ? 'flushed' : 'not flushed');
      },
    });
    participants.register({
      id: 'test.notification',
      reconcileAfterUndo: async () => {
        await Promise.resolve();
        appendContext(ctx.context,{
          role: 'user',
          content: [{ type: 'text', text: 'restored notification' }],
          origin: { kind: 'task', taskId: 'task-1', status: 'completed', notificationId: 'notification-1' },
        });
        restored = true;
      },
    });
    await ctx.get(IAgentConversationUndoService).undo(1);
    expect(observed).toEqual(['flushed']);
    flush.mockRestore();
  });

  it('exposes availability from context history', async () => {
    await setup();
    const undo = ctx.get(IAgentConversationUndoService);
    await ctx.get(IWireService).drainPersisted();
    expect(undo.availability()).toEqual({ maxTurns: 0, stoppedAtCompaction: false });

    ctx.appendTurnExchange('u1', 'a1');
    ctx.appendTurnExchange('u2', 'a2');
    await ctx.get(IWireService).drainPersisted();
    expect(undo.availability()).toEqual({ maxTurns: 2, stoppedAtCompaction: false });
  });

  it('undoes a prompt that carried only an image', async () => {
    await setup();
    const loop = ctx.get(IAgentLoopService);
    const image = { type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } } as const;
    model().script(say('first answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
    await loop.settled();
    model().script(say('looked at the image'));
    await ctx.rpc.prompt({ input: [image] });
    await loop.settled();
    expect(ctx.get(IAgentConversationUndoService).availability()).toEqual({ maxTurns: 2, stoppedAtCompaction: false });

    await ctx.get(IAgentConversationUndoService).undo(1);
    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    model().script(say('after undo'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
    await loop.settled();

    const last = model().requests('main').at(-1)!;
    expect(last.texts('assistant')).toEqual(['first answer']);
    expect(last.texts('user').map((text) => text.trim())).toEqual(['first', 'second']);
  });

  it('rejects undo with structured reasons', async () => {
    await setup();
    const undo = ctx.get(IAgentConversationUndoService);

    await expect(undo.undo(1)).rejects.toMatchObject({
      code: ErrorCodes.SESSION_UNDO_UNAVAILABLE,
      details: { reason: 'empty', requestedCount: 1, undoableCount: 0 },
    });

    ctx.appendTurnExchange('u1', 'a1');
    await expect(undo.undo(2)).rejects.toMatchObject({
      code: ErrorCodes.SESSION_UNDO_UNAVAILABLE,
      details: { reason: 'insufficient', requestedCount: 2, undoableCount: 1 },
    });
  });

  it.each([
    0,
    -1,
    0.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.POSITIVE_INFINITY,
    Number.NaN,
  ])('rejects invalid undo count %s without mutating history', async (count) => {
    await setup();
    ctx.appendTurnExchange('u1', 'a1');
    const history = ctx.context.messages();

    await expect(ctx.get(IAgentConversationUndoService).undo(count)).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
      details: { field: 'count' },
    });

    expect(ctx.context.messages()).toBe(history);
  });

  it('returns session.busy for an active turn without cancelling it', async () => {
    await setup();
    const loop = ctx.get(IAgentLoopService);
    let started!: () => void;
    let release!: () => void;
    const didStart = new Promise<void>((resolve) => {
      started = resolve;
    });
    const canFinish = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hook = loop.addLoopHook({
      id: 'test-invalid-undo',
      point: 'step.starting',
      hook: async () => {
        started();
        await canFinish;
      },
    });
    model().script(say('system result'));
    const turn = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'system work' }],
      attributes: { origin: { kind: 'system_trigger', name: 'test' } as PromptOrigin },
    }).turn;
    await didStart;
    const history = ctx.context.messages();

    await expect(ctx.get(IAgentConversationUndoService).undo(1)).rejects.toMatchObject({
      code: ErrorCodes.SESSION_BUSY,
      details: { reason: 'loop' },
    });
    expect(turn.signal.aborted).toBe(false);
    expect(loop.snapshot().state).toBe('running');
    expect(ctx.context.messages()).toBe(history);

    hook.dispose();
    release();
    await expect(turn.result).resolves.toMatchObject({ type: 'completed' });
  });

  it('returns session.busy for active compaction without cancelling it', async () => {
    await setup();
    ctx.appendTurnExchange('u1', 'a1');
    const history = ctx.context.messages();
    const compaction = ctx.get(IAgentFullCompactionService);
    const abortController = new AbortController();
    const active = vi.spyOn(compaction, 'compacting', 'get').mockReturnValue({
      abortController,
      promise: new Promise<never>(() => {}),
      trigger: 'manual',
      tokenCount: 2,
      startedAt: Date.now(),
    });

    try {
      await expect(ctx.get(IAgentConversationUndoService).undo(1)).rejects.toMatchObject({
        code: ErrorCodes.SESSION_BUSY,
        details: { reason: 'compaction' },
      });
      expect(abortController.signal.aborted).toBe(false);
      expect(ctx.context.messages()).toBe(history);
    } finally {
      active.mockRestore();
    }
  });

  it('refuses to cross a compaction boundary', async () => {
    await setup();
    const undo = ctx.get(IAgentConversationUndoService);
    ctx.appendTurnExchange('u1', 'a1');
    const compacted = compactContext(ctx.get(IAgentLoopService), {
      summary: 'summary of u1',
      compactedCount: 2,
      tokensBefore: 100,
      tokensAfter: 10,
    });
    await ctx.dispatcher.dispatch(new ContextApplyCompaction({ agentId: 'main', ...compacted }));
    ctx.appendTurnExchange('u2', 'a2');

    await ctx.get(IWireService).drainPersisted();
    expect(undo.availability()).toEqual({ maxTurns: 1, stoppedAtCompaction: true });
    await expect(undo.undo(2)).rejects.toMatchObject({
      code: ErrorCodes.SESSION_UNDO_UNAVAILABLE,
      details: { reason: 'compaction_boundary', requestedCount: 2, undoableCount: 1 },
    });

    await undo.undo(1);
    const history = ctx.context.messages();
    expect(history.map((m) => m.role)).toEqual(['user', 'user', 'user']);
    expect(history[1]?.attributes?.origin?.kind).toBe('compaction_summary');
    expect(history[2]?.attributes?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });
  });

  it('rejects undo across a legacy compaction boundary even when the in-memory precheck allows it', async () => {
    await setup();
    const undo = ctx.get(IAgentConversationUndoService);
    ctx.appendTurnExchange('u1', 'a1');
    ctx.appendTurnExchange('u2', 'a2');
    await ctx.dispatcher.dispatch(
      new ContextApplyCompaction({ agentId: 'main', summary: 'legacy summary', compactedCount: 2 }),
    );
    compactContext(ctx.get(IAgentLoopService), {
      summary: 'legacy summary',
      compactedCount: 2,
      tokensBefore: 0,
      legacyTail: true,
    });
    expect(ctx.context.messages().map((m) => m.role)).toEqual(['user', 'user', 'assistant']);

    await expect(undo.undo(1)).rejects.toMatchObject({
      code: ErrorCodes.SESSION_UNDO_UNAVAILABLE,
      details: { reason: 'compaction_boundary', requestedCount: 1, undoableCount: 0 },
    });
    expect(ctx.context.messages().map((m) => m.role)).toEqual(['user', 'user', 'assistant']);
  });

  it('cuts before the anchor that survives a legacy unpaired undo', async () => {
    records = [];
    const turnPrompt = (text: string): WireRecord => ({
      type: 'turn.prompt',
      agentId: 'main',
      input: [{ type: 'text', text }],
      origin: { kind: 'user' },
      promptId: text,
      trigger: 'normal',
      time: 1,
    });
    const prompt = (text: string): WireRecord => ({
      type: 'context.append_message',
      agentId: 'main',
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
        toolCalls: [],
        origin: { kind: 'user' },
      },
      time: 1,
    });
    const reply = (text: string): WireRecord => ({
      type: 'context.append_message',
      agentId: 'main',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text }],
        toolCalls: [],
      },
      time: 1,
    });
    const persistence = new InMemoryWireRecordPersistence([
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      turnPrompt('u1'),
      prompt('u1'),
      reply('a1'),
      turnPrompt('u2'),
      prompt('u2'),
      reply('a2'),
      { type: 'context.undo', agentId: 'main', count: 1, time: 2 },
      turnPrompt('u3'),
      prompt('u3'),
      reply('a3'),
    ] as WireRecord[]);
    ctx = createTestAgent(
      { autoConfigure: false, persistence },
      telemetryServices(recordingTelemetry(records)),
      execEnvServices({ hostFs: createFakeHostFs({ mkdir: async () => {} }) }),
    );
    await ctx.restorePersisted();
    expect(
      ctx.context.messages().map((m) => m.content.map((p) => (p.type === 'text' ? p.text : '')).join('')),
    ).toEqual(['u1', 'a1', 'u3', 'a3']);

    await ctx.get(IAgentConversationUndoService).undo(2);

    expect(ctx.context.messages()).toEqual([]);
    const persisted = await ctx.persistedWireRecords();
    const edgeIndex = persisted.findIndex((record) => record.type === 'agent.switched');
    expect(persisted[edgeIndex]).toMatchObject({
      branch: 'b1',
      base: { branch: 'main', line: 1 },
      turns: 2,
      legacyUndoLine: 13,
    });
    expect(persisted[edgeIndex + 1]).toMatchObject({ type: 'context.undo', count: 2 });
    expect(persisted[edgeIndex + 2]).toMatchObject({ type: 'context.undone', turns: 2 });
  });

  it('restores plan mode and its telemetry mirror to their pre-turn value', async () => {
    await setup();
    const undo = ctx.get(IAgentConversationUndoService);
    ctx.appendTurnExchange('u1', 'a1');
    ctx.appendTurnExchange('u2', 'a2');
    await ctx.get(IAgentPlanService).enter('plan-x', false);
    const restoredModes: boolean[] = [];
    const subscription = ctx.get(IEventBus).subscribe(AgentStatusUpdated, (event) => {
      if (event.planMode !== undefined) restoredModes.push(event.planMode);
    });

    try {
      await undo.undo(1);

      expect(ctx.agentState.get(planKey).active).toBe(false);
      expect(ctx.get(ITelemetryService).getContext().mode).toBe('agent');
      expect(restoredModes).toEqual([false]);
    } finally {
      subscription.dispose();
    }
  });

  it('rolls change-notifier beliefs back with the undone turn', async () => {
    await setup();
    ctx.get(IAgentChangeNotifierService);
    const dispatcher = ctx.get(IEventDispatcher);
    ctx.appendTurnExchange('u1', 'a1');
    await dispatcher.dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: 'main',
        agentsMdHash: null,
        skillsHash: null,
        subagentNames: ['default'],
      }),
    );
    ctx.appendTurnExchange('u2', 'a2');
    await dispatcher.dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: 'main',
        agentsMdHash: null,
        skillsHash: null,
        subagentNames: ['default', 'deploy'],
      }),
    );
    expect(ctx.agentState.get(changeNotifierSnapshotKey).subagentNames).toEqual([
      'default',
      'deploy',
    ]);

    await ctx.get(IAgentConversationUndoService).undo(1);

    expect(ctx.agentState.get(changeNotifierSnapshotKey).subagentNames).toEqual(['default']);
  });

  it('resets change-notifier beliefs on context clear', async () => {
    await setup();
    ctx.get(IAgentChangeNotifierService);
    const dispatcher = ctx.get(IEventDispatcher);
    ctx.appendTurnExchange('u1', 'a1');
    await dispatcher.dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: 'main',
        agentsMdHash: null,
        skillsHash: null,
        subagentNames: ['default'],
      }),
    );
    expect(ctx.agentState.get(changeNotifierSnapshotKey).subagentNames).toEqual(['default']);

    await dispatcher.dispatch(new ContextClear({ agentId: 'main' }));
    ctx.get(IAgentLoopService).replaceHistory([], 'context.clear');
    await ctx.get(IWireService).flush();

    expect(ctx.agentState.get(changeNotifierSnapshotKey)).toEqual({});
  });

  it('resets change-notifier beliefs on compaction', async () => {
    await setup();
    ctx.get(IAgentChangeNotifierService);
    const dispatcher = ctx.get(IEventDispatcher);
    ctx.appendTurnExchange('u1', 'a1');
    await dispatcher.dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: 'main',
        agentsMdHash: null,
        skillsHash: null,
        subagentNames: ['default'],
      }),
    );
    expect(ctx.agentState.get(changeNotifierSnapshotKey).subagentNames).toEqual(['default']);

    await dispatcher.dispatch(
      new ContextApplyCompaction({ agentId: 'main', summary: 'summary', compactedCount: 1 }),
    );
    compactContext(ctx.get(IAgentLoopService), {
      summary: 'summary',
      compactedCount: 1,
      tokensBefore: 0,
      legacyTail: true,
    });

    expect(ctx.agentState.get(changeNotifierSnapshotKey)).toEqual({});
  });

  it.each(['degraded', 'stripped'] as const)(
    'restores visible media after undoing the turn that triggered %s recovery',
    async (mode) => {
      const inlineImageUrl = (label: string): string =>
        `data:image/png;base64,${Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from(label),
        ]).toString('base64')}`;
      const imageCounts: number[] = [];
      await setup();
      const isUnsupportedImage = (url: string): boolean =>
        url === inlineImageUrl('1-0.png') ||
        model().uploads().some((upload) => url === `ms://${upload.id}` && upload.filename === '1-0.png');
      const replyByImages: StepFactory = (request) => {
        const images = request.view.messages
          .flatMap((message) => message.parts)
          .filter((part) => part.type === 'image');
        imageCounts.push(images.length);
        if (mode === 'degraded' && images.length > 3) {
          return httpError(413, { message: 'Request Entity Too Large' });
        }
        if (mode === 'stripped' && images.some((part) => isUnsupportedImage(part.url))) {
          return httpError(400, { message: 'unsupported image format' });
        }
        return say('ok');
      };
      model().script(replyByImages, replyByImages, replyByImages, replyByImages);
      ctx.configure({
        modelCapabilities: {
          image_in: true, video_in: false, audio_in: false,
          thinking: false, tool_use: true, maxContextSize: 128_000,
        },
      });
      const runTurn = async (count: number) => {
        const { turn } = submitPromptTurn(ctx.get(IAgentLoopService), {
          role: 'user',
          content: [
            { type: 'text', text: 'describe the images' },
            ...Array.from({ length: count }, (_, index) => {
              const name = `${imageCounts.length}-${index}.png`;
              return {
                type: 'image_url' as const,
                imageUrl: { url: inlineImageUrl(name), name },
              };
            }),
          ],
          attributes: { origin: { kind: 'user' } },
        });
        await expect(turn.result).resolves.toMatchObject({ type: 'completed' });
        return turn.id;
      };
      const revision = ctx.context.historyRevision();
      const originalCount = mode === 'degraded' ? 3 : 1;
      const recoveredCount = mode === 'degraded' ? 2 : 0;
      expect(await runTurn(originalCount)).toBe(0);
      model().expectCacheBreak('media recovery replaces the images an earlier turn sent', { at: 'history' });
      expect(await runTurn(1)).toBe(1);
      expect(imageCounts).toEqual([originalCount, originalCount + 1, recoveredCount]);
      expect(ctx.context.historyRevision()).toBe(revision);

      model().expectCacheBreak('undo rewrites the history', { at: 'history' });
      await ctx.get(IAgentConversationUndoService).undo(1);
      expect(await runTurn(0)).toBe(2);

      expect(imageCounts).toEqual([originalCount, originalCount + 1, recoveredCount, originalCount]);
      expect(ctx.context.historyRevision()).toBeGreaterThan(revision);
    },
  );

  it('keeps machine and wire turn ids aligned across undo, a continued turn, and a restart', async () => {
    await setup();
    const undo = ctx.get(IAgentConversationUndoService);

    const runTurn = async (
      target: TestAgentContext,
      text: string,
    ): Promise<number | undefined> => {
      model().script(say(`answer to ${text}`));
      const { turn } = submitPromptTurn(target.get(IAgentLoopService), {
        role: 'user',
        content: [{ type: 'text', text }],
        attributes: { origin: { kind: 'user' } },
      });
      await expect(turn.result).resolves.toMatchObject({ type: 'completed' });
      return turn.id;
    };

    await runTurn(ctx, 'u1');
    await runTurn(ctx, 'u2');
    expect(ctx.get(IAgentLoopService).loop.state.nextTurnId).toBe(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await undo.undo(1);

    expect(ctx.get(IAgentLoopService).loop.state.nextTurnId).toBe(2);

    await expect(runTurn(ctx, 'u3')).resolves.toBe(2);

    const persisted = await ctx.persistedWireRecords();
    expect(
      persisted.filter((record) => record.type === 'turn.prompt').map((record) => record['turnId']),
    ).toEqual([0, 1, 2]);
    expect(
      persisted
        .filter((record) => record.type === 'turn.prompt')
        .map((record) => record['turnId']),
    ).toEqual([0, 1, 2]);

    const resumed = createTestAgent(
      { autoConfigure: false, persistence: new InMemoryWireRecordPersistence(persisted), model: model() },
      telemetryServices(recordingTelemetry(records)),
      execEnvServices({ hostFs: createFakeHostFs({ mkdir: async () => {} }) }),
    );
    try {
      await resumed.restorePersisted();
      expect(resumed.get(IAgentLoopService).loop.state.nextTurnId).toBe(3);
      await expect(runTurn(resumed, 'u4')).resolves.toBe(3);
      const repersisted = await resumed.persistedWireRecords();
      expect(
        repersisted
          .filter((record) => record.type === 'turn.prompt')
          .map((record) => record['turnId']),
      ).toEqual([0, 1, 2, 3]);
    } finally {
      await resumed.dispose();
    }
  });

  it('reports the removed turn id only when context anchors were opened by engine turns', async () => {
    await setup();
    const undo = ctx.get(IAgentConversationUndoService);
    const loop = ctx.get(IAgentLoopService);

    model().script(say('a1'));
    const userTurn = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'u1' }],
      attributes: { origin: { kind: 'user' } },
    }).turn;
    await expect(userTurn.result).resolves.toMatchObject({ type: 'completed' });

    model().script(say('cron done'));
    const cronTurn = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'cron work' }],
      attributes: { origin: {
        kind: 'cron_job',
        jobId: 'j1',
        cron: '0 9 * * *',
        recurring: true,
        coalescedCount: 0,
        stale: false,
      } as PromptOrigin },
    }).turn;
    await expect(cronTurn.result).resolves.toMatchObject({ type: 'completed' });

    let fromTurnId: number | undefined;
    const subscription = ctx.get(IEventBus).subscribe(ContextUndone, (event) => {
      fromTurnId = event.fromTurnId;
    });
    try {
      await undo.undo(1);
      expect(fromTurnId).toBe(userTurn.id);
      expect(undo.availability()).toMatchObject({ maxTurns: 0 });
      expect(ctx.context.messages()).toHaveLength(0);
    } finally {
      subscription.dispose();
    }

    appendContext(ctx.get(IAgentLoopService),
      {
        role: 'user',
        content: [{ type: 'text', text: 'u2' }],
        origin: { kind: 'user' },
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'a2' }],
        toolCalls: [],
      },
    );

    await expect(undo.undo(1)).rejects.toMatchObject({
      code: ErrorCodes.SESSION_UNDO_UNAVAILABLE,
      details: { reason: 'empty', requestedCount: 1, undoableCount: 0 },
    });
  });

  it('flushes state reconciliation before publishing undo', async () => {
    await setup();
    const wire = ctx.get(IWireService);
    const order: string[] = [];
    const flush = vi.spyOn(wire, 'flush');
    const originalFlush = flush.getMockImplementation();
    flush.mockImplementation(async () => {
      order.push('flush');
      await originalFlush?.();
    });
    const participants = ctx.get(IAgentConversationUndoParticipantRegistry);
    participants.register({
      id: 'test.state',
      reconcileAfterUndo: async () => {
        order.push('state');
      },
    });
    const subscription = ctx.get(IEventBus).subscribe(ContextUndone, () => {
      order.push('context.undone');
    });
    ctx.appendTurnExchange('u1', 'a1');

    try {
      await ctx.get(IAgentConversationUndoService).undo(1);

      expect(order).toEqual(['flush', 'flush', 'state', 'flush', 'context.undone']);
    } finally {
      subscription.dispose();
      flush.mockRestore();
    }
  });

  it.each([
    [1, []],
    [3, ['state']],
  ] as const)(
    'rejects the undo when wire flush %i fails',
    async (failureCall, expectedReconciled) => {
      await setup();
      const wire = ctx.get(IWireService);
      const originalFlush = wire.flush.bind(wire);
      let flushCalls = 0;
      const storageError = new Error('storage unavailable');
      const flush = vi.spyOn(wire, 'flush').mockImplementation(async () => {
        flushCalls += 1;
        if (flushCalls === failureCall) throw storageError;
        await originalFlush();
      });
      const originalAppend = wire.appendRecord.bind(wire);
      const appendRecord = vi.spyOn(wire, 'appendRecord');
      if (failureCall === 1) {
        appendRecord.mockImplementation((record, dehydrate) => {
          if (
            record.type === 'agent.switched' ||
            record.type === 'context.undo' ||
            record.type === 'context.undone'
          ) {
            return;
          }
          originalAppend(record, dehydrate);
        });
      }
      const reconciled: string[] = [];
      const participants = ctx.get(IAgentConversationUndoParticipantRegistry);
      participants.register({
        id: 'test.flush-failure-state',
        reconcileAfterUndo: async () => {
          reconciled.push('state');
        },
      });
      const undone: number[] = [];
      const subscription = ctx.get(IEventBus).subscribe(ContextUndone, ({ turns }) => {
        undone.push(turns);
      });
      ctx.appendTurnExchange('u1', 'a1');

      try {
        await expect(ctx.get(IAgentConversationUndoService).undo(1)).rejects.toBe(storageError);
        if (failureCall === 1) {
          expect(ctx.context.messages().map((message) => message.role)).toEqual(['user', 'assistant']);
        } else {
          expect(ctx.context.messages()).toEqual([]);
        }
        expect(reconciled).toEqual(expectedReconciled);
        expect(undone).toEqual([]);
        expect(records.filter((record) => record.event === 'conversation_undo')).toEqual([]);
      } finally {
        subscription.dispose();
        appendRecord.mockRestore();
        flush.mockRestore();
      }
    },
  );

  it('serializes concurrent undos through state reconciliation', async () => {
    await setup();
    ctx.appendTurnExchange('u1', 'a1');
    ctx.appendTurnExchange('u2', 'a2');
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let calls = 0;
    let active = 0;
    let maxActive = 0;
    ctx.get(IAgentConversationUndoParticipantRegistry).register({
      id: 'test.serial-state',
      reconcileAfterUndo: async () => {
        calls += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (calls === 1) {
          markFirstStarted();
          await firstBlocked;
        }
        active -= 1;
      },
    });

    const first = ctx.get(IAgentConversationUndoService).undo(1);
    await firstStarted;
    const second = ctx.get(IAgentConversationUndoService).undo(1);
    await Promise.resolve();

    expect(calls).toBe(1);
    expect(ctx.context.messages().map((message) => message.role)).toEqual(['user', 'assistant']);
    releaseFirst();
    await Promise.all([first, second]);

    expect(calls).toBe(2);
    expect(maxActive).toBe(1);
    expect(ctx.context.messages()).toEqual([]);
  });

  it('publishes context.undone and tracks conversation_undo', async () => {
    await setup();
    ctx.get(IAgentConversationUndoService);
    ctx.appendTurnExchange('u1', 'a1');
    ctx.appendTurnExchange('u2', 'a2');

    await ctx.rpc.undoHistory({ count: 1 });

    expect(records).toContainEqual({
      event: 'conversation_undo',
      properties: {
        agent_id: 'main',
        count: 1,
        mode: 'agent',
        model: 'mock-model',
        protocol: 'openai',
        provider_type: 'kimi',
      },
    });
    expect(ctx.context.messages().map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('reconciles lastPrompt after undo', async () => {
    await setup();
    const metadata = ctx.get(ISessionMetadata);
    await metadata.ready;
    await metadata.update({ lastPrompt: 'u1' });
    ctx.appendTurnExchange('u1', 'a1');

    await ctx.get(IAgentConversationUndoService).undo(1);
    await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: undefined });

    appendContext(ctx.context,{
      role: 'user',
      content: [
        userPromptSubmitHookPart('<hook_result hook_event="UserPromptSubmit">\nhook note\n</hook_result>'),
        { type: 'text', text: 'u2' },
      ],
      origin: { kind: 'user' },
    });
    ctx.appendTurnExchange('u3', 'a3');

    await ctx.get(IAgentConversationUndoService).undo(1);
    await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: 'u2' });
  });

  it('rolls lastPrompt back to the newest consumed prompt and ignores queued prompts after undo', async () => {
    await setup();
    const metadata = ctx.get(ISessionMetadata);
    await metadata.ready;
    appendContext(ctx.context, {
      role: 'user',
      content: [{ type: 'text', text: 'raw u1' }],
      origin: { kind: 'user', clientMetadata: [{ display_text: 'Save button · Rename it' }] } as PromptOrigin,
    });
    appendContext(ctx.context, { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] });
    ctx.appendTurnExchange('u2', 'a2');
    ctx.appendTurnExchange('u3', 'a3');
    const list = vi.spyOn(ctx.get(IAgentLoopService), 'snapshot').mockReturnValue({
      state: 'idle',
      activeTurnId: undefined,
      activePromptId: undefined,
      queue: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'queued prompt' }],
          attributes: {
            promptId: 'queued',
            origin: { kind: 'user' },
            createdAt: new Date(0).toISOString(),
            userMessageId: 'queued',
          },
        },
      ],
      notificationCount: 0,
      paused: false,
      hasPendingRequests: true,
      turn: undefined,
      activeRequestId: undefined,
    });

    try {
      await ctx.get(IAgentConversationUndoService).undo(1);
      await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: 'u2' });
      await ctx.get(IAgentConversationUndoService).undo(1);
      await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: 'Save button · Rename it' });
    } finally {
      list.mockRestore();
    }
  });

  it('treats metadata persistence failure as non-fatal after committing undo', async () => {
    await setup();
    ctx.appendTurnExchange('u1', 'a1');
    ctx.appendTurnExchange('u2', 'a2');
    const metadata = ctx.get(ISessionMetadata);
    await metadata.ready;
    const store = ctx.get(IAtomicDocumentStore);
    const set = store.set.bind(store);
    const update = vi.spyOn(store, 'set').mockImplementation(async (...args: Parameters<typeof store.set>) => {
      if (args[1] === 'state.json') throw new Error('metadata write failed');
      return set(...args);
    });
    const undone: number[] = [];
    const subscription = ctx.get(IEventBus).subscribe(ContextUndone, ({ turns }) => {
      undone.push(turns);
    });

    try {
      await expect(ctx.get(IAgentConversationUndoService).undo(1)).resolves.toBe(1);

      expect(ctx.context.messages().map((message) => message.role)).toEqual(['user', 'assistant']);
      expect(undone).toEqual([1]);
      await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: 'u1' });
      expect(records).toContainEqual({
        event: 'conversation_undo',
        properties: {
          agent_id: 'main',
          count: 1,
          mode: 'agent',
          model: 'mock-model',
          protocol: 'openai',
          provider_type: 'kimi',
        },
      });
    } finally {
      subscription.dispose();
      update.mockRestore();
    }
  });

  it('does not re-deliver task notifications removed by conversation undo without wait suppression', async () => {
    await setup({}, installControlledTask);
    const undo = ctx.get(IAgentConversationUndoService);
    const tasks = ctx.get(IAgentTaskService);
    ctx.appendTurnExchange('u1', 'a1');

    const controlledA = await startControlledTaskInLoop(ctx, model(), { description: 'task A' });
    const controlledB = await startControlledTaskInLoop(ctx, model(), { description: 'task B' });
    const controlledC = await startControlledTaskInLoop(ctx, model(), { description: 'task C' });
    const taskA = controlledA.handler.taskId;
    const taskB = controlledB.handler.taskId;
    const taskC = controlledC.handler.taskId;

    const taskOutputs = ctx.get(IAgentTaskOutputService);
    const createCompletion = taskOutputs.createCompletion.bind(taskOutputs);
    const pair = new Set([taskA, taskB]);
    const prepared = new Set<string>();
    let releasePair!: () => void;
    const pairReady = new Promise<void>((resolve) => {
      releasePair = resolve;
    });
    const completionSpy = vi.spyOn(taskOutputs, 'createCompletion').mockImplementation(async (info, toolCallId, snapshot) => {
      const message = await createCompletion(info, toolCallId, snapshot);
      if (!pair.has(info.taskId)) return message;
      prepared.add(info.taskId);
      await pairReady;
      return message;
    });

    model().script(say('completion ack'));
    try {
      controlledA.resolve('a\n');
      controlledB.resolve('b\n');
      await tasks.wait(taskA, 1000);
      await tasks.wait(taskB, 1000);
      await vi.waitFor(() => {
        expect(prepared.size).toBe(2);
      });
    } finally {
      releasePair();
      completionSpy.mockRestore();
    }
    await ctx.get(IAgentLoopService).settled();
    const deliveredBeforeUndo = ctx.context.messages().filter((message) => message.attributes?.origin?.kind === 'task');
    expect(deliveredBeforeUndo.map((message) => {
                                     const origin = message.attributes?.origin;
                                     return origin?.kind === 'task' ? (origin as Extract<PromptOrigin, { kind: 'task' }>).taskId : undefined;
                                   }).toSorted()).toEqual(
      [taskA, taskB].toSorted(),
    );

    model().script(say('task C ack'));
    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    const resetting = undo.undo(1);
    controlledC.resolve('c\n');
    await resetting;
    await tasks.wait(taskC, 1000);

    await vi.waitFor(() => {
      const delivered = ctx.context.messages().filter((message) => message.attributes?.origin?.kind === 'task');
      expect(delivered.map((message) => {
                             const origin = message.attributes?.origin;
                             return origin?.kind === 'task' ? (origin as Extract<PromptOrigin, { kind: 'task' }>).taskId : undefined;
                           })).toEqual([taskC]);
    });
    await ctx.get(IAgentLoopService).settled();
  });

  it('registers a participant that late-attaches inside the undo rerun window', async () => {
    await setup();
    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      const dispatcher = ctx.dispatcher;
      const box: { todos: readonly TodoItem[] } = { todos: [] };
      const folded: TodoItem[][] = [];
      const participant: DurableAgentRuntimeParticipant<{ todos: readonly TodoItem[] }> = {
        id: 'runtime.test.rerun-late',
        events: [ToolsUpdateStore],
        undoable: true,
        transition: (draft, event) => {
          if (event instanceof ToolsUpdateStore && event.key === 'todo') {
            const value = event.value as TodoItem[];
            draft.todos = value;
            folded.push(value);
          }
        },
        getState: () => box,
        commit: (next) => {
          box.todos = next.todos;
        },
      };
      const update = (title: string) =>
        new ToolsUpdateStore({ agentId: 'main', key: 'todo', value: [{ title, status: 'pending' }] });
      await dispatcher.dispatch(update('kept'));
      ctx.appendTurnExchange('u1', 'a1');
      await dispatcher.dispatch(update('doomed'));

      let lateAttach: IDisposable | undefined;
      let liveDispatch: Promise<void> | undefined;
      const originalRestore = dispatcher.restore.bind(dispatcher);
      const restoreSpy = vi.spyOn(dispatcher, 'restore').mockImplementation(async () => {
        const restored = originalRestore();
        lateAttach = dispatcher.attach(participant);
        liveDispatch = dispatcher.dispatch(update('live'));
        await restored;
      });
      try {
        await ctx.get(IAgentConversationUndoService).undo(1);

        expect(lateAttach).toBeDefined();
        await liveDispatch;
        expect(folded).toEqual([
          [{ title: 'kept', status: 'pending' }],
          [{ title: 'live', status: 'pending' }],
        ]);
        expect(box.todos).toEqual([{ title: 'live', status: 'pending' }]);

        await dispatcher.dispatch(update('after'));
        expect(box.todos).toEqual([{ title: 'after', status: 'pending' }]);
        expect(ctx.get(IAgentTodoService).get()).toEqual([{ title: 'after', status: 'pending' }]);
        expect(
          unexpected.filter((error) => String((error as Error)?.message).includes('late-attached')),
        ).toEqual([]);
      } finally {
        restoreSpy.mockRestore();
      }
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('recovers the undo when the rerun restore fails transiently', async () => {
    await setup();
    ctx.appendTurnExchange('u1', 'a1');
    const wire = ctx.get(IWireService);
    const originalFlush = wire.flush.bind(wire);
    const failure = new Error('transient storage failure');
    let flushCalls = 0;
    const flush = vi.spyOn(wire, 'flush').mockImplementation(async () => {
      flushCalls += 1;
      if (flushCalls === 2) throw failure;
      await originalFlush();
    });

    try {
      await expect(ctx.get(IAgentConversationUndoService).undo(1)).resolves.toBe(1);

      expect(ctx.context.messages()).toEqual([]);
      expect(ctx.dispatcher.restorePhase).toBe('ready');
      const persisted = await ctx.persistedWireRecords();
      expect(persisted.filter((record) => record.type === 'agent.switched')).toHaveLength(1);
      expect(records.filter((record) => record.event === 'conversation_undo')).toHaveLength(1);
    } finally {
      flush.mockRestore();
    }
  });

  it('keeps terminal state equivalent across a legacy record-level downgrade round trip, and documents the orphan-edge crash window', async () => {
    records = [];
    const persistence = new InMemoryWireRecordPersistence();
    ctx = await openTestAgent(
      { persistence },
      telemetryServices(recordingTelemetry(records)),
      execEnvServices({ hostFs: createFakeHostFs({ mkdir: async () => {} }) }),
    );
    ctx.get(IAgentLoopService);
    await ctx.restorePersisted();

    ctx.appendTurnExchange('u1', 'a1');
    await ctx.dispatcher.dispatch(
      new ToolsUpdateStore({ agentId: 'main', key: 'todo', value: [{ title: 'kept', status: 'pending' }] }),
    );
    ctx.appendTurnExchange('u2', 'a2');
    await ctx.dispatcher.dispatch(
      new ToolsUpdateStore({ agentId: 'main', key: 'todo', value: [{ title: 'doomed', status: 'pending' }] }),
    );
    ctx.get(IWireService).append({
      type: 'human.agent.turn.ended',
      kind: 'event',
      turnId: 0,
      outcome: 'done',
      time: 100,
    });
    await ctx.get(IAgentConversationUndoService).undo(1);

    expect(ctx.context.messages().map(messageText)).toEqual(['user:u1', 'assistant:a1']);
    expect(ctx.get(IAgentTodoService).get().map((item) => item.title)).toEqual(['kept']);
    const afterNew = await ctx.persistedWireRecords();
    const legacyAfterNew = legacyWireFold(afterNew);
    expect(legacyAfterNew.context).toEqual(['user:u1', 'assistant:a1']);
    expect(legacyAfterNew.todo).toEqual(['kept']);
    expect(legacyAfterNew.skippedUnknownTypes).toEqual(['human.agent.turn.ended', 'agent.switched']);

    persistence.records.push(
      {
        type: 'turn.prompt',
        agentId: 'main',
        input: [{ type: 'text', text: 'u3' }],
        origin: { kind: 'user' },
        promptId: 'u3',
        trigger: 'normal',
        time: 199,
      },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'u3' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
        time: 200,
      },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: { role: 'assistant', content: [{ type: 'text', text: 'a3' }], toolCalls: [] },
        time: 201,
      },
      { type: 'context.undo', agentId: 'main', count: 1, time: 202 },
    );
    const finalRecords = [...persistence.records];
    const legacyFinal = legacyWireFold(finalRecords);
    expect(legacyFinal.context).toEqual(['user:u1', 'assistant:a1']);
    expect(legacyFinal.todo).toEqual(['kept']);
    expect(legacyFinal.skippedUnknownTypes).toEqual(['human.agent.turn.ended', 'agent.switched']);

    const reopened = createTestAgent(
      { autoConfigure: false, persistence: new InMemoryWireRecordPersistence(finalRecords) },
      telemetryServices(recordingTelemetry([])),
      execEnvServices({ hostFs: createFakeHostFs({ mkdir: async () => {} }) }),
    );
    try {
      await reopened.restorePersisted();
      expect(reopened.context.messages().map(messageText)).toEqual(legacyFinal.context);
      expect(reopened.get(IAgentTodoService).get().map((item) => item.title)).toEqual(
        legacyFinal.todo,
      );
    } finally {
      await reopened.dispose();
    }
    await ctx.dispose();

    const orphanRecords: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'u1' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
        time: 1,
      },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] },
        time: 2,
      },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'u2' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
        time: 3,
      },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: { role: 'assistant', content: [{ type: 'text', text: 'a2' }], toolCalls: [] },
        time: 4,
      },
      {
        type: 'agent.switched',
        agentId: 'main',
        branch: 'b1',
        reason: 'undo',
        base: { branch: 'main', line: 3 },
        turns: 1,
        legacyUndoLine: 7,
        time: 5,
      },
    ];
    const legacyOrphan = legacyWireFold(orphanRecords);
    expect(legacyOrphan.context).toEqual(['user:u1', 'assistant:a1', 'user:u2', 'assistant:a2']);
    expect(legacyOrphan.skippedUnknownTypes).toEqual(['agent.switched']);

    ctx = createTestAgent(
      { autoConfigure: false, persistence: new InMemoryWireRecordPersistence(orphanRecords) },
      telemetryServices(recordingTelemetry([])),
      execEnvServices({ hostFs: createFakeHostFs({ mkdir: async () => {} }) }),
    );
    await ctx.restorePersisted();
    expect(ctx.context.messages().map(messageText)).toEqual(['user:u1', 'assistant:a1']);
  });
});

function messageText(message: ContextMessage): string {
  return `${message.role}:${message.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')}`;
}

describe('isUndoAnchorTurnPrompt', () => {
  it('skips empty wake-ups while keeping attachment-only and text prompts as anchors', () => {
    const image = { type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } } as const;
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'user' }, trigger: 'notify', promptId: 'p-wake', input: [] })).toBe(false);
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'user' }, input: [] })).toBe(false);
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'user' }, trigger: 'normal', promptId: 'p-empty', input: [] })).toBe(true);
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'user' }, trigger: 'continue', promptId: 'p-c', input: [{ type: 'text', text: 'go on' }] })).toBe(false);
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'user' }, trigger: 'normal', promptId: 'p-image', input: [image] })).toBe(true);
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'user' }, trigger: 'normal', promptId: 'p-text', input: [{ type: 'text', text: 'hello' }] })).toBe(true);
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'skill_activation', trigger: 'user-slash' }, promptId: 'p-skill', input: [{ type: 'text', text: 'run' }] })).toBe(true);
    expect(isUndoAnchorTurnPrompt({ origin: { kind: 'system_trigger' }, promptId: 'p-cont', input: [{ type: 'text', text: 'continue' }] })).toBe(false);
  });
});

function legacyWireFold(records: readonly WireRecord[]): {
  readonly context: readonly string[];
  readonly todo: readonly string[];
  readonly skippedUnknownTypes: readonly string[];
} {
  const transcript: ContextMessage[] = [];
  const turnStarts: number[] = [];
  const todoCheckpoints: string[][] = [];
  let todo: string[] = [];
  const skippedUnknownTypes: string[] = [];
  let clearFloor = 0;
  const applyUndo = (count: number): void => {
    const targetIndex = turnStarts.length - count;
    const cutIndex = turnStarts[targetIndex];
    if (cutIndex === undefined) return;
    transcript.splice(cutIndex);
    turnStarts.length = targetIndex;
    const target = todoCheckpoints[targetIndex];
    if (target === undefined) return;
    todo = [...target];
    todoCheckpoints.length = targetIndex;
  };
  for (const record of records) {
    switch (record.type) {
      case 'metadata':
        break;
      case 'turn.prompt': {
        if (!isUndoAnchorTurnPrompt(record as unknown as TurnPromptRecord)) break;
        let cutIndex = transcript.length;
        const promptId = record['promptId'];
        while (cutIndex > clearFloor) {
          const origin = transcript[cutIndex - 1]!.origin;
          if (origin?.kind !== 'injection' || origin.ownerPromptId !== promptId) break;
          cutIndex--;
        }
        turnStarts.push(cutIndex);
        todoCheckpoints.push([...todo]);
        break;
      }
      case 'context.append_message': {
        transcript.push(record['message'] as ContextMessage);
        break;
      }
      case 'context.undo': {
        const count = record['count'];
        if (typeof count === 'number') applyUndo(count);
        break;
      }
      case 'context.clear':
        clearFloor = transcript.length;
        turnStarts.length = 0;
        todoCheckpoints.length = 0;
        break;
      case 'tools.update_store': {
        if (record['key'] === 'todo') {
          todo = (record['value'] as { title: string }[]).map((item) => item.title);
        }
        break;
      }
      case 'context.undone':
        break;
      default:
        if (record.type.startsWith('agent.') || record.type.startsWith('human.')) {
          skippedUnknownTypes.push(record.type);
        }
        break;
    }
  }
  return {
    context: transcript.slice(clearFloor).map(messageText),
    todo,
    skippedUnknownTypes,
  };
}

describe('AgentLoopService disposing hold guard', () => {
  const model = useTestkitModel();

  it('rejects undo and manual compaction once loop close begins during startup', async () => {
    const mcpReady = deferred();
    const mcpWaitStarted = deferred();
    const ctx = await openTestAgent(
      { autoStart: false },
      sessionService(ISessionMcpHandle, {
        _serviceBrand: undefined,
        get ready() {
          mcpWaitStarted.resolve();
          return mcpReady.promise;
        },
        connectionManager: new McpConnectionManager(),
      }),
      { model: model() },
    );
    const loop = ctx.get(IAgentLoopService);
    await ctx.dispatcher.restore();
    loop.replaceHistory([
      { role: 'user', content: [{ type: 'text', text: 'kept' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }], toolCalls: [] },
    ], 'fork');
    const starting = loop.ready();
    await mcpWaitStarted.promise;
    const closing = loop.close();
    try {
      expect(() => loop.tryAcquireHold('quiescence')).toThrow(/disposed/i);
      await expect(ctx.get(IAgentConversationUndoService).undo(1)).rejects.toThrow(/disposed/i);
      expect(() => ctx.get(IAgentFullCompactionService).begin({ source: 'manual' })).toThrow(/disposed/i);
      expect(model().requests()).toHaveLength(0);
    } finally {
      mcpReady.resolve();
      await starting;
      await closing;
      await ctx.dispose();
    }
  });
});
