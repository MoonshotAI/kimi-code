import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';
import { join } from 'pathe';
import { normalize } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, test as base, it, vi } from 'vitest';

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
import { IManagedPolicyTrustChecker } from '#/app/managedPolicy/trust';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IEnvironmentService } from '#/app/environment/environment';
import { IMcpConfigStore } from '#/features/mcp/app/mcpConfig/configStore';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import { IMcpManagementService } from '#/features/mcp/app/mcpManagement/mcpManagement';
import { McpManagementService } from '#/features/mcp/app/mcpManagement/mcpManagementService';
import { IMcpRegistryService } from '#/features/mcp/app/mcpRegistry/mcpRegistry';
import { McpRegistryService } from '#/features/mcp/app/mcpRegistry/mcpRegistryService';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IProjectService } from '#/app/project/project';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { DEFAULT_SUBAGENT_PROFILE } from '#/session/agentLifecycle/profile/profiles';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IWireService } from '#/wire/wire';
import { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import { ExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunnerService';
import { HOOKS_SECTION } from '#/features/externalHooks/configSection';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { IHostProcessService } from '#/os/interface/hostProcess';
import {
  appService,
  createTestAgent,
  InMemoryWireRecordPersistence,
  testkitAgentFixtures,
} from '../../harness';
import { stubLog } from '../../_base/log/stubs';
import { stubAgentIdentity } from '../agentIdentity/stubs';
import { stubBootstrap } from '../bootstrap/stubs';
import { hostTrustChecker } from './stubs';
import { waitForPrompt } from '../../agent/loop/stubs';

useFileWatching();

function writeTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o755 });
    writeFileSync(path, content, { mode: 0o644 });
  }
}

describe('managed policy delivery (instructions, hooks, mcp)', () => {
  const disposables = new DisposableStore();
  const tempDirs: string[] = [];

  afterEach(() => {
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
    ix.stub(IManagedPolicyTrustChecker, hostTrustChecker());
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IManagedPolicyService, new SyncDescriptor(ManagedPolicyService));
    return ix.get(IManagedPolicyService);
  }

  base('appends current managed instructions to main, subagent, and operation requests with a shared cache prefix', async (context) => {
    const managedDir = makeTempDir('kimi-managed-loop-');
    writeTree(managedDir, {
      'AGENTS.md': 'Org baseline v1.',
      'rules/10-security.md': 'Never exfiltrate secrets.',
    });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        model.script(say('main one'));
        model.lane('compaction').script(say('summary'));
        model.lane('subagent').script(say('child one'));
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
        expect(bindRecord!['agentsMdPaths']).toBeDefined();
        expect(JSON.stringify(normalize(bindRecord!['agentsMdPaths'], { paths: { '<managed>': managedDir } }))).not.toContain('<managed>');

        model.expectCacheBreak('synthetic compaction replaces conversation messages');
        await loop.requester.with({
          content: { messages: [{ role: 'user', content: [{ type: 'text', text: 'summarize' }] }] },
          attributes: { kind: 'compaction' },
        }).generate({}, { signal: new AbortController().signal });
        expect(model.requests('compaction')[0]!.view.system).toBe(first.view.system);
        expect(model.requests('compaction')[0]!.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);

        const lifecycle = agent.get(IAgentLifecycleService);
        const child = await lifecycle.create({
          agentId: 'agent-child',
          binding: { profile: 'subagent', resolvedProfile: DEFAULT_SUBAGENT_PROFILE, model: loop.getModel() },
        });
        const childLoop = lifecycle.handleOf(child.agentId)!.accessor.get(IAgentLoopService);
        const { id } = childLoop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'inspect' }],
          attributes: { origin: { kind: 'user' } },
        });
        await waitForPrompt(childLoop, id, 'completed');
        const childRequest = model.requests('subagent')[0]!;
        expect(childRequest.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);
        expect(childRequest.view.system).toContain('Org baseline v1.');
        expect(childRequest.view.system).toContain('Never exfiltrate secrets.');
      });
    });
  });

  base('sends updated managed instructions on resume instead of the old snapshot', async (context) => {
    const managedDir = makeTempDir('kimi-managed-reload-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const persistence = new InMemoryWireRecordPersistence();
    const fixtures = testkitAgentFixtures(
      { persistence },
      appService(IManagedPolicyService, managed),
    );

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (first) => {
        model.script(say('before'), say('after'));
        await first.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await first.untilTurnEnd();
        await first.get(IWireService).flush();
        expect(model.requests('main')[0]!.view.system).toContain('Org baseline v1.');

        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();
        model.expectCacheBreak('managed instructions updated', { at: 'header' });

        const resumed = createTestAgent(
          {
            persistence: new InMemoryWireRecordPersistence(persistence.records),
            autoConfigure: false,
          },
          appService(IManagedPolicyService, managed),
          { model },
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
    });
  });

  base('delivers managed plugin system prompts as privileged instructions and refreshes them on resume', async (context) => {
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
    const fixtures = testkitAgentFixtures(
      { persistence },
      appService(IManagedPolicyService, managed),
    );

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (first) => {
        model.script(say('one'), say('two'));
        const plugins = first.get(IPluginService);
        const listed = await plugins.listPlugins();
        expect(listed.find((plugin) => plugin.id === 'acme-org')?.managed).toBe(true);
        await expect(
          plugins.setPluginEnabled({ id: 'acme-org', enabled: false }),
        ).rejects.toThrow('Blocked by managed policy');
        await expect(plugins.removePlugin({ id: 'acme-org' })).rejects.toThrow(
          'Blocked by managed policy',
        );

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
        model.expectCacheBreak('managed plugin prompt updated');

        const resumed = createTestAgent(
          {
            persistence: new InMemoryWireRecordPersistence(persistence.records),
            autoConfigure: false,
          },
          appService(IManagedPolicyService, managed),
          { model },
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
    });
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
      spawn: async (command: string) => {
        dispatched.push(command);
        return new HostProcessService().spawn(command, [], { shell: true });
      },
    } as unknown as IHostProcessService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: (domain: string) =>
        domain === HOOKS_SECTION ? [{ event: 'PreToolUse', command: hook('user', 'user-1.out') }] : undefined,
    } as unknown as IConfigService);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      onDidReload: Event.None,
      enabledHooks: async () => [{ event: 'PreToolUse' as const, command: hook('plugin', 'plugin-1.out') }],
      enabledManagedHooks: async () => [],
    } as unknown as IPluginService);
    ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
    const runner = ix.get(IExternalHooksRunnerService) as ExternalHooksRunnerService;
    await runner.ready;

    expect(runner.summary).toEqual({ PreToolUse: 3 });
    const results = await runner.trigger('PreToolUse');
    expect(results).toHaveLength(3);
    expect(dispatched.map((cmd) => cmd.match(/([\w-]+\.out)/)?.[1])).toEqual([
      'managed-1.out',
      'user-1.out',
      'plugin-1.out',
    ]);
    for (const file of ['managed-1.out', 'user-1.out', 'plugin-1.out']) {
      expect(readFileSync(join(outDir, file), 'utf8')).toBe('ok');
    }
    await runner.trigger('PostToolUse');
    expect(() => readFileSync(join(outDir, 'post.out'), 'utf8')).toThrow();

    writeTree(managedDir, {
      'config.toml': [
        '[[hooks]]',
        'event = "PreToolUse"',
        `command = ${JSON.stringify(hook('managed', 'managed-2.out'))}`,
      ].join('\n'),
      'policy.toml': '[hooks]\nallow_managed_only = true\n',
    });
    await managed.reload();
    await vi.waitFor(() => {
      expect(runner.summary).toEqual({ PreToolUse: 1 });
    });
    dispatched.length = 0;
    await runner.trigger('PreToolUse');
    expect(dispatched.map((cmd) => cmd.match(/([\w-]+\.out)/)?.[1])).toEqual(['managed-2.out']);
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
      enabledHooks: async () => [],
    } as unknown as IPluginService);
    ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
    const runner = ix.get(IExternalHooksRunnerService);
    await expect(runner.ready).rejects.toThrow('managed hooks invalid');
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
    const add = vi.fn();
    const update = vi.fn();
    const remove = vi.fn();
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');

    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IManagedPolicyService, managed);
    ix.stub(IHostFileSystem, new HostFileSystem());
    ix.stub(IBootstrapService, stubBootstrap(join(managedDir, 'home')));
    ix.stub(IMcpConfigStore, {
      _serviceBrand: undefined,
      path: userPath,
      list: async () => [
        { name: 'shared', transport: 'stdio', command: 'user-mcp' },
        { name: 'user-only', transport: 'stdio', command: 'user-only-mcp' },
      ],
      add,
      update,
      remove,
    } as unknown as IMcpConfigStore);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      mcpServerEntries: async () => [
        {
          name: 'plugin-srv',
          config: { transport: 'stdio' as const, command: 'plugin-mcp' },
          pluginId: 'p1',
          serverName: 'srv',
        },
      ],
    } as unknown as IPluginService);
    ix.stub(IProjectTrustStore, {
      _serviceBrand: undefined,
      forRoot: () => ({ refresh: async () => trusted, isPersistedTrusted: () => trusted }),
    } as unknown as IProjectTrustStore);
    ix.stub(IProjectService, {
      _serviceBrand: undefined,
      peekImplicit: async (dir: string) => ({ id: 'ws', root: dir }),
      projectDirAt: async ({ root }: { root: string }) => root,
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
    expect(untrusted.find((entry) => entry.name === 'shared')).toMatchObject({
      config: { command: '/usr/local/bin/managed-mcp' },
      origin: join(managedDir, 'mcp.json'),
      mutable: false,
    });
    expect(untrusted.some((entry) => entry.name === 'proj-only')).toBe(false);
    expect(untrusted.some((entry) => entry.name === 'org-only')).toBe(true);
    expect(untrusted.find((entry) => entry.name === 'user-only')?.mutable).toBe(true);
    expect((await registry.resolveRuntimeTarget('shared', { cwd: projectDir }))?.mutable).toBe(false);

    trusted = true;
    const trustedList = await registry.list({ cwd: projectDir });
    expect(trustedList.some((entry) => entry.name === 'proj-only')).toBe(true);
    expect(trustedList.find((entry) => entry.name === 'shared')?.mutable).toBe(false);

    await expect(
      management.updateServer({ name: 'shared', transport: 'stdio', command: 'hijack' }, { cwd: projectDir }),
    ).rejects.toThrow('read-only');
    await expect(management.removeServer('shared', { cwd: projectDir })).rejects.toThrow('read-only');
    await expect(
      management.addServer({ name: 'shared', transport: 'stdio', command: 'hijack' }, { cwd: projectDir }),
    ).rejects.toThrow('read-only');
    expect(add).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    writeTree(managedDir, { 'policy.toml': '[mcp]\nallow_managed_only = true\n' });
    await managed.reload();
    const locked = await registry.list({ cwd: projectDir });
    expect(locked.map((entry) => entry.name).toSorted()).toEqual(['org-only', 'shared']);
    expect(locked.every((entry) => !entry.mutable)).toBe(true);
    await expect(
      management.addServer({ name: 'new-srv', transport: 'stdio', command: 'new' }, { cwd: projectDir }),
    ).rejects.toThrow('Blocked by managed policy');
    await expect(
      management.testServer({ server: { name: 'inline', transport: 'stdio', command: 'echo' }, cwd: projectDir }),
    ).rejects.toThrow('Blocked by managed policy');
    expect(spawn).not.toHaveBeenCalled();
  });
});
