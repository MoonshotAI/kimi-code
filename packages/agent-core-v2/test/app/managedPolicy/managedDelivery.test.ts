import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import {
  MANAGED_INSTRUCTIONS_HEADER,
  IManagedPolicyOptions,
  IManagedPolicyService,
} from '#/app/managedPolicy/managedPolicy';
import { ManagedPolicyService } from '#/app/managedPolicy/managedPolicyService';
import { IManagedPolicyTrustChecker, createPosixTrustChecker } from '#/app/managedPolicy/trust';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IEnvironmentService } from '#/app/environment/environment';
import { IMcpConfigStore } from '#/app/mcpConfig/configStore';
import { IMcpOAuthService } from '#/app/mcpConfig/oauthService';
import { IMcpManagementService } from '#/app/mcpManagement/mcpManagement';
import { McpManagementService } from '#/app/mcpManagement/mcpManagementService';
import { IMcpRegistryService } from '#/app/mcpRegistry/mcpRegistry';
import { McpRegistryService } from '#/app/mcpRegistry/mcpRegistryService';
import { IPluginService } from '#/app/plugin/plugin';
import { IProjectService } from '#/app/project/project';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IWireService } from '#/wire/wire';
import { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import { ExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunnerService';
import { HOOKS_SECTION } from '#/features/externalHooks/configSection';
import { HostProcessService } from '#/os/backends/host/hostProcessService';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { waitForAssertion } from '#test/helpers/waitFor';
import {
  appService,
  createTestAgent,
  InMemoryWireRecordPersistence,
  type TestAgentContext,
} from '../../harness';
import { stubLog } from '../../_base/log/stubs';
import { stubAgentIdentity } from '../agentIdentity/stubs';
import { stubBootstrap } from '../bootstrap/stubs';

interface FakeModelRequest {
  readonly view: { readonly system: string };
  readonly firstUserText: string;
}

interface FakeModelLane {
  script(...steps: readonly unknown[]): unknown;
}

interface FakeModel {
  readonly baseUrl: string;
  script(...steps: readonly unknown[]): FakeModelLane;
  lane(name: string): FakeModelLane;
  requests(lane?: string): readonly FakeModelRequest[];
  close(): Promise<void>;
}

interface TestkitModelModule {
  startFakeModel(): Promise<FakeModel>;
  say(text: string): unknown;
}

const testkit = (await import('@moonshot-ai/testkit/model' as string)) as TestkitModelModule;
const { say, startFakeModel } = testkit;

function writeTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o755 });
    writeFileSync(path, content, { mode: 0o644 });
  }
}

function currentUidTrust(): IManagedPolicyTrustChecker {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  if (process.platform === 'win32') {
    return { _serviceBrand: undefined, checkPaths: () => new Map() };
  }
  return createPosixTrustChecker(uid);
}

function outFileOf(command: string): string | undefined {
  return command.match(/([\w-]+\.out)/)?.[1];
}

function entryOf<T extends { readonly name: string }>(
  entries: readonly T[],
  name: string,
): T | undefined {
  return entries.find((entry) => entry.name === name);
}

function mutableOf(entry: { readonly mutable?: boolean } | undefined): boolean | undefined {
  return entry?.mutable;
}

function managedFlagOf(
  plugins: readonly { readonly id: string; readonly managed?: boolean }[],
  id: string,
): boolean | undefined {
  return plugins.find((plugin) => plugin.id === id)?.managed;
}

function sectionValue(domain: string, value: unknown): unknown {
  return domain === HOOKS_SECTION ? value : undefined;
}

describe('managed policy delivery (instructions, hooks, mcp)', () => {
  const disposables = new DisposableStore();
  const tempDirs: string[] = [];
  const agents: TestAgentContext[] = [];
  const models: FakeModel[] = [];

  afterEach(async () => {
    for (const agent of agents.splice(0)) await agent.dispose();
    for (const model of models.splice(0)) await model.close();
    disposables.clear();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function loadManaged(managedDir: string): IManagedPolicyService {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap(join(managedDir, 'home')));
    ix.stub(IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: managedDir });
    ix.stub(IManagedPolicyTrustChecker, currentUidTrust());
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IManagedPolicyService, new SyncDescriptor(ManagedPolicyService));
    return ix.get(IManagedPolicyService);
  }

  function track<T extends TestAgentContext>(agent: T): T {
    agents.push(agent);
    return agent;
  }

  function modelOptions(model: FakeModel): { readonly baseUrl: string; readonly apiKey: string; readonly model: string } {
    return { baseUrl: model.baseUrl, apiKey: 'test-key', model: 'testkit-model' };
  }

  it('appends current managed instructions to main, subagent, and operation requests with a shared cache prefix', async () => {
    const managedDir = makeTempDir('kimi-managed-loop-');
    writeTree(managedDir, {
      'AGENTS.md': 'Org baseline v1.',
      'rules/10-security.md': 'Never exfiltrate secrets.',
    });
    const managed = loadManaged(managedDir);
    const model = await startFakeModel();
    models.push(model);
    const agent = track(
      createTestAgent(
        { model: modelOptions(model) },
        appService(IManagedPolicyService, managed),
      ),
    );
    await agent.get(IAgentLoopService).bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME });

    model.script(say('main one'), say('summary'), say('child one'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    await agent.untilTurnEnd();

    const loop = agent.get(IAgentLoopService);
    const first = model.requests('main')[0]!;
    expect(first.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);
    expect(first.view.system.indexOf('Org baseline v1.')).toBeLessThan(
      first.view.system.indexOf('Never exfiltrate secrets.'),
    );
    expect(loop.previewRequestContent().systemPrompt).toContain('Org baseline v1.');

    const bindRecord = agent
      .get(IWireService)
      .readLoopChain()
      .map((entry) => entry.record)
      .find((record) => record.type === 'profile.bind');
    expect(bindRecord).toBeDefined();
    expect(String(bindRecord!['systemPrompt'])).not.toContain(MANAGED_INSTRUCTIONS_HEADER);
    expect(JSON.stringify(bindRecord!['agentsMdPaths'])).not.toContain(managedDir);

    await loop.requester.with({
      content: { messages: [{ role: 'user', content: [{ type: 'text', text: 'summarize' }] }] },
      attributes: { kind: 'compaction' },
    }).generate({}, { signal: new AbortController().signal });
    const compactionRequest = model
      .requests()
      .find((request) => request.firstUserText.includes('summarize'));
    expect(compactionRequest).toBeDefined();
    expect(compactionRequest!.view.system).toBe(first.view.system);
    expect(compactionRequest!.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);

    const lifecycle = agent.get(IAgentLifecycleService);
    const child = await lifecycle.create({
      agentId: 'agent-child',
      binding: { profile: 'coder', model: loop.getModel() },
    });
    const childLoop = lifecycle.handleOf(child.agentId)!.accessor.get(IAgentLoopService);
    const { id } = childLoop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'inspect' }],
      attributes: { origin: { kind: 'user' } },
    });
    await childLoop.promptHandle(id)!.completion;
    const childRequest = model
      .requests()
      .find((request) => request.firstUserText.includes('inspect'));
    expect(childRequest).toBeDefined();
    expect(childRequest!.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);
    expect(childRequest!.view.system).toContain('Org baseline v1.');
    expect(childRequest!.view.system).toContain('Never exfiltrate secrets.');
  });

  it('sends updated managed instructions on resume instead of the old snapshot', async () => {
    const managedDir = makeTempDir('kimi-managed-reload-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const persistence = new InMemoryWireRecordPersistence();
    const model = await startFakeModel();
    models.push(model);
    const first = track(
      createTestAgent(
        { persistence, model: modelOptions(model) },
        appService(IManagedPolicyService, managed),
      ),
    );

    model.script(say('before'), say('after'));
    await first.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
    await first.untilTurnEnd();
    await first.get(IWireService).flush();
    expect(model.requests('main')[0]!.view.system).toContain('Org baseline v1.');

    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
    await managed.reload();

    const resumed = createTestAgent(
      {
        persistence: new InMemoryWireRecordPersistence(persistence.records),
        autoConfigure: false,
        model: modelOptions(model),
      },
      appService(IManagedPolicyService, managed),
    );
    try {
      await resumed.restorePersisted();
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
      await resumed.untilTurnEnd();
      const outbound = model.requests('main')[1]!.view.system;
      expect(outbound).toContain('Org baseline v2.');
      expect(outbound).not.toContain('Org baseline v1.');
    } finally {
      await resumed.dispose();
    }
  });

  it('delivers managed plugin system prompts as privileged instructions and refreshes them on resume', async () => {
    const managedDir = makeTempDir('kimi-managed-plugin-loop-');
    const pluginManifest = (prompt: string) =>
      JSON.stringify({
        name: 'acme-org',
        systemPrompt: prompt,
        skills: ['./skills'],
      });
    writeTree(managedDir, {
      'plugins/acme-org/kimi.plugin.json': pluginManifest('Org plugin prompt v1.'),
      'plugins/acme-org/skills/org-check/SKILL.md':
        '---\nname: org-check\ndescription: Org check\n---\nRun org check.',
    });
    const managed = loadManaged(managedDir);
    const persistence = new InMemoryWireRecordPersistence();
    const model = await startFakeModel();
    models.push(model);
    const first = track(
      createTestAgent(
        { persistence, model: modelOptions(model) },
        appService(IManagedPolicyService, managed),
      ),
    );
    await first.get(IAgentLoopService).bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME });

    model.script(say('one'), say('two'));
    const plugins = first.get(IPluginService);
    const listed = await plugins.listPlugins();
    expect(managedFlagOf(listed, 'acme-org')).toBe(true);
    const blockedDisable = await plugins
      .setPluginEnabled({ id: 'acme-org', enabled: false })
      .catch((error: unknown) => error);
    expect(blockedDisable).toBeInstanceOf(Error);
    expect((blockedDisable as Error).message).toMatch('Blocked by managed policy');
    const blockedRemove = await plugins.removePlugin({ id: 'acme-org' }).catch((error: unknown) => error);
    expect(blockedRemove).toBeInstanceOf(Error);
    expect((blockedRemove as Error).message).toMatch('Blocked by managed policy');

    await first.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
    await first.untilTurnEnd();
    await first.get(IWireService).flush();

    const outbound = model.requests('main')[0]!.view.system;
    expect(outbound).toContain(`${MANAGED_INSTRUCTIONS_HEADER}\n\n## plugins/acme-org\n\nOrg plugin prompt v1.`);
    expect(outbound).not.toContain('<!-- From: plugin acme-org -->');
    const bindRecord = first
      .get(IWireService)
      .readLoopChain()
      .map((entry) => entry.record)
      .find((record) => record.type === 'profile.bind');
    expect(String(bindRecord!['systemPrompt'])).not.toContain('Org plugin prompt v1.');

    const pluginsReloaded = new Promise<void>((resolve) => {
      const subscription = plugins.onDidReload(() => {
        subscription.dispose();
        resolve();
      });
    });
    writeTree(managedDir, {
      'plugins/acme-org/kimi.plugin.json': pluginManifest('Org plugin prompt v2.'),
    });
    await managed.reload();
    await pluginsReloaded;

    const resumed = createTestAgent(
      {
        persistence: new InMemoryWireRecordPersistence(persistence.records),
        autoConfigure: false,
        model: modelOptions(model),
      },
      appService(IManagedPolicyService, managed),
    );
    try {
      await resumed.restorePersisted();
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
      await resumed.untilTurnEnd();
      const next = model.requests('main')[1]!.view.system;
      expect(next).toContain('Org plugin prompt v2.');
      expect(next).not.toContain('Org plugin prompt v1.');
    } finally {
      await resumed.dispose();
    }
  });

  it('orders managed hooks ahead of user and plugin hooks and honors policy.hooks filters', async () => {
    const managedDir = makeTempDir('kimi-managed-hooks-');
    const outDir = makeTempDir('kimi-managed-hooks-out-');
    const hook = (label: string, file: string): string =>
      `node -e ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(join(outDir, file))}, 'ok')`)}`;
    writeTree(managedDir, {
      'config.toml': [
        '[[hooks]]',
        'event = "PreToolUse"',
        `command = ${JSON.stringify(hook('managed', 'managed-1.out'))}`,
        '',
        '[[hooks]]',
        'event = "PostToolUse"',
        `command = ${JSON.stringify(hook('managed-post', 'post.out'))}`,
      ].join('\n'),
      'policy.toml': '[hooks]\ndisabled = ["PostToolUse"]\n',
    });
    const managed = loadManaged(managedDir);
    const dispatched: string[] = [];

    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap());
    ix.stub(IManagedPolicyService, managed);
    ix.stub(ITelemetryService, noopTelemetryService);
    ix.stub(IHostProcessService, {
      _serviceBrand: undefined,
      spawn: (command: string) => {
        dispatched.push(command);
        return new HostProcessService().spawn(command, [], { shell: true });
      },
    } as unknown as IHostProcessService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: (domain: string) =>
        sectionValue(domain, [{ event: 'PreToolUse', command: hook('user', 'user-1.out') }]),
    } as unknown as IConfigService);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      onDidReload: Event.None,
      enabledHooks: () =>
        Promise.resolve([{ event: 'PreToolUse' as const, command: hook('plugin', 'plugin-1.out') }]),
      enabledManagedHooks: () => Promise.resolve([]),
    } as unknown as IPluginService);
    ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
    const runner = ix.get(IExternalHooksRunnerService) as ExternalHooksRunnerService;
    await runner.ready;

    expect(runner.summary).toEqual({ PreToolUse: 3 });
    const results = await runner.trigger('PreToolUse');
    expect(results).toHaveLength(3);
    expect(dispatched.map(outFileOf)).toEqual([
      'managed-1.out',
      'user-1.out',
      'plugin-1.out',
    ]);
    for (const file of ['managed-1.out', 'user-1.out', 'plugin-1.out']) {
      expect(readFileSync(join(outDir, file), 'utf8')).toBe('ok');
    }
    await runner.trigger('PostToolUse');
    expect(() => readFileSync(join(outDir, 'post.out'), 'utf8')).toThrow(/ENOENT/);

    writeTree(managedDir, {
      'config.toml': [
        '[[hooks]]',
        'event = "PreToolUse"',
        `command = ${JSON.stringify(hook('managed', 'managed-2.out'))}`,
      ].join('\n'),
      'policy.toml': '[hooks]\nallow_managed_only = true\n',
    });
    await managed.reload();
    await waitForAssertion(() => {
      expect(runner.summary).toEqual({ PreToolUse: 1 });
    });
    dispatched.length = 0;
    await runner.trigger('PreToolUse');
    expect(dispatched.map(outFileOf)).toEqual(['managed-2.out']);
  });

  it('propagates managed policy readiness failures instead of swallowing them in loadSafe', async () => {
    const failure = new Error('managed hooks invalid');
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap());
    ix.stub(IHostProcessService, new HostProcessService());
    ix.stub(IManagedPolicyService, {
      _serviceBrand: undefined,
      ready: Promise.reject(failure),
      onDidReload: Event.None,
    } as unknown as IManagedPolicyService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: () => undefined,
    } as unknown as IConfigService);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      onDidReload: Event.None,
      enabledHooks: () => Promise.resolve([]),
    } as unknown as IPluginService);
    ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
    const runner = ix.get(IExternalHooksRunnerService);
    const readiness = await runner.ready.catch((error: unknown) => error);
    expect(readiness).toBeInstanceOf(Error);
    expect((readiness as Error).message).toMatch('managed hooks invalid');
  });

  it('registers managed mcp.json above user and project layers when untrusted and guards management writes and probes', async () => {
    const managedDir = makeTempDir('kimi-managed-mcp-');
    const projectDir = makeTempDir('kimi-managed-mcp-proj-');
    mkdirSync(join(projectDir, '.git'), { recursive: true });
    writeTree(managedDir, {
      'mcp.json': JSON.stringify({
        mcpServers: {
          shared: { transport: 'stdio', command: '/usr/local/bin/managed-mcp' },
          'org-only': { transport: 'http', url: 'https://example.com/mcp' },
        },
      }),
    });
    writeTree(projectDir, {
      '.mcp.json': JSON.stringify({
        mcpServers: {
          shared: { transport: 'stdio', command: 'project-mcp' },
          'proj-only': { transport: 'stdio', command: 'proj-mcp' },
        },
      }),
    });
    writeTree(managedDir, {
      'home/mcp.json': JSON.stringify({
        mcpServers: {
          shared: { transport: 'stdio', command: 'user-mcp' },
          'user-only': { transport: 'stdio', command: 'user-only-mcp' },
        },
      }),
    });
    const managed = loadManaged(managedDir);
    const userPath = join(managedDir, 'home', 'mcp.json');
    let trusted = false;
    const add = mock<IMcpConfigStore['add']>();
    const update = mock<IMcpConfigStore['update']>();
    const remove = mock<IMcpConfigStore['remove']>();
    const spawn = spyOn(HostProcessService.prototype, 'spawn');

    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IManagedPolicyService, managed);
    ix.stub(IHostFileSystem, new HostFileSystem());
    ix.stub(IBootstrapService, stubBootstrap(join(managedDir, 'home')));
    ix.stub(IMcpConfigStore, {
      _serviceBrand: undefined,
      path: userPath,
      list: () =>
        Promise.resolve([
          { name: 'shared', transport: 'stdio', command: 'user-mcp' },
          { name: 'user-only', transport: 'stdio', command: 'user-only-mcp' },
        ]),
      add,
      update,
      remove,
    } as unknown as IMcpConfigStore);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      mcpServerEntries: () =>
        Promise.resolve([
          {
            name: 'plugin-srv',
            config: { transport: 'stdio' as const, command: 'plugin-mcp' },
            pluginId: 'p1',
            serverName: 'srv',
          },
        ]),
    } as unknown as IPluginService);
    ix.stub(IProjectTrustStore, {
      _serviceBrand: undefined,
      forRoot: () => ({ refresh: () => Promise.resolve(trusted), isPersistedTrusted: () => trusted }),
    } as unknown as IProjectTrustStore);
    ix.stub(IProjectService, {
      _serviceBrand: undefined,
      peekImplicit: (dir: string) => Promise.resolve({ id: 'ws', root: dir }),
      projectDirAt: ({ root }: { root: string }) => Promise.resolve(root),
    } as unknown as IProjectService);
    ix.stub(IMcpOAuthService, {} as unknown as McpOAuthService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: () => undefined,
    } as unknown as IConfigService);
    ix.stub(IAgentIdentity, stubAgentIdentity());
    ix.stub(IEnvironmentService, {} as unknown as IEnvironmentService);
    ix.stub(ILogService, stubLog());
    ix.set(IMcpRegistryService, new SyncDescriptor(McpRegistryService));
    ix.set(IMcpManagementService, new SyncDescriptor(McpManagementService));
    const registry = ix.get(IMcpRegistryService);
    const management = ix.get(IMcpManagementService);

    const untrusted = await registry.list({ cwd: projectDir });
    expect(entryOf(untrusted, 'shared')).toMatchObject({
      config: { command: '/usr/local/bin/managed-mcp' },
      origin: join(managedDir, 'mcp.json'),
      mutable: false,
    });
    expect(untrusted.some((entry) => entry.name === 'proj-only')).toBe(false);
    expect(untrusted.some((entry) => entry.name === 'org-only')).toBe(true);
    expect(mutableOf(entryOf(untrusted, 'user-only'))).toBe(true);
    expect(mutableOf(await registry.resolveRuntimeTarget('shared', { cwd: projectDir }))).toBe(false);

    trusted = true;
    const trustedList = await registry.list({ cwd: projectDir });
    expect(trustedList.some((entry) => entry.name === 'proj-only')).toBe(true);
    expect(mutableOf(entryOf(trustedList, 'shared'))).toBe(false);

    const blockedUpdate = await management
      .updateServer({ name: 'shared', transport: 'stdio', command: 'hijack' }, { cwd: projectDir })
      .catch((error: unknown) => error);
    expect(blockedUpdate).toBeInstanceOf(Error);
    expect((blockedUpdate as Error).message).toMatch('read-only');
    const blockedRemove = await management
      .removeServer('shared', { cwd: projectDir })
      .catch((error: unknown) => error);
    expect(blockedRemove).toBeInstanceOf(Error);
    expect((blockedRemove as Error).message).toMatch('read-only');
    const blockedAdd = await management
      .addServer({ name: 'shared', transport: 'stdio', command: 'hijack' }, { cwd: projectDir })
      .catch((error: unknown) => error);
    expect(blockedAdd).toBeInstanceOf(Error);
    expect((blockedAdd as Error).message).toMatch('read-only');
    expect(add).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    writeTree(managedDir, { 'policy.toml': '[mcp]\nallow_managed_only = true\n' });
    await managed.reload();
    const locked = await registry.list({ cwd: projectDir });
    expect(locked.map((entry) => entry.name).toSorted()).toEqual(['org-only', 'shared']);
    expect(locked.every((entry) => !entry.mutable)).toBe(true);
    const blockedNewServer = await management
      .addServer({ name: 'new-srv', transport: 'stdio', command: 'new' }, { cwd: projectDir })
      .catch((error: unknown) => error);
    expect(blockedNewServer).toBeInstanceOf(Error);
    expect((blockedNewServer as Error).message).toMatch('Blocked by managed policy');
    const blockedTest = await management
      .testServer({ server: { name: 'inline', transport: 'stdio', command: 'echo' }, cwd: projectDir })
      .catch((error: unknown) => error);
    expect(blockedTest).toBeInstanceOf(Error);
    expect((blockedTest as Error).message).toMatch('Blocked by managed policy');
    expect(spawn).not.toHaveBeenCalled();
  });
});
