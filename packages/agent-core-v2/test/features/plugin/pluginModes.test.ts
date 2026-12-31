import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { CollectionView } from '#/_base/di/collection';
import { toDisposable } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Emitter, Event } from '#/_base/event';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { AgentToolPolicyService } from '#/agent/toolPolicy/toolPolicyService';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IConfigService } from '#/app/config/config';
import { IEventService } from '#/app/event/event';
import { IFlagService } from '#/app/flag/flag';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { runStaticPluginValidation } from '#/features/plugin/agent/pluginDevMode';
import {
  AgentPluginModeService,
  ISessionPluginModeService,
  PLUGIN_MODES_METADATA_KEY,
  SessionPluginModeService,
} from '#/features/plugin/agent/pluginModeService';
import { parseManifest } from '#/features/plugin/app/manifest';
import { IPluginService } from '#/features/plugin/app/plugin';
import {
  AgentPluginRuntimeToolService,
  IPluginRuntimeToolService,
  PluginRuntimeToolService,
} from '#/features/plugin/app/runtimeTools';
import type { EnabledPluginMode, PluginMutationSummary, PluginReloadEvent } from '#/features/plugin/app/types';
import { IPluginUiGovernanceService } from '#/features/plugin/app/uiGovernance';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionProvider } from '#/features/reminder/types';
import { qualifyMcpToolName } from '#/mcpCore/tool-naming';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata, type SessionMetadataChangedEvent } from '#/session/sessionMetadata/sessionMetadata';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { NoopSessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGateService';
import { ISessionStateService } from '#/session/state/sessionState';

import { stubFlag } from '../../app/flag/stubs';
import { StubConfigService } from '../../stubs';
import { createReminderStub } from '../reminder/stubs';

describe('Plugin declarative session modes (manifest, tool gating, and <system-reminder>)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('parses declarative modes, resolves relative .md/.txt systemReminder files, localizes modes.<id>.title/description, and passes static validation', async () => {
    const pluginDir = await makeTempDir('kimi-plugin-modes-valid-');
    await mkdir(path.join(pluginDir, 'prompts'), { recursive: true });
    await mkdir(path.join(pluginDir, 'locales'), { recursive: true });
    await mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await writeFile(
      path.join(pluginDir, 'prompts', 'orchestrator.md'),
      'Dispatch independent subtasks into visibility: [] sessions.',
      'utf8',
    );
    await writeFile(
      path.join(pluginDir, 'dist', 'index.js'),
      'export async function activate(ctx) { ctx.tools.register({ name: "super_dispatch_child", description: "d", parameters: { type: "object", properties: {} }, async execute() { return "ok"; } }); }\n',
      'utf8',
    );
    await writeFile(
      path.join(pluginDir, 'locales', 'en.json'),
      JSON.stringify({
        'modes.orchestrator.title': 'Orchestrator Mode',
        'modes.orchestrator.description': 'Run parallel hidden subtasks',
      }),
      'utf8',
    );
    await writeFile(
      path.join(pluginDir, 'kimi.plugin.json'),
      JSON.stringify(
        {
          id: 'super-agent',
          name: 'SuperAgent',
          version: '1.1.0',
          apiVersion: 1,
          category: 'core',
          icon: 'git-branch',
          main: './dist/index.js',
          locales: './locales',
          modes: [
            {
              id: 'orchestrator',
              title: '编排模式',
              description: '将任务派发至后台隐藏会话并行执行',
              icon: 'git-branch',
              slashCommand: '/orchestrate',
              tools: ['super_dispatch_child', 'super_inspect_children'],
              systemReminder: './prompts/orchestrator.md',
            },
          ],
          permissions: {
            scopes: ['tools:register'],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(parsed.manifest?.modes).toEqual([
      {
        id: 'orchestrator',
        title: '编排模式',
        description: '将任务派发至后台隐藏会话并行执行',
        icon: 'git-branch',
        slashCommand: 'orchestrate',
        tools: ['super_dispatch_child', 'super_inspect_children'],
        systemReminder: 'Dispatch independent subtasks into visibility: [] sessions.',
      },
    ]);
    expect(parsed.manifest?.ui?.modes).toEqual([
      {
        id: 'orchestrator',
        title: '编排模式',
        description: '将任务派发至后台隐藏会话并行执行',
        icon: 'git-branch',
        slashCommand: 'orchestrate',
        tools: ['super_dispatch_child', 'super_inspect_children'],
      },
    ]);
    expect(parsed.interfaceLocales?.['en']?.ui?.modes?.['orchestrator']).toEqual({
      title: 'Orchestrator Mode',
      description: 'Run parallel hidden subtasks',
    });

    const validation = await runStaticPluginValidation(pluginDir);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
  });

  it('rejects systemReminder relative path escapes and symlinks pointing outside pluginRoot', async () => {
    const outerDir = await makeTempDir('kimi-plugin-modes-outer-');
    const secretMd = path.join(outerDir, 'outside.md');
    await writeFile(secretMd, 'OUTSIDE SECRET', 'utf8');

    const pluginDir = path.join(outerDir, 'plugin');
    await mkdir(path.join(pluginDir, 'prompts'), { recursive: true });
    await symlink(secretMd, path.join(pluginDir, 'prompts', 'escaped.md'));
    await writeFile(
      path.join(pluginDir, 'kimi.plugin.json'),
      JSON.stringify({
        id: 'bad-mode-plugin',
        name: 'Bad Mode Plugin',
        modes: [
          {
            id: 'leak',
            title: 'Leak',
            systemReminder: './prompts/escaped.md',
          },
        ],
      }),
      'utf8',
    );

    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics.some((d) => d.severity === 'error' && d.message.includes('outside the plugin'))).toBe(
      true,
    );
    expect(parsed.manifest?.modes).toBeUndefined();
  });

  it('treats inline systemReminder ending with .md/.txt as inline text while rejecting escaping paths, ":" in slashCommand, and command collisions', async () => {
    const pluginDir = await makeTempDir('kimi-plugin-modes-inline-');
    await mkdir(path.join(pluginDir, 'commands'), { recursive: true });
    await writeFile(path.join(pluginDir, 'commands', 'deploy.md'), 'Deploy instructions', 'utf8');
    await writeFile(
      path.join(pluginDir, 'kimi.plugin.json'),
      JSON.stringify({
        id: 'inline-reminder-plugin',
        name: 'Inline Reminder Plugin',
        commands: './commands',
        modes: [
          {
            id: 'writer',
            title: 'Writer',
            slashCommand: '/write-doc',
            systemReminder: 'Remember to summarize findings into README.md',
          },
        ],
      }),
      'utf8',
    );

    const validInline = await parseManifest(pluginDir);
    expect(validInline.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(validInline.manifest?.modes?.[0]?.systemReminder).toBe(
      'Remember to summarize findings into README.md',
    );

    for (const badReminder of ['../outside.md', '/etc/hosts', 'C:\\secret.txt']) {
      await writeFile(
        path.join(pluginDir, 'kimi.plugin.json'),
        JSON.stringify({
          id: 'inline-reminder-plugin',
          name: 'Inline Reminder Plugin',
          modes: [{ id: 'bad', title: 'Bad', systemReminder: badReminder }],
        }),
        'utf8',
      );
      const escaped = await parseManifest(pluginDir);
      expect(
        escaped.diagnostics.some(
          (d) => d.severity === 'error' && d.message.includes('outside the plugin'),
        ),
      ).toBe(true);
    }

    await writeFile(
      path.join(pluginDir, 'kimi.plugin.json'),
      JSON.stringify({
        id: 'inline-reminder-plugin',
        name: 'Inline Reminder Plugin',
        modes: [{ id: 'colon', title: 'Colon', slashCommand: 'ns:mode' }],
      }),
      'utf8',
    );
    const colonParsed = await parseManifest(pluginDir);
    expect(colonParsed.diagnostics.some((d) => d.severity === 'error' && d.message.includes('Invalid "modes"'))).toBe(
      true,
    );

    await writeFile(
      path.join(pluginDir, 'kimi.plugin.json'),
      JSON.stringify({
        id: 'inline-reminder-plugin',
        name: 'Inline Reminder Plugin',
        commands: './commands',
        modes: [{ id: 'clash', title: 'Clash', slashCommand: '/deploy' }],
      }),
      'utf8',
    );
    const clashParsed = await parseManifest(pluginDir);
    expect(
      clashParsed.diagnostics.some(
        (d) => d.severity === 'error' && d.message.includes('collides with declared plugin command'),
      ),
    ).toBe(true);
  });

  it('gates mode-bound runtime tools and plugin MCP tools per session while injecting <system-reminder> only while active', async () => {
    const customMeta: Record<string, unknown> = {};
    const metaChanged = new Emitter<SessionMetadataChangedEvent>();
    const reloadEmitter = new Emitter<PluginReloadEvent>();
    const mutateEmitter = new Emitter<PluginMutationSummary>();
    const govChanged = new Emitter<{ pluginId: string; kind: 'governance' | 'settings' | 'install' | 'remove' }>();

    const runtimeServerName = 'plugin-super-agent:board';
    const gatedMcpToolName = qualifyMcpToolName(runtimeServerName, 'board_dispatch');
    const freeMcpToolName = qualifyMcpToolName(runtimeServerName, 'board_ping');
    const otherServerMcpToolName = qualifyMcpToolName('otherserver', 'ping');

    const enabledModesList: EnabledPluginMode[] = [
      {
        key: 'super-agent:orchestrator',
        pluginId: 'super-agent',
        id: 'orchestrator',
        title: '编排模式',
        description: '并行调度',
        icon: 'git-branch',
        slashCommand: 'orchestrate',
        tools: ['Bash', 'Read', 'mcp__*', otherServerMcpToolName, 'super_dispatch_child', 'shared_search', 'board_dispatch'],
        systemReminder: 'Follow orchestrator ledger protocol.',
        mcpServerMap: { board: runtimeServerName },
        mcpRuntimeServerNames: [runtimeServerName],
      },
    ];

    const registeredTools = new Map<string, { name: string }>();
    const activeLoopTools = new Set<string>(['Bash', 'Read', gatedMcpToolName, freeMcpToolName, otherServerMcpToolName]);
    const loopMessages: Array<{ role: string; attributes?: Record<string, unknown> }> = [];
    let registeredReminder: ContextInjectionProvider | undefined;
    const statusUpdates: unknown[] = [];
    let uiPluginsEnabled = true;
    let failNextMetadataWrite = false;

    const ix = new TestInstantiationService();
    const flagChanged = new Emitter<void>();
    const flagSvc = {
      ...stubFlag(true),
      enabled: (id: string) => (id === 'ui_plugins' ? uiPluginsEnabled : true),
      onDidChangeFlags: flagChanged.event,
    } as unknown as IFlagService;
    ix.set(IFlagService, flagSvc);
    ix.set(IConfigService, new StubConfigService({}));
    ix.set(IManagedPolicyService, { _serviceBrand: undefined, policy: {} } as unknown as IManagedPolicyService);

    const pluginService = {
      _serviceBrand: undefined,
      onDidReload: reloadEmitter.event,
      onDidMutate: mutateEmitter.event,
      enabledModes: async () => enabledModesList,
      enabledModesSync: () => enabledModesList,
      getPluginInfo: async ({ id }: { id: string }) => ({
        id,
        enabled: true,
        state: 'ok',
        hasErrors: false,
        manifest: { ui: { permissions: { scopes: ['tools:register'] } } },
        ui: { permissions: { scopes: ['tools:register'] } },
      }),
      listPlugins: async () => [
        {
          id: 'super-agent',
          enabled: true,
          state: 'ok',
          hasErrors: false,
          ui: { permissions: { scopes: ['tools:register'] } },
        },
      ],
    } as unknown as IPluginService;
    ix.set(IPluginService, pluginService);

    const governance = {
      _serviceBrand: undefined,
      onDidChange: govChanged.event,
      warmCache: async () => {},
      hasActiveScope: async () => true,
      isPluginActiveInWorkspaceSync: () => true,
    } as unknown as IPluginUiGovernanceService;
    ix.set(IPluginUiGovernanceService, governance);

    const emptyContributions: CollectionView<AgentToolContribution> = {
      items: [],
      records: [],
      onDidChange: Event.None as CollectionView<AgentToolContribution>['onDidChange'],
    };
    const runtimeToolService = new PluginRuntimeToolService(
      flagSvc,
      pluginService,
      governance,
      emptyContributions,
    );
    ix.set(IPluginRuntimeToolService, runtimeToolService);

    const sessionCtx = {
      _serviceBrand: undefined,
      sessionId: 'sess-mode-1',
      workspaceId: 'wm_test',
      cwd: '/tmp',
    } as unknown as ISessionContext;
    ix.set(ISessionContext, sessionCtx);

    const stateStore = new Map<unknown, unknown>();
    const sessionStates = {
      _serviceBrand: undefined,
      has: (k: unknown) => stateStore.has(k),
      get: (k: unknown) => stateStore.get(k),
      set: (k: unknown, v: unknown) => stateStore.set(k, v),
      contributeState: () => {},
    } as unknown as ISessionStateService;
    ix.set(ISessionStateService, sessionStates);

    const sessionMetadata = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChangeMetadata: metaChanged.event,
      read: async () => ({ custom: { ...customMeta } }),
      update: async (patch: { custom?: Record<string, unknown> }) => {
        if (failNextMetadataWrite) {
          failNextMetadataWrite = false;
          throw new Error('disk write failed');
        }
        for (const k of Object.keys(customMeta)) delete customMeta[k];
        Object.assign(customMeta, patch.custom ?? {});
        metaChanged.fire({ changed: ['custom'] });
      },
    } as unknown as ISessionMetadata;
    ix.set(ISessionMetadata, sessionMetadata);

    const eventService = {
      _serviceBrand: undefined,
      publish: (ev: unknown) => {
        statusUpdates.push(ev);
      },
    } as unknown as IEventService;
    const sessionPluginModes = new SessionPluginModeService(
      sessionCtx,
      sessionMetadata,
      sessionStates,
      pluginService,
      { current: governance, onDidChange: Event.None as Event<void> },
      { current: eventService, onDidChange: Event.None as Event<void> },
      { current: flagSvc, onDidChange: Event.None as Event<void> },
    );
    ix.set(ISessionPluginModeService, sessionPluginModes);

    ix.set(IAgentScopeContext, {
      _serviceBrand: undefined,
      agentId: 'main',
    } as unknown as IAgentScopeContext);

    ix.set(IAgentToolRegistryService, {
      _serviceBrand: undefined,
      resolve: (name: string) => registeredTools.get(name),
      isReserved: () => false,
      listReferences: () => [
        ...[...registeredTools.keys()].map((name) => ({ name, source: 'user' as const })),
        { name: 'Bash', source: 'builtin' as const },
        { name: 'Read', source: 'builtin' as const },
        { name: gatedMcpToolName, source: 'mcp' as const },
        { name: freeMcpToolName, source: 'mcp' as const },
        { name: otherServerMcpToolName, source: 'mcp' as const },
      ],
      register: (tool: { name: string }) => {
        registeredTools.set(tool.name, tool);
        return toDisposable(() => {
          registeredTools.delete(tool.name);
        });
      },
    } as unknown as IAgentToolRegistryService);

    ix.set(IAgentLoopService, {
      _serviceBrand: undefined,
      data: () => ({
        profileName: 'default',
        activeToolNames: [...activeLoopTools, 'mcp__*'],
        disallowedTools: [],
      }),
      messages: () => loopMessages as never,
      addActiveTool: (name: string) => {
        activeLoopTools.add(name);
      },
      removeActiveTool: (name: string) => {
        activeLoopTools.delete(name);
      },
      beforeStart: () => toDisposable(() => {}),
      addLoopHook: () => toDisposable(() => {}),
    } as unknown as IAgentLoopService);

    ix.set(
      IAgentReminderService,
      createReminderStub({
        register: (_variant, provider) => {
          registeredReminder = provider as ContextInjectionProvider;
          return toDisposable(() => {});
        },
      }),
    );
    ix.set(ISessionToolPolicy, {
      _serviceBrand: undefined,
      disabledTools: () => [],
      setDisabledTools: async () => {},
    } as unknown as ISessionToolPolicy);
    ix.set(ISessionToolPolicyGate, new NoopSessionToolPolicyGate());
    ix.set(IAgentToolExecutorService, {
      _serviceBrand: undefined,
      registerHook: () => toDisposable(() => {}),
    } as unknown as IAgentToolExecutorService);
    ix.set(IAgentEnvironmentService, { _serviceBrand: undefined } as unknown as IAgentEnvironmentService);
    ix.set(IAgentStateService, {
      _serviceBrand: undefined,
      get: () => ({ initial: undefined }),
    } as unknown as IAgentStateService);

    await runtimeToolService.registerTool({
      connectionId: 'conn-1',
      pluginId: 'super-agent',
      name: 'super_dispatch_child',
      description: 'Dispatch child',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ output: 'dispatched' }),
    });
    await runtimeToolService.registerTool({
      connectionId: 'conn-1',
      pluginId: 'super-agent',
      name: 'super_global_helper',
      description: 'Always available helper',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ output: 'helped' }),
    });
    await runtimeToolService.registerTool({
      connectionId: 'conn-1',
      pluginId: 'super-agent',
      name: 'shared_search',
      description: 'Mode-gated search',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ output: 'super-search' }),
    });
    await runtimeToolService.registerTool({
      connectionId: 'conn-2',
      pluginId: 'other-plugin',
      name: 'shared_search',
      description: 'Other plugin search',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ output: 'other-search' }),
    });

    const modeLiveRef = {
      current: sessionPluginModes as ISessionPluginModeService,
      onDidChange: Event.None as Event<void>,
    };
    const agentRuntimeTools = new AgentPluginRuntimeToolService(
      runtimeToolService,
      ix.get(IAgentToolRegistryService),
      ix.get(IAgentLoopService),
      ix.get(IAgentScopeContext),
      sessionCtx,
      modeLiveRef,
    );
    const agentModeService = ix.createInstance(AgentPluginModeService);
    const toolPolicy = new AgentToolPolicyService(
      ix.get(IAgentLoopService),
      ix.get(IConfigService),
      ix.get(ISessionToolPolicy),
      ix.get(ISessionToolPolicyGate),
      ix.get(IAgentToolRegistryService),
      ix.get(IAgentToolExecutorService),
      ix,
      ix.get(IAgentEnvironmentService),
      emptyContributions,
      ix.get(IManagedPolicyService),
      ix.get(IAgentStateService),
      modeLiveRef,
    );

    try {
      const stepReminder = async (isNewTurn: boolean): Promise<string | undefined> => {
        const positions = loopMessages.flatMap((msg, idx) =>
          (msg.attributes?.['origin'] as { variant?: string } | undefined)?.variant === 'plugin_modes'
            ? [idx]
            : [],
        );
        const lastInjectedAt = positions.at(-1) ?? null;
        const lastDisclosure =
          lastInjectedAt === null
            ? undefined
            : (loopMessages[lastInjectedAt]?.attributes?.['origin'] as { disclosure?: unknown } | undefined)
                ?.disclosure;
        const res = await registeredReminder!({
          injectedPositions: positions,
          lastInjectedAt,
          lastInjection: undefined,
          lastDisclosure,
          isNewTurn,
        });
        if (res === undefined) return undefined;
        const result = typeof res === 'string' ? { content: res } : (res as { content: string; disclosure?: unknown });
        loopMessages.push({
          role: 'user',
          attributes: { origin: { kind: 'injection', variant: 'plugin_modes', disclosure: result.disclosure } },
        });
        return result.content;
      };

      expect(toolPolicy.isToolActive('Bash', 'builtin')).toBe(true);
      expect(toolPolicy.isToolActive('Read', 'builtin')).toBe(true);
      expect(toolPolicy.isToolActive(otherServerMcpToolName, 'mcp')).toBe(true);
      expect(registeredTools.has('super_dispatch_child')).toBe(false);
      expect(registeredTools.has('super-agent__shared_search')).toBe(false);
      expect(registeredTools.has('other-plugin__shared_search')).toBe(true);
      expect(toolPolicy.isToolActive('other-plugin__shared_search', 'user')).toBe(true);
      expect(registeredTools.has('super_global_helper')).toBe(true);
      expect(toolPolicy.isToolDenied(gatedMcpToolName, 'mcp')).toBe(true);
      expect(toolPolicy.isToolActive(gatedMcpToolName, 'mcp')).toBe(false);
      expect(toolPolicy.isToolActive(freeMcpToolName, 'mcp')).toBe(true);
      expect(await stepReminder(true)).toBeUndefined();

      failNextMetadataWrite = true;
      await expect(agentModeService.setActiveModes(['super-agent:orchestrator'])).rejects.toThrow(
        'disk write failed',
      );
      expect(agentModeService.activeModes).toEqual([]);
      expect(statusUpdates).toHaveLength(0);

      await agentModeService.setActiveModes(['super-agent:orchestrator']);
      expect(agentModeService.activeModes).toEqual(['super-agent:orchestrator']);
      expect(customMeta[PLUGIN_MODES_METADATA_KEY]).toEqual(['super-agent:orchestrator']);
      expect(registeredTools.has('super_dispatch_child')).toBe(true);
      expect(registeredTools.has('super-agent__shared_search')).toBe(true);
      expect(activeLoopTools.has('super_dispatch_child')).toBe(true);
      expect(toolPolicy.isToolDenied(gatedMcpToolName, 'mcp')).toBe(false);
      expect(toolPolicy.isToolActive(gatedMcpToolName, 'mcp')).toBe(true);

      const turn1Step1 = await stepReminder(true);
      expect(turn1Step1).toContain('<plugin_mode id="super-agent:orchestrator" title="编排模式">');
      expect(turn1Step1).toContain('Follow orchestrator ledger protocol.');
      expect(await stepReminder(false)).toBeUndefined();
      expect(await stepReminder(false)).toBeUndefined();
      expect(await stepReminder(true)).toBeUndefined();
      expect(statusUpdates.length).toBeGreaterThan(0);

      loopMessages.push({
        role: 'user',
        attributes: { origin: { kind: 'compaction_summary' } },
      });
      const afterCompaction = await stepReminder(true);
      expect(afterCompaction).toContain('Follow orchestrator ledger protocol.');
      expect(await stepReminder(false)).toBeUndefined();

      await agentModeService.setActiveModes([]);
      expect(agentModeService.activeModes).toEqual([]);
      expect(customMeta[PLUGIN_MODES_METADATA_KEY]).toBeUndefined();
      expect(registeredTools.has('super_dispatch_child')).toBe(false);
      expect(activeLoopTools.has('super_dispatch_child')).toBe(false);
      expect(registeredTools.has('other-plugin__shared_search')).toBe(true);
      expect(registeredTools.has('super_global_helper')).toBe(true);
      expect(toolPolicy.isToolDenied(gatedMcpToolName, 'mcp')).toBe(true);
      expect(toolPolicy.isToolActive(gatedMcpToolName, 'mcp')).toBe(false);
      const exitReminder = await stepReminder(true);
      expect(exitReminder).toContain('super-agent:orchestrator');
      expect(exitReminder).toContain('now off');
      expect(await stepReminder(false)).toBeUndefined();
      expect(await stepReminder(true)).toBeUndefined();

      uiPluginsEnabled = false;
      flagChanged.fire();
      expect(toolPolicy.isToolDenied(gatedMcpToolName, 'mcp')).toBe(false);
      expect(toolPolicy.isToolActive(gatedMcpToolName, 'mcp')).toBe(true);
      await agentModeService.setActiveModes(['super-agent:orchestrator']);
      expect(await stepReminder(true)).toBeUndefined();
    } finally {
      toolPolicy.dispose();
      agentModeService.dispose();
      agentRuntimeTools.dispose();
      sessionPluginModes.dispose();
      runtimeToolService.dispose();
    }
  });
});
