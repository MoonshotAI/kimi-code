import { beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { parse, sep } from 'node:path';

import { join } from 'pathe';

import { createScopedChildHandle } from '#/_base/di/scope';
import { _clearScopedRegistryForTests, registerScopedService } from '#/_base/di/scope';
import { createScopedTestHost, stubPair } from '#/_base/di/test';
import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { AsyncEmitter, Emitter, Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IPluginService } from '#/app/plugin/plugin';
import { PluginService } from '#/app/plugin/pluginService';
import { type PluginReloadEvent } from '#/app/plugin/types';
import { IRegionService } from '#/app/region/region';
import { LifecycleScope } from '#/app/scopes';
import { IAppStateService } from '#/app/state/appState';
import { AppStateService } from '#/app/state/appStateService';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import {
  BuiltinSkillSource,
  IBuiltinSkillSource,
} from '#/features/skill/catalog/builtinSkillSource';
import {
  EXTRA_SKILL_DIRS_SECTION,
  isHiddenFromModel,
  MERGE_ALL_AVAILABLE_SKILLS_SECTION,
  SKILLS_SECTION,
} from '#/features/skill/catalog/configSection';
import { FileSkillDiscovery } from '#/features/skill/catalog/fileSkillDiscovery';
import { InMemorySkillDiscovery } from '#/features/skill/catalog/inMemorySkillDiscovery';
import { type InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import { type ISkillSource, type SkillContribution } from '#/features/skill/catalog/skillSource';
import { type SkillRoot } from '#/features/skill/catalog/types';
import {
  IUserFileSkillSource,
  UserFileSkillSource,
} from '#/features/skill/catalog/userFileSkillSource';
import {
  ExplicitFileSkillSource,
  IExplicitFileSkillSource,
} from '#/features/skill/project/explicitFileSkillSource';
import {
  ExtraFileSkillSource,
  IExtraFileSkillSource,
} from '#/features/skill/project/extraFileSkillSource';
import {
  IPluginSkillSource,
  PluginSkillSource,
} from '#/features/skill/project/pluginSkillSource';
import {
  IProjectRootSkillSource,
  WorkspaceRootSkillSource,
} from '#/features/skill/project/rootFileSkillSource';
import { IProjectSkillCatalog } from '#/features/skill/project/projectSkillCatalog';
import {
  WorkspaceSkillCatalogService,
  workspaceSkillCatalogContributionsKey,
  workspaceSkillCatalogMergedKey,
} from '#/features/skill/project/projectSkillCatalogService';
import { IProviderService } from '#/llm-adapter/provider/provider';
import { IProjectStateService } from '#/project/state/projectState';
import { WorkspaceStateService } from '#/project/state/projectStateService';
import { IProjectContext } from '#/project/projectContext/projectContext';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';
import * as watchNamespace from '#human/utils/watch';
import { type WatchChange, type WatchOptions } from '#human/utils/watch';
import { waitForAssertion } from '#test/helpers/waitFor';

import { stubLog } from '../../../_base/log/stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubManagedPolicyService } from '../../../app/managedPolicy/stubs';
import { stubFlag } from '../../../app/flag/stubs';
import { stubProviderService } from '../../../app/provider/stubs';
import { stubSkill } from '../catalog/stubs';

const watchMockState = (() => ({
  calls: [] as { path: string; options?: WatchOptions }[],
  factory: undefined as undefined | ((path: string, options?: WatchOptions) => unknown),
  useRealWatch: false,
}))();

const watchModule = watchNamespace;
const originalWatch = watchModule.watch;
const originalWatchCandidates = watchModule.watchCandidates;

function slashPath(value: string): string {
  return value.split(sep).join('/');
}

const watch = (path: string, options?: WatchOptions) => {
  if (watchMockState.useRealWatch) return originalWatch(path, options);
  watchMockState.calls.push({ path, options });
  if (watchMockState.factory !== undefined) {
    return watchMockState.factory(path, options) as ReturnType<typeof originalWatch>;
  }
  return {
    ready: Promise.resolve(),
    onDidChange: () => ({ dispose: () => {} }),
    dispose: () => {},
  };
};

spyOn(watchModule, 'watch').mockImplementation(watch as typeof originalWatch);
spyOn(watchModule, 'watchCandidates').mockImplementation(((
  root: string,
  candidates: readonly string[],
  options?: WatchOptions,
) =>
  watchMockState.useRealWatch
    ? originalWatchCandidates(root, candidates, options)
    : watch(root, options)) as typeof watchModule.watchCandidates);

const bootstrapStub = stubBootstrap('/home');

const DIRECTORY_LINKS = await (async (): Promise<boolean> => {
  const probe = await mkdtemp(join(tmpdir(), 'configured-skill-link-probe-'));
  try {
    const target = join(probe, 'target');
    await mkdir(target);
    await symlink(target, join(probe, 'link'), 'junction');
    return true;
  } catch {
    return false;
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
})();

if (!DIRECTORY_LINKS) {
  console.info('Skipping configured skill symlink tests: directory links are unavailable');
}

function configStub(): IConfigService & {
  setExtraSkillDirs(dirs: readonly string[]): void;
  setMergeAllAvailableSkills(value: boolean): void;
  setHiddenFromModel(names: readonly string[]): void;
  setSubSkills(names: readonly string[]): void;
  fireSectionChange(domain: string): void;
} {
  let extraSkillDirs: readonly string[] = [];
  let mergeAllAvailableSkills = true;
  let hiddenFromModel: readonly string[] = [];
  let subSkills: readonly string[] = [];
  const sectionChangeListeners: Array<(event: unknown) => void> = [];
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    onDidSectionChange: (listener: (event: unknown) => void) => {
      sectionChangeListeners.push(listener);
      return { dispose: () => {} };
    },
    get: (domain: string) => {
      if (domain === EXTRA_SKILL_DIRS_SECTION) return [...extraSkillDirs];
      if (domain === MERGE_ALL_AVAILABLE_SKILLS_SECTION) return mergeAllAvailableSkills;
      if (domain === SKILLS_SECTION) {
        return { hiddenFromModel: [...hiddenFromModel], subSkills: [...subSkills] };
      }
      return undefined;
    },
    inspect: () => ({
      value: undefined,
      defaultValue: undefined,
      userValue: undefined,
      memoryValue: undefined,
    }),
    getAll: () => ({}),
    set: async () => {},
    replace: async () => {},
    reload: async () => {},
    diagnostics: () => [],
    setExtraSkillDirs: (dirs: readonly string[]) => {
      extraSkillDirs = [...dirs];
    },
    setMergeAllAvailableSkills: (value: boolean) => {
      mergeAllAvailableSkills = value;
    },
    setHiddenFromModel: (names: readonly string[]) => {
      hiddenFromModel = [...names];
    },
    setSubSkills: (names: readonly string[]) => {
      subSkills = [...names];
    },
    fireSectionChange: (domain: string) => {
      for (const listener of sectionChangeListeners) {
        listener({ domain, source: 'set', value: undefined, previousValue: undefined });
      }
    },
  } as unknown as IConfigService & {
    setExtraSkillDirs(dirs: readonly string[]): void;
    setMergeAllAvailableSkills(value: boolean): void;
    setHiddenFromModel(names: readonly string[]): void;
    setSubSkills(names: readonly string[]): void;
    fireSectionChange(domain: string): void;
  };
}

function pluginStub(
  skillRoots: readonly SkillRoot[] = [],
  reloadEmitter?: Emitter<PluginReloadEvent>,
  managedSkillRoots: readonly SkillRoot[] = [],
): IPluginService {
  return {
    _serviceBrand: undefined,
    onDidReload: reloadEmitter !== undefined ? reloadEmitter.event : () => ({ dispose: () => {} }),
    onDidMutate: () => ({ dispose: () => {} }),
    withMcpServersSuspended: async (_id, task) => task(),
    reconcileAvailability: async () => {},
    previewPlugin: async () => ({ skills: [], mcpServers: [] }),
    listPlugins: async () => [],
    installPlugin: async () => ({ id: '' }) as never,
    setPluginEnabled: async () => {},
    setPluginMcpServerEnabled: async () => {},
    removePlugin: async () => {},
    reloadPlugins: async () => ({ added: [], removed: [], errors: [] }),
    getPluginInfo: async () => {
      throw new Error('getPluginInfo is not used by these tests');
    },
    listPluginCommands: async () => [],
    checkUpdates: async () => [],
    pluginSkillRoots: async () => skillRoots,
    managedPluginSkillRoots: () => Promise.resolve(managedSkillRoots),
    pluginAgentRoots: async () => [],
    managedPluginAgentRoots: () => Promise.resolve([]),
    enabledSessionStarts: async () => [],
    enabledSystemPrompts: async () => [],
    enabledMcpServers: async () => ({}),
    enabledManagedMcpServers: () => Promise.resolve({}),
    mcpServerEntries: async () => [],
    enabledHooks: async () => [],
    enabledManagedHooks: () => Promise.resolve([]),
    hasLoadedSnapshot: () => true,
    enabledPluginIds: () => undefined,
  };
}

function managedOverrideStaticSource(
  id: string,
  priority: number,
  description?: string,
): ISkillSource {
  const skills =
    description === undefined ? [] : [stubSkill('org-plugin:shared', { description })];
  return {
    _serviceBrand: undefined,
    id,
    priority,
    load: () => Promise.resolve({ skills }),
  };
}

function managedOverrideDiscovery(): ISkillDiscovery {
  return {
    _serviceBrand: undefined,
    discover: (roots) => {
      const plugin = roots[0]?.plugin;
      const skills = [
        stubSkill('shared', {
          description: plugin?.id === 'org-plugin' ? 'from managed-plugin' : 'from plugin',
          plugin,
        }),
      ];
      return Promise.resolve({
        skills,
        variants: skills,
        skipped: [],
        scannedRoots: [],
        scannedDirectories: [],
      });
    },
  };
}

function skillDescriptionOf(
  catalog: WorkspaceSkillCatalogService,
  name: string,
): string | undefined {
  return catalog.catalog.getSkill(name)?.description;
}

function pluginSkillDescriptionOf(
  catalog: WorkspaceSkillCatalogService,
  pluginId: string,
  name: string,
): string | undefined {
  return catalog.catalog.getPluginSkill(pluginId, name)?.description;
}

function workspaceContextStub(workDir: string): IProjectContext {
  return {
    _serviceBrand: undefined,
    workspaceId: 'wd_test',
    cwd: workDir,
    source: 'local',
    meta: { id: 'wd_test', root: workDir, name: 'test', createdAt: 0, lastOpenedAt: 0 },
    persistenceScope: `sessions/wd_test`,
  };
}

function workspaceDirsStub(additionalDirs: readonly string[] = []): IProjectDirs {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    primary: '/workspace',
    additionalDirs,
    sharedAdditionalDirs: additionalDirs,
    ISessionProjectInfo: {},
    onDidChange: () => ({ dispose: () => {} }),
    addDir: async () => ({ projectRoot: '', configPath: '', additionalDirs, persisted: false }),
    mergeAdditionalDirs: async () => {},
    reload: async () => {},
    sessionInfo: () => ({
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      additionalDirs,
      ISessionProjectInfo: {},
      onDidChange: () => ({ dispose: () => {} }),
    }),
  } as unknown as IProjectDirs;
}

function makeHost(
  store: ISkillDiscovery,
  ws: IProjectContext,
  pluginRoots: readonly SkillRoot[] = [],
  explicitDirs?: readonly string[],
  pluginReloadEmitter?: Emitter<PluginReloadEvent>,
  dirs: IProjectDirs = workspaceDirsStub(),
) {
  const config = configStub();
  const host = createScopedTestHost([
    stubPair(ISkillDiscovery, store),
    stubPair(IFlagService, stubFlag(true)),
    stubPair(IBootstrapService, stubBootstrap('/home', {}, { skillDirs: explicitDirs })),
    stubPair(IConfigService, config),
    stubPair(IPluginService, pluginStub(pluginRoots, pluginReloadEmitter)),
  ]);
  const workspaceHandle = createScopedChildHandle(host.app.instantiation, 'program', 'w1', {
    seeds: [stubPair(IProjectContext, ws), stubPair(IProjectDirs, dirs)],
  });
  const disposeHost = host.dispose.bind(host);
  host.dispose = () => {
    void workspaceHandle.dispose();
    disposeHost();
  };
  return { host, workspace: workspaceHandle, config };
}

function waitForEvents(event: Event<unknown>, count: number): Promise<void> {
  return new Promise((resolve) => {
    let received = 0;
    const disposable = event(() => {
      received += 1;
      if (received === count) {
        disposable.dispose();
        resolve();
      }
    });
  });
}

class ConfiguredWatchHandle {
  readonly changes = new Emitter<WatchChange>();
  readonly onDidChange = this.changes.event;
  disposed = false;

  constructor(
    readonly path: string,
    readonly options: WatchOptions | undefined,
    readonly ready: Promise<void> = Promise.resolve(),
  ) {}

  fire(): void {
    this.changes.fire({ path: this.path, action: 'modified', kind: 'directory' });
  }

  dispose(): void {
    this.disposed = true;
    this.changes.dispose();
  }
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function withSkillCatalogWorkspace(
  run: (fixture: { readonly workDir: string; readonly skillRoot: string }) => Promise<void>,
): Promise<void> {
  const workDir = await mkdtemp(join(tmpdir(), 'skill-catalog-'));
  const skillRoot = join(workDir, '.kimi-code', 'skills');
  await mkdir(skillRoot, { recursive: true });
  try {
    await run({ workDir, skillRoot: (await realpath(skillRoot)).replaceAll('\\', '/') });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

describe('WorkspaceSkillCatalogService', () => {
  beforeEach(() => {
    watchMockState.calls = [];
    watchMockState.factory = undefined;
    watchMockState.useRealWatch = false;
    _clearScopedRegistryForTests();
    registerScopedService(LifecycleScope.App, IBuiltinSkillSource, BuiltinSkillSource);
    registerScopedService(LifecycleScope.App, IUserFileSkillSource, UserFileSkillSource);
    registerScopedService(LifecycleScope.App, IPluginService, PluginService);
    registerScopedService('program', IProjectSkillCatalog, WorkspaceSkillCatalogService);
    registerScopedService('program', IExplicitFileSkillSource, ExplicitFileSkillSource);
    registerScopedService('program', IExtraFileSkillSource, ExtraFileSkillSource);
    registerScopedService('program', IProjectRootSkillSource, WorkspaceRootSkillSource);
    registerScopedService('program', IPluginSkillSource, PluginSkillSource);
    registerScopedService(LifecycleScope.App, IAppStateService, AppStateService);
    registerScopedService('program', IProjectStateService, WorkspaceStateService);
  });

  async function seedCatalogSkill(
    workDir: string,
    name: string,
    description: string,
  ): Promise<void> {
    const dir = join(workDir, '.kimi-code', 'skills', name);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${description}\n---\n\n${description}\n`,
      'utf8',
    );
  }

  it('keeps a hidden skill out of the model listing while it stays resolvable', async () => {
    await withSkillCatalogWorkspace(async ({ workDir }) => {
      await seedCatalogSkill(workDir, 'demo', 'demo skill');
      await seedCatalogSkill(workDir, 'other', 'other skill');
      const { host, workspace, config } = makeHost(
        new FileSkillDiscovery(stubLog()),
        workspaceContextStub(workDir),
      );
      config.setHiddenFromModel(['demo']);

      try {
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        await catalog.load();

        const listing = catalog.catalog.getModelSkillListing();
        expect(listing).toContain('other');
        expect(listing).not.toContain('demo');
        expect(catalog.catalog.getSkill('demo')?.description).toBe('demo skill');
      } finally {
        host.dispose();
      }
    });
  });

  it('collapses a bundled skill out of the listing but keeps it invocable', async () => {
    await withSkillCatalogWorkspace(async ({ workDir }) => {
      await seedCatalogSkill(workDir, 'genre-rpg', 'rpg genre recipe');
      await seedCatalogSkill(workDir, 'game-art', 'pick a game art skill');
      const { host, workspace, config } = makeHost(
        new FileSkillDiscovery(stubLog()),
        workspaceContextStub(workDir),
      );
      config.setSubSkills(['genre-*']);

      try {
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        await catalog.load();

        const listing = catalog.catalog.getModelSkillListing();
        expect(listing).toContain('game-art');
        expect(listing).not.toContain('genre-rpg');

        const hidden = catalog.catalog.getSkill('genre-rpg');
        expect(hidden?.description).toBe('rpg genre recipe');
        expect(hidden?.metadata.isSubSkill).toBe(true);
        expect(hidden?.metadata.disableModelInvocation).not.toBe(true);
      } finally {
        host.dispose();
      }
    });
  });

  it('hides a skill as soon as the skills config changes', async () => {
    await withSkillCatalogWorkspace(async ({ workDir }) => {
      await seedCatalogSkill(workDir, 'demo', 'demo skill');
      const { host, workspace, config } = makeHost(
        new FileSkillDiscovery(stubLog()),
        workspaceContextStub(workDir),
      );

      try {
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        await catalog.load();
        expect(catalog.catalog.getModelSkillListing()).toContain('demo');

        config.setHiddenFromModel(['demo*']);
        config.fireSectionChange(SKILLS_SECTION);

        expect(catalog.catalog.getModelSkillListing()).not.toContain('demo');
      } finally {
        host.dispose();
      }
    });
  });

  it('discovers all workspace directories with primary and earlier dirs winning collisions', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skill-catalog-multi-root-'));
    const primary = join(base, 'primary');
    const secondary = join(base, 'secondary');
    const third = join(base, 'third');
    await seedCatalogSkill(primary, 'primary-only', 'from primary');
    await seedCatalogSkill(primary, 'shared', 'from primary');
    await seedCatalogSkill(secondary, 'secondary-only', 'from secondary');
    await seedCatalogSkill(secondary, 'shared', 'from secondary');
    await seedCatalogSkill(secondary, 'additional-shared', 'from secondary');
    await seedCatalogSkill(third, 'third-only', 'from third');
    await seedCatalogSkill(third, 'additional-shared', 'from third');
    const { host, workspace } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub(primary),
      [],
      undefined,
      undefined,
      workspaceDirsStub([secondary, third]),
    );

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      expect(catalog.catalog.getSkill('primary-only')?.description).toBe('from primary');
      expect(catalog.catalog.getSkill('secondary-only')?.description).toBe('from secondary');
      expect(catalog.catalog.getSkill('third-only')?.description).toBe('from third');
      expect(catalog.catalog.getSkill('shared')?.description).toBe('from primary');
      expect(catalog.catalog.getSkill('additional-shared')?.description).toBe('from secondary');
      expect(
        catalog.catalog
          .listSkills()
          .filter((skill) => skill.name === 'shared')
          .map((skill) => skill.description),
      ).toEqual(['from primary', 'from secondary']);
      expect(
        catalog.catalog.getSkill(
          'shared',
          slashPath(
            await realpath(join(secondary, '.kimi-code', 'skills', 'shared', 'SKILL.md')),
          ),
        )?.description,
      ).toBe('from secondary');
      expect(
        catalog.catalog.getSkill(
          'shared',
          join(third, '.kimi-code', 'skills', 'shared', 'SKILL.md'),
        ),
      ).toBeUndefined();
      const watchedPaths = watchMockState.calls.map((call) => call.path);
      for (const dir of [primary, secondary, third]) {
        expect(watchedPaths).toContain(slashPath(await realpath(dir)));
      }
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('merges global and project skills; project wins on name collision', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([
      stubSkill('global-only'),
      stubSkill('shared', { description: 'from user' }),
    ]);
    store.setProjectSkills([
      stubSkill('project-only'),
      stubSkill('shared', { description: 'from project' }),
    ]);
    const ws = workspaceContextStub('/work');
    const { host, workspace } = makeHost(store, ws);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();

    const names = catalog.catalog.listSkills().map((s) => s.name);
    expect(names).toContain('global-only');
    expect(names).toContain('project-only');
    expect(names).toContain('shared');
    expect(catalog.catalog.getSkill('shared')?.description).toBe('from project');
    host.dispose();
  });

  it('registers contributions and the merged view into the workspace state container', async () => {
    const store = new InMemorySkillDiscovery();
    store.setProjectSkills([stubSkill('project-only')]);
    const ws = workspaceContextStub('/work');
    const { host, workspace } = makeHost(store, ws);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();

    const states = workspace.accessor.get(IProjectStateService);
    const contributions = states.get(workspaceSkillCatalogContributionsKey);
    expect([...contributions.keys()]).toContain('workspace');
    expect(states.get(workspaceSkillCatalogMergedKey)).toBe(
      catalog.catalog as InMemorySkillCatalog,
    );
    expect(states.snapshot()['workspaceSkillCatalog.merged']).toBe('(InMemorySkillCatalog)');
    host.dispose();
  });

  it('orders project, user and plugin skills as project > user > plugin', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([
      stubSkill('shared', { description: 'from user' }),
      stubSkill('user-plugin', { description: 'from user' }),
    ]);
    store.setProjectSkills([stubSkill('shared', { description: 'from project' })]);
    store.setExtraSkills([
      stubSkill('shared', { description: 'from extra', source: 'extra' }),
      stubSkill('user-plugin', { description: 'from extra', source: 'extra' }),
      stubSkill('extra-plugin', { description: 'from extra', source: 'extra' }),
    ]);
    store.setPluginSkills([
      stubSkill('shared', {
        description: 'from plugin',
        source: 'extra',
        plugin: { id: 'demo' },
      }),
      stubSkill('user-plugin', {
        description: 'from plugin',
        source: 'extra',
        plugin: { id: 'demo' },
      }),
      stubSkill('extra-plugin', {
        description: 'from plugin',
        source: 'extra',
        plugin: { id: 'demo' },
      }),
    ]);
    const pluginRoot: SkillRoot = {
      path: '/plugins/demo/skills',
      source: 'extra',
      plugin: { id: 'demo' },
    };
    const ws = workspaceContextStub('/work');
    const { host, workspace, config } = makeHost(store, ws, [pluginRoot]);
    config.setExtraSkillDirs(['/']);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();

    expect(catalog.catalog.getSkill('shared')?.description).toBe('from project');
    expect(catalog.catalog.getSkill('user-plugin')?.description).toBe('from user');
    expect(catalog.catalog.getSkill('extra-plugin')?.description).toBe('from extra');
    host.dispose();
  });

  it('replaces default user and project discovery with explicitDirs', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([stubSkill('from-explicit', { description: 'from explicit' })]);
    store.setProjectSkills([stubSkill('project-only', { description: 'from project' })]);
    store.setExtraSkills([stubSkill('extra-only', { description: 'from extra', source: 'extra' })]);
    store.setPluginSkills([
      stubSkill('plugin-only', {
        description: 'from plugin',
        source: 'extra',
        plugin: { id: 'demo' },
      }),
    ]);
    const pluginRoot: SkillRoot = {
      path: '/plugins/demo/skills',
      source: 'extra',
      plugin: { id: 'demo' },
    };
    const ws = workspaceContextStub('/work');
    const { host, workspace, config } = makeHost(store, ws, [pluginRoot], ['/']);
    config.setExtraSkillDirs(['/']);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();

    expect(catalog.catalog.getSkill('from-explicit')?.description).toBe('from explicit');
    expect(catalog.catalog.getSkill('project-only')).toBeUndefined();
    expect(catalog.catalog.getSkill('extra-only')?.description).toBe('from extra');
    expect(catalog.catalog.getSkill('demo:plugin-only')?.description).toBe('from plugin');
    host.dispose();
  });

  it.each(['explicit', 'extra'] as const)(
    'refreshes the loaded catalog when a skill is added to an %s root',
    async (source) => {
      const workDir = await realpath(await mkdtemp(join(tmpdir(), 'configured-skill-watch-')));
      const skillRoot = join(workDir, 'managed', 'skills');
      const skillDir = join(skillRoot, 'new-skill');
      await mkdir(skillRoot, { recursive: true });
      watchMockState.useRealWatch = true;
      const { host, workspace, config } = makeHost(
        new FileSkillDiscovery(stubLog()),
        workspaceContextStub(workDir),
        [],
        source === 'explicit' ? ['managed/skills'] : undefined,
      );
      if (source === 'extra') config.setExtraSkillDirs([skillRoot]);

      try {
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        await catalog.load();
        const sessionData = catalog.sessionData();
        expect(sessionData.catalog.getSkill('new-skill')).toBeUndefined();

        await mkdir(skillDir);
        await writeFile(
          join(skillDir, 'SKILL.md'),
          '---\nname: new-skill\ndescription: Added after catalog load\n---\n',
        );
        await waitForAssertion(
          () => {
            expect(sessionData.catalog.getSkill('new-skill')?.description).toBe(
              'Added after catalog load',
            );
          },
          { timeout: 5000 },
        );
      } finally {
        host.dispose();
        await rm(workDir, { recursive: true, force: true });
      }
    },
  );

  it.each(['explicit', 'extra'] as const)(
    'loads %s skills before watching is ready and refreshes when watching starts',
    async (source) => {
      await withSkillCatalogWorkspace(async ({ workDir, skillRoot }) => {
        const watchReady = deferred<void>();
        const watchRoot = parse(skillRoot).root;
        watchMockState.factory = (path, options) =>
          new ConfiguredWatchHandle(
            path,
            options,
            path === watchRoot ? watchReady.promise : Promise.resolve(),
          );
        const store = new InMemorySkillDiscovery();
        const existingSkill = stubSkill('existing-skill', {
          description: 'Available before watching starts',
        });
        if (source === 'explicit') store.setUserSkills([existingSkill]);
        else store.setExtraSkills([existingSkill]);
        const { host, workspace, config } = makeHost(
          store,
          workspaceContextStub(workDir),
          [],
          source === 'explicit' ? [skillRoot] : undefined,
        );
        if (source === 'extra') config.setExtraSkillDirs([skillRoot]);
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        const loaded = catalog.load();

        try {
          await waitForAssertion(() => {
            expect(catalog.catalog.getSkill('existing-skill')?.description).toBe(
              existingSkill.description,
            );
          });
          await loaded;

          const addedSkill = stubSkill('added-skill', {
            description: 'Added before watching starts',
          });
          if (source === 'explicit') store.setUserSkills([existingSkill, addedSkill]);
          else store.setExtraSkills([existingSkill, addedSkill]);
          expect(catalog.catalog.getSkill('added-skill')).toBeUndefined();

          watchReady.resolve(undefined);
          await waitForAssertion(() => {
            expect(catalog.catalog.getSkill('added-skill')?.description).toBe(
              addedSkill.description,
            );
          });
        } finally {
          watchReady.resolve(undefined);
          await loaded.catch(() => undefined);
          host.dispose();
        }
      });
    },
  );

  for (const { scenario, existing, subdir } of [
    { scenario: 'the root link is repointed', existing: true, subdir: '' },
    { scenario: 'an ancestor link is repointed', existing: true, subdir: 'skills' },
    { scenario: 'the root link is created', existing: false, subdir: '' },
  ]) {
    it.skipIf(!DIRECTORY_LINKS)(`refreshes the configured catalog when ${scenario}`, async () => {
      const workDir = await realpath(await mkdtemp(join(tmpdir(), 'explicit-skill-link-')));
      const configured = join(workDir, 'configured');
      const oldTarget = join(workDir, 'original');
      const newTarget = join(workDir, 'replacement');
      const stagedLink = join(workDir, 'staged');
      const writeSkill = async (target: string, name: string, description: string) => {
        const dir = join(target, subdir, name);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, 'SKILL.md'),
          `---\nname: ${name}\ndescription: ${description}\n---\n`,
        );
      };
      if (existing) {
        await writeSkill(oldTarget, 'seed', 'Original target');
        await symlink(oldTarget, configured, 'junction');
      }
      await writeSkill(newTarget, 'seed', 'Replacement target');
      await symlink(newTarget, stagedLink, 'junction');
      watchMockState.useRealWatch = true;
      const { host, workspace } = makeHost(
        new FileSkillDiscovery(stubLog()),
        workspaceContextStub(workDir),
        [],
        [join(configured, subdir)],
      );

      try {
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        await catalog.load();
        const sessionData = catalog.sessionData();
        expect(sessionData.catalog.getSkill('seed')?.description).toBe(
          existing ? 'Original target' : undefined,
        );

        if (existing) await rename(configured, join(workDir, 'retired'));
        await rename(stagedLink, configured);
        await waitForAssertion(
          () => {
            expect(sessionData.catalog.getSkill('seed')?.description).toBe('Replacement target');
          },
          { timeout: 5000 },
        );

        await writeSkill(newTarget, 'after-switch', 'Added after the target changed');
        await waitForAssertion(
          () => {
            expect(sessionData.catalog.getSkill('after-switch')?.description).toBe(
              'Added after the target changed',
            );
          },
          { timeout: 5000 },
        );
      } finally {
        host.dispose();
        await rm(workDir, { recursive: true, force: true });
      }
    });
  }

  it.each(['explicit', 'extra'] as const)(
    'watches missing %s roots through ancestors, debounces changes, and disposes handles',
    async (sourceKind) => {
      const workDir = await realpath(await mkdtemp(join(tmpdir(), 'configured-skill-disposal-')));
      const configured = join(workDir, 'missing', 'nested', 'skills');
      const handles: ConfiguredWatchHandle[] = [];
      watchMockState.factory = (path, options) => {
        const handle = new ConfiguredWatchHandle(path, options);
        handles.push(handle);
        return handle;
      };
      const config = configStub();
      config.setExtraSkillDirs(sourceKind === 'extra' ? [configured] : []);
      const discovery = new InMemorySkillDiscovery();
      let source: ExplicitFileSkillSource | ExtraFileSkillSource | undefined;

      try {
        source =
          sourceKind === 'explicit'
            ? new ExplicitFileSkillSource(
                discovery,
                workspaceContextStub(workDir),
                stubBootstrap('/home', {}, { skillDirs: [configured] }),
                new HostFileSystem(),
              )
            : new ExtraFileSkillSource(
                discovery,
                config,
                workspaceContextStub(workDir),
                stubBootstrap('/home'),
                workspaceDirsStub(),
                new HostFileSystem(),
              );
        await source.load();
        expect(handles.length).toBeGreaterThan(0);
        let notifications = 0;
        const subscription = source.onDidChange(() => {
          notifications += 1;
        });
        try {
          const ancestor = handles.find(
            (handle) => handle.path === workDir && handle.options?.listing === false,
          );
          expect(ancestor).toBeDefined();
          expect(handles.some((handle) => handle.options?.signal === true)).toBe(false);
          if (ancestor === undefined) throw new Error('expected an existing ancestor watch');

          await mkdir(configured, { recursive: true });
          ancestor.fire();
          ancestor.fire();
          ancestor.fire();
          await waitForAssertion(() => {
            expect(
              handles.some((handle) => handle.options?.signal === true && !handle.disposed),
            ).toBe(true);
          });
          await new Promise((resolve) => setTimeout(resolve, 250));
          expect(notifications).toBe(1);

          const target = handles.find(
            (handle) => handle.options?.signal === true && !handle.disposed,
          );
          if (target === undefined) throw new Error('expected a resolved target watch');
          target.fire();
          target.fire();
          target.fire();
          await new Promise((resolve) => setTimeout(resolve, 250));
          expect(notifications).toBe(2);

          target.fire();
          if ('dispose' in source) source.dispose();
          await new Promise((resolve) => setTimeout(resolve, 250));
          expect(notifications).toBe(2);
          expect(handles.every((handle) => handle.disposed)).toBe(true);
        } finally {
          subscription.dispose();
        }
      } finally {
        if (source !== undefined && 'dispose' in source) source.dispose();
        await rm(workDir, { recursive: true, force: true });
      }
    },
  );

  it('waits for config ready before loading extra skill dirs', async () => {
    let markReady!: () => void;
    let ready = false;
    const configReady = new Promise<void>((resolve) => {
      markReady = () => {
        ready = true;
        resolve();
      };
    });
    const config = {
      ...configStub(),
      ready: configReady,
      get: (domain: string) => {
        if (domain === EXTRA_SKILL_DIRS_SECTION) return ready ? ['/'] : [];
        if (domain === MERGE_ALL_AVAILABLE_SKILLS_SECTION) return true;
        return undefined;
      },
    } as unknown as IConfigService;
    const store = new InMemorySkillDiscovery();
    store.setExtraSkills([stubSkill('extra-only', { description: 'from extra', source: 'extra' })]);
    const ws = workspaceContextStub('/work');
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, store),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, config),
      stubPair(IPluginService, pluginStub()),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, ws),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    let settled = false;
    const loading = catalog.load().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    markReady();
    await loading;

    expect(catalog.catalog.getSkill('extra-only')?.description).toBe('from extra');
    host.dispose();
  });

  it('reloads user and workspace sources when mergeAllAvailableSkills changes', async () => {
    class CountingDiscovery implements ISkillDiscovery {
      declare readonly _serviceBrand: undefined;
      calls = 0;
      async discover() {
        this.calls++;
        return {
          skills: [],
          variants: [],
          skipped: [],
          scannedRoots: [],
          scannedDirectories: [],
        };
      }
    }
    const store = new CountingDiscovery();
    const config = configStub();
    const ws = workspaceContextStub('/work');
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, store),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, config),
      stubPair(IPluginService, pluginStub()),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, ws),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();
    const afterLoad = store.calls;

    const reloaded = waitForEvents(catalog.onDidChange, 2);
    config.fireSectionChange(MERGE_ALL_AVAILABLE_SKILLS_SECTION);
    await reloaded;

    expect(store.calls).toBe(afterLoad + 2);
    host.dispose();
  });

  it('reload re-scans every source and replaces the merged view', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([stubSkill('global-only')]);
    store.setProjectSkills([stubSkill('first')]);
    const ws = workspaceContextStub('/work1');
    const { host, workspace } = makeHost(store, ws);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();
    expect(catalog.catalog.getSkill('first')).toBeDefined();

    store.setProjectSkills([stubSkill('second')]);
    const changes: string[] = [];
    const subscription = catalog.onDidChange((sourceId) => changes.push(sourceId));
    await catalog.reload();

    expect(catalog.catalog.getSkill('first')).toBeUndefined();
    expect(catalog.catalog.getSkill('second')).toBeDefined();
    expect(catalog.catalog.getSkill('global-only')).toBeDefined();
    expect(changes).toEqual(['catalog']);
    subscription.dispose();
    host.dispose();
  });

  it('does not rescan on subsequent load calls without change events', async () => {
    const store = new InMemorySkillDiscovery();
    store.setProjectSkills([stubSkill('first')]);
    const ws = workspaceContextStub('/work');
    const { host, workspace } = makeHost(store, ws);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();

    store.setProjectSkills([stubSkill('second')]);
    await catalog.load();

    expect(catalog.catalog.getSkill('first')).toBeDefined();
    expect(catalog.catalog.getSkill('second')).toBeUndefined();
    host.dispose();
  });

  it('passes plugin skill roots to the store so plugin skills are discoverable', async () => {
    const pluginRoot: SkillRoot = {
      path: '/plugins/demo/skills',
      source: 'extra',
      plugin: { id: 'demo', instructions: 'Use the demo tools.' },
    };
    class ExtraRootStore implements ISkillDiscovery {
      declare readonly _serviceBrand: undefined;
      receivedRoots: readonly SkillRoot[] | undefined;
      async discover(roots: readonly SkillRoot[]) {
        if (roots.some((root) => root.plugin !== undefined)) {
          this.receivedRoots = roots;
        }
        const pluginSkills = roots
          .filter((root) => root.plugin !== undefined)
          .map((root) => stubSkill('demo-skill', { source: 'extra', plugin: root.plugin }));
        return {
          skills: pluginSkills,
          variants: pluginSkills,
          skipped: [],
          scannedRoots: [],
          scannedDirectories: [],
        };
      }
    }
    const store = new ExtraRootStore();
    const ws = workspaceContextStub('/work');
    const { host, workspace } = makeHost(store, ws, [pluginRoot]);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();

    expect(store.receivedRoots).toEqual([pluginRoot]);
    expect(catalog.catalog.getSkill('demo:demo-skill')?.plugin?.id).toBe('demo');
    expect(catalog.catalog.getPluginSkill('demo', 'demo-skill')).toBeDefined();
    host.dispose();
  });

  it('feeds scanned roots from file sources into the merged catalog', async () => {
    await withSkillCatalogWorkspace(async ({ workDir, skillRoot }) => {
      class RootDiscovery implements ISkillDiscovery {
        declare readonly _serviceBrand: undefined;
        async discover(roots: readonly SkillRoot[]) {
          return {
            skills: [],
            variants: [],
            skipped: [],
            scannedRoots: roots
              .filter((root) => root.source === 'project')
              .map((root) => root.path),
            scannedDirectories: [],
          };
        }
      }
      const ws = workspaceContextStub(workDir);
      const { host, workspace } = makeHost(new RootDiscovery(), ws);

      try {
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        await catalog.load();

        expect(catalog.catalog.getSkillRoots()).toEqual([skillRoot]);
      } finally {
        host.dispose();
      }
    });
  });

  it('merges skills across shared workspace directories and skips session-only ones', async () => {
    const primary = await mkdtemp(join(tmpdir(), 'skill-primary-'));
    const extra = await mkdtemp(join(tmpdir(), 'skill-extra-'));
    const sessionOnly = await mkdtemp(join(tmpdir(), 'skill-session-'));
    for (const dir of [primary, extra, sessionOnly]) {
      await mkdir(join(dir, '.kimi-code', 'skills'), { recursive: true });
    }
    const seen: SkillRoot[] = [];
    class RootDiscovery implements ISkillDiscovery {
      declare readonly _serviceBrand: undefined;
      async discover(roots: readonly SkillRoot[]) {
        seen.push(...roots);
        return {
          skills: [],
          variants: [],
          skipped: [],
          scannedRoots: [],
          scannedDirectories: [],
        };
      }
    }
    const dirs = {
      ...workspaceDirsStub([extra, sessionOnly]),
      sharedAdditionalDirs: [extra],
      ISessionProjectInfo: { wd_test: primary },
    } as unknown as IProjectDirs;
    const source = new WorkspaceRootSkillSource(
      new RootDiscovery(),
      workspaceContextStub(primary),
      configStub(),
      stubBootstrap('/home'),
      dirs,
      new HostFileSystem(),
      false,
    );

    try {
      await source.load();
      const projectPaths = seen
        .filter((root) => root.source === 'project')
        .map((root) => root.path.replaceAll('\\', '/'));
      const expected = async (dir: string): Promise<string> =>
        (await realpath(join(dir, '.kimi-code', 'skills'))).replaceAll('\\', '/');
      expect(projectPaths).toContain(await expected(primary));
      expect(projectPaths).toContain(await expected(extra));
      expect(projectPaths).not.toContain(await expected(sessionOnly));
    } finally {
      source.dispose();
      await rm(primary, { recursive: true, force: true });
      await rm(extra, { recursive: true, force: true });
      await rm(sessionOnly, { recursive: true, force: true });
    }
  });

  it('feeds skipped skills from file sources into the merged catalog', async () => {
    await withSkillCatalogWorkspace(async ({ workDir }) => {
      const skippedEntry = {
        path: join(workDir, '.kimi-code', 'skills', 'bad', 'SKILL.md'),
        type: 'nope',
        reason: 'unsupported skill type "nope"',
      };
      class SkippingDiscovery implements ISkillDiscovery {
        declare readonly _serviceBrand: undefined;
        async discover(roots: readonly SkillRoot[]) {
          const isProject = roots.some((root) => root.source === 'project');
          return {
            skills: [],
            variants: [],
            skipped: isProject ? [skippedEntry] : [],
            scannedRoots: [],
            scannedDirectories: [],
          };
        }
      }
      const ws = workspaceContextStub(workDir);
      const { host, workspace } = makeHost(new SkippingDiscovery(), ws);

      try {
        const catalog = workspace.accessor.get(IProjectSkillCatalog);
        await catalog.load();

        expect(catalog.catalog.getSkippedByPolicy()).toEqual([skippedEntry]);
      } finally {
        host.dispose();
      }
    });
  });

  it('fires onDidChange with the plugin source id after a plugin reload re-pulls plugin skills', async () => {
    const store = new InMemorySkillDiscovery();
    store.setPluginSkills([stubSkill('demo-skill', { source: 'extra', plugin: { id: 'demo' } })]);
    const reloadEmitter = new AsyncEmitter<PluginReloadEvent>();
    const pluginRoot: SkillRoot = {
      path: '/plugins/demo/skills',
      source: 'extra',
      plugin: { id: 'demo' },
    };
    const ws = workspaceContextStub('/work');
    const { host, workspace } = makeHost(store, ws, [pluginRoot], undefined, reloadEmitter);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getPluginSkill('demo', 'demo-skill')).toBeDefined();

      const refreshed = new Promise<string>((resolve) => {
        const d = catalog.onDidChange((sourceId) => {
          d.dispose();
          resolve(sourceId);
        });
      });
      await reloadEmitter.fireAsyncConcurrent(
        { added: [], removed: [], errors: [] },
        new AbortController().signal,
      );

      await expect(refreshed).resolves.toBe('plugin');
    } finally {
      host.dispose();
      reloadEmitter.dispose();
    }
  });

  it('queues a plugin refresh during initial load so the refreshed contribution remains active', async () => {
    const initialLoad = deferred<SkillContribution>();
    const refreshedLoad = deferred<SkillContribution>();
    const initialStarted = deferred<void>();
    const refreshedStarted = deferred<void>();
    const sourceChanges = new Emitter<void>();
    let loadCount = 0;
    const pluginSource: IPluginSkillSource = {
      _serviceBrand: undefined,
      id: 'plugin',
      priority: 5,
      onDidChange: sourceChanges.event,
      load: () => {
        loadCount += 1;
        if (loadCount === 1) {
          initialStarted.resolve(undefined);
          return initialLoad.promise;
        }
        if (loadCount === 2) {
          refreshedStarted.resolve(undefined);
          return refreshedLoad.promise;
        }
        throw new Error('unexpected plugin source load');
      },
    };
    const ws = workspaceContextStub('/work');
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, new InMemorySkillDiscovery()),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, configStub()),
      stubPair(IPluginService, pluginStub()),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, ws),
      stubPair(IProjectDirs, workspaceDirsStub()),
      stubPair(IPluginSkillSource, pluginSource),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      const loading = catalog.load();
      await initialStarted.promise;
      const sourceIds: string[] = [];
      const refreshed = new Promise<void>((resolve) => {
        const subscription = catalog.onDidChange((sourceId) => {
          sourceIds.push(sourceId);
          if (sourceId === 'plugin') {
            subscription.dispose();
            resolve();
          }
        });
      });

      sourceChanges.fire();

      expect(loadCount).toBe(1);

      initialLoad.resolve({
        skills: [stubSkill('stale-skill', { source: 'extra', plugin: { id: 'demo' } })],
      });
      await refreshedStarted.promise;
      refreshedLoad.resolve({
        skills: [stubSkill('fresh-skill', { source: 'extra', plugin: { id: 'demo' } })],
      });
      await Promise.all([loading, refreshed]);

      expect(sourceIds).toEqual(['plugin']);
      expect(catalog.catalog.getPluginSkill('demo', 'stale-skill')).toBeUndefined();
      expect(catalog.catalog.getPluginSkill('demo', 'fresh-skill')).toBeDefined();
    } finally {
      host.dispose();
      sourceChanges.dispose();
    }
  });

  it('binds thisArg when forwarding plugin reloads through the plugin skill source', async () => {
    const reloadEmitter = new AsyncEmitter<PluginReloadEvent>();
    const pluginService = pluginStub([], reloadEmitter);
    const ws = workspaceContextStub('/work');
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, new InMemorySkillDiscovery()),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, configStub()),
      stubPair(IPluginService, pluginService),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, ws),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    try {
      const source = workspace.accessor.get(IPluginSkillSource);
      void source.id;
      const receiver = { tag: 'receiver' };
      const seen: unknown[] = [];
      const subscription = source.onDidChange?.(function (this: unknown) {
        seen.push(this);
      }, receiver);

      await reloadEmitter.fireAsyncConcurrent(
        { added: [], removed: [], errors: [] },
        new AbortController().signal,
      );

      expect(seen).toEqual([receiver]);
      subscription?.dispose();
    } finally {
      host.dispose();
      reloadEmitter.dispose();
    }
  });

  it('keeps non-plugin skills working and recovers plugin skills after a corrupt installed.json is fixed and reloaded', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'plugin-home-'));
    await mkdir(join(homeDir, 'plugins'), { recursive: true });
    await writeFile(join(homeDir, 'plugins', 'installed.json'), '{ not json', 'utf8');

    const managedRoot = join(homeDir, 'plugins', 'managed', 'demo');
    await mkdir(join(managedRoot, 'skills', 'demo-skill'), { recursive: true });
    await writeFile(
      join(managedRoot, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', skills: './skills/' }),
      'utf8',
    );
    await writeFile(
      join(managedRoot, 'skills', 'demo-skill', 'SKILL.md'),
      '---\nname: demo-skill\ndescription: demo\n---\nbody',
      'utf8',
    );

    const store = new InMemorySkillDiscovery();
    store.setUserSkills([stubSkill('global-only')]);
    store.setPluginSkills([stubSkill('demo-skill', { source: 'extra', plugin: { id: 'demo' } })]);
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, store),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(IManagedPolicyService, stubManagedPolicyService()),
      stubPair(IConfigService, configStub()),
      stubPair(IProviderService, stubProviderService()),
      stubPair(IRegionService, {
        _serviceBrand: undefined,
        current: () => ({ region: 'mainland-cn', source: 'default' }),
        getRegionAsync: async () => 'mainland-cn',
      } satisfies IRegionService),
      stubPair(ITelemetryService, noopTelemetryService),
      stubPair(ILogService, stubLog()),
    ]);
    const ws = workspaceContextStub('/work');
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, ws),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('global-only')).toBeDefined();
      expect(catalog.catalog.getPluginSkill('demo', 'demo-skill')).toBeUndefined();

      await writeFile(
        join(homeDir, 'plugins', 'installed.json'),
        JSON.stringify({
          version: 1,
          plugins: [
            {
              id: 'demo',
              root: managedRoot,
              source: 'local-path',
              enabled: true,
              installedAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        }),
        'utf8',
      );
      const refreshed = new Promise<void>((resolve) => {
        const d = catalog.onDidChange((sourceId) => {
          if (sourceId === 'plugin') {
            d.dispose();
            resolve();
          }
        });
      });
      await host.app.accessor.get(IPluginService).reloadPlugins();
      await refreshed;

      expect(catalog.catalog.getPluginSkill('demo', 'demo-skill')).toBeDefined();
    } finally {
      host.dispose();
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('keeps the old watch active until a ready replacement converges on post-scan changes', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'skill-watch-handoff-'));
    const skillRoot = join(workDir, '.agents', 'skills');
    await mkdir(join(skillRoot, 'demo'), { recursive: true });
    await writeFile(
      join(skillRoot, 'demo', 'SKILL.md'),
      '---\nname: demo\ndescription: initial\n---\nbody',
      'utf8',
    );
    const scannedDirectory = await realpath(skillRoot);
    const watchedRoot = await realpath(workDir);
    const replacementReady = deferred<void>();
    const replacementStarted = deferred<void>();

    class TestWatchHandle {
      readonly changes = new Emitter<WatchChange>();
      readonly onDidChange = this.changes.event;
      disposed = false;

      constructor(readonly ready: Promise<void>) {}

      dispose(): void {
        this.disposed = true;
        this.changes.dispose();
      }
    }

    const handles: TestWatchHandle[] = [];
    const projectRoots = new Set([workDir, watchedRoot].map(slashPath));
    watchMockState.factory = (path) => {
      if (!projectRoots.has(slashPath(path))) return new TestWatchHandle(Promise.resolve());
      const handle = new TestWatchHandle(
        handles.length === 0 ? Promise.resolve() : replacementReady.promise,
      );
      handles.push(handle);
      if (handles.length === 2) replacementStarted.resolve(undefined);
      return handle;
    };
    let scans = 0;
    const discovery: ISkillDiscovery = {
      _serviceBrand: undefined,
      discover: async () => {
        scans += 1;
        const skills = [stubSkill('demo', { description: scans === 1 ? 'stale' : 'fresh' })];
        return {
          skills,
          variants: skills,
          skipped: [],
          scannedRoots: [scannedDirectory],
          scannedDirectories: [scannedDirectory],
        };
      },
    };

    _clearScopedRegistryForTests();
    registerScopedService('program', IProjectRootSkillSource, WorkspaceRootSkillSource);
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, discovery),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, configStub()),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, workspaceContextStub(workDir)),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    try {
      const loading = workspace.accessor.get(IProjectRootSkillSource).load();
      await replacementStarted.promise;
      const initialHandle = handles[0];
      const replacementHandle = handles[1];
      if (initialHandle === undefined || replacementHandle === undefined) {
        throw new Error('expected initial and replacement watch handles');
      }

      expect(initialHandle.disposed).toBe(false);

      replacementReady.resolve(undefined);
      const contribution = await loading;

      expect(initialHandle.disposed).toBe(true);
      expect(replacementHandle.disposed).toBe(false);
      expect(scans).toBe(2);
      expect(contribution.skills.map((skill) => skill.description)).toEqual(['fresh']);
    } finally {
      host.dispose();
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('prunes terminal skill payloads from the workspace watch after discovery', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'skill-watch-plan-'));
    const skillDir = join(workDir, '.agents', 'skills', 'demo');
    const runtimeFile = join(skillDir, 'runtime', '0.py');
    await mkdir(join(skillDir, 'runtime'), { recursive: true });
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: demo\ndescription: demo\n---\nbody',
      'utf8',
    );
    await writeFile(runtimeFile, 'x', 'utf8');
    const watchedSkillDir = await realpath(skillDir);
    const watchedRuntimeFile = await realpath(runtimeFile);
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, configStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, workspaceContextStub(workDir)),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      const ignored = watchMockState.calls.at(-1)?.options?.ignored;
      expect(ignored?.(join(watchedSkillDir, 'SKILL.md'))).toBe(false);
      expect(ignored?.(watchedRuntimeFile)).toBe(true);
    } finally {
      host.dispose();
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('reloadSources re-pulls named sources and fires only their ids', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([stubSkill('user-skill', { description: 'v1' })]);
    store.setExtraSkills([stubSkill('extra-skill', { description: 'v1', source: 'extra' })]);
    store.setPluginSkills([stubSkill('demo-skill', { source: 'extra', plugin: { id: 'demo' } })]);
    store.setProjectSkills([stubSkill('project-skill')]);
    const pluginRoot: SkillRoot = {
      path: '/plugins/demo/skills',
      source: 'extra',
      plugin: { id: 'demo' },
    };
    const ws = workspaceContextStub('/work');
    const { host, workspace, config } = makeHost(store, ws, [pluginRoot], ['/explicit']);
    config.setExtraSkillDirs(['/']);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('user-skill')?.description).toBe('v1');
      expect(catalog.catalog.getSkill('extra-skill')?.description).toBe('v1');
      expect(catalog.catalog.getPluginSkill('demo', 'demo-skill')).toBeDefined();
      expect(catalog.catalog.getSkill('project-skill')).toBeDefined();

      store.setUserSkills([stubSkill('user-skill', { description: 'v2' })]);
      store.setExtraSkills([stubSkill('extra-skill', { description: 'v2', source: 'extra' })]);
      store.setPluginSkills([]);

      const fired: string[] = [];
      const sub = catalog.onDidChange((id) => fired.push(id));
      await catalog.reloadSources(['user', 'explicit', 'extra', 'plugin']);
      sub.dispose();

      expect([...fired].toSorted()).toEqual(['explicit', 'extra', 'plugin', 'user']);
      expect(catalog.catalog.getSkill('user-skill')?.description).toBe('v2');
      expect(catalog.catalog.getSkill('extra-skill')?.description).toBe('v2');
      expect(catalog.catalog.getPluginSkill('demo', 'demo-skill')).toBeUndefined();
      expect(catalog.catalog.getSkill('project-skill')).toBeDefined();
    } finally {
      host.dispose();
    }
  });

  it('reloadSources ignores unknown source ids', async () => {
    const store = new InMemorySkillDiscovery();
    const ws = workspaceContextStub('/work');
    const { host, workspace } = makeHost(store, ws);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      const fired: string[] = [];
      const sub = catalog.onDidChange((id) => fired.push(id));
      await catalog.reloadSources(['nope']);
      sub.dispose();

      expect(fired).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('watches both user-level skill roots and prunes unrelated paths', async () => {
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(IBootstrapService, stubBootstrap('/home', {}, {}, '/os-home')),
      stubPair(IConfigService, configStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, workspaceContextStub('/work')),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      const homeCall = watchMockState.calls.find((call) => call.path === '/home');
      const osCall = watchMockState.calls.find((call) => call.path === '/os-home');
      expect(homeCall).toBeDefined();
      expect(osCall).toBeDefined();
      expect(homeCall?.options?.ignored?.('/home/skills/demo/SKILL.md')).toBe(false);
      expect(homeCall?.options?.ignored?.('/home/sessions/s1/state.json')).toBe(true);
      expect(osCall?.options?.ignored?.('/os-home/.agents/skills/demo/SKILL.md')).toBe(false);
      expect(osCall?.options?.ignored?.('/os-home/Downloads/x.zip')).toBe(true);
    } finally {
      host.dispose();
    }
  });

  it('merges both skill-root candidates into one watch when homeDir equals osHomeDir', async () => {
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(IBootstrapService, stubBootstrap('/home', {}, {}, '/home')),
      stubPair(IConfigService, configStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, workspaceContextStub('/work')),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      const homeCalls = watchMockState.calls.filter((call) => call.path === '/home');
      expect(homeCalls).toHaveLength(1);
      const ignored = homeCalls[0]?.options?.ignored;
      expect(ignored?.('/home/skills/demo/SKILL.md')).toBe(false);
      expect(ignored?.('/home/.agents/skills/demo/SKILL.md')).toBe(false);
      expect(ignored?.('/home/sessions/s1/state.json')).toBe(true);
    } finally {
      host.dispose();
    }
  });

  it('does not watch the user skill roots when explicit skillDirs are set', async () => {
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(
        IBootstrapService,
        stubBootstrap('/home', {}, { skillDirs: ['/explicit'] }, '/os-home'),
      ),
      stubPair(IConfigService, configStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, workspaceContextStub('/work')),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      const watchedPaths = watchMockState.calls.map((call) => call.path);
      expect(watchedPaths).not.toContain('/home');
      expect(watchedPaths).not.toContain('/os-home');
    } finally {
      host.dispose();
    }
  });

  it('disposes the user root watches when the app scope is disposed', async () => {
    const handles: { disposed: boolean }[] = [];
    watchMockState.factory = () => {
      const handle = {
        ready: Promise.resolve(),
        onDidChange: () => ({ dispose: () => {} }),
        disposed: false,
        dispose: () => {
          handle.disposed = true;
        },
      };
      handles.push(handle);
      return handle;
    };
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, configStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      stubPair(IProjectContext, workspaceContextStub('/work')),
      stubPair(IProjectDirs, workspaceDirsStub()),
    ]);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();
    expect(handles.length).toBeGreaterThan(0);

    host.dispose();
    expect(handles.every((handle) => handle.disposed)).toBe(true);
  });

  it('lets managed-plugin skills override same-name project, user, extra, and plugin skills', async () => {
    const discovery = managedOverrideDiscovery();
    const userRoot: SkillRoot = {
      path: '/plugins/user/skills',
      source: 'extra',
      plugin: { id: 'org-plugin' },
    };
    const managedRoot: SkillRoot = {
      path: '/etc/kimi/code/plugins/org/skills',
      source: 'extra',
      plugin: { id: 'org-plugin' },
    };
    const plugins = pluginStub([userRoot], undefined, [managedRoot]);
    const catalog = new WorkspaceSkillCatalogService(
      managedOverrideStaticSource('builtin', 0),
      managedOverrideStaticSource('user', 20, 'from user'),
      managedOverrideStaticSource('explicit', 10),
      managedOverrideStaticSource('extra', 10, 'from extra'),
      managedOverrideStaticSource('workspace', 30, 'from project'),
      new PluginSkillSource(discovery, plugins),
      new WorkspaceStateService(),
      configStub(),
      new PluginSkillSource(discovery, plugins, true),
    );
    await catalog.load();
    expect(skillDescriptionOf(catalog, 'org-plugin:shared')).toBe('from managed-plugin');
    expect(pluginSkillDescriptionOf(catalog, 'org-plugin', 'shared')).toBe('from managed-plugin');
    catalog.dispose();
  });
});

function makeSkillSourceConfig(state: { fails: boolean }): IConfigService {
  return {
    onDidSectionChange: () => ({ dispose: () => undefined }),
    get: () => {
      if (state.fails) throw new Error('config unavailable');
      return undefined;
    },
  } as unknown as IConfigService;
}

describe('WorkspaceSkillCatalogService source reload', () => {
  it('reports a failing remerge instead of letting the rejection escape', async () => {
    const emitter = new Emitter<void>();
    const source: ISkillSource = {
      _serviceBrand: undefined,
      id: 'builtin',
      priority: 0,
      onDidChange: emitter.event,
      load: () => Promise.resolve({ skills: [] }),
    };
    const states = new WorkspaceStateService();
    const configState = { fails: false };
    const config = makeSkillSourceConfig(configState);
    const service = new WorkspaceSkillCatalogService(
      source,
      source,
      source,
      source,
      source,
      source,
      states,
      config,
    );
    await service.ready;

    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      configState.fails = true;
      emitter.fire();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('config unavailable');
    } finally {
      resetUnexpectedErrorHandler();
      service.dispose();
    }
  });
});

describe('isHiddenFromModel', () => {
  it('matches exact names case-insensitively and wildcards in either position', () => {
    expect(isHiddenFromModel('Demo', ['demo'])).toBe(true);
    expect(isHiddenFromModel('demo-extra', ['demo'])).toBe(false);
    expect(isHiddenFromModel('demo-extra', ['demo*'])).toBe(true);
    expect(isHiddenFromModel('extra-demo', ['*demo'])).toBe(true);
    expect(isHiddenFromModel('mid-demo-part', ['*demo*'])).toBe(true);
    expect(isHiddenFromModel('anime-style', ['*-style'])).toBe(true);
    expect(isHiddenFromModel('typescript', ['*-style'])).toBe(false);
    expect(isHiddenFromModel('anything', ['*'])).toBe(true);
    expect(isHiddenFromModel('other', ['demo', 'x*'])).toBe(false);
    expect(isHiddenFromModel('other', ['  ', ''])).toBe(false);
  });
});
