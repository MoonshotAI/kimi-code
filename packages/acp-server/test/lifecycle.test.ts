import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDecorator, IOAuthToolkit, ISessionManager, ISessionMcpHandle, IProjectInstanceManager, SyncDescriptor } from '@moonshot-ai/agent-core-v2';
import { createFakeModel, say, type FakeModel } from '@moonshot-ai/testkit/model';
import type { SessionSummary } from '@moonshot-ai/klient';
import { fakeMcpServer } from '@moonshot-ai/testkit/fixtures';

import { filterSessionSummariesByCwd } from '../src/server';
import { createTestClient, type TestClient } from './_helpers/acpClient';
import { writeFakeModelConfig } from './_helpers/fakeModelConfig';

const STDIO_MCP_SERVER = fakeMcpServer('mock', {
  tools: [
    {
      name: 'echo',
      description: 'Echoes input text',
      inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] },
      reply: { text: { argument: 'text' } },
    },
  ],
});

/**
 * config.toml declaring one OAuth provider so `auth.summarize()` considers it;
 * the token itself lives in the seeded fake `IOAuthToolkit`.
 */
const OAUTH_PROVIDER_CONFIG = `[providers.test-oauth]
type = "kimi"
baseUrl = "http://localhost"

[providers.test-oauth.oauth]
storage = "file"
key = "test-key"
`;

/**
 * In-memory `IOAuthToolkit` stub: starts logged in, `logout()` clears the
 * token. Seeded at App scope so the real `OAuthService` / `AuthSummaryService`
 * chain runs against it.
 */
function createFakeOAuthToolkit(): {
  readonly seed: readonly [typeof IOAuthToolkit, IOAuthToolkit];
  hasToken(): boolean;
} {
  let token: string | undefined = 'fake-token';
  const fake = {
    login: () => Promise.reject(new Error('fakeOAuthToolkit: login not implemented')),
    logout: (providerName?: string) => {
      token = undefined;
      return Promise.resolve({ providerName: providerName ?? 'test-oauth' });
    },
    getCachedAccessToken: () => Promise.resolve(token),
    tokenProvider: () => {
      throw new Error('fakeOAuthToolkit: tokenProvider not implemented');
    },
    getManagedUsage: () => Promise.reject(new Error('fakeOAuthToolkit: not implemented')),
    getManagedUserInfo: () => Promise.reject(new Error('fakeOAuthToolkit: not implemented')),
  } as unknown as IOAuthToolkit;
  return { seed: [IOAuthToolkit, fake], hasToken: () => token !== undefined };
}

const RETRYABLE_RM = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES']);

/**
 * Remove a case's home directory. A workspace instance closed by the engine can
 * still hold handles inside it for a moment, which Windows reports as EBUSY long
 * before the recursive rm's own retries run out, so back off and try again.
 */
async function removeTempHome(home: string | undefined): Promise<void> {
  if (home === undefined) return;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(home, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === undefined || !RETRYABLE_RM.has(code)) throw error;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 25 * (attempt + 1));
      });
    }
  }
}

async function pollFor(
  probe: () => Promise<boolean>,
  expected: boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await probe()) === expected) return;
    if (Date.now() > deadline) {
      throw new Error(`pollFor timed out waiting for ${String(expected)}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
}

describe('acp-server session lifecycle', () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;
  let model: FakeModel | undefined;

  afterEach(async () => {
    if (client !== undefined) {
      await client.close();
      client = undefined;
    }
    if (model !== undefined) {
      const current = model;
      model = undefined;
      try {
        current.verify();
      } finally {
        await current.close();
      }
    }
    await removeTempHome(homeDir);
    homeDir = undefined;
  });

  async function boot(configToml?: string): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-lifecycle-'));
    if (configToml !== undefined) await writeFile(join(homeDir, 'config.toml'), configToml, 'utf-8');
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  /**
   * Read the session scope's MCP entries engine-side: workspace handler →
   * session lifecycle → the session's MCP handle (the overlay view when the
   * session was created/loaded with ephemeral `mcpServers`).
   */
  async function sessionMcpEntries(
    c: TestClient,
    sessionId: string,
  ): Promise<
    readonly { readonly name: string; readonly status: string; readonly error?: string }[]
  > {
    const warmup = await c.server.core.accessor
      .get(IProjectInstanceManager)
      .acquire({ root: homeDir! });
    warmup.dispose();
    const handle = c.server.core.accessor.get(ISessionManager).get(sessionId);
    expect(handle).toBeDefined();
    const mcp = handle!.accessor.get(ISessionMcpHandle);
    await mcp.ready;
    return mcp.connectionManager.list();
  }

  it('resolves close only after the engine has finished disposing its services', async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-lifecycle-'));
    const events: string[] = [];
    let releaseDispose!: () => void;
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    class SlowToDispose {
      declare readonly _serviceBrand: undefined;
      async dispose(): Promise<void> {
        events.push('dispose started');
        await disposeGate;
        events.push('dispose finished');
      }
    }
    const ISlowToDispose = createDecorator<SlowToDispose>('slowToDisposeAcpTestService');
    client = await createTestClient({
      homeDir,
      extraSeeds: [[ISlowToDispose, new SyncDescriptor(SlowToDispose)]],
    });
    client.server.core.accessor.get(ISlowToDispose);

    const closing = client.server.close().then(() => {
      events.push('close resolved');
    });
    try {
      for (let i = 0; i < 200 && !events.includes('dispose started'); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(events).toEqual(['dispose started']);
    } finally {
      releaseDispose();
    }
    await closing;
    expect(events).toEqual(['dispose started', 'dispose finished', 'close resolved']);
  }, 30_000);

  it('session/new creates a live session and session/list returns it', async () => {
    const c = await boot();
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
      sessionId: string;
    };
    expect(created.sessionId).toMatch(/^session_/);

    const listed = (await c.send('session/list', {})) as {
      sessions: { sessionId: string }[];
    };
    expect(listed.sessions.some((s) => s.sessionId === created.sessionId)).toBe(true);
  }, 30_000);

  it('session/resume on an unknown sessionId fails with invalid_params', async () => {
    const c = await boot();
    await expect(
      c.send('session/resume', { sessionId: 'does-not-exist', cwd: homeDir, mcpServers: [] }),
    ).rejects.toThrow();
  }, 30_000);

  it('session/load replays (empty) history and returns configOptions', async () => {
    const c = await boot();
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
      sessionId: string;
    };
    // Drain the available_commands_update pushed after new so the load
    // replay assertion only sees load-time notifications.
    await c.waitForSessionUpdate('available_commands_update', 10_000);
    const before = c.sessionUpdates().length;

    const loaded = (await c.send('session/load', {
      sessionId: created.sessionId,
      cwd: homeDir,
      mcpServers: [],
    })) as { configOptions?: unknown[] };
    expect(Array.isArray(loaded.configOptions)).toBe(true);
    // A brand-new session has no persisted history, so load must not emit
    // any user/agent/tool replay chunks (only the post-load commands push).
    const replayed = c
      .sessionUpdates()
      .slice(before)
      .map((m) => (m.params as { update?: { sessionUpdate?: string } }).update?.sessionUpdate)
      .filter((k) => k !== 'available_commands_update');
    expect(replayed).toEqual([]);
  }, 30_000);

  it('session/fork on an unknown sessionId fails with invalid_params', async () => {
    const c = await boot();
    await expect(
      c.send('session/fork', { sessionId: 'does-not-exist', cwd: homeDir, mcpServers: [] }),
    ).rejects.toThrow(/-32602/);
  }, 30_000);

  it('session/fork creates an independently promptable session carrying the source history', async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-fork-'));
    model = createFakeModel();
    await model.listen();
    await writeFakeModelConfig(homeDir, { baseUrl: model.origin, maxContextSize: 262144 });
    client = await createTestClient({ homeDir });
    const c = client;
    await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

    // One real turn on the source session so the fork has history to carry.
    model.script(say('first turn reply'));
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
      sessionId: string;
    };
    await c.waitForSessionUpdate('available_commands_update', 10_000);
    const sourceTurn = (await c.send('session/prompt', {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'hello from the source session' }],
    })) as { stopReason: string };
    expect(sourceTurn.stopReason).toBe('end_turn');

    const forked = (await c.send('session/fork', {
      sessionId: created.sessionId,
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string; configOptions?: unknown[]; modes?: unknown };
    expect(forked.sessionId).toMatch(/^session_/);
    expect(forked.sessionId).not.toBe(created.sessionId);
    // Same response surface as session/new.
    expect(Array.isArray(forked.configOptions)).toBe(true);
    expect(forked.modes).toBeDefined();

    // Both the source and the fork are listed.
    const listed = (await c.send('session/list', {})) as {
      sessions: { sessionId: string }[];
    };
    const ids = listed.sessions.map((s) => s.sessionId);
    expect(ids).toContain(created.sessionId);
    expect(ids).toContain(forked.sessionId);

    // The fork is wired for prompts like a session/new session.
    model.script(say('fork reply'));
    const forkTurn = (await c.send('session/prompt', {
      sessionId: forked.sessionId,
      prompt: [{ type: 'text', text: 'hello from the fork' }],
    })) as { stopReason: string };
    expect(forkTurn.stopReason).toBe('end_turn');

    // History carried over: loading the fork replays the source turn (and
    // the fork's own turn).
    const before = c.sessionUpdates().length;
    await c.send('session/load', {
      sessionId: forked.sessionId,
      cwd: homeDir,
      mcpServers: [],
    });
    const replayed = c
      .sessionUpdates()
      .slice(before)
      .map(
        (m) =>
          (m.params as { update?: { sessionUpdate?: string; content?: { text?: string } } }).update,
      );
    const userChunks = replayed
      .filter((u) => u?.sessionUpdate === 'user_message_chunk')
      .map((u) => u?.content?.text);
    const agentChunks = replayed
      .filter((u) => u?.sessionUpdate === 'agent_message_chunk')
      .map((u) => u?.content?.text);
    expect(userChunks).toContain('hello from the source session');
    expect(userChunks).toContain('hello from the fork');
    expect(agentChunks).toContain('first turn reply');
    expect(agentChunks).toContain('fork reply');
  }, 30_000);

  it('session/delete removes the session and a second delete reports invalid_params', async () => {
    const c = await boot();
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
      sessionId: string;
    };

    const deleted = await c.send('session/delete', { sessionId: created.sessionId });
    expect(deleted).toEqual({});
    // The local ACP session state is torn down with the engine session:
    // prompting the deleted id now hits the unknown-session branch.
    await expect(
      c.send('session/prompt', { sessionId: created.sessionId, prompt: [] }),
    ).rejects.toThrow(/-32602/);

    const listed = (await c.send('session/list', {})) as {
      sessions: { sessionId: string }[];
    };
    expect(listed.sessions.some((s) => s.sessionId === created.sessionId)).toBe(false);

    await expect(c.send('session/delete', { sessionId: created.sessionId })).rejects.toThrow(
      /-32602/,
    );
  }, 30_000);

  it('session/delete on an unknown sessionId fails with invalid_params', async () => {
    const c = await boot();
    await expect(c.send('session/delete', { sessionId: 'does-not-exist' })).rejects.toThrow(
      /-32602/,
    );
  }, 30_000);

  it('session/new connects ACP mcpServers as ephemeral session servers', async () => {
    const c = await boot();
    const created = (await c.send('session/new', {
      cwd: homeDir,
      mcpServers: [
        {
          name: 'mock',
          command: STDIO_MCP_SERVER.command,
          args: [...STDIO_MCP_SERVER.args],
          env: [],
        },
      ],
    })) as { sessionId: string };
    expect(created.sessionId).toMatch(/^session_/);

    // Engine-side assertion: the session scope's MCP handle is the overlay
    // view and the converted server ended up connected under its ACP name.
    const entries = await sessionMcpEntries(c, created.sessionId);
    expect(entries.find((e) => e.name === 'mock')?.status).toBe('connected');
  }, 30_000);

  it('session/load forwards mcpServers to the re-materialized session', async () => {
    const c = await boot();
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
      sessionId: string;
    };
    await c.send('session/close', { sessionId: created.sessionId });

    await c.send('session/load', {
      sessionId: created.sessionId,
      cwd: homeDir,
      mcpServers: [{ name: 'mock', command: STDIO_MCP_SERVER.command, args: [...STDIO_MCP_SERVER.args], env: [] }],
    });

    const entries = await sessionMcpEntries(c, created.sessionId);
    expect(entries.find((e) => e.name === 'mock')?.status).toBe('connected');
  }, 30_000);

  it('session/new forwards additionalDirectories to the engine workspace dirs', async () => {
    const c = await boot();
    const extraDir = join(homeDir!, 'extra-root');
    await mkdir(extraDir, { recursive: true });

    const created = (await c.send('session/new', {
      cwd: homeDir,
      mcpServers: [],
      additionalDirectories: [extraDir],
    })) as { sessionId: string };
    expect(created.sessionId).toMatch(/^session_/);

    // The workspace handler merges create-time dirs into its
    // (ephemeral) additional-dir set.
    const lease = await c.server.core.accessor
      .get(IProjectInstanceManager)
      .acquire({ root: homeDir! });
    try {
      const dirs = lease.instance.program.dirs;
      await dirs.ready;
      expect(dirs.additionalDirs.map((d) => d.replaceAll('\\', '/'))).toContain(
        extraDir.replaceAll('\\', '/'),
      );
    } finally {
      lease.dispose();
    }
  }, 30_000);

  it(
    'session/new creates a live session and session/list returns it',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      expect(created.sessionId).toMatch(/^session_/);

      const listed = (await c.send('session/list', {})) as {
        sessions: { sessionId: string }[];
      };
      expect(listed.sessions.some((s) => s.sessionId === created.sessionId)).toBe(true);
    },
    30_000,
  );

  it(
    'session/new bypasses an invalid configured environment default',
    async () => {
      const c = await boot('[environments]\ndefault = "missing"\n');
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      expect(created.sessionId).toMatch(/^session_/);
    },
    30_000,
  );

  it(
    'session/resume on an unknown sessionId fails with invalid_params',
    async () => {
      const c = await boot();
      await expect(
        c.send('session/resume', { sessionId: 'does-not-exist', cwd: homeDir, mcpServers: [] }),
      ).rejects.toThrow();
    },
    30_000,
  );

  it(
    'session/load replays (empty) history and returns configOptions',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      // Drain the available_commands_update pushed after new so the load
      // replay assertion only sees load-time notifications.
      await c.waitForSessionUpdate('available_commands_update', 10_000);
      const before = c.sessionUpdates().length;

      const loaded = (await c.send('session/load', {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [],
      })) as { configOptions?: unknown[] };
      expect(Array.isArray(loaded.configOptions)).toBe(true);
      // A brand-new session has no persisted history, so load must not emit
      // any user/agent/tool replay chunks (only the post-load commands push).
      const replayed = c
        .sessionUpdates()
        .slice(before)
        .map((m) => (m.params as { update?: { sessionUpdate?: string } }).update?.sessionUpdate)
        .filter((k) => k !== 'available_commands_update');
      expect(replayed).toEqual([]);
    },
    30_000,
  );

  it(
    'session/fork on an unknown sessionId fails with invalid_params',
    async () => {
      const c = await boot();
      await expect(
        c.send('session/fork', { sessionId: 'does-not-exist', cwd: homeDir, mcpServers: [] }),
      ).rejects.toThrow(/-32602/);
    },
    30_000,
  );

  it(
    'session/fork creates an independently promptable session carrying the source history',
    async () => {
      homeDir = await mkdtemp(join(tmpdir(), 'acp-fork-'));
      model = createFakeModel();
      await model.listen();
      await writeFakeModelConfig(homeDir, { baseUrl: model.origin, maxContextSize: 262144 });
      client = await createTestClient({ homeDir });
      const c = client;
      await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

      model.script(say('first turn reply'));
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      await c.waitForSessionUpdate('available_commands_update', 10_000);
      const sourceTurn = (await c.send('session/prompt', {
        sessionId: created.sessionId,
        prompt: [{ type: 'text', text: 'hello from the source session' }],
      })) as { stopReason: string };
      expect(sourceTurn.stopReason).toBe('end_turn');

      const forked = (await c.send('session/fork', {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [],
      })) as { sessionId: string; configOptions?: unknown[]; modes?: unknown };
      expect(forked.sessionId).toMatch(/^session_/);
      expect(forked.sessionId).not.toBe(created.sessionId);
      // Same response surface as session/new.
      expect(Array.isArray(forked.configOptions)).toBe(true);
      expect(forked.modes).toBeDefined();

      // Both the source and the fork are listed.
      const listed = (await c.send('session/list', {})) as {
        sessions: { sessionId: string }[];
      };
      const ids = listed.sessions.map((s) => s.sessionId);
      expect(ids).toContain(created.sessionId);
      expect(ids).toContain(forked.sessionId);

      model.script(say('fork reply'));
      const forkTurn = (await c.send('session/prompt', {
        sessionId: forked.sessionId,
        prompt: [{ type: 'text', text: 'hello from the fork' }],
      })) as { stopReason: string };
      expect(forkTurn.stopReason).toBe('end_turn');

      // History carried over: loading the fork replays the source turn (and
      // the fork's own turn).
      const before = c.sessionUpdates().length;
      await c.send('session/load', {
        sessionId: forked.sessionId,
        cwd: homeDir,
        mcpServers: [],
      });
      const replayed = c
        .sessionUpdates()
        .slice(before)
        .map(
          (m) =>
            (m.params as { update?: { sessionUpdate?: string; content?: { text?: string } } })
              .update,
        );
      const userChunks = replayed
        .filter((u) => u?.sessionUpdate === 'user_message_chunk')
        .map((u) => u?.content?.text);
      const agentChunks = replayed
        .filter((u) => u?.sessionUpdate === 'agent_message_chunk')
        .map((u) => u?.content?.text);
      expect(userChunks).toContain('hello from the source session');
      expect(userChunks).toContain('hello from the fork');
      expect(agentChunks).toContain('first turn reply');
      expect(agentChunks).toContain('fork reply');
    },
    30_000,
  );

  it(
    'session/delete removes the session and a second delete reports invalid_params',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };

      const before = (await c.send('session/list', {})) as { sessions: { sessionId: string }[] };
      expect(before.sessions.map((session) => session.sessionId)).toContain(created.sessionId);

      const deleted = await c.send('session/delete', { sessionId: created.sessionId });
      expect(deleted).toEqual({});


      const listed = (await c.send('session/list', {})) as {
        sessions: { sessionId: string }[];
      };
      expect(listed.sessions.some((s) => s.sessionId === created.sessionId)).toBe(false);

      await expect(
        c.send('session/prompt', { sessionId: created.sessionId, prompt: [] }),
      ).rejects.toThrow(/-32602/);
      await expect(
        c.send('session/delete', { sessionId: created.sessionId }),
      ).rejects.toThrow(/-32602/);
    },
    30_000,
  );

  it(
    'session/delete on an unknown sessionId fails with invalid_params',
    async () => {
      const c = await boot();
      await expect(c.send('session/delete', { sessionId: 'does-not-exist' })).rejects.toThrow(
        /-32602/,
      );
    },
    30_000,
  );

  it(
    'session/new connects ACP mcpServers as ephemeral session servers',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', {
        cwd: homeDir,
        mcpServers: [
          {
            name: 'mock',
            command: STDIO_MCP_SERVER.command,
            args: [...STDIO_MCP_SERVER.args],
            env: [{ name: 'EXAMPLE_MCP_SETTING', value: '0' }],
          },
        ],
      })) as { sessionId: string };
      expect(created.sessionId).toMatch(/^session_/);

      // Engine-side assertion: the session scope's MCP handle is the overlay
      // view and the converted server ended up connected under its ACP name.
      const entries = await sessionMcpEntries(c, created.sessionId);
      expect(entries.find((e) => e.name === 'mock')?.status).toBe('connected');
    },
    30_000,
  );

  it(
    'session/load forwards mcpServers to the re-materialized session',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      await c.send('session/close', { sessionId: created.sessionId });

      await c.send('session/load', {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [
          { name: 'mock', command: STDIO_MCP_SERVER.command, args: [...STDIO_MCP_SERVER.args], env: [] },
        ],
      });

      const entries = await sessionMcpEntries(c, created.sessionId);
      expect(entries.find((e) => e.name === 'mock')?.status).toBe('connected');
    },
    30_000,
  );

  it(
    'session/load succeeds after the host process restarts',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      await c.close();
      client = undefined;

      const restarted = await createTestClient({ homeDir: homeDir! });
      client = restarted;
      await restarted.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

      const loaded = (await restarted.send('session/load', {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [],
      })) as { configOptions?: unknown[] };
      expect(Array.isArray(loaded.configOptions)).toBe(true);
    },
    30_000,
  );

  it(
    'session/new forwards additionalDirectories to the engine workspace dirs',
    async () => {
      const c = await boot();
      const extraDir = join(homeDir!, 'extra-root');
      await mkdir(extraDir, { recursive: true });

      const created = (await c.send('session/new', {
        cwd: homeDir,
        mcpServers: [],
        additionalDirectories: [extraDir],
      })) as { sessionId: string };
      expect(created.sessionId).toMatch(/^session_/);

      // The workspace handler merges create-time dirs into its
      // (ephemeral) additional-dir set.
      const lease = await c.server.core.accessor
        .get(IProjectInstanceManager)
        .acquire({ root: homeDir! });
      try {
        const dirs = lease.instance.program.dirs;
        await dirs.ready;
        expect(dirs.additionalDirs.map((dir) => dir.replaceAll('\\', '/'))).toContain(
          extraDir.replaceAll('\\', '/'),
        );
      } finally {
        lease.dispose();
      }
    },
    30_000,
  );

  it(
    'a title change pushes session_info_update',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      await c.waitForSessionUpdate('available_commands_update', 10_000);

      // Retitle through the engine (the same klient the server drives) — the
      // metadata.changed event must surface as session_info_update.
      await c.server.klient.session(created.sessionId).setTitle('Renamed Session');

      const notification = await c.waitForSessionUpdate('session_info_update', 10_000);
      const update = (notification.params as { update?: { title?: string | null } }).update;
      expect(update?.title).toBe('Renamed Session');
    },
    30_000,
  );

  it(
    'logout drops the token and the auth gate closes again',
    async () => {
      homeDir = await mkdtemp(join(tmpdir(), 'acp-logout-'));
      await writeFile(join(homeDir, 'config.toml'), OAUTH_PROVIDER_CONFIG, 'utf8');
      const toolkit = createFakeOAuthToolkit();
      client = await createTestClient({
        homeDir,
        disableAuth: false,
        extraSeeds: [toolkit.seed],
      });
      const c = client;
      await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

      // Provider hydration from config.toml is async (kosongConfig initialize
      // → providerService.loadAll); wait until summarize sees the fake token.
      await pollFor(
        async () => (await c.server.klient.global.auth.summarize()).some((s) => s.loggedIn),
        true,
      );

      // Logged in (fake token present): the gate lets session/new through.
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      expect(created.sessionId).toMatch(/^session_/);

      await c.send('logout', {});
      expect(toolkit.hasToken()).toBe(false);

      // Logged out: the summarize-driven gate rejects with auth_required.
      await pollFor(
        async () => (await c.server.klient.global.auth.summarize()).some((s) => s.loggedIn),
        false,
      );
      await expect(c.send('session/new', { cwd: homeDir, mcpServers: [] })).rejects.toThrow(
        /[Aa]uthentication required/,
      );
    },
    30_000,
  );

  it(
    'apiKey-only config passes the auth gate without any OAuth provider',
    async () => {
      // The flat fake-model config carries an inline apiKey and no OAuth
      // provider at all: the engine's readiness probe (not the OAuth-only
      // summary) must let session/new through.
      homeDir = await mkdtemp(join(tmpdir(), 'acp-apikey-gate-'));
      await writeFakeModelConfig(homeDir);
      client = await createTestClient({ homeDir, disableAuth: false });
      const c = client;
      await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      expect(created.sessionId).toMatch(/^session_/);
    },
    30_000,
  );

  it(
    'session/list filters by cwd when the client supplies one',
    async () => {
      const c = await boot();
      const otherDir = join(homeDir!, 'other-root');
      await mkdir(otherDir, { recursive: true });
      const first = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      const second = (await c.send('session/new', { cwd: otherDir, mcpServers: [] })) as {
        sessionId: string;
      };

      const filtered = (await c.send('session/list', { cwd: homeDir })) as {
        sessions: { sessionId: string; cwd: string }[];
      };
      const ids = filtered.sessions.map((s) => s.sessionId);
      expect(ids).toContain(first.sessionId);
      expect(ids).not.toContain(second.sessionId);

      // No cwd → no filter: both sessions are listed.
      const unfiltered = (await c.send('session/list', {})) as {
        sessions: { sessionId: string }[];
      };
      const allIds = unfiltered.sessions.map((s) => s.sessionId);
      expect(allIds).toContain(first.sessionId);
      expect(allIds).toContain(second.sessionId);
    },
    30_000,
  );
});

describe('filterSessionSummariesByCwd', () => {
  const summary = (id: string, cwd?: string): SessionSummary => ({
    id,
    workspaceId: `ws-${id}`,
    cwd,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
  });

  it('returns every session when no cwd filter is supplied', () => {
    const items = [summary('a', '/x'), summary('b'), summary('c', '/y')];
    expect(filterSessionSummariesByCwd(items, undefined)).toBe(items);
  });

  it('keeps cwd-less legacy sessions under an explicit filter', () => {
    const items = [summary('a', '/x'), summary('b'), summary('c', '/y')];
    // 'b' has no cwd metadata: its workspace is unknown, not known-different,
    // so an explicit filter must not silently drop it.
    expect(filterSessionSummariesByCwd(items, '/x').map((s) => s.id)).toEqual(['a', 'b']);
    expect(filterSessionSummariesByCwd(items, '/y').map((s) => s.id)).toEqual(['b', 'c']);
  });

  it('matches a session directory however the editor spells it', () => {
    const items = [summary('a', 'C:/Users/me/app'), summary('b', 'C:/Users/me/app-fix'), summary('c', '/x')];
    expect(filterSessionSummariesByCwd(items, 'C:\\Users\\me\\app').map((s) => s.id)).toEqual(['a']);
    expect(filterSessionSummariesByCwd(items, 'c:\\users\\me\\app\\').map((s) => s.id)).toEqual(['a']);
    expect(filterSessionSummariesByCwd(items, '/x/').map((s) => s.id)).toEqual(['c']);
  });
});
