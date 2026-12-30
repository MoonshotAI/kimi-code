import { describe, expect, it, vi } from 'vitest';
import {
  ensureMainAgent,
  getLiveSessionById,
  IAgentLifecycleService,
  IEventBus,
  IProjectService,
  resumeSessionById,
  type AgentLoopBusEvent,
} from '@moonshot-ai/agent-core-v2';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { IAgentLoopService } from '@moonshot-ai/agent-core-v2/agent/loop/loop';
import { ContextAppendMessage } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextFoldEvents';
import { IConfigService } from '@moonshot-ai/agent-core-v2/app/config/config';
import { ISessionEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import { EventBusService } from '@moonshot-ai/agent-core-v2/app/event/eventBusService';
import { removeDirectory, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';

import { defineKlientConformance } from './helpers/conformance.js';
import { createKlient } from '../src/transports/memory/index.js';
import { createMemoryDispatcher, wireClone } from '../src/transports/memory/dispatcher.js';
import { RPCError } from '../src/core/errors.js';
import { makeEngine } from './helpers/engine.js';

defineKlientConformance('memory', async () => {
  const { homeDir, app } = await makeEngine();
  const klient = createKlient({ scope: app });
  const dispatcher = createMemoryDispatcher(app);
  return {
    klient,
    app,
    call: dispatcher.call,
    stream: dispatcher.stream,
    listen: dispatcher.listen,
    cleanup: async () => {
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    },
  };
});

describe('memory dispatcher specifics', () => {
  it('passes canonical loop frames and core turn facts through without v1 turn projection', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    const created = await dispatcher.call({}, 'sessionManager', 'create', [{ workDir: process.cwd() }]) as { id: string };
    const sessionId = created.id;
    await resumeSessionById(app.accessor, sessionId);
    const session = getLiveSessionById(app.accessor, sessionId);
    if (session === undefined) throw new Error('expected live session');
    await ensureMainAgent(session);
    const main = session.accessor.get(IAgentLifecycleService).handleOf('main');
    if (main === undefined) throw new Error('expected main agent');
    const sessionBus = session.accessor.get(ISessionEventBus) as EventBusService;
    const baselineListeners = sessionBus.listenerCounts().perAgent['main'] ?? 0;
    const events: Array<Record<string, unknown>> = [];
    const sub = dispatcher.listen({ sessionId, agentId: 'main' }, { kind: 'stream', name: 'events' }, (event) => {
      events.push(event as Record<string, unknown>);
    });
    try {
      await vi.waitFor(() => {
        expect(sessionBus.listenerCounts().perAgent['main'] ?? 0).toBeGreaterThan(baselineListeners);
      }, { timeout: 10_000 });
      const bus = main.accessor.get(IEventBus);
      const emit = (event: LoopEmitted, time = 1_700_000_000_000) => {
        bus.publish({ ...event, agentId: 'main', time });
      };
      emit({
        type: 'turn.resumed',
        turnId: 3,
        step: 2,
        trigger: 'normal',
        origin: { kind: 'system_trigger', name: 'stop_hook' } as unknown as Extract<LoopEmitted, { type: 'turn.resumed' }>['origin'],
        promptIds: [],
      });
      emit({ type: 'turn.ended', turnId: 3, outcome: { type: 'done' }, promptIds: ['p-resume'] });
      emit({ type: 'turn.started', turnId: 4, trigger: 'normal', startBlocked: true, promptIds: ['p-block'] });
      emit({
        type: 'turn.ended',
        turnId: 4,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'no' } },
      });
      await vi.waitFor(() => {
        expect(events.some((event) => String(event['type']).startsWith('agent.loop'))).toBe(false);
        const loopEvents = events.filter(
          (event) => event['type'] === 'turn.resumed' || event['type'] === 'turn.started' || event['type'] === 'turn.ended',
        );
        expect(loopEvents).toHaveLength(4);
        for (const frame of loopEvents) {
          expect(frame['agentId']).toBe('main');
          expect(typeof frame['time']).toBe('number');
          expect(frame).not.toHaveProperty('event');
          expect(frame).not.toHaveProperty('turn');
        }
        expect(loopEvents[0]).toMatchObject({
          type: 'turn.resumed',
          agentId: 'main',
          turnId: 3,
          origin: { kind: 'system_trigger', name: 'stop_hook' },
        });
        expect(loopEvents[3]).toMatchObject({
          type: 'turn.ended',
          agentId: 'main',
          turnId: 4,
          outcome: { type: 'blocked' },
        });
      }, { timeout: 10_000 });
    } finally {
      sub.dispose();
      app.dispose();
      await removeDirectory(homeDir);
    }
  });
  it('forwards flat prompt.canceled directly without synthesizing prompt.aborted or re-publishing to the bus', async () => {
    const { homeDir, app } = await makeEngine();
    const klient = createKlient({ scope: app });
    try {
      const created = await klient.global.sessions.create({ workDir: process.cwd() });
      const session = getLiveSessionById(app.accessor, created.id);
      if (session === undefined) throw new Error('expected live session');
      await ensureMainAgent(session);
      const main = session.accessor.get(IAgentLifecycleService).handleOf('main');
      if (main === undefined) throw new Error('expected main agent');
      const sessionBus = session.accessor.get(ISessionEventBus) as EventBusService;
      const baselineListeners = sessionBus.listenerCounts().perAgent['main'] ?? 0;
      const busTypes: string[] = [];
      const clientTypes: string[] = [];
      const frames: Array<Record<string, unknown>> = [];
      const errors: Error[] = [];
      const agent = klient.session(created.id).agent('main');
      const busSub = sessionBus.subscribe((event) => busTypes.push(event.type));
      const subs = [
        agent.events.onError((error) => errors.push(error)),
        agent.events.on('prompt.canceled', (event) => {
          clientTypes.push(event.type);
          frames.push(event as unknown as Record<string, unknown>);
        }),
      ];
      try {
        await vi.waitFor(() => {
          expect(sessionBus.listenerCounts().perAgent['main'] ?? 0).toBeGreaterThan(baselineListeners);
        }, { timeout: 10_000 });
        const stamp = 1_700_000_000_123;
        const frame: AgentLoopBusEvent = {
          type: 'prompt.canceled',
          agentId: 'main',
          time: stamp,
          promptId: 'p-cancel',
          canceled: true,
        };
        main.accessor.get(IEventBus).publish(frame);
        expect(clientTypes).toEqual(['prompt.canceled']);
        expect(frames).toEqual([{
          type: 'prompt.canceled',
          agentId: 'main',
          time: stamp,
          promptId: 'p-cancel',
          canceled: true,
        }]);
        expect(busTypes).toEqual(['prompt.canceled']);
        expect(errors).toEqual([]);
      } finally {
        for (const sub of subs) sub.dispose();
        busSub.dispose();
      }
    } finally {
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    }
  });

  it('rejects unknown services and methods with RPCError(40001)', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    await expect(dispatcher.call({}, 'noSuchService', 'get', [])).rejects.toMatchObject({
      name: 'RPCError',
      code: 40001,
    });
    await expect(dispatcher.call({}, 'sessionIndex', 'noSuchMethod', [])).rejects.toMatchObject({
      name: 'RPCError',
      code: 40001,
    });
    await expect(dispatcher.call({}, 'modelService', 'listModels', [])).rejects.toMatchObject({
      name: 'RPCError',
      code: 40001,
    });
    app.dispose();
    await removeDirectory(homeDir);
  });

  it('reads non-function members as properties', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    await expect(dispatcher.call({}, 'bootstrapService', 'platform', [])).resolves.toBe(
      process.platform,
    );
    app.dispose();
    await removeDirectory(homeDir);
  });

  it('rejects session/agent scopes for now', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    await expect(
      dispatcher.call({ sessionId: 's1' }, 'sessionIndex', 'list', [{}]),
    ).rejects.toBeInstanceOf(RPCError);
    app.dispose();
    await removeDirectory(homeDir);
  });

  it('hands over what a JSON round trip would give', () => {
    const value = {
      text: 'caf\u00e9 \ud83d\ude00 \ud800',
      numbers: [1.5, -0, Number.NaN, Number.POSITIVE_INFINITY],
      dropped: undefined,
      method: () => 1,
      gaps: [undefined, null, () => 1],
      date: new Date(0),
      keyed: { toJSON: (key: string) => `at ${key}` },
      hidden: { toJSON: () => undefined },
      bytes: new Uint8Array([1, 2]),
      buffer: Buffer.from('ok'),
      map: new Map([['a', 1]]),
      error: Object.assign(new Error('no'), { code: 'x' }),
      args: JSON.parse('{"__proto__":{"admin":true},"constructor":1}') as unknown,
      bare: Object.assign(Object.create(null) as object, { a: 1 }),
      instance: new (class { readonly own = 1; get inherited() { return 2; } })(),
    };

    const cloned = wireClone(value);

    expect(cloned).toStrictEqual({
      ...JSON.parse(JSON.stringify(value)),
      error: { name: 'Error', code: 'x', message: 'no' },
    });
    expect(Object.is(cloned.numbers[1], 0)).toBe(true);
    expect(wireClone(undefined)).toBeUndefined();
    expect(() => wireClone({ id: 1n })).toThrow(TypeError);
  });

  it('hands over a history too long for one string', () => {
    const image = 'A'.repeat(64 * 1024 * 1024);
    const history = Array.from({ length: 9 }, (_, index) => ({ id: index, content: [{ type: 'image_url', imageUrl: { url: image } }] }));

    const cloned = wireClone(history);
    cloned[0]!.content.length = 0;

    expect(cloned.map((message) => message.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(cloned[8]!.content[0]!.imageUrl.url).toHaveLength(image.length);
    expect(history[0]!.content).toHaveLength(1);
  });

  it('delivers wire-cloned payloads including observable turn prompts', async () => {
    const { homeDir, app } = await makeEngine();
    const klient = createKlient({ scope: app, validate: false });
    try {
      const list = await klient.global.workspaces.list();
      (list as unknown[]).push({ id: 'polluted' });
      const again = await klient.global.workspaces.list();
      expect(again.some((w) => w.id === 'polluted')).toBe(false);

      const created = await klient.global.sessions.create({ workDir: process.cwd() });
      const session = getLiveSessionById(app.accessor, created.id);
      if (session === undefined) throw new Error('expected live session');
      await ensureMainAgent(session);
      const main = session.accessor.get(IAgentLifecycleService).handleOf('main');
      if (main === undefined) throw new Error('expected main agent');
      const seen: unknown[] = [];
      const direct: unknown[] = [];
      session.accessor.get(ISessionEventBus).subscribe((event) => direct.push(event));
      createMemoryDispatcher(app).listen(
        { sessionId: created.id, agentId: 'main' },
        { kind: 'stream', name: 'events' },
        (event) => seen.push(event),
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      main.accessor.get(IEventBus).publish(new ContextAppendMessage({
        agentId: 'main',
        message: {
          role: 'user',
          content: [{ type: 'text', text: '<notification>internal only</notification>' }],
          origin: { kind: 'task', taskId: 'task_1', status: 'completed', notificationId: 'task:task_1:completed' },
        },
      }));
      await vi.waitFor(() => {
        expect(direct).toHaveLength(1);
      }, { timeout: 10_000 });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        type: 'context.append_message',
        message: { content: [{ type: 'text', text: '<notification>internal only</notification>' }] },
      });
    } finally {
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    }
  });

  it('round-trips clientKind and visibility across workspaces, sessions, and session metadata', async () => {
    const { homeDir, app } = await makeEngine('klient-test-surface-', 'vscode');
    const klient = createKlient({ scope: app });
    try {
      const created = await klient.global.sessions.create({ workDir: homeDir });
      const expected = { clientKind: 'vscode', visibility: ['vscode'] };
      expect(created).toMatchObject(expected);

      const summary = await klient.global.sessions.get(created.id);
      expect(summary).toMatchObject(expected);

      await klient.session(created.id).update({ title: 'renamed' });
      expect(await klient.session(created.id).get()).toMatchObject({ title: 'renamed', ...expected });

      const workspace = await klient.global.workspaces.get(summary!.projectId);
      expect(workspace).toMatchObject(expected);

      await app.accessor.get(IProjectService).addVisibleClients(workspace!.id, ['desktop']);
      expect(await klient.global.workspaces.get(workspace!.id)).toMatchObject({
        clientKind: 'vscode',
        visibility: ['vscode', 'desktop'],
      });
    } finally {
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    }
  });

  it('does not respond to interactions owned by another session', async () => {
    const { homeDir, app } = await makeEngine();
    const klient = createKlient({ scope: app });
    const dispatcher = createMemoryDispatcher(app);
    const first = await klient.global.sessions.create({ workDir: process.cwd() });
    const second = await klient.global.sessions.create({ workDir: process.cwd() });
    try {
      const parked = (await dispatcher.call({ sessionId: first.id }, 'sessionInteractionService', 'enqueue', [
        {
          kind: 'approval',
          payload: {
            toolName: 'Bash',
            action: 'run',
            display: { kind: 'command', command: 'ls' },
          },
        },
      ])) as { id: string };

      await dispatcher.call({ sessionId: second.id }, 'sessionInteractionService', 'respond', [
        parked.id,
        { decision: 'approved' },
      ]);
      const pendingAfterCross = (await dispatcher.call(
        { sessionId: first.id },
        'sessionInteractionService',
        'listPending',
        ['approval'],
      )) as readonly { id: string }[];
      expect(pendingAfterCross.map((i) => i.id)).toEqual([parked.id]);

      await dispatcher.call({ sessionId: first.id }, 'sessionInteractionService', 'respond', [
        parked.id,
        { decision: 'approved' },
      ]);
      const pendingAfterOwn = (await dispatcher.call(
        { sessionId: first.id },
        'sessionInteractionService',
        'listPending',
        ['approval'],
      )) as readonly { id: string }[];
      expect(pendingAfterOwn).toEqual([]);
    } finally {
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    }
  });

  it('waits for MCP startup instead of rejecting a rejectIfBusy first prompt as busy', async () => {
    const { homeDir, app } = await makeEngine();
    await app.accessor.get(IConfigService).set('mcp', { startupWaitMs: 30_000 });
    let releaseMcp!: () => void;
    const mcpGate = new Promise<void>((resolve) => { releaseMcp = resolve; });
    let markInitSeen!: () => void;
    const initSeen = new Promise<void>((resolve) => { markInitSeen = resolve; });
    const mcp = await startFakeMcpHttpServer({
      name: 'slow',
      tools: [{ name: 'echo', description: 'Echo', inputSchema: { properties: {} }, reply: 'ok' }],
      intercept: async (request) => {
        if (!request.rpcMethods.includes('initialize')) return undefined;
        markInitSeen();
        await mcpGate;
        return undefined;
      },
    });
    const klient = createKlient({ scope: app, validate: false });
    let sessionId: string | undefined;
    let releaseTurn: (() => void) | undefined;
    let hold: { dispose(): void } | undefined;
    try {
      const created = await klient.global.sessions.create({
        workDir: homeDir,
        mcpServers: { slow: { transport: 'http', url: mcp.url } },
      });
      sessionId = created.id;
      const session = getLiveSessionById(app.accessor, created.id);
      if (session === undefined) throw new Error('expected live session');
      await ensureMainAgent(session);
      await initSeen;

      const main = session.accessor.get(IAgentLifecycleService).handleOf('main');
      if (main === undefined) throw new Error('expected main agent');
      const loop = main.accessor.get(IAgentLoopService);
      expect(loop.canDispatchImmediately()).toBe(false);
      const turnGate = new Promise<void>((resolve) => { releaseTurn = resolve; });
      hold = loop.addLoopHook({
        id: 'hold-mcp-startup-first-prompt',
        point: 'turn.starting',
        hook: () => turnGate,
      });
      const readySpy = vi.spyOn(loop, 'ready');
      const submitSpy = vi.spyOn(loop, 'submit');
      readySpy.mockClear();

      let early: { readonly status: 'resolved'; readonly value: unknown } | { readonly status: 'rejected'; readonly error: unknown } | undefined;
      const promptPromise = klient.session(created.id).agent('main').prompt({
        input: [{ type: 'text', text: 'first prompt during MCP startup' }],
        promptId: 'p-first',
        rejectIfBusy: true,
      });
      void promptPromise.then(
        (value) => { early = { status: 'resolved', value }; },
        (error: unknown) => { early = { status: 'rejected', error }; },
      );
      await vi.waitFor(() => {
        expect(readySpy.mock.calls.length > 0 || early !== undefined).toBe(true);
      }, { timeout: 10_000 });
      expect(early).toBeUndefined();
      expect(submitSpy).not.toHaveBeenCalled();

      releaseMcp();
      await expect(promptPromise).resolves.toEqual({
        prompt_id: 'p-first',
        submitted: true,
        accepted_as: 'turn',
      });
      expect(submitSpy).toHaveBeenCalledTimes(1);
    } finally {
      hold?.dispose();
      releaseTurn?.();
      vi.restoreAllMocks();
      releaseMcp();
      if (sessionId !== undefined) await klient.session(sessionId).close();
      await mcp.close();
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    }
  });
});
