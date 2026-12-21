import { describe, expect, it, vi } from 'vitest';
import {
  ensureMainAgent,
  getLiveSessionById,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentTaskLifecycleBridge,
  IAgentToolExecutorService,
  IEventBus,
  IProjectService,
} from '@moonshot-ai/agent-core-v2';
import { TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { ISessionEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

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
    cleanup: async () => {
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    },
  };
});

describe('memory dispatcher specifics', () => {
  it('starts session MCP when listing servers without opening the agent loop', async () => {
    const { homeDir, app } = await makeEngine();
    const klient = createKlient({ scope: app, validate: false });
    try {
      const created = await klient.global.sessions.create({
        workDir: process.cwd(),
        mcpServers: { unreachable: { transport: 'http', url: 'http://127.0.0.1:1/mcp' } },
      });
      const session = getLiveSessionById(app.accessor, created.id);
      if (session === undefined) throw new Error('expected live session');
      const servers = await klient.session(created.id).agent('main').getMcpServers();
      expect(servers).toEqual([
        expect.objectContaining({ name: 'unreachable', transport: 'http' }),
      ]);
      const main = session.accessor.get(IAgentLifecycleService).handleOf('main');
      if (main === undefined) throw new Error('expected main agent');
      expect(main.accessor.get(IAgentLoopService).opened).toBe(false);
    } finally {
      await klient.close();
      app.dispose();
      await removeDirectory(homeDir);
    }
  });

  it('opens the agent before running a shell command and delivers backgrounded notifications', async () => {
    const { homeDir, app } = await makeEngine();
    const klient = createKlient({ scope: app, validate: false });
    try {
      const created = await klient.global.sessions.create({ workDir: process.cwd() });
      const session = getLiveSessionById(app.accessor, created.id);
      if (session === undefined) throw new Error('expected live session');
      const lifecycle = session.accessor.get(IAgentLifecycleService);
      const agent = klient.session(created.id).agent('main');

      const foreground = await agent.runShellCommand({ command: 'echo outer-open-shell', commandId: 'cmd-fg' });
      expect(foreground.isError).toBe(false);
      expect(foreground.stdout).toContain('outer-open-shell');
      const main = lifecycle.handleOf('main');
      if (main === undefined) throw new Error('expected main agent');
      const loop = main.accessor.get(IAgentLoopService);
      expect(loop.opened).toBe(true);
      const contextText = JSON.stringify((await agent.getContext()).history);
      expect(contextText).toContain('echo outer-open-shell');
      expect(contextText).toContain('<bash-stdout>outer-open-shell');

      await lifecycle.remove(lifecycle.get('main')!);
      await lifecycle.create({ agentId: 'main' });
      const coldMain = lifecycle.handleOf('main')!;
      const coldLoop = coldMain.accessor.get(IAgentLoopService);
      expect(coldLoop.opened).toBe(false);
      const toolExecutor = coldMain.accessor.get(IAgentToolExecutorService);
      const execute = toolExecutor.executor.execute.bind(toolExecutor.executor);
      const executeSpy = vi.spyOn(toolExecutor.executor, 'execute').mockImplementation((call, context) => {
        const handler = execute(call, context);
        handler.detach?.('backgrounded by test');
        return handler;
      });
      const trackSpy = vi
        .spyOn(coldMain.accessor.get(IAgentTaskLifecycleBridge), 'trackDetachedTool')
        .mockImplementation(() => {});
      try {
        const backgrounded = await agent.runShellCommand({ command: 'echo detached-shell', commandId: 'cmd-bg' });
        expect(backgrounded).toMatchObject({ isError: false, backgrounded: true });
        expect(coldLoop.opened).toBe(true);
      } finally {
        trackSpy.mockRestore();
        executeSpy.mockRestore();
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
});
