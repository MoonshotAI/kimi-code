import { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { parse } from 'node:path';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { join } from 'pathe';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createScopedTestHost, stubPair } from '#/_base/di/test';
import {
  createScopedChildHandle,
  _clearScopedRegistryForTests,
  registerScopedService,
} from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { AsyncEmitter, Emitter, Event } from '#/_base/event';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IMcpOAuthService } from '#/app/mcpConfig/oauthService';
import { IRegionService } from '#/app/region/region';
import { IPluginService } from '#/app/plugin/plugin';
import { PluginService } from '#/app/plugin/pluginService';
import type { PluginReloadEvent } from '#/app/plugin/types';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';

import type { McpOAuthService } from '#/mcpCore/oauth/service';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IAppStateService } from '#/app/state/appState';
import { AppStateService } from '#/app/state/appStateService';
import { IProjectStateService } from '#/project/state/projectState';
import { ProjectStateService } from '#/project/state/projectStateService';
import { IProjectContext } from '#/project/projectContext/projectContext';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';
import { IConfigService } from '#/app/config/config';
import { IEventService } from '#/app/event/event';
import type { Event2 } from '#/app/event/event2';
import { IFlagService } from '#/app/flag/flag';
import {
  EXTRA_SKILL_DIRS_SECTION,
  MERGE_ALL_AVAILABLE_SKILLS_SECTION,
  SKILLS_SECTION,
  type SkillsConfig,
} from '#/features/skill/catalog/configSection';
import { BuiltinSkillSource, IBuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import { IUserFileSkillSource, UserFileSkillSource } from '#/features/skill/catalog/userFileSkillSource';
import { InMemorySkillDiscovery } from '#/features/skill/catalog/inMemorySkillDiscovery';
import type { SkillContribution } from '#/features/skill/catalog/skillSource';
import { IProjectSkillCatalog } from '#/features/skill/project/projectSkillCatalog';
import {
  ProjectSkillCatalogService,
  projectSkillCatalogContributionsKey,
  projectSkillCatalogMergedKey,
} from '#/features/skill/project/projectSkillCatalogService';
import { ExplicitFileSkillSource, IExplicitFileSkillSource } from '#/features/skill/project/explicitFileSkillSource';
import { ExtraFileSkillSource, IExtraFileSkillSource } from '#/features/skill/project/extraFileSkillSource';
import { IProjectRootSkillSource, ProjectRootSkillSource } from '#/features/skill/project/rootFileSkillSource';
import { IPluginSkillSource, PluginSkillSource } from '#/features/skill/project/pluginSkillSource';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import { FileSkillDiscovery } from '#/features/skill/catalog/fileSkillDiscovery';
import type { SkillRoot } from '#/features/skill/catalog/types';
import { ILogService } from '#/_base/log/log';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { WatchChange, WatchOptions } from '#human/utils/watch';

import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubManagedPolicyService } from '../../../app/managedPolicy/stubs';
import { stubFlag } from '../../../app/flag/stubs';
import { stubSkill } from '../catalog/stubs';
import { stubProviderService } from '../../../app/provider/stubs';
import { stubLog } from '../../../_base/log/stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const watchMockState = vi.hoisted(() => ({
  calls: [] as { path: string; options?: WatchOptions }[],
  factory: undefined as undefined | ((path: string, options?: WatchOptions) => unknown),
  useRealWatch: false,
}));

vi.mock('#human/utils/watch', async (importOriginal) => {
  const original = await importOriginal<typeof import('#human/utils/watch')>();
  const watch = (path: string, options?: WatchOptions) => {
    if (watchMockState.useRealWatch) return original.watch(path, options);
    watchMockState.calls.push({ path, options });
    if (watchMockState.factory !== undefined) {
      return watchMockState.factory(path, options) as ReturnType<typeof original.watch>;
    }
    return {
      ready: Promise.resolve(),
      onDidChange: () => ({ dispose: () => {} }),
      dispose: () => {},
    };
  };
  return {
    ...original,
    watch,
    watchCandidates: (root: string, candidates: readonly string[], options?: WatchOptions) =>
      watchMockState.useRealWatch
        ? original.watchCandidates(root, candidates, options)
        : watch(root, options),
  };
});

const bootstrapStub = stubBootstrap('/home');
const hostFsStub = { realpath } as unknown as IHostFileSystem;

function eventsStub(): IEventService & { readonly published: Event2<any>[] } {
  const emitter = new Emitter<Event2<any>>();
  const published: Event2<any>[] = [];
  return {
    _serviceBrand: undefined,
    onDidPublish: emitter.event,
    published,
    publish: (event) => {
      published.push(event);
      emitter.fire(event);
    },
    subscribe: (handler) => emitter.event(handler),
  };
}

function configStub(): IConfigService & {
  setExtraSkillDirs(dirs: readonly string[]): void;
  setMergeAllAvailableSkills(value: boolean): void;
  setSkillsConfig(config: SkillsConfig): void;
  fireSectionChange(domain: string): void;
} {
  let extraSkillDirs: readonly string[] = [];
  let mergeAllAvailableSkills = true;
  let skillsConfig: SkillsConfig;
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
      if (domain === SKILLS_SECTION) return skillsConfig;
      return undefined;
    },
    inspect: () => ({ value: undefined, defaultValue: undefined, userValue: undefined, memoryValue: undefined }),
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
    setSkillsConfig: (config: SkillsConfig) => {
      skillsConfig = config;
    },
    fireSectionChange: (domain: string) => {
      for (const listener of sectionChangeListeners) {
        listener({ domain, source: 'set', value: undefined, previousValue: undefined });
      }
    },
  } as unknown as IConfigService & {
    setExtraSkillDirs(dirs: readonly string[]): void;
    setMergeAllAvailableSkills(value: boolean): void;
    setSkillsConfig(config: SkillsConfig): void;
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
    listPlugins: async () => [],
    installPlugin: async () => ({ id: '' }) as never,
    setPluginEnabled: async () => {},
    setPluginMcpServerEnabled: async () => {},
    removePlugin: async () => {},
    reloadPlugins: async () => ({ added: [], removed: [], errors: [] }),
    reconcileAvailability: async () => {},
    getPluginInfo: async () => {
      throw new Error('getPluginInfo is not used by these tests');
    },
    previewPlugin: async () => ({ skills: [], variants: [], mcpServers: [] }),
    listPluginCommands: async () => [],
    checkUpdates: async () => [],
    pluginSkillRoots: async () => skillRoots,
    managedPluginSkillRoots: async () => managedSkillRoots,
    pluginAgentRoots: async () => [],
    managedPluginAgentRoots: async () => [],
    enabledSessionStarts: async () => [],
    enabledSystemPrompts: async () => [],
    enabledMcpServers: async () => ({}),
    enabledManagedMcpServers: async () => ({}),
    mcpServerEntries: async () => [],
    enabledHooks: async () => [],
    enabledManagedHooks: async () => [],
    hasLoadedSnapshot: () => true,
    enabledPluginIds: () => undefined,
  };
}

function workspaceContextStub(workDir: string): IProjectContext {
  return {
    _serviceBrand: undefined,
    workspaceId: 'wd_test',
    cwd: workDir,
    source: 'local',
    meta: { id: 'wd_test', root: workDir, name: 'test', kind: 'implicit', createdAt: 0, lastOpenedAt: 0 },
    persistenceScope: `sessions/wd_test`,
  };
}

function workspaceDirsStub(
  sharedAdditionalDirs: readonly string[] = [],
  additionalDirs: readonly string[] = sharedAdditionalDirs,
  ready: Promise<void> = Promise.resolve(),
): IProjectDirs {
  return {
    _serviceBrand: undefined,
    ready,
    primary: '/workspace',
    additionalDirs,
    sharedAdditionalDirs,
    primaryByWorkspace: {},
    onDidChange: () => ({ dispose: () => {} }),
    addDir: async () => {
      throw new Error('addDir is not used by these tests');
    },
    mergeAdditionalDirs: async () => {},
    reload: async () => {},
    sessionInfo: () => {
      throw new Error('sessionInfo is not used by these tests');
    },
  };
}

function workspaceSeeds(ws: IProjectContext, dirs: IProjectDirs = workspaceDirsStub()) {
  return [stubPair(IProjectContext, ws), stubPair(IProjectDirs, dirs)];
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
    stubPair(IHostFileSystem, hostFsStub),
    stubPair(IEventService, eventsStub()),
    stubPair(IPluginService, pluginStub(pluginRoots, pluginReloadEmitter)),
  ]);
  const workspaceHandle = createScopedChildHandle(host.app.instantiation, 'program', 'w1', {
    seeds: [...workspaceSeeds(ws, dirs)],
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
    await run({ workDir, skillRoot: await realpath(skillRoot) });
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
    registerScopedService(
      'program',
      IProjectSkillCatalog,
      ProjectSkillCatalogService,
    );
    registerScopedService('program', IExplicitFileSkillSource, ExplicitFileSkillSource);
    registerScopedService('program', IExtraFileSkillSource, ExtraFileSkillSource);
    registerScopedService('program', IProjectRootSkillSource, ProjectRootSkillSource);
    registerScopedService('program', IPluginSkillSource, PluginSkillSource);
    registerScopedService(LifecycleScope.App, IAppStateService, AppStateService);
    registerScopedService('program', IProjectStateService, ProjectStateService);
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

  it('keeps initial source failures observable for a late ready consumer', async () => {
    const { host, workspace } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub('/work'),
      [],
      undefined,
      undefined,
      workspaceDirsStub([], [], Promise.reject(new Error('invalid workspace directories'))),
    );

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await expect(catalog.ready).rejects.toThrow('invalid workspace directories');
    } finally {
      host.dispose();
    }
  });

  it('handles the rejection of a source that changes but cannot be loaded', async () => {
    const dirChanges = new Emitter<void>();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const { host, workspace } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub('/work'),
      [],
      undefined,
      undefined,
      {
        ...workspaceDirsStub([], [], Promise.reject(new Error('invalid workspace directories'))),
        onDidChange: dirChanges.event,
      },
    );

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      dirChanges.fire();
      await expect(catalog.ready).rejects.toThrow('invalid workspace directories');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      host.dispose();
      dirChanges.dispose();
    }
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
        catalog.catalog.listSkills().filter((skill) => skill.name === 'shared').map((skill) => skill.description),
      ).toEqual(['from primary', 'from secondary']);
      expect(
        catalog.catalog.getSkill(
          'shared',
          slashPathOf(await realpath(join(secondary, '.kimi-code', 'skills', 'shared', 'SKILL.md'))),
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
        expect(watchedPaths).toContain(slashPathOf(await realpath(dir)));
      }
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('resolves relative extra skill dirs against every workspace directory and lists their roots', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skill-catalog-multi-root-extra-'));
    const primary = join(base, 'primary');
    const secondary = join(base, 'secondary');
    const seedExtra = async (workDir: string, name: string, description: string) => {
      const dir = join(workDir, 'team-skills', name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${description}\n`, 'utf8');
    };
    await seedExtra(primary, 'primary-team', 'from primary');
    await seedExtra(primary, 'shared-team', 'from primary');
    await seedExtra(secondary, 'secondary-team', 'from secondary');
    await seedExtra(secondary, 'shared-team', 'from secondary');
    const { host, workspace, config } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub(primary),
      [],
      undefined,
      undefined,
      workspaceDirsStub([secondary]),
    );
    config.setExtraSkillDirs(['team-skills']);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      expect(catalog.catalog.getSkill('primary-team')?.description).toBe('from primary');
      expect(catalog.catalog.getSkill('secondary-team')?.description).toBe('from secondary');
      expect(catalog.catalog.getSkill('shared-team')?.description).toBe('from primary');
      expect(catalog.catalog.getSkillRoots()).toEqual([
        slashPathOf(await realpath(join(primary, 'team-skills'))),
        slashPathOf(await realpath(join(secondary, 'team-skills'))),
      ]);
      expect(catalog.catalog.getModelSkillListing()).toContain(`- \`${slashPathOf(await realpath(join(secondary, 'team-skills')))}\``);
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('re-resolves relative extra skill dirs when a workspace directory is added, in the same change as its project skills', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skill-catalog-extra-dir-change-'));
    const primary = join(base, 'primary');
    const added = join(base, 'added');
    for (const [workDir, name] of [[primary, 'primary-team'], [added, 'added-team']] as const) {
      const dir = join(workDir, 'team-skills', name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n\n${name}\n`, 'utf8');
    }
    await seedCatalogSkill(added, 'added-project', 'added-project');
    const dirChanges = new Emitter<void>();
    let additionalDirs: readonly string[] = [];
    const dirs: IProjectDirs = {
      ...workspaceDirsStub(),
      get sharedAdditionalDirs() {
        return additionalDirs;
      },
      onDidChange: dirChanges.event,
    };
    const { host, workspace, config } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub(primary),
      [],
      undefined,
      undefined,
      dirs,
    );
    config.setExtraSkillDirs(['team-skills']);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('added-team')).toBeUndefined();

      additionalDirs = [added];
      const firstChange = new Promise<readonly string[]>((resolve) => {
        const listener = catalog.onDidChange(() => {
          listener.dispose();
          resolve(catalog.catalog.listSkills().map((skill) => skill.name));
        });
      });
      dirChanges.fire();

      expect(await firstChange).toEqual(expect.arrayContaining(['added-project', 'added-team']));
      expect(catalog.catalog.getSkill('added-team')?.description).toBe('added-team');
      expect(catalog.catalog.getSkillRoots()).toContain(slashPathOf(await realpath(join(added, 'team-skills'))));
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('retains discovered skills when a secondary watcher fails', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skill-catalog-watch-failure-'));
    const primary = join(base, 'primary');
    const secondary = join(base, 'secondary');
    await seedCatalogSkill(primary, 'primary-only', 'from primary');
    await seedCatalogSkill(secondary, 'secondary-only', 'from secondary');
    const secondaryRoot = slashPathOf(await realpath(secondary));
    watchMockState.factory = (path) => ({
      ready: path === secondaryRoot
        ? Promise.reject(new Error('unwatchable'))
        : Promise.resolve(),
      onDidChange: () => ({ dispose: () => {} }),
      dispose: () => {},
    });
    const { host, workspace } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub(primary),
      [],
      undefined,
      undefined,
      workspaceDirsStub([secondary]),
    );

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      expect(catalog.catalog.getSkill('primary-only')).toBeDefined();
      expect(catalog.catalog.getSkill('secondary-only')).toBeDefined();
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('excludes session-only directories from the shared workspace catalog', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skill-catalog-session-only-'));
    const primary = join(base, 'primary');
    const secondary = join(base, 'secondary');
    await seedCatalogSkill(primary, 'primary-only', 'from primary');
    await seedCatalogSkill(secondary, 'session-only', 'from session-only');
    const { host, workspace } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub(primary),
      [],
      undefined,
      undefined,
      workspaceDirsStub([], [secondary]),
    );

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();

      expect(catalog.catalog.getSkill('primary-only')).toBeDefined();
      expect(catalog.catalog.getSkill('session-only')).toBeUndefined();
      expect(watchMockState.calls.map((call) => call.path)).not.toContain(slashPathOf(await realpath(secondary)));
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('uses the current primary after a live primary change without losing other dirs', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skill-catalog-primary-change-'));
    const primary = join(base, 'primary');
    const secondary = join(base, 'secondary');
    await seedCatalogSkill(primary, 'primary-only', 'from primary');
    await seedCatalogSkill(primary, 'shared', 'from primary');
    await seedCatalogSkill(secondary, 'secondary-only', 'from secondary');
    await seedCatalogSkill(secondary, 'shared', 'from secondary');
    const dirChanges = new Emitter<void>();
    let currentPrimary = primary;
    const dirs = {
      ...workspaceDirsStub([secondary]),
      get primary() {
        return currentPrimary;
      },
      onDidChange: dirChanges.event,
    } as IProjectDirs;
    const { host, workspace } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub(primary),
      [],
      undefined,
      undefined,
      dirs,
    );

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('shared')?.description).toBe('from primary');

      currentPrimary = secondary;
      const changed = waitForEvents(catalog.onDidChange, 1);
      dirChanges.fire();
      await changed;

      expect(catalog.catalog.getSkill('shared')?.description).toBe('from secondary');
      expect(catalog.catalog.getSkill('primary-only')?.description).toBe('from primary');
      expect(catalog.catalog.getSkill('secondary-only')?.description).toBe('from secondary');
    } finally {
      host.dispose();
      dirChanges.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('reloads after additional-dir file changes and workspace dir set changes', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skill-catalog-multi-reload-'));
    const primary = join(base, 'primary');
    const secondary = join(base, 'secondary');
    const third = join(base, 'third');
    await seedCatalogSkill(primary, 'primary-only', 'from primary');
    await seedCatalogSkill(secondary, 'secondary-only', 'secondary v1');
    await seedCatalogSkill(third, 'third-only', 'third v1');
    const watchers = new Map<string, Emitter<void>[]>();
    watchMockState.factory = (path) => {
      const changes = new Emitter<void>();
      const entries = watchers.get(path) ?? [];
      entries.push(changes);
      watchers.set(path, entries);
      return {
        ready: Promise.resolve(),
        onDidChange: changes.event,
        dispose: () => {
          changes.dispose();
        },
      };
    };
    const dirChanges = new Emitter<void>();
    let additionalDirs = [secondary];
    const dirs: IProjectDirs = {
      ...workspaceDirsStub(),
      get sharedAdditionalDirs() {
        return additionalDirs;
      },
      onDidChange: dirChanges.event,
    };
    const { host, workspace } = makeHost(
      new FileSkillDiscovery(stubLog()),
      workspaceContextStub(primary),
      [],
      undefined,
      undefined,
      dirs,
    );

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('secondary-only')?.description).toBe('secondary v1');
      expect(catalog.catalog.getSkill('third-only')).toBeUndefined();

      await seedCatalogSkill(secondary, 'secondary-only', 'secondary v2');
      const secondaryWatchers = watchers.get(slashPathOf(await realpath(secondary)));
      expect(secondaryWatchers?.length).toBeGreaterThan(0);
      let changed = waitForEvents(catalog.onDidChange, 1);
      secondaryWatchers!.at(-1)!.fire();
      await changed;
      expect(catalog.catalog.getSkill('secondary-only')?.description).toBe('secondary v2');

      additionalDirs = [];
      changed = waitForEvents(catalog.onDidChange, 1);
      dirChanges.fire();
      await changed;
      expect(catalog.catalog.getSkill('primary-only')).toBeDefined();
      expect(catalog.catalog.getSkill('secondary-only')).toBeUndefined();

      additionalDirs = [third];
      changed = waitForEvents(catalog.onDidChange, 1);
      dirChanges.fire();
      await changed;
      expect(catalog.catalog.getSkill('third-only')?.description).toBe('third v1');

      await seedCatalogSkill(third, 'third-only', 'third v2');
      const thirdWatchers = watchers.get(slashPathOf(await realpath(third)));
      expect(thirdWatchers?.length).toBeGreaterThan(0);
      changed = waitForEvents(catalog.onDidChange, 1);
      thirdWatchers!.at(-1)!.fire();
      await changed;
      expect(catalog.catalog.getSkill('third-only')?.description).toBe('third v2');
    } finally {
      host.dispose();
      dirChanges.dispose();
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
    const contributions = states.get(projectSkillCatalogContributionsKey);
    expect([...contributions.keys()]).toContain('workspace');
    expect(states.get(projectSkillCatalogMergedKey)).toBe(catalog.catalog);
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

  it.each(['explicit', 'extra'] as const)('refreshes the loaded catalog when a skill is added to an %s root', async (source) => {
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
      const watcherScan = waitForEvents(Event.filter(catalog.onDidChange, (id) => id === source), 1);
      await catalog.load();
      await watcherScan;
      const sessionData = catalog.sessionData();
      expect(sessionData.catalog.getSkill('new-skill')).toBeUndefined();

      await mkdir(skillDir);
      await writeFile(
        join(skillDir, 'SKILL.md'),
        '---\nname: new-skill\ndescription: Added after catalog load\n---\n',
      );
      await expect.poll(() => sessionData.catalog.getSkill('new-skill')?.description, { timeout: 5000 }).toBe(
        'Added after catalog load',
      );
    } finally {
      host.dispose();
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('loads configured skills before watching is ready and refreshes when watching starts', async () => {
    await withSkillCatalogWorkspace(async ({ workDir, skillRoot }) => {
      const watchReady = deferred<void>();
      const watchRoot = parse(skillRoot).root;
      watchMockState.factory = (path) => ({
        ready: path === watchRoot ? watchReady.promise : Promise.resolve(),
        onDidChange: () => ({ dispose: () => {} }),
        dispose: () => {},
      });
      const store = new InMemorySkillDiscovery();
      const existingSkill = stubSkill('existing-skill', { description: 'Available before watching starts' });
      store.setUserSkills([existingSkill]);
      const { host, workspace } = makeHost(store, workspaceContextStub(workDir), [], [skillRoot]);
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      const loaded = catalog.load();

      try {
        await expect.poll(() => catalog.catalog.getSkill('existing-skill')?.description).toBe(existingSkill.description);
        await loaded;

        const addedSkill = stubSkill('added-skill', { description: 'Added before watching starts' });
        store.setUserSkills([existingSkill, addedSkill]);
        expect(catalog.catalog.getSkill('added-skill')).toBeUndefined();

        watchReady.resolve(undefined);
        await expect.poll(() => catalog.catalog.getSkill('added-skill')?.description).toBe(addedSkill.description);
      } finally {
        watchReady.resolve(undefined);
        await loaded.catch(() => undefined);
        host.dispose();
      }
    });
  });

  it.each([
    { scenario: 'the root link is repointed', existing: true, subdir: '' },
    { scenario: 'an ancestor link is repointed', existing: true, subdir: 'skills' },
    { scenario: 'the root link is created', existing: false, subdir: '' },
  ])('refreshes the configured catalog when $scenario', async ({ existing, subdir }) => {
    const workDir = await realpath(await mkdtemp(join(tmpdir(), 'explicit-skill-link-')));
    const configured = join(workDir, 'configured');
    const oldTarget = join(workDir, 'original');
    const newTarget = join(workDir, 'replacement');
    const stagedLink = join(workDir, 'staged');
    const writeSkill = async (target: string, name: string, description: string) => {
      const dir = join(target, subdir, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n`);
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
      const watcherScan = existing ? waitForEvents(catalog.onDidChange, 1) : undefined;
      await catalog.load();
      await watcherScan;
      const sessionData = catalog.sessionData();
      expect(sessionData.catalog.getSkill('seed')?.description).toBe(existing ? 'Original target' : undefined);

      if (existing) await rename(configured, join(workDir, 'retired'));
      await rename(stagedLink, configured);
      await expect.poll(() => sessionData.catalog.getSkill('seed')?.description, { timeout: 5000 }).toBe(
        'Replacement target',
      );

      await writeSkill(newTarget, 'after-switch', 'Added after the target changed');
      await expect.poll(() => sessionData.catalog.getSkill('after-switch')?.description, { timeout: 5000 }).toBe(
        'Added after the target changed',
      );
    } finally {
      host.dispose();
      await rm(workDir, { recursive: true, force: true });
    }
  });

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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
    ]);
    const workspace = host.child('program', 'w1', [...workspaceSeeds(ws)]);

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
        return { skills: [], variants: [], skipped: [], scannedRoots: [], scannedDirectories: [] };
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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
    ]);
    const workspace = host.child('program', 'w1', [...workspaceSeeds(ws)]);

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
        return { skills: pluginSkills, variants: pluginSkills, skipped: [], scannedRoots: [], scannedDirectories: [] };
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
            skills: [], variants: [],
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

        expect(catalog.catalog.getSkillRoots()).toEqual([slashPathOf(skillRoot)]);
      } finally {
        host.dispose();
      }
    });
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
            skills: [], variants: [],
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
    store.setPluginSkills([
      stubSkill('demo-skill', { source: 'extra', plugin: { id: 'demo' } }),
    ]);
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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(ws),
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
        skills: [
          stubSkill('stale-skill', { source: 'extra', plugin: { id: 'demo' } }),
        ],
      });
      await refreshedStarted.promise;
      refreshedLoad.resolve({
        skills: [
          stubSkill('fresh-skill', { source: 'extra', plugin: { id: 'demo' } }),
        ],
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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginService),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(ws),
    ]);

    try {
      const source = workspace.accessor.get(IPluginSkillSource);
      void source.id;
      const receiver = { tag: 'receiver' };
      const seen: unknown[] = [];
      const subscription = source.onDidChange?.(
        function (this: unknown) {
          seen.push(this);
        },
        receiver,
      );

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
    store.setPluginSkills([
      stubSkill('demo-skill', { source: 'extra', plugin: { id: 'demo' } }),
    ]);
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, store),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(IManagedPolicyService, stubManagedPolicyService()),
      stubPair(IConfigService, configStub()),
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(ILogService, stubLog()),
      stubPair(IProviderCatalogService, stubProviderService()),
      stubPair(IRegionService, {
        _serviceBrand: undefined,
        current: () => ({ region: 'mainland-cn', source: 'default' }),
        getRegionAsync: async () => 'mainland-cn',
      } satisfies IRegionService),
      stubPair(ITelemetryService, noopTelemetryService),
      stubPair(IMcpOAuthService, {
        cancelAuthorization: async () => {},
        invalidateFromConfiguration: async () => {},
      } as unknown as McpOAuthService),
    ]);
    const ws = workspaceContextStub('/work');
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(ws),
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
    watchMockState.factory = (path) => {
      if (path !== workDir && path !== watchedRoot) return new TestWatchHandle(Promise.resolve());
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
    registerScopedService(
      'program',
      IProjectRootSkillSource,
      ProjectRootSkillSource,
    );
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, discovery),
      stubPair(IBootstrapService, bootstrapStub),
      stubPair(IConfigService, configStub()),
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub(workDir)),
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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub(workDir)),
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

  it('applies skills.config overrides and re-merges when the skills section changes', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([
      stubSkill('user-skill', { path: '/home/.agents/skills/user-skill/SKILL.md' }),
    ]);
    store.setProjectSkills([
      stubSkill('project-skill', { path: '/work/.agents/skills/project-skill/SKILL.md' }),
    ]);
    const ws = workspaceContextStub('/work');
    const { host, workspace, config } = makeHost(store, ws);
    config.setSkillsConfig({ config: [{ name: 'user-skill', enabled: false }] });

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('user-skill')).toBeUndefined();
      expect(catalog.catalog.isDisabled('user-skill')).toBe(true);
      expect(catalog.catalog.getSkill('project-skill')).toBeDefined();

      config.setSkillsConfig({
        config: [{ path: '/work/.agents/skills/project-skill/SKILL.md', enabled: false }],
      });
      const changed = new Promise<string>((resolve) => {
        const listener = catalog.onDidChange((id) => {
          listener.dispose();
          resolve(id);
        });
      });
      config.fireSectionChange(SKILLS_SECTION);

      expect(await changed).toBe(SKILLS_SECTION);
      expect(catalog.catalog.getSkill('user-skill')).toBeDefined();
      expect(catalog.catalog.getSkill('project-skill')).toBeUndefined();
      expect(catalog.catalog.isDisabled('project-skill')).toBe(true);
    } finally {
      host.dispose();
    }
  });

  it('matches configured skill paths through symlinked directories', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'skill-symlink-config-')));
    const realSkills = join(base, '.agents', 'skills');
    const linkedSkills = join(base, 'linked-skills');
    await mkdir(join(realSkills, 'review'), { recursive: true });
    await writeFile(
      join(realSkills, 'review', 'SKILL.md'),
      '---\nname: review\ndescription: linked review\n---\n\nBody\n',
    );
    await symlink(realSkills, linkedSkills);
    const config = configStub();
    config.setSkillsConfig({
      config: [{ path: join(linkedSkills, 'review', 'SKILL.md'), enabled: false }],
    });
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
      stubPair(IBootstrapService, stubBootstrap('/home', {}, {}, '/os-home')),
      stubPair(IConfigService, config),
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub(base)),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('review')).toBeUndefined();
      expect(catalog.catalog.isDisabled('review')).toBe(true);
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('disables skills whose directory or SKILL.md file is a symlink by either the advertised or target path', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'skill-child-symlink-')));
    const sharedDirSkill = join(base, 'shared-dir-skill');
    const sharedFileSkill = join(base, 'shared-file-skill.md');
    const skillsRoot = join(base, '.agents', 'skills');
    await mkdir(sharedDirSkill, { recursive: true });
    await mkdir(skillsRoot, { recursive: true });
    await writeFile(
      join(sharedDirSkill, 'SKILL.md'),
      '---\nname: dir-skill\ndescription: dir symlink\n---\n\nBody\n',
    );
    await writeFile(sharedFileSkill, '---\nname: file-skill\ndescription: file symlink\n---\n\nBody\n');
    await symlink(sharedDirSkill, join(skillsRoot, 'dir-skill'));
    await mkdir(join(skillsRoot, 'file-skill'));
    await symlink(sharedFileSkill, join(skillsRoot, 'file-skill', 'SKILL.md'));

    const config = configStub();
    const host = createScopedTestHost([
      stubPair(IFlagService, stubFlag(true)),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
      stubPair(IBootstrapService, stubBootstrap('/home', {}, {}, '/os-home')),
      stubPair(IConfigService, config),
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub(base)),
    ]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      config.setSkillsConfig({
        config: [
          { path: join(skillsRoot, 'dir-skill', 'SKILL.md'), enabled: false },
          { path: sharedFileSkill, enabled: false },
        ],
      });
      await catalog.load();
      expect(catalog.catalog.getSkill('dir-skill')).toBeUndefined();
      expect(catalog.catalog.getSkill('file-skill')).toBeUndefined();
      expect(catalog.catalog.isDisabled('dir-skill', join(skillsRoot, 'dir-skill', 'SKILL.md'))).toBe(true);
      expect(catalog.catalog.isDisabled('file-skill', sharedFileSkill)).toBe(true);
    } finally {
      host.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('does not let a slower source-reload policy refresh overwrite a newer config change', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([stubSkill('review', { path: '/work/skills/review/SKILL.md' })]);
    const ws = workspaceContextStub('/work');
    const config = configStub();
    config.setSkillsConfig({
      config: [{ path: '/work/skills/review/SKILL.md', enabled: true }],
    });
    let gating = false;
    let heldBatch: Array<{ path: string; resolve: (value: string) => void }> | undefined;
    const batchStarted = deferred<void>();
    const gatedFs = {
      realpath: (path: string) => {
        if (!gating) return Promise.resolve(path);
        return new Promise<string>((resolve) => {
          if (heldBatch === undefined) {
            heldBatch = [];
            batchStarted.resolve();
          }
          heldBatch.push({ path, resolve });
        });
      },
    } as unknown as IHostFileSystem;
    const host = createScopedTestHost([
      stubPair(ISkillDiscovery, store),
      stubPair(IFlagService, stubFlag(true)),
      stubPair(IBootstrapService, stubBootstrap('/home', {}, {}, '/os-home')),
      stubPair(IConfigService, config),
      stubPair(IHostFileSystem, gatedFs),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
    ]);
    const workspace = host.child('program', 'w1', [...workspaceSeeds(ws)]);

    try {
      const catalog = workspace.accessor.get(IProjectSkillCatalog);
      await catalog.load();
      expect(catalog.catalog.getSkill('review')).toBeDefined();

      gating = true;
      const sourceReloaded = new Promise<void>((resolve) => {
        const listener = catalog.onDidChange((id) => {
          if (id !== 'user') return;
          listener.dispose();
          resolve();
        });
      });
      store.setUserSkills([
        stubSkill('review', { path: '/work/skills/review/SKILL.md', description: 'updated' }),
      ]);
      const reloadPromise = catalog.reloadSources(['user']);
      await batchStarted.promise;

      const configApplied = new Promise<void>((resolve) => {
        const listener = catalog.onDidChange((id) => {
          if (id !== SKILLS_SECTION) return;
          listener.dispose();
          resolve();
        });
      });
      config.setSkillsConfig({ config: [{ name: 'review', enabled: false }] });
      config.fireSectionChange(SKILLS_SECTION);

      await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
      const batch = heldBatch ?? [];
      heldBatch = undefined;
      gating = false;
      for (const pending of batch) pending.resolve(pending.path);

      await Promise.all([reloadPromise, sourceReloaded, configApplied]);
      expect(catalog.catalog.getSkill('review')).toBeUndefined();
    } finally {
      gating = false;
      for (const pending of heldBatch ?? []) pending.resolve(pending.path);
      heldBatch = undefined;
      host.dispose();
    }
  });

  it('reloadSources re-pulls named sources and fires only their ids', async () => {
    const store = new InMemorySkillDiscovery();
    store.setUserSkills([stubSkill('user-skill', { description: 'v1' })]);
    store.setExtraSkills([stubSkill('extra-skill', { description: 'v1', source: 'extra' })]);
    store.setPluginSkills([
      stubSkill('demo-skill', { source: 'extra', plugin: { id: 'demo' } }),
    ]);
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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub('/work')),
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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub('/work')),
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
      stubPair(IBootstrapService, stubBootstrap('/home', {}, { skillDirs: ['/explicit'] }, '/os-home')),
      stubPair(IConfigService, configStub()),
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub('/work')),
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
      stubPair(IHostFileSystem, hostFsStub),
      stubPair(IEventService, eventsStub()),
      stubPair(IPluginService, pluginStub()),
      stubPair(ILogService, stubLog()),
      stubPair(ISkillDiscovery, new FileSkillDiscovery(stubLog())),
    ]);
    const workspace = host.child('program', 'w1', [
      ...workspaceSeeds(workspaceContextStub('/work')),
    ]);

    const catalog = workspace.accessor.get(IProjectSkillCatalog);
    await catalog.load();
    expect(handles.length).toBeGreaterThan(0);

    host.dispose();
    expect(handles.every((handle) => handle.disposed)).toBe(true);
  });

  it('lets managed-plugin skills override same-name project, user, extra, and plugin skills', async () => {
    const staticSource = (id: string, priority: number, from?: string) => ({
      _serviceBrand: undefined,
      id,
      priority,
      load: async () => ({
        skills:
          from === undefined
            ? []
            : [stubSkill('org-plugin:shared', { description: from })],
      }),
    });
    const discovery: ISkillDiscovery = {
      _serviceBrand: undefined,
      discover: async (roots) => {
        const plugin = roots[0]?.plugin;
        const skills = [
          stubSkill('shared', {
            description: plugin?.id === 'org-plugin' ? 'from managed-plugin' : 'from plugin',
            plugin,
          }),
        ];
        return {
          skills,
          variants: skills,
          skipped: [],
          scannedRoots: [],
          scannedDirectories: [],
        };
      },
    };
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
    const catalog = new ProjectSkillCatalogService(
      staticSource('builtin', 0),
      staticSource('user', 20, 'from user'),
      staticSource('explicit', 10),
      staticSource('extra', 10, 'from extra'),
      staticSource('workspace', 30, 'from project'),
      new PluginSkillSource(discovery, plugins),
      new ProjectStateService(new AppStateService()),
      configStub(),
      hostFsStub,
      eventsStub(),
      stubLog(),
      new PluginSkillSource(discovery, plugins, true),
    );
    await catalog.load();
    expect(catalog.catalog.getSkill('org-plugin:shared')?.description).toBe('from managed-plugin');
    expect(catalog.catalog.getPluginSkill('org-plugin', 'shared')?.description).toBe(
      'from managed-plugin',
    );
    catalog.dispose();
  });

});
