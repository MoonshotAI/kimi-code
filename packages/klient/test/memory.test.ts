import { describe, expect, it } from 'bun:test';

import {
  ensureMainAgent,
  getLiveSessionById,
  IAgentLifecycleService,
  IEventBus,
  ISessionEventBus,
  TurnPrompt,
} from '@moonshot-ai/agent-core-v2';

import { RPCError } from '../src/core/errors.js';
import { createMemoryDispatcher, type ScopeLike } from '../src/transports/memory/dispatcher.js';
import { createKlient } from '../src/transports/memory/index.js';
import { defineKlientConformance } from './helpers/conformance.js';
import { cleanupEngine, makeEngine } from './helpers/engine.js';

defineKlientConformance('memory', async () => {
  const { homeDir, app } = await makeEngine();
  const klient = createKlient({ scope: app });
  return {
    klient,
    app,
    cleanup: async () => {
      await klient.close();
      await cleanupEngine({ homeDir, app });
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
    await cleanupEngine({ homeDir, app });
  });

  it('reads non-function members as properties', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    await expect(dispatcher.call({}, 'bootstrapService', 'platform', [])).resolves.toBe(
      process.platform,
    );
    await cleanupEngine({ homeDir, app });
  });

  // A26/F4: a `workspaceId` scope used to materialize the workspace instance
  // through `IWorkspaceInstanceManager` and then answer every service from the
  // ROOT app scope — the instance was dropped and the caller got root data or
  // `REQUEST_INVALID`, depending on the service. Refusing outright is the
  // documented contract: an engine `WorkspaceInstance` is not a `ScopeLike`.
  it('refuses a workspace-scoped call instead of answering from the root scope', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    try {
      await expect(
        dispatcher.call({ workspaceId: 'ws_x' }, 'workspaceService', 'list', []),
      ).rejects.toMatchObject({
        name: 'RPCError',
        code: 40001,
        message: 'workspace scope is not supported by the memory transport',
      });

      // The rejection is a scope verdict, not an unknown-method one: an
      // agent-scope-only service must report "not supported" as well.
      await expect(
        dispatcher.call({ workspaceId: 'ws_x' }, 'agentSkillService', 'list', []),
      ).rejects.toMatchObject({ code: 40001 });

      // A subscription under a workspace scope fails through `onError`, the
      // same shape the memory transport already uses for scope failures.
      const errors: Error[] = [];
      const sub = dispatcher.listen(
        { workspaceId: 'ws_x' },
        { kind: 'stream', name: 'events' },
        () => undefined,
        (error) => errors.push(error),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      sub.dispose();
      expect(errors).toHaveLength(1);
      expect(errors[0]?.message).toContain('workspace scope is not supported');

      // The workspace was never materialized, so no instance lingers either.
      const { IProjectInstanceManager } = await import('@moonshot-ai/agent-core-v2');
      expect(app.accessor.get(IProjectInstanceManager).get('ws_x')).toBeUndefined();
    } finally {
      await cleanupEngine({ homeDir, app });
    }
  });

  it('rejects session/agent scopes for now', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    await expect(
      dispatcher.call({ sessionId: 's1' }, 'sessionIndex', 'list', [{}]),
    ).rejects.toBeInstanceOf(RPCError);
    await cleanupEngine({ homeDir, app });
  });

  it('delivers wire-cloned payloads including observable turn prompts', async () => {
    const { homeDir, app } = await makeEngine();
    const klient = createKlient({ scope: app });
    try {
      const list = await klient.global.workspaces.list();
      // Mutating the result must not affect what a second call returns.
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
      main.accessor.get(IEventBus).publish(
        new TurnPrompt({
          agentId: 'main',
          turnId: 1,
          input: [{ type: 'text', text: '<notification>internal only</notification>' }],
          origin: {
            kind: 'task',
            taskId: 'task_1',
            status: 'completed',
            notificationId: 'task:task_1:completed',
          },
        }),
      );
      const deadline = Date.now() + 1_000;
      while (direct.length < 1 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(direct).toHaveLength(1);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        type: 'turn.prompt',
        turnId: 1,
        input: [{ type: 'text', text: '<notification>internal only</notification>' }],
      });
    } finally {
      await klient.close();
      await cleanupEngine({ homeDir, app });
    }
  });

  it('does not respond to interactions owned by another session', async () => {
    const { homeDir, app } = await makeEngine();
    const klient = createKlient({ scope: app });
    const dispatcher = createMemoryDispatcher(app);
    const first = await klient.global.sessions.create({ workDir: process.cwd() });
    const second = await klient.global.sessions.create({ workDir: process.cwd() });
    try {
      const parked = (await dispatcher.call(
        { sessionId: first.id },
        'sessionInteractionService',
        'enqueue',
        [
          {
            kind: 'approval',
            payload: {
              toolName: 'Bash',
              action: 'run',
              display: { kind: 'command', command: 'ls' },
            },
          },
        ],
      )) as { id: string };

      // A respond for an id owned by another session must be rejected, not
      // silently accepted: the caller has to be able to tell "approved" from
      // "nothing happened". It used to resolve successfully and leave the
      // interaction pending.
      await expect(
        dispatcher.call({ sessionId: second.id }, 'sessionInteractionService', 'respond', [
          parked.id,
          { decision: 'approved' },
        ]),
      ).rejects.toThrow(/not found/i);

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
      await cleanupEngine({ homeDir, app });
    }
  });

  it('rejects responding to an id that never existed', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    const klient = createKlient({ scope: app });
    const session = await klient.global.sessions.create({ workDir: process.cwd() });
    try {
      await expect(
        dispatcher.call({ sessionId: session.id }, 'sessionInteractionService', 'respond', [
          'no-such-interaction',
          { decision: 'approved' },
        ]),
      ).rejects.toMatchObject({ name: 'RPCError', code: 40404 });
    } finally {
      await klient.close();
      await cleanupEngine({ homeDir, app });
    }
  });

  it('rejects a second respond to an already-resolved interaction with 40902', async () => {
    const { homeDir, app } = await makeEngine();
    const dispatcher = createMemoryDispatcher(app);
    const klient = createKlient({ scope: app });
    const session = await klient.global.sessions.create({ workDir: process.cwd() });
    try {
      const parked = (await dispatcher.call(
        { sessionId: session.id },
        'sessionInteractionService',
        'enqueue',
        [
          {
            kind: 'approval',
            payload: {
              toolName: 'Bash',
              action: 'run',
              display: { kind: 'command', command: 'ls' },
            },
          },
        ],
      )) as { id: string };

      await dispatcher.call({ sessionId: session.id }, 'sessionInteractionService', 'respond', [
        parked.id,
        { decision: 'approved' },
      ]);

      // The second respond must surface a conflict, not silently succeed: it
      // used to resolve and leave the caller unable to tell "approved" from
      // "nothing happened".
      await expect(
        dispatcher.call({ sessionId: session.id }, 'sessionInteractionService', 'respond', [
          parked.id,
          { decision: 'approved' },
        ]),
      ).rejects.toMatchObject({ name: 'RPCError', code: 40902 });
    } finally {
      await klient.close();
      await cleanupEngine({ homeDir, app });
    }
  });

  it('forwards caller cancellation to the model stream producer', async () => {
    const seen: AbortSignal[] = [];
    const stub = {
      generate: (_id: string, _input: unknown, signal: AbortSignal, _params: unknown) => {
        seen.push(signal);
        return {
          [Symbol.asyncIterator]() {
            return {
              next: () => new Promise<IteratorResult<unknown>>(() => {}),
              return: () => Promise.resolve({ done: true as const, value: undefined }),
            };
          },
        };
      },
    };
    const root = { accessor: { get: () => stub } } as unknown as ScopeLike;
    const dispatcher = createMemoryDispatcher(root);
    const ac = new AbortController();
    const iterator = dispatcher.stream({}, 'modelResolver', 'generate', ['m1', {}, {}], {
      signal: ac.signal,
    })[Symbol.asyncIterator]();
    void iterator.next();
    for (let i = 0; i < 50 && seen.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]?.aborted).toBe(false);
    ac.abort();
    expect(seen[0]?.aborted).toBe(true);
  });

  it('skips wire-cloning calls and events when clonePayloads is false', async () => {
    const sharedObj = { nested: { ok: true } };
    const stub = {
      list: (arg: unknown) => arg,
    };
    const root = { accessor: { get: () => stub } } as unknown as ScopeLike;
    const noClone = createMemoryDispatcher(root, { clonePayloads: false });
    const sameRef = await noClone.call({}, 'workspaceService', 'list', [sharedObj]);
    expect(sameRef).toBe(sharedObj);

    const withClone = createMemoryDispatcher(root);
    const clonedRef = await withClone.call({}, 'workspaceService', 'list', [sharedObj]);
    expect(clonedRef).toEqual(sharedObj);
    expect(clonedRef).not.toBe(sharedObj);
  });
});
