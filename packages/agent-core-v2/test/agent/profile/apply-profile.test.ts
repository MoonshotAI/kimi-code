import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as nativeJoin, resolve } from 'node:path';
import { join, normalize } from 'pathe';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Emitter, Event } from '#/_base/event';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { type ResolvedAgentProfile } from '#/agent/profile/profile';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import type { Environment, EnvironmentCapability, EnvironmentKind, EnvironmentStatus } from '#/environment/environment';
import { ENVIRONMENT_PATHS } from '#/environment/environmentDefaults';
import { stubAgentEnvironment } from '../../environment/stubs';
import { normalizeAgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IPluginService } from '#/app/plugin/plugin';
import type { EnabledPluginSystemPrompt } from '#/app/plugin/types';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import {
  BUILTIN_SKILL_SOURCE_ID,
  PLUGIN_SKILL_SOURCE_ID,
} from '#/features/skill/catalog/skillSource';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import {
  CONTAINER_ENVIRONMENT_NOTICE,
  CUSTOM_ENVIRONMENT_NOTICE,
  DEFAULT_PRODUCT_NAME,
  LOCAL_ENVIRONMENT_NOTICE,
  REMOTE_ENVIRONMENT_NOTICE,
  renderSystemPromptResult,
} from '#/app/agentProfileCatalog/profile-shared';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';

import { stubAgentIdentity } from '../../app/agentIdentity/stubs';
import { hostPathClass } from '../../mcpCore/stubs';

import {
  agentService,
  appService,
  execEnvServices,
  hostEnvironmentServices,
  openTestAgent,
  sessionService,
  type TestAgentContext,
  type TestAgentOptions,
  type TestAgentServiceOverride,
} from '../../harness';

const profile: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'agents-profile',
  systemPrompt: (context) =>
    typeof context['agentsMd'] === 'string' ? (context['agentsMd'] as string) : '',
  tools: [],
});

const pluginProfile: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'plugin-profile',
  systemPrompt: (context) =>
    typeof context['pluginSections'] === 'string' ? context['pluginSections'] : '',
  tools: [],
});

const skillsProfile: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'skills-profile',
  systemPrompt: (context) => `skills:${context.skills ?? ''}`,
  tools: ['Skill'],
});

const agentsAndPluginsProfile: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'agents-and-plugins-profile',
  systemPrompt: (context) =>
    `agents:${typeof context['agentsMd'] === 'string' ? context['agentsMd'] : ''}\n` +
    `plugins:${context['pluginSections'] ?? ''}`,
  tools: [],
});

const exactProfile: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'exact-profile',
  systemPrompt: (context) =>
    [
      `cwd:${context.cwd ?? ''}`,
      `os:${context.osKind ?? ''}`,
      `shell:${context.shellName ?? ''}:${context.shellPath ?? ''}`,
      `agents:${context.agentsMd ?? ''}`,
      `ls:${context.cwdListing ?? ''}`,
      `extra:${context.additionalDirsInfo ?? ''}`,
    ].join('\n'),
  tools: ['Read', 'Write'],
});

describe('AgentLoopService.applyProfile', () => {
  let ctx: TestAgentContext;
  let homeDir: string;
  let workDir: string;

  beforeEach(async () => {
    homeDir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-home-'));
    workDir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-work-'));
  });

  afterEach(async () => {
    await ctx?.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  async function buildContext(
    ...extra: readonly (TestAgentServiceOverride | TestAgentOptions)[]
  ): Promise<{ ctx: TestAgentContext; profile: IAgentLoopService }> {
    const fs = new HostFileSystem();
    ctx = await openTestAgent(
      execEnvServices({ hostFs: fs }),
      hostEnvironmentServices(homeDir, hostPathClass),
      { cwd: workDir },
      ...extra,
    );
    return { ctx, profile: ctx.get(IAgentLoopService) };
  }

  describe('custom identity', () => {
    const selfNaming: ResolvedAgentProfile = normalizeAgentProfile({
      name: 'self-naming',
      systemPrompt: (context) => `You are ${context.productName ?? DEFAULT_PRODUCT_NAME}`,
      tools: [],
    });

    it('names the agent after the configured identity', async () => {
      const { profile: svc } = await buildContext(
        appService(IAgentIdentity, stubAgentIdentity({ displayName: 'Acme Dev', slug: 'acme' })),
      );

      await svc.applyProfile(selfNaming);

      expect(svc.data().systemPrompt).toBe('You are Acme Dev');
    });

    it('keeps the built-in product name when no identity is configured', async () => {
      const { profile: svc } = await buildContext(
        appService(IAgentIdentity, stubAgentIdentity()),
      );

      await svc.applyProfile(selfNaming);

      expect(svc.data().systemPrompt).toBe(`You are ${DEFAULT_PRODUCT_NAME}`);
    });
  });

  it('marks plan mode available only when the profile can submit plans', async () => {
    const planAware = (name: string, tools: readonly string[]): ResolvedAgentProfile =>
      normalizeAgentProfile({
        name,
        systemPrompt: (context) => `plan:${context.planModeAvailable === true ? 'yes' : 'no'}`,
        tools,
      });
    const { profile: svc } = await buildContext();

    await svc.applyProfile(planAware('with-exit-plan', ['Read', 'ExitPlanMode']));
    expect(svc.data().systemPrompt).toBe('plan:yes');

    await svc.applyProfile(planAware('without-exit-plan', ['Read']));
    expect(svc.data().systemPrompt).toBe('plan:no');
  });

  it('loads AGENTS.md into the rendered system prompt', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    const { profile: svc } = await buildContext();

    await svc.applyProfile(profile);

    expect(svc.data().systemPrompt).toContain('project instructions');
    expect(svc.data().systemPrompt).toContain(`<!-- From: ${join(workDir, 'AGENTS.md')} -->`);
    expect(svc.getAgentsMdWarning()).toBeUndefined();
  });

  it('seeds change-notifier beliefs from the applied profile context', async () => {
    const seedBeliefs = vi.fn<IAgentChangeNotifierService['seedBeliefs']>();
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    const { profile: svc } = await buildContext(
      agentService(IAgentChangeNotifierService, {
        _serviceBrand: undefined,
        notifyAgentsMdChanges: async () => {},
        notifySkillChanges: async () => {},
        notifySubagentChanges: async () => {},
        notifyWorkspaceDirsChanges: async () => {},
        notifyAllChanges: async () => {},
        prepareForReload: () => ({
          previousSubagentNames: [],
          restoreAfterFailure: async () => {},
        }),
        seedBeliefs,
        syncAgentsMdSnapshot: async () => {},
        mute: () => {},
        unmute: () => {},
      }),
    );

    await svc.applyProfile(profile);

    expect(seedBeliefs).toHaveBeenCalledTimes(1);
    const seed = seedBeliefs.mock.calls[0]?.[0];
    expect(seed?.agentsMdPaths).toEqual([normalize(join(workDir, 'AGENTS.md'))]);
    expect(seed?.agentsMd).toContain('project instructions');
  });

  it('renders the complete environment context exactly', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    const { profile: svc } = await buildContext();

    await svc.applyProfile(exactProfile);

    expect(svc.data().systemPrompt).toBe(exactSystemPrompt(workDir, 'project instructions'));
  });

  it('maps prompt context roots through the bound environment workspace view', async () => {
    const mappedDir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-mapped-'));
    const localExtra = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-extra-local-'));
    const mappedExtra = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-extra-mapped-'));
    try {
      await writeFile(join(workDir, 'local-only.txt'), 'x', 'utf-8');
      await writeFile(join(mappedDir, 'mapped-only.txt'), 'x', 'utf-8');
      await writeFile(join(localExtra, 'extra-local.txt'), 'x', 'utf-8');
      await writeFile(join(mappedExtra, 'extra-mapped.txt'), 'x', 'utf-8');
      const mapping = new Map([
        [workDir, mappedDir],
        [localExtra, mappedExtra],
      ]);
      const fs = new HostFileSystem();
      const { profile: svc } = await buildContext(
        agentService(
          IAgentEnvironmentService,
          mappedEnvironmentService(fs, homeDir, (path) => mapping.get(path) ?? path, ['fs'], workDir),
        ),
      );

      await svc.applyProfile(exactProfile, { additionalDirs: [localExtra] });

      const prompt = svc.data().systemPrompt;
      expect(prompt).toContain(`cwd:${mappedDir}`);
      expect(prompt).toContain('mapped-only.txt');
      expect(prompt).not.toContain('local-only.txt');
      expect(prompt).toContain(`### ${mappedExtra}`);
      expect(prompt).toContain('extra-mapped.txt');
      expect(prompt).not.toContain('extra-local.txt');
    } finally {
      await rm(mappedDir, { recursive: true, force: true });
      await rm(localExtra, { recursive: true, force: true });
      await rm(mappedExtra, { recursive: true, force: true });
    }
  });

  it('renders the binding-derived workspace workDir instead of the host session cwd', async () => {
    const bindingDir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-binding-'));
    try {
      await writeFile(join(bindingDir, 'binding-only.txt'), 'x', 'utf-8');
      await writeFile(join(workDir, 'host-only.txt'), 'x', 'utf-8');
      const { profile: svc } = await buildContext(
        agentService(ISessionWorkspaceContext, {
          _serviceBrand: undefined,
          workDir: bindingDir,
          additionalDirs: [],
          resolve: (rel: string) => resolve(bindingDir, rel),
          isWithin: () => true,
          assertAllowed: (absPath: string) => absPath,
          setWorkDir: () => {},
        }),
      );

      await svc.applyProfile(exactProfile);

      const prompt = svc.data().systemPrompt;
      expect(prompt).toContain(`cwd:${bindingDir}`);
      expect(prompt).toContain('binding-only.txt');
      expect(prompt).not.toContain(`cwd:${workDir}`);
      expect(prompt).not.toContain('host-only.txt');
    } finally {
      await rm(bindingDir, { recursive: true, force: true });
    }
  });

  it('skips the directory listing when the bound environment has no fs capability', async () => {
    const fs = new HostFileSystem();
    const { profile: svc } = await buildContext(
      agentService(IAgentEnvironmentService, mappedEnvironmentService(fs, homeDir, (path) => path, [], workDir)),
    );

    await svc.applyProfile(exactProfile);

    const prompt = svc.data().systemPrompt;
    expect(prompt).toContain(`cwd:${workDir}`);
    expect(prompt).toContain('ls:\nextra:');
  });

  it('keeps the system prompt frozen until an explicit applyProfile rebuild', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'old instructions', 'utf-8');
    const { profile: svc } = await buildContext();
    await svc.applyProfile(exactProfile);
    const before = svc.data().systemPrompt;
    await writeFile(join(workDir, 'AGENTS.md'), 'new instructions', 'utf-8');

    expect(svc.data().systemPrompt).toBe(before);

    await svc.applyProfile(exactProfile);

    expect(svc.data().systemPrompt).toBe(exactSystemPrompt(workDir, 'new instructions'));
  });

  it('caches an agents-md warning when the content exceeds the 32 KB soft budget', async () => {
    const largeContent = 'x'.repeat(40 * 1024);
    await writeFile(join(workDir, 'AGENTS.md'), largeContent, 'utf-8');
    const { ctx: context, profile: svc } = await buildContext();

    await svc.applyProfile(profile);

    expect(svc.data().systemPrompt).toContain(largeContent);
    const warning = svc.getAgentsMdWarning();
    expect(warning).toBeDefined();
    expect(warning).toContain('exceeds the recommended');

    const events = context.newEvents() as readonly {
      event: string;
      args?: { code?: string };
    }[];
    expect(
      events.some(
        (entry) => entry.event === 'warning' && entry.args?.code === 'agents-md-oversized',
      ),
    ).toBe(true);
  });

  it('does not cache a warning when the content is within the budget', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'small instructions', 'utf-8');
    const { profile: svc } = await buildContext();

    await svc.applyProfile(profile);

    expect(svc.getAgentsMdWarning()).toBeUndefined();
  });

  it('injects enabled plugin system-prompt sections into the rendered prompt', async () => {
    const sections = {
      value: [{ pluginId: 'demo', content: 'Always cite sources.' }] as readonly EnabledPluginSystemPrompt[],
    };
    const { profile: svc } = await buildContext(appService(IPluginService, pluginStub(sections)));

    await svc.applyProfile(pluginProfile);

    expect(svc.data().systemPrompt).toBe(
      '<!-- From: plugin demo -->\nAlways cite sources.',
    );
  });

  it('keeps the rendered prompt frozen when the plugin skill source reloads', async () => {
    const sections = {
      value: [{ pluginId: 'demo', content: 'V1' }] as readonly EnabledPluginSystemPrompt[],
    };
    const change = new Emitter<string>();
    const { profile: svc } = await buildContext(
      appService(IPluginService, pluginStub(sections)),
      skillCatalogWithChange(change),
    );
    await svc.applyProfile(pluginProfile);
    const before = svc.data().systemPrompt;
    expect(before).toContain('V1');

    sections.value = [{ pluginId: 'demo', content: 'V2' }];
    change.fire(PLUGIN_SKILL_SOURCE_ID);
    await svc.applyProfile(pluginProfile);

    expect(svc.data().systemPrompt).toBe(before);
    change.dispose();
  });

  it('does not change a live agent prompt when the contributing plugin is uninstalled', async () => {
    const sections = {
      value: [
        { pluginId: 'demo', content: 'Always cite sources.' },
      ] as readonly EnabledPluginSystemPrompt[],
    };
    const { profile: svc } = await buildContext(appService(IPluginService, pluginStub(sections)));
    await svc.applyProfile(pluginProfile);
    const before = svc.data().systemPrompt;

    sections.value = [];
    await svc.applyProfile(pluginProfile);

    expect(svc.data().systemPrompt).toBe(before);
  });

  it('does not change a live agent prompt when a plugin is installed', async () => {
    const sections = { value: [] as readonly EnabledPluginSystemPrompt[] };
    const { profile: svc } = await buildContext(appService(IPluginService, pluginStub(sections)));
    await svc.applyProfile(pluginProfile);
    const before = svc.data().systemPrompt;

    sections.value = [{ pluginId: 'demo', content: 'Always cite sources.' }];
    await svc.applyProfile(pluginProfile);

    expect(svc.data().systemPrompt).toBe(before);
  });

  it('freezes plugin sections only once the plugin snapshot has loaded', async () => {
    const sections = { value: [] as readonly EnabledPluginSystemPrompt[] };
    const loaded = { value: false };
    const { profile: svc } = await buildContext(appService(IPluginService, pluginStub(sections, loaded)));
    await svc.applyProfile(pluginProfile);
    expect(svc.data().systemPrompt).toBe('');

    loaded.value = true;
    sections.value = [{ pluginId: 'demo', content: 'V1' }];
    await svc.applyProfile(pluginProfile);

    expect(svc.data().systemPrompt).toContain('<!-- From: plugin demo -->');
  });

  it('lets a freshly built agent snapshot the current plugin sections', async () => {
    const sections = {
      value: [{ pluginId: 'demo', content: 'V1' }] as readonly EnabledPluginSystemPrompt[],
    };
    const first = await buildContext(appService(IPluginService, pluginStub(sections)));
    await first.profile.applyProfile(pluginProfile);
    expect(first.profile.data().systemPrompt).toContain('V1');

    sections.value = [{ pluginId: 'demo', content: 'V2' }];
    const second = await buildContext(appService(IPluginService, pluginStub(sections)));
    await second.profile.applyProfile(pluginProfile);

    expect(second.profile.data().systemPrompt).toContain('V2');
    await first.ctx.dispose();
  });

  it('keeps plugin sections frozen across rebuilds while other prompt inputs re-render', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'old instructions', 'utf-8');
    const sections = {
      value: [{ pluginId: 'demo', content: 'cite' }] as readonly EnabledPluginSystemPrompt[],
    };
    const { profile: svc } = await buildContext(appService(IPluginService, pluginStub(sections)));
    await svc.applyProfile(agentsAndPluginsProfile);
    expect(svc.data().systemPrompt).toContain('old instructions');
    expect(svc.data().systemPrompt).toContain('cite');

    sections.value = [];
    await writeFile(join(workDir, 'AGENTS.md'), 'new instructions', 'utf-8');
    await svc.applyProfile(agentsAndPluginsProfile);

    expect(svc.data().systemPrompt).toContain('new instructions');
    expect(svc.data().systemPrompt).toContain('cite');
  });

  it('keeps the skill listing frozen when the builtin skill source reloads', async () => {
    const change = new Emitter<string>();
    const listing = { value: 'before' };
    const catalog = {
      getModelSkillListing: () => listing.value,
    } as unknown as SkillCatalog;
    const { profile: svc } = await buildContext(skillCatalogWithChange(change, catalog));
    await svc.applyProfile(skillsProfile);
    expect(svc.data().systemPrompt).toBe('skills:before');

    listing.value = 'after';
    change.fire(BUILTIN_SKILL_SOURCE_ID);
    await svc.applyProfile(skillsProfile);

    expect(svc.data().systemPrompt).toBe('skills:before');
    change.dispose();
  });

  it('does not rebuild the system prompt when the plugin skill source changes', async () => {
    let renders = 0;
    const countingProfile: ResolvedAgentProfile = normalizeAgentProfile({
      name: 'counting-profile',
      systemPrompt: () => `render:${++renders}`,
      tools: [],
    });
    const change = new Emitter<string>();
    const { profile: svc } = await buildContext(skillCatalogWithChange(change));
    await svc.applyProfile(countingProfile);
    expect(svc.data().systemPrompt).toBe('render:1');

    change.fire(PLUGIN_SKILL_SOURCE_ID);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(svc.data().systemPrompt).toBe('render:1');
    change.dispose();
  });

  it('does not rebuild the system prompt when the builtin skill source changes', async () => {
    let renders = 0;
    const countingProfile: ResolvedAgentProfile = normalizeAgentProfile({
      name: 'counting-profile',
      systemPrompt: () => `render:${++renders}`,
      tools: [],
    });
    const change = new Emitter<string>();
    const { profile: svc } = await buildContext(skillCatalogWithChange(change));
    await svc.applyProfile(countingProfile);
    expect(svc.data().systemPrompt).toBe('render:1');

    change.fire(BUILTIN_SKILL_SOURCE_ID);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(svc.data().systemPrompt).toBe('render:1');
    change.dispose();
  });

  it('skips plugin sections beyond the aggregate byte budget and warns once', async () => {
    const large = 'x'.repeat(48 * 1024);
    const sections = {
      value: [
        { pluginId: 'first', content: large },
        { pluginId: 'second', content: large },
      ] as readonly EnabledPluginSystemPrompt[],
    };
    const change = new Emitter<string>();
    const { ctx: context, profile: svc } = await buildContext(
      appService(IPluginService, pluginStub(sections)),
      skillCatalogWithChange(change),
    );

    await svc.applyProfile(pluginProfile);
    expect(svc.data().systemPrompt).toContain('<!-- From: plugin first -->');
    expect(svc.data().systemPrompt).not.toContain('<!-- From: plugin second -->');

    sections.value = [...sections.value, { pluginId: 'third', content: 'small' }];
    change.fire(PLUGIN_SKILL_SOURCE_ID);
    await svc.applyProfile(pluginProfile);

    expect(svc.data().systemPrompt).toContain('<!-- From: plugin first -->');
    expect(svc.data().systemPrompt).not.toContain('<!-- From: plugin second -->');
    expect(svc.data().systemPrompt).not.toContain('<!-- From: plugin third -->');
    const events = context.newEvents() as readonly {
      event: string;
      args?: { code?: string };
    }[];
    const warnings = events.filter(
      (entry) => entry.event === 'warning' && entry.args?.code === 'plugin-sections-oversized',
    );
    expect(warnings).toHaveLength(1);
    change.dispose();
  });

  describe('environment notice by bound environment kind', () => {
    const builtinTemplateProfile: ResolvedAgentProfile = normalizeAgentProfile({
      name: 'builtin-template-profile',
      renderSystemPrompt: (context) => renderSystemPromptResult('', context, { skillActive: false }),
      tools: ['Read'],
    });

    it('uses the local non-sandbox notice on the default local environment', async () => {
      const { profile: svc } = await buildContext();

      await svc.applyProfile(builtinTemplateProfile);

      expect(svc.data().systemPrompt).toContain(LOCAL_ENVIRONMENT_NOTICE);
    });

    it.each([
      { label: 'container', environmentId: 'dev-container', kind: 'container' as const, expected: CONTAINER_ENVIRONMENT_NOTICE },
      { label: 'remote', environmentId: 'dev-box', kind: 'remote' as const, expected: REMOTE_ENVIRONMENT_NOTICE },
      { label: 'custom', environmentId: 'custom-runner', kind: 'custom' as const, expected: CUSTOM_ENVIRONMENT_NOTICE },
      { label: 'non-local without explicit kind', environmentId: 'external', kind: undefined, expected: CUSTOM_ENVIRONMENT_NOTICE },
    ])('renders the $label environment notice when bound to that environment', async ({ environmentId, kind, expected }) => {
      const fs = new HostFileSystem();
      const { profile: svc } = await buildContext(
        agentService(
          IAgentEnvironmentService,
          mappedEnvironmentService(fs, homeDir, (path) => path, ['fs'], workDir, { environmentId, kind }),
        ),
      );

      await svc.applyProfile(builtinTemplateProfile);

      expect(svc.data().systemPrompt).toContain(expected);
      expect(svc.data().systemPrompt).not.toContain(LOCAL_ENVIRONMENT_NOTICE);
    });
  });
});

function skillCatalogWithChange(
  change: Emitter<string>,
  catalog: SkillCatalog = new InMemorySkillCatalog(),
): TestAgentServiceOverride {
  return sessionService(ISessionSkillCatalog, {
    _serviceBrand: undefined,
    catalog,
    ready: Promise.resolve(),
    onDidChange: change.event,
    load: async () => {},
    reload: async () => {},
    list: async () => [],
  });
}

function pluginStub(
  sections: { value: readonly EnabledPluginSystemPrompt[] },
  loaded: { value: boolean } = { value: true },
): IPluginService {
  return {
    onDidReload: Event.None as IPluginService['onDidReload'],
    hasLoadedSnapshot: () => loaded.value,
    enabledPluginIds: () => undefined,
    pluginSkillRoots: async () => [],
    enabledSessionStarts: async () => [],
    enabledSystemPrompts: async () => sections.value,
    enabledMcpServers: async () => ({}),
    mcpServerEntries: async () => [],
    enabledHooks: async () => [],
    listPluginCommands: async () => [],
  } as unknown as IPluginService;
}

function exactSystemPrompt(workDir: string, agentsMd: string): string {
  return [
    `cwd:${workDir}`,
    'os:Linux',
    'shell:bash:/bin/bash',
    `agents:<!-- From: ${join(workDir, 'AGENTS.md')} -->\n${agentsMd}`,
    'ls:\u2514\u2500\u2500 AGENTS.md',
    'extra:',
  ].join('\n');
}

function mappedEnvironmentService(
  fs: HostFileSystem,
  homeDir: string,
  map: (path: string) => string,
  capabilities: readonly EnvironmentCapability[] = ['fs'],
  workDir?: string,
  options?: { readonly environmentId?: string; readonly kind?: EnvironmentKind },
): IAgentEnvironmentService {
  const environment: Environment = {
    identity: { environmentId: options?.environmentId ?? 'mapped', generation: 'g1' },
    kind: options?.kind,
    capabilities: new Set(capabilities),
    host: {
      osKind: 'Linux',
      osArch: 'x64',
      osVersion: 'test',
      shellName: 'bash',
      shellPath: '/bin/bash',
      pathClass: hostPathClass,
      homeDir,
    },
    path: ENVIRONMENT_PATHS[hostPathClass],
    workspace: {
      mapRoots: (roots) => ({
        workDir: map(roots.workDir),
        additionalDirs: roots.additionalDirs?.map(map),
      }),
    },
    fs,
    status: 'ready',
    onDidChangeStatus: Event.None as Event<EnvironmentStatus>,
    dispose: () => {},
  };
  return stubAgentEnvironment(environment, {
    workDir,
    isAvailable: (required = []) =>
      required.every((capability) => environment.capabilities.has(capability)),
  });
}
