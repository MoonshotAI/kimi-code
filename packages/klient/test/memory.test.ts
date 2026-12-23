import { describe, expect, it, vi } from 'vitest';
import {
  ensureMainAgent,
  getLiveSessionById,
  IAgentLifecycleService,
  IEventBus,
  IProjectService,
} from '@moonshot-ai/agent-core-v2';
import { IAgentLoopService } from '@moonshot-ai/agent-core-v2/agent/loop/loop';
import { TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { IConfigService } from '@moonshot-ai/agent-core-v2/app/config/config';
import { ISessionEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import { removeDirectory, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';

import { defineKlientConformance } from './helpers/conformance.js';
import { createKlient } from '../src/transports/memory/index.js';
import { createMemoryDispatcher } from '../src/transports/memory/dispatcher.js';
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
      main.accessor.get(IEventBus).publish(new TurnPrompt({
        agentId: 'main',
        turnId: 1,
        input: [{ type: 'text', text: '<notification>internal only</notification>' }],
        origin: { kind: 'task', taskId: 'task_1', status: 'completed', notificationId: 'task:task_1:completed' },
      }));
      await vi.waitFor(() => {
        expect(direct).toHaveLength(1);
      }, { timeout: 1000 });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        type: 'turn.prompt',
        turnId: 1,
        input: [{ type: 'text', text: '<notification>internal only</notification>' }],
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
      });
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
