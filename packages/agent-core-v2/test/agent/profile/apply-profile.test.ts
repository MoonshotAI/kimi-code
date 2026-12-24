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
import type { Environment, EnvironmentCapability, EnvironmentStatus } from '#/environment/environment';
import { ENVIRONMENT_PATHS } from '#/environment/environmentDefaults';
import { stubAgentEnvironment } from '../../environment/stubs';
import { normalizeAgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IPluginService } from '#/features/plugin/app/plugin';
import type { EnabledPluginSystemPrompt } from '#/features/plugin/app/types';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import {
  BUILTIN_SKILL_SOURCE_ID,
  PLUGIN_SKILL_SOURCE_ID,
} from '#/features/skill/catalog/skillSource';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { DEFAULT_PRODUCT_NAME } from '#/app/agentProfileCatalog/profile-shared';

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

const agentsProfile: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'agents-profile',
  systemPrompt: (context) =>
    typeof context['agentsMd'] === 'string' ? (context['agentsMd'] as string) : '',
  tools: [],
});

const contextShapeProfile: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'context-shape-profile',
  systemPrompt: (context) =>
    [
      `cwd:${context.cwd ?? ''}`,
      `ls:${context.cwdListing ?? 'none'}`,
      `extra:${context.additionalDirsInfo ?? 'none'}`,
      `os:${context.osKind ?? 'none'}`,
      `shell:${context.shellName ?? 'none'}`,
      `skills:${context.skills ?? 'none'}`,
      `plugins:${context.pluginSections ?? 'none'}`,
      `org:${context.organizationInstructions ?? 'none'}`,
      `paths:${((context['agentsMdPaths'] as readonly string[] | undefined) ?? []).join('|')}`,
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

  it('does not load AGENTS.md into builtin-style rendered system prompt fields', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    const { profile: svc } = await buildContext();
    const staticProfile = normalizeAgentProfile({
      name: 'static-profile',
      renderSystemPrompt: (context) => ({
        text: `static prompt for ${context.cwd ?? ''}`,
        environment: { cwd: context.cwd ?? '' },
      }),
    });

    await svc.applyProfile(staticProfile);

    expect(svc.data().systemPrompt).toBe(`static prompt for ${workDir}`);
    expect(svc.getAgentsMdWarning()).toBeUndefined();
  });

  it('seeds change-notifier beliefs and agentsMdPaths without notify methods', async () => {
    const seedBeliefs = vi.fn<IAgentChangeNotifierService['seedBeliefs']>();
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    const { profile: svc } = await buildContext(
      agentService(IAgentChangeNotifierService, {
        _serviceBrand: undefined,
        notifyAllChanges: async () => {},
        prepareForReload: () => ({
          restoreAfterFailure: async () => {},
        }),
        seedBeliefs,
        syncAgentsMdSnapshot: async () => {},
        mute: () => {},
        unmute: () => {},
      }),
    );

    await svc.applyProfile(agentsProfile);

    expect(seedBeliefs).toHaveBeenCalledTimes(1);
    const seed = seedBeliefs.mock.calls[0]?.[0];
    expect(seed?.agentsMdPaths).toEqual([normalize(join(workDir, 'AGENTS.md'))]);
    expect(seed?.agentsMd).toContain('project instructions');
  });

  it('provides cwd and agentsMdPaths in context while omitting dynamic listing, os, skills, plugins, and organization fields', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    const { profile: svc } = await buildContext();

    await svc.applyProfile(contextShapeProfile);

    const prompt = svc.data().systemPrompt;
    expect(prompt).toContain(`cwd:${workDir}`);
    expect(prompt).toContain('ls:none');
    expect(prompt).toContain('extra:none');
    expect(prompt).toContain('os:none');
    expect(prompt).toContain('shell:none');
    expect(prompt).toContain('skills:none');
    expect(prompt).toContain('plugins:none');
    expect(prompt).toContain('org:none');
    expect(prompt).toContain(`paths:${normalize(join(workDir, 'AGENTS.md'))}`);
  });

  it('does not scan directories, call getModelSkillListing, or call enabledSystemPrompts when applying a profile', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    const getModelSkillListing = vi.fn(() => 'SKILLS LISTING');
    const enabledSystemPrompts = vi.fn(async () => [{ pluginId: 'demo', content: 'PLUGIN' }]);
    const fs = new HostFileSystem();
    const readdirSpy = vi.spyOn(fs, 'readdir');

    const { profile: svc } = await buildContext(
      execEnvServices({ hostFs: fs }),
      sessionService(ISessionSkillCatalog, {
        _serviceBrand: undefined,
        catalog: { getModelSkillListing } as unknown as SkillCatalog,
        ready: Promise.resolve(),
        onDidChange: Event.None as Event<string>,
        load: async () => {},
        reload: async () => {},
        list: async () => [],
      }),
      appService(IPluginService, {
        enabledSystemPrompts,
        onDidReload: Event.None,
        onDidMutate: Event.None,
      } as unknown as IPluginService),
    );

    readdirSpy.mockClear();
    await svc.applyProfile(contextShapeProfile);

    expect(readdirSpy).not.toHaveBeenCalled();
    expect(getModelSkillListing).not.toHaveBeenCalled();
    expect(enabledSystemPrompts).not.toHaveBeenCalled();
  });

  it('maps context cwd through the bound environment workspace view', async () => {
    const mappedDir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-mapped-'));
    const localExtra = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-extra-local-'));
    const mappedExtra = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-extra-mapped-'));
    try {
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

      await svc.applyProfile(contextShapeProfile, { additionalDirs: [localExtra] });

      const prompt = svc.data().systemPrompt;
      expect(prompt).toContain(`cwd:${mappedDir}`);
      expect(prompt).toContain('ls:none');
      expect(prompt).not.toContain('local-only.txt');
    } finally {
      await rm(mappedDir, { recursive: true, force: true });
      await rm(localExtra, { recursive: true, force: true });
      await rm(mappedExtra, { recursive: true, force: true });
    }
  });

  it('renders the binding-derived workspace workDir instead of the host session cwd', async () => {
    const bindingDir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-apply-binding-'));
    try {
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

      await svc.applyProfile(contextShapeProfile);

      const prompt = svc.data().systemPrompt;
      expect(prompt).toContain(`cwd:${bindingDir}`);
      expect(prompt).not.toContain(`cwd:${workDir}`);
    } finally {
      await rm(bindingDir, { recursive: true, force: true });
    }
  });

  it('caches an agents-md warning when the content exceeds the 32 KB soft budget', async () => {
    const largeContent = 'x'.repeat(40 * 1024);
    await writeFile(join(workDir, 'AGENTS.md'), largeContent, 'utf-8');
    const { ctx: context, profile: svc } = await buildContext();

    await svc.applyProfile(agentsProfile);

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

    await svc.applyProfile(agentsProfile);

    expect(svc.getAgentsMdWarning()).toBeUndefined();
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

  it('does not read tools or plugin sections into context even when sections exist', async () => {
    const sections = {
      value: [
        { pluginId: 'first', content: 'x'.repeat(48 * 1024) },
        { pluginId: 'second', content: 'x'.repeat(48 * 1024) },
      ] as readonly EnabledPluginSystemPrompt[],
    };
    const { profile: svc } = await buildContext(
      appService(IPluginService, {
        enabledSystemPrompts: async () => sections.value,
        onDidReload: Event.None,
        onDidMutate: Event.None,
      } as unknown as IPluginService),
    );

    await svc.applyProfile(contextShapeProfile);

    expect(svc.data().systemPrompt).toContain('plugins:none');
    const events = ctx.newEvents() as readonly { event: string; args?: { code?: string } }[];
    expect(
      events.filter((entry) => entry.args?.code === 'plugin-sections-oversized'),
    ).toHaveLength(0);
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

function mappedEnvironmentService(
  fs: HostFileSystem,
  homeDir: string,
  map: (path: string) => string,
  capabilities: readonly EnvironmentCapability[] = ['fs'],
  workDir?: string,
): IAgentEnvironmentService {
  const environment: Environment = {
    identity: { environmentId: 'mapped', generation: 'g1' },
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
