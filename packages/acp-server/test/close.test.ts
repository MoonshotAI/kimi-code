import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ensureMainAgent,
  getLiveSessionById,
  HostFileSystem,
  HostProcessService,
  IAgentEnvironmentBindingService,
  IAgentEnvironmentService,
  IAgentLifecycleService,
  IAgentTaskOutputService,
  IAgentToolRegistryService,
  IEnvironmentService,
  ISessionManager,
} from '@moonshot-ai/agent-core-v2';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import { mergeKimiConfig, removeDirectory, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { call, createFakeModel, fakeModelConfig, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeEnvironment } from '../../agent-core-v2/test/environment/stubs';

import { createTestClient, type TestClient } from './_helpers/acpClient';

const HISTORY_UPDATES = new Set(['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update']);

interface SessionUpdateWire {
  readonly sessionId?: string;
  readonly update?: { readonly sessionUpdate?: string; readonly content?: { readonly text?: string } };
}

function historyUpdatesOf(messages: readonly { readonly params?: unknown }[], sessionId: string): SessionUpdateWire[] {
  return messages
    .map((message) => message.params as SessionUpdateWire)
    .filter((params) => params.sessionId === sessionId && HISTORY_UPDATES.has(params.update?.sessionUpdate ?? ''));
}

describe('acp-server session/close', () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;

  afterEach(async () => {
    if (client !== undefined) {
      await client.close();
      client = undefined;
    }
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function boot(): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-close-'));
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  it(
    'advertises the close capability and closes a live session',
    async () => {
      const c = await boot();
      const init = (await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} })) as {
        agentCapabilities?: { sessionCapabilities?: { close?: unknown } };
      };
      expect(init.agentCapabilities?.sessionCapabilities?.close).toBeDefined();

      const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
        sessionId: string;
      };
      await c.send('session/close', { sessionId: created.sessionId });

      await expect(
        c.send('session/prompt', { sessionId: created.sessionId, prompt: [] }),
      ).rejects.toThrow();
      await c.close();
      await expect(c.close()).resolves.toBeUndefined();
    },
    30_000,
  );

  it(
    'closing an unknown sessionId is a best-effort no-op',
    async () => {
      const c = await boot();
      await expect(c.send('session/close', { sessionId: 'does-not-exist' })).resolves.toEqual({});
    },
    30_000,
  );

  async function mainBinding(sessionId: string) {
    const session = getLiveSessionById(client!.server.core.accessor, sessionId)!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(main.agentId)!;
    return agent.accessor.get(IAgentEnvironmentBindingService);
  }

  it('keeps local tools after repeated load/close and a terminal-style resume', async () => {
    const c = await boot();
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };
    for (let i = 0; i < 2; i++) {
      await c.send('session/load', { sessionId: created.sessionId, cwd: homeDir, mcpServers: [] });
    }
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe('local');
    await c.send('session/close', { sessionId: created.sessionId });

    expect(await c.server.klient.session(created.sessionId).restore()).toBe(true);
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe('local');
    const session = getLiveSessionById(c.server.core.accessor, created.sessionId)!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(main.agentId)!;
    const tool = agent.accessor.get(IAgentToolRegistryService).resolve('Bash');
    expect(tool, 'Tool "Bash" not found').toBeDefined();
    if (tool === undefined) throw new Error('Tool "Bash" not found');
    const executor = new ToolExecutor([tool], {
      outputStore: agent.accessor.get(IAgentTaskOutputService),
    });
    const result = await executor.execute({
      type: 'function',
      id: 'local-after-acp-preview',
      name: 'Bash',
      arguments: JSON.stringify({ command: 'printf local_shell_ok' }),
    }, { origin: 'loop', turnId: 1 }).wait();
    expect(result.outcome.type).toBe('success');
    expect(JSON.stringify(result.content)).toContain('local_shell_ok');
  }, 30_000);

  it('repairs a persisted ACP binding and reactivates tools when loading', async () => {
    const c = await boot();
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };
    await c.server.klient.session(created.sessionId).close();

    const files = await readdir(homeDir!, { recursive: true });
    const wirePath = files.find((path) => path.endsWith('wire.jsonl'))!;
    const records = (await readFile(join(homeDir!, wirePath), 'utf8')).trim().split('\n')
      .map((line) => JSON.parse(line) as { type?: string; environmentId?: string });
    const index = records.findIndex((record) => record.type === 'environment.set_binding');
    expect(index).toBeGreaterThanOrEqual(0);
    records[index]!.environmentId = `acp:${created.sessionId}`;
    await writeFile(join(homeDir!, wirePath), `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);

    await c.send('session/load', { sessionId: created.sessionId, cwd: homeDir, mcpServers: [] });
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe('local');
    const session = getLiveSessionById(c.server.core.accessor, created.sessionId)!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(main.agentId)!;
    const tool = agent.accessor.get(IAgentToolRegistryService).resolve('Bash');
    expect(tool, 'Tool "Bash" not found after legacy repair').toBeDefined();
    await c.send('session/close', { sessionId: created.sessionId });
    expect(await c.server.klient.session(created.sessionId).restore()).toBe(true);
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe('local');
  }, 30_000);

  it('keeps a disconnected remote binding and closes without using it', async () => {
    const c = await boot();
    const remote = fakeEnvironment('test-remote', 'one');
    await c.server.core.accessor.get(IEnvironmentService).addProvider({
      id: 'test-remote',
      attach: async (host) => {
        host.registerEnvironment(Object.assign(remote, {
          fs: new HostFileSystem(),
          process: new HostProcessService(),
        }));
        return { dispose: () => {} };
      },
    });
    const created = await c.server.core.accessor.get(ISessionManager).create({
      workDir: homeDir!,
      environmentId: 'test-remote',
      environmentCwd: homeDir,
    });
    await c.send('session/load', { sessionId: created.id, cwd: homeDir, mcpServers: [] });
    const session = getLiveSessionById(c.server.core.accessor, created.id)!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(main.agentId)!;
    expect(agent.accessor.get(IAgentEnvironmentBindingService).current).toEqual({
      environmentId: 'test-remote',
      cwd: homeDir,
    });
    const lease = agent.accessor.get(IAgentEnvironmentService).acquire();
    expect(lease.environment.identity.environmentId).toBe('test-remote');
    lease.dispose();
    const binding = agent.accessor.get(IAgentEnvironmentBindingService);
    remote.setStatus('disconnected');
    await c.send('session/close', { sessionId: created.id });
    expect(binding.current).toEqual({
      environmentId: 'test-remote',
      cwd: homeDir,
    });
    remote.setStatus('ready');
    expect(await c.server.klient.session(created.id).restore()).toBe(true);
    expect((await mainBinding(created.id)).current).toEqual({ environmentId: 'test-remote', cwd: homeDir });
  }, 30_000);
});

describe('acp-server session/resume after session/close', () => {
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
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function boot(config: KimiConfig = {}): Promise<{ client: TestClient; model: FakeModel; project: string }> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-resume-'));
    const project = join(homeDir, 'project');
    await mkdir(project);
    await writeFile(join(project, 'notes.txt'), 'the launch is on Tuesday\n');
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(homeDir, mergeKimiConfig(fakeModelConfig(model, { type: 'openai' }), config));
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return { client, model, project };
  }

  async function sessionWithOneExchange(c: TestClient, project: string): Promise<string> {
    const created = (await c.send('session/new', { cwd: project, mcpServers: [] })) as { sessionId: string };
    await c.waitForSessionUpdate('available_commands_update', 10_000);
    const first = (await c.send('session/prompt', {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'When is the launch?' }],
    })) as { stopReason: string };
    expect(first.stopReason).toBe('end_turn');
    return created.sessionId;
  }

  it('reopens a closed session without replaying its history, and the next prompt still carries the earlier exchange', async () => {
    const { client: c, model: m, project } = await boot();
    m.script(call('Read', { path: 'notes.txt' }, { id: 'call_read' }), say('The launch is on Tuesday.'), say('It moved to Wednesday.'));
    const sessionId = await sessionWithOneExchange(c, project);
    expect(historyUpdatesOf(c.sessionUpdates(), sessionId).map((params) => params.update?.sessionUpdate)).toContain('tool_call');

    await c.send('session/close', { sessionId });
    const beforeResume = c.sessionUpdates().length;
    const resumed = (await c.send('session/resume', { sessionId, cwd: project, mcpServers: [] })) as { configOptions?: unknown; modes?: unknown };
    expect(resumed.configOptions).toBeDefined();
    expect(resumed.modes).toBeDefined();
    expect(historyUpdatesOf(c.sessionUpdates().slice(beforeResume), sessionId)).toEqual([]);

    const second = (await c.send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Did it move?' }],
    })) as { stopReason: string };

    expect(second.stopReason).toBe('end_turn');
    const afterResume = historyUpdatesOf(c.sessionUpdates().slice(beforeResume), sessionId);
    expect(afterResume.map((params) => params.update?.sessionUpdate)).toEqual(['agent_message_chunk']);
    expect(afterResume[0]?.update?.content?.text).toBe('It moved to Wednesday.');
    const last = m.requests().at(-1)?.rawBody ?? '';
    expect(m.requests()).toHaveLength(3);
    expect(last).toContain('When is the launch?');
    expect(last).toContain('the launch is on Tuesday');
    expect(last).toContain('The launch is on Tuesday.');
    expect(last).toContain('Did it move?');
  }, 30_000);

  it('refuses a prompt to a closed session, and the editor can still list it and resume it to keep chatting', async () => {
    const { client: c, model: m, project } = await boot();
    m.script(say('First answer.'), say('Second answer.'));
    const sessionId = await sessionWithOneExchange(c, project);

    await c.send('session/close', { sessionId });

    await expect(c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Still there?' }] })).rejects.toThrow();
    expect(m.requests()).toHaveLength(1);
    const listed = (await c.send('session/list', {})) as { sessions: { sessionId: string }[] };
    expect(listed.sessions.map((session) => session.sessionId)).toContain(sessionId);

    await c.send('session/resume', { sessionId, cwd: project, mcpServers: [] });
    const again = (await c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Back again.' }] })) as { stopReason: string };

    expect(again.stopReason).toBe('end_turn');
    expect(m.requests()).toHaveLength(2);
    expect(m.requests()[1]?.rawBody).toContain('First answer.');
    expect(m.requests()[1]?.rawBody).not.toContain('Still there?');
  }, 30_000);

  it('stops the answer and keeps what was said, while a SessionEnd hook is still running', async () => {
    const { client: c, model: m, project } = await boot({
      hooks: [{ event: 'SessionEnd', command: 'node wait-for-release.mjs', timeout: 20 }],
    });
    await writeFile(join(project, 'wait-for-release.mjs'), `
      import { existsSync, writeFileSync } from 'node:fs';
      writeFileSync('hook-started', '');
      const wait = setInterval(() => { if (existsSync('release')) clearInterval(wait); }, 20);
    `);
    m.script(held('rest', say(['It parses ', 'and prints.']), 1));
    const { sessionId } = (await c.send('session/new', { cwd: project, mcpServers: [] })) as { sessionId: string };
    const answered = c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'What does it do?' }] }) as Promise<{ stopReason: string }>;
    await vi.waitFor(() => { expect(JSON.stringify(c.sessionUpdates())).toContain('It parses '); });

    const closed = c.send('session/close', { sessionId });
    await vi.waitFor(async () => { expect(await readdir(project)).toContain('hook-started'); }, 10_000);

    await vi.waitFor(() => { expect(m.requests()[0]?.state).toBe('aborted'); });
    await writeFile(join(project, 'release'), '');
    await closed;
    expect((await answered).stopReason).toBe('cancelled');
    const before = c.sessionUpdates().length;
    await c.send('session/load', { sessionId, cwd: project, mcpServers: [] });
    expect(JSON.stringify(c.sessionUpdates().slice(before))).toContain('It parses ');
  }, 30_000);
});
