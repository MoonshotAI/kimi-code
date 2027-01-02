import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createDecorator,
  IBootstrapService,
  IOAuthToolkit,
  ISessionMetadata,
  IAgentEnvironmentBindingService,
  ISessionContext,
  ISessionWorkdir,
  ISessionWorkspaceContext,
  getLiveSessionById,
  IProjectService,
  IAgentLifecycleService,
  ensureMainAgent,
  ISessionManager,
  ISessionMcpHandle,
  IProjectInstanceManager,
  ITelemetryService,
  SyncDescriptor,
} from '@moonshot-ai/agent-core-v2';
import { agent, createFakeModel, fakeModelConfig, say, write, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '@moonshot-ai/klient';
import { createGitRepository, createGitWorktree, fakeMcpServer, removeDirectory, slashPathOf, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';

import { filterSessionSummariesByCwd } from '../src/server';
import { createTestClient, type TestClient } from './_helpers/acpClient';

const STDIO_MCP_SERVER = fakeMcpServer('mock', { tools: [{ name: 'echo', description: 'Echoes input text', inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] }, reply: { text: { argument: 'text' } } }] });

const OAUTH_PROVIDER_CONFIG = `[providers.test-oauth]
type = "kimi"
baseUrl = "http://localhost"

[providers.test-oauth.oauth]
storage = "file"
key = "test-key"
`;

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

describe('acp-server session lifecycle', () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;
  let model: FakeModel | undefined;

  afterEach(async (context) => {
    if (client !== undefined) {
      await context.expect.soft(client.waitForLoadCommands()).resolves.toBeUndefined();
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
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function boot(configToml?: string): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-lifecycle-'));
    if (configToml !== undefined) await writeFile(join(homeDir, 'config.toml'), configToml, 'utf-8');
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  async function sessionMcpEntries(
    c: TestClient,
    sessionId: string,
  ): Promise<readonly { readonly name: string; readonly status: string; readonly error?: string }[]> {
    const lease = await c.server.core.accessor
      .get(IProjectInstanceManager)
      .acquire({ cwd: homeDir! });
    try {
      const handle = c.server.core.accessor.get(ISessionManager).get(sessionId);
      expect(handle).toBeDefined();
      const mcp = handle!.accessor.get(ISessionMcpHandle);
      await mcp.ready;
      return mcp.connectionManager.list();
    } finally {
      lease.dispose();
    }
  }

  it(
    'resolves close only after the engine has finished disposing its services',
    async () => {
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
        await vi.waitFor(() => expect(events).toContain('dispose started'));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(events).toEqual(['dispose started']);
      } finally {
        releaseDispose();
      }
      await closing;
      expect(events).toEqual(['dispose started', 'dispose finished', 'close resolved']);
    },
    30_000,
  );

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

  );

  it(
    'session/list hides non-ACP tagged sessions while session/resume can still open them',
    async () => {
      const c = await boot();
      const acpSession = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      const manager = c.server.core.accessor.get(ISessionManager);
      const cliHandle = await manager.create({ workDir: homeDir!, clientKind: 'cli' });
      const cliSessionId = cliHandle.accessor.get(ISessionContext).sessionId;
      await manager.close(cliSessionId);

      const listed = (await c.send('session/list', {})) as {
        sessions: { sessionId: string }[];
      };
      expect(listed.sessions.map((s) => s.sessionId)).toEqual([acpSession.sessionId]);

      await c.send('session/resume', {
        sessionId: cliSessionId,
        cwd: homeDir,
        mcpServers: [],
      });
      expect(manager.get(cliSessionId)).toBeDefined();
    },
    30_000,
  );

  it(
    'session/new records acp clientKind on the project and session while keeping the CLI platform header',
    async () => {
      const c = await boot();
      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      const core = c.server.core.accessor;
      expect(core.get(IBootstrapService).clientIdentity.platform).toBe('kimi_code_cli');

      const handle = core.get(ISessionManager).get(created.sessionId);
      expect(handle).toBeDefined();
      const meta = await handle!.accessor.get(ISessionMetadata).read();
      expect(meta).toMatchObject({ clientKind: 'acp', visibility: ['acp'] });

      const workspaceId = handle!.accessor.get(ISessionContext).workspaceId;
      const project = await core.get(IProjectService).get(workspaceId);
      expect(project).toMatchObject({ clientKind: 'acp', visibility: ['acp'] });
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
      await c.waitForSessionUpdate('available_commands_update', 10_000);
      const before = c.sessionUpdates().length;

      const loaded = (await c.send('session/load', {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [],
      })) as { configOptions?: unknown[] };
      expect(Array.isArray(loaded.configOptions)).toBe(true);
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
    'session/fork on an unknown sessionId fails with resource_not_found',
    async () => {
      const c = await boot();
      await expect(
        c.send('session/fork', { sessionId: 'does-not-exist', cwd: homeDir, mcpServers: [] }),
      ).rejects.toThrow(/-32002/);
    },
    30_000,
  );

  it(
    'session/fork creates an independently promptable session carrying the source history',
    async () => {
      homeDir = await mkdtemp(join(tmpdir(), 'acp-fork-'));
      model = createFakeModel();
      await model.listen();
      await writeKimiConfig(homeDir,{ ...fakeModelConfig(model, { type: 'openai' }), promptPrediction: { enabled: false } });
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

      const started: Record<string, unknown>[] = [];
      const telemetrySub = c.server.core.accessor.get(ITelemetryService).addAppender({
        track: (record) => {
          if (record.event === 'session_started') started.push({ ...record.properties });
        },
      });
      const forked = (await c.send('session/fork', {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [],
      })) as { sessionId: string; configOptions?: unknown[]; modes?: unknown };
      expect(started).toEqual([
        expect.objectContaining({ sessionId: forked.sessionId, resumed: false, source: 'fork' }),
      ]);
      expect(forked.sessionId).toMatch(/^session_/);
      expect(forked.sessionId).not.toBe(created.sessionId);
      const forkedHandle = c.server.core.accessor.get(ISessionManager).get(forked.sessionId)!;
      const forkedMain = await ensureMainAgent(forkedHandle);
      expect(forkedHandle.accessor.get(IAgentLifecycleService).handleOf(forkedMain.agentId)!
        .accessor.get(IAgentEnvironmentBindingService).current.environmentId).toBe('local');
      expect(Array.isArray(forked.configOptions)).toBe(true);
      expect(forked.modes).toBeDefined();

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

      await c.send('session/close', { sessionId: created.sessionId });
      const files = await readdir(homeDir!, { recursive: true });
      const wirePath = files.find((path) => path.endsWith('wire.jsonl'))!;
      const records = (await readFile(join(homeDir!, wirePath), 'utf8')).trim().split('\n')
        .map((line) => JSON.parse(line) as { type?: string; environmentId?: string });
      const bindingIndex = records.findIndex((record) => record.type === 'environment.set_binding');
      expect(bindingIndex).toBeGreaterThanOrEqual(0);
      records[bindingIndex]!.environmentId = `acp:${created.sessionId}`;
      await writeFile(join(homeDir!, wirePath), `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);

      started.length = 0;
      const legacyForked = (await c.send('session/fork', {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [],
      })) as { sessionId: string };
      expect(started).toEqual([
        expect.objectContaining({
          sessionId: legacyForked.sessionId,
          resumed: false,
          source: 'fork',
        }),
      ]);
      telemetrySub.dispose();
      const legacyHandle = c.server.core.accessor.get(ISessionManager).get(legacyForked.sessionId)!;
      const legacyMain = await ensureMainAgent(legacyHandle);
      expect(legacyHandle.accessor.get(IAgentLifecycleService).handleOf(legacyMain.agentId)!
        .accessor.get(IAgentEnvironmentBindingService).current.environmentId).toBe('local');
    },
    30_000,
  );

  it(
    'session/delete removes the session and a second delete succeeds',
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
      ).rejects.toThrow(/-32002/);
      expect(await c.send('session/delete', { sessionId: created.sessionId })).toEqual({});
    },
    30_000,
  );

  it(
    'session/delete refuses a session it cannot remove because its project is gone',
    async () => {
      const c = await boot();
      const { accessor } = c.server.core;
      const projects = accessor.get(IProjectService);
      const project = await projects.create({ root: homeDir!, name: 'Gone' });
      const sessions = accessor.get(ISessionManager);
      const { id: sessionId } = await sessions.create({ workDir: homeDir!, workspaceId: project.id });
      await sessions.close(sessionId);
      await projects.delete(project.id);
      const listed = async () => ((await c.send('session/list', {})) as { sessions: { sessionId: string }[] }).sessions.map((session) => session.sessionId);
      expect(await listed()).toEqual([sessionId]);

      const refused = c.send('session/delete', { sessionId });
      await expect(refused).rejects.toThrow('was not deleted because its project no longer exists');
      await expect(refused).rejects.toThrow(/-32602.*"data":\{"sessionId"/);

      expect(await listed()).toEqual([sessionId]);
    },
    30_000,
  );

  it(
    'session/delete reports a failure while the folder of the session still exists',
    async () => {
      const first = await boot();
      const { sessionId } = (await first.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };
      await first.waitForLoadCommands();
      await first.close();
      const sessionsDir = join(homeDir!, 'sessions');
      const project = (await readdir(sessionsDir)).find((name) => name.startsWith('wd_'))!;
      const folder = join(sessionsDir, project, sessionId);
      await rm(join(folder, 'state.json'));
      client = await createTestClient({ homeDir: homeDir! });
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

      const refused = client.send('session/delete', { sessionId });
      await expect(refused).rejects.toThrow(/-32603.*was not deleted: its folder still exists at/);
      await expect(refused).rejects.toThrow(JSON.stringify(join(project, sessionId)).slice(1, -1));
      expect(await readdir(folder)).toContain('agents');

      await rm(folder, { recursive: true });
      expect(await client.send('session/delete', { sessionId })).toEqual({});
    },
    30_000,
  );

  it(
    'session/delete on an unknown sessionId succeeds and leaves the other sessions alone',
    async () => {
      const c = await boot();
      const { sessionId } = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };
      expect(await c.send('session/delete', { sessionId: 'does-not-exist' })).toEqual({});
      const { sessions } = (await c.send('session/list', {})) as { sessions: { sessionId: string }[] };
      expect(sessions.map((session) => session.sessionId)).toEqual([sessionId]);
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

  it.each(['session/load', 'session/resume'])(
    '%s on an open session connects the MCP servers it names and drops the others',
    async (method) => {
      const c = await boot();
      const server = (name: string) => ({ name, command: STDIO_MCP_SERVER.command, args: [...STDIO_MCP_SERVER.args], env: [] });
      const { sessionId } = (await c.send('session/new', { cwd: homeDir, mcpServers: [server('old'), server('kept')] })) as { sessionId: string };
      const connected = async () => (await sessionMcpEntries(c, sessionId)).filter((e) => e.status === 'connected').map((e) => e.name).toSorted();
      await vi.waitFor(async () => { expect(await connected()).toEqual(['kept', 'old']); }, 10_000);

      await c.send(method, { sessionId, cwd: homeDir, mcpServers: [server('kept'), server('new')] });
      await vi.waitFor(async () => { expect(await connected()).toEqual(['kept', 'new']); }, 10_000);

      await c.send(method, { sessionId, cwd: homeDir, mcpServers: [] });
      await vi.waitFor(async () => { expect(await connected()).toEqual([]); }, 10_000);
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

  it.each(['session/load', 'session/resume'])(
    '%s refuses a session that belongs to another directory and leaves it closed',
    async (method) => {
      const c = await boot();
      const elsewhere = join(homeDir!, 'elsewhere');
      await mkdir(elsewhere, { recursive: true });
      const { sessionId } = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };
      await c.send('session/close', { sessionId });

      await expect(c.send(method, { sessionId, cwd: elsewhere, mcpServers: [] })).rejects.toThrow(
        /-32602.*belongs to/,
      );
      await expect(
        c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] }),
      ).rejects.toThrow(/Unknown sessionId/);

      await c.send(method, { sessionId, cwd: `${homeDir!}/`, mcpServers: [] });
    },
    30_000,
  );

  it(
    'session/load says how to open a session whose folder was renamed',
    async () => {
      const c = await boot();
      const before = join(homeDir!, 'before');
      const after = join(homeDir!, 'after');
      await mkdir(before);
      const { sessionId } = (await c.send('session/new', { cwd: before, mcpServers: [] })) as { sessionId: string };
      await c.send('session/close', { sessionId });
      await rename(before, after);

      await expect(c.send('session/load', { sessionId, cwd: after, mcpServers: [] })).rejects.toThrow(
        /no longer exists.*create a link at/,
      );

      await symlink(after, before, 'junction');
      await c.send('session/load', { sessionId, cwd: after, mcpServers: [] });
    },
    30_000,
  );

  function openDirs(c: Awaited<ReturnType<typeof boot>>, sessionId: string): readonly string[] {
    const session = getLiveSessionById(c.server.core.accessor, sessionId);
    if (session === undefined) throw new Error(`session ${sessionId} is not open`);
    return session.accessor.get(ISessionWorkspaceContext).additionalDirs.map((dir) => slashPathOf(dir));
  }

  async function listedDirs(c: Awaited<ReturnType<typeof boot>>, sessionId: string): Promise<readonly string[] | undefined> {
    const { sessions } = (await c.send('session/list', {})) as {
      sessions: { sessionId: string; additionalDirectories?: string[] }[];
    };
    return sessions.find((entry) => entry.sessionId === sessionId)?.additionalDirectories;
  }

  async function newSessionWith(
    c: Awaited<ReturnType<typeof boot>>,
    additionalDirectories?: readonly string[],
  ): Promise<string> {
    const created = await c.send('session/new', { cwd: homeDir, mcpServers: [], additionalDirectories });
    return (created as { sessionId: string }).sessionId;
  }

  async function makeDir(name: string): Promise<string> {
    const dir = join(homeDir!, name);
    await mkdir(dir, { recursive: true });
    return slashPathOf(dir);
  }

  it(
    'session/new gives additionalDirectories to that session alone, and session/list reports them',
    async () => {
      const c = await boot();
      const extra = await makeDir('extra-root');

      const before = await newSessionWith(c);
      const withExtra = await newSessionWith(c, [extra]);
      const after = await newSessionWith(c);

      expect(openDirs(c, withExtra)).toEqual([extra]);
      expect(await listedDirs(c, withExtra)).toEqual([extra]);
      for (const other of [before, after]) {
        expect(openDirs(c, other)).toEqual([]);
        expect(await listedDirs(c, other)).toBeUndefined();
      }
    },
    30_000,
  );

  it.each(['session/load', 'session/resume'])(
    '%s opens exactly the additionalDirectories in the request, whether or not the session is still open',
    async (method) => {
      const c = await boot();
      const first = await makeDir('first-root');
      const second = await makeDir('second-root');
      const sessionId = await newSessionWith(c, [first]);
      const reopen = async (additionalDirectories?: readonly string[]): Promise<readonly string[]> => {
        await c.send(method, { sessionId, cwd: homeDir, mcpServers: [], additionalDirectories });
        return openDirs(c, sessionId);
      };

      expect(await reopen([second])).toEqual([second]);
      expect(await listedDirs(c, sessionId)).toEqual([second]);
      expect(await reopen()).toEqual([]);

      await c.send('session/close', { sessionId });
      expect(await reopen([first])).toEqual([first]);
      await c.send('session/close', { sessionId });
      expect(await reopen([])).toEqual([]);
      expect(await listedDirs(c, sessionId)).toEqual([first]);
    },
    30_000,
  );

  it.each(['session/load', 'session/resume'])(
    '%s opens a session whose listed additionalDirectories include one that was deleted, and keeps it saved',
    async (method) => {
      const c = await boot();
      const kept = await makeDir('kept-root');
      const gone = await makeDir('gone-root');
      const sessionId = await newSessionWith(c, [gone, kept]);
      await c.send('session/close', { sessionId });
      await rm(gone, { recursive: true });

      const additionalDirectories = await listedDirs(c, sessionId);
      await c.send(method, { sessionId, cwd: homeDir, mcpServers: [], additionalDirectories });

      expect(openDirs(c, sessionId)).toEqual([kept]);
      expect(await listedDirs(c, sessionId)).toEqual([gone, kept]);
    },
    30_000,
  );

  it.for(['still open', 'closed'])(
    'asks again before the agent or its sub agent writes to a directory that a reload of a session that is %s left out',
    { timeout: 60_000 },
    async (state, { skip }) => {
      skip(process.platform === 'win32', 'Windows asks before every write in a Git project, so the reload changes nothing there');
      model = createFakeModel();
      await model.listen();
      homeDir = await realpath(await mkdtemp(join(tmpdir(), 'acp-lifecycle-')));
      const cwd = join(homeDir, 'repo');
      const extra = join(homeDir, 'extra');
      await createGitRepository(cwd, { files: { 'README.md': 'hello\n' } });
      await mkdir(extra);
      await writeKimiConfig(homeDir,{ ...{ ...fakeModelConfig(model), defaultPermissionMode: 'manual' }, promptPrediction: { enabled: false } });
      client = await createTestClient({ homeDir });
      const c = client;
      let asked = 0;
      c.onRequest('session/request_permission', () => {
        asked += 1;
        return { outcome: { outcome: 'selected', optionId: 'reject' } };
      });
      await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = (await c.send('session/new', { cwd, mcpServers: [], additionalDirectories: [extra] })) as { sessionId: string };
      const writeBoth = async (name: string): Promise<void> => {
        model!.script(
          write({ path: join(extra, `main-${name}.txt`), content: 'x' }),
          agent({ description: `Write ${name}`, prompt: 'Write the file.' }),
          say('Done.'),
        );
        model!.lane('subagent').script(write({ path: join(extra, `sub-${name}.txt`), content: 'x' }), say('Tried.'));
        await c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Write the files.' }] });
      };

      await writeBoth('before');
      expect(asked).toBe(0);
      expect((await readdir(extra)).toSorted()).toEqual(['main-before.txt', 'sub-before.txt']);

      if (state === 'closed') await c.send('session/close', { sessionId });
      await c.send('session/load', { sessionId, cwd, mcpServers: [] });
      await writeBoth('after');
      expect(asked).toBe(2);
      expect((await readdir(extra)).toSorted()).toEqual(['main-before.txt', 'sub-before.txt']);
    },
  );

  it(
    'session/fork opens the additionalDirectories in the request and does not inherit the source ones',
    async () => {
      const c = await boot();
      const first = await makeDir('first-root');
      const second = await makeDir('second-root');
      const source = await newSessionWith(c, [first]);
      const fork = async (additionalDirectories?: readonly string[]): Promise<string> => {
        const forked = await c.send('session/fork', { sessionId: source, cwd: homeDir, mcpServers: [], additionalDirectories });
        return (forked as { sessionId: string }).sessionId;
      };

      expect(openDirs(c, await fork([second]))).toEqual([second]);
      expect(openDirs(c, await fork())).toEqual([]);
      expect(openDirs(c, source)).toEqual([first]);
    },
    30_000,
  );

  it.each(['session/new', 'session/load', 'session/resume', 'session/fork'])(
    '%s refuses additionalDirectories that are relative or do not exist',
    async (method) => {
      const c = await boot();
      const extra = await makeDir('extra-root');
      const sessionId = await newSessionWith(c, [extra]);
      const listed = async () => ((await c.send('session/list', {})) as { sessions: unknown[] }).sessions.length;
      const count = await listed();

      for (const [dir, reason] of [['extra-root', 'absolute'], [join(homeDir!, 'missing'), 'existing']] as const) {
        await expect(
          c.send(method, { sessionId, cwd: homeDir, mcpServers: [], additionalDirectories: [dir] }),
        ).rejects.toThrow(new RegExp(`-32602.*${reason}`));
      }

      expect(openDirs(c, sessionId)).toEqual([extra]);
      expect(await listed()).toBe(count);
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

      await expect
        .poll(
          async () => (await c.server.klient.global.auth.summarize()).some((s) => s.loggedIn),
          { timeout: 10_000 },
        )
        .toBe(true);

      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      expect(created.sessionId).toMatch(/^session_/);

      await c.send('logout', {});
      expect(toolkit.hasToken()).toBe(false);

      await expect
        .poll(
          async () => (await c.server.klient.global.auth.summarize()).some((s) => s.loggedIn),
          { timeout: 10_000 },
        )
        .toBe(false);
      await expect(c.send('session/new', { cwd: homeDir, mcpServers: [] })).rejects.toThrow(
        /[Aa]uthentication required/,
      );
    },
    30_000,
  );

  it(
    'apiKey-only config passes the auth gate without any OAuth provider',
    async () => {
      homeDir = await mkdtemp(join(tmpdir(), 'acp-apikey-gate-'));
      await writeKimiConfig(
        homeDir,{ ...fakeModelConfig({ origin: 'http://localhost', baseUrl: 'http://localhost/v1' }, { type: 'openai' }), promptPrediction: { enabled: false } },
      );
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

      const unfiltered = (await c.send('session/list', {})) as {
        sessions: { sessionId: string }[];
      };
      const allIds = unfiltered.sessions.map((s) => s.sessionId);
      expect(allIds).toContain(first.sessionId);
      expect(allIds).toContain(second.sessionId);
    },
    30_000,
  );

  it(
    'session/new in a worktree joins the repository project, pins the worktree and lists it there',
    async () => {
      const c = await boot();
      const repos = join(homeDir!, 'repos');
      const { main, worktree } = await createGitWorktree({ main: join(repos, 'app'), worktree: join(repos, 'app-fix') });
      const created = (await c.send('session/new', { cwd: worktree, mcpServers: [] })) as {
        sessionId: string;
      };

      const handle = c.server.core.accessor.get(ISessionManager).get(created.sessionId)!;
      const context = handle.accessor.get(ISessionContext);
      const project = await c.server.core.accessor.get(IProjectService).get(context.workspaceId);
      expect(await realpath(project!.root)).toBe(await realpath(main));
      expect(context.cwd).toBe(slashPathOf(worktree));
      const inWorktree = (await c.send('session/list', { cwd: worktree })) as {
        sessions: { sessionId: string; cwd: string }[];
      };
      const inMain = (await c.send('session/list', { cwd: main })) as {
        sessions: { sessionId: string }[];
      };
      expect(inWorktree.sessions).toContainEqual(
        expect.objectContaining({ sessionId: created.sessionId, cwd: slashPathOf(worktree) }),
      );
      expect(inMain.sessions.map((s) => s.sessionId)).not.toContain(created.sessionId);
    },
    30_000,
  );

  it(
    'session/list keeps a session at the main checkout and one in its worktree apart after both are closed',
    async () => {
      const c = await boot();
      const repos = join(homeDir!, 'repos');
      const { main, worktree } = await createGitWorktree({ main: join(repos, 'app'), worktree: join(repos, 'app-fix') });
      const sessionIn = async (cwd: string) =>
        ((await c.send('session/new', { cwd, mcpServers: [] })) as { sessionId: string }).sessionId;
      const atMain = await sessionIn(main);
      const inWorktree = await sessionIn(worktree);
      const manager = c.server.core.accessor.get(ISessionManager);
      const workdirs = [atMain, inWorktree].map((id) => manager.get(id)!.accessor.get(ISessionWorkdir).cwd);
      for (const id of [atMain, inWorktree]) await manager.close(id);

      const listed = async (cwd: string) =>
        ((await c.send('session/list', { cwd })) as { sessions: { sessionId: string; cwd: string }[] }).sessions.map(
          (s) => [s.sessionId, s.cwd],
        );

      expect(workdirs).toEqual([undefined, slashPathOf(worktree)]);
      expect(await listed(main)).toEqual([[atMain, slashPathOf(main)]]);
      expect(await listed(worktree)).toEqual([[inWorktree, slashPathOf(worktree)]]);
    },
    30_000,
  );
});

describe('filterSessionSummariesByCwd', () => {
  const summary = (id: string, cwd?: string): SessionSummary => ({
    id,
    projectId: `ws-${id}`,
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
