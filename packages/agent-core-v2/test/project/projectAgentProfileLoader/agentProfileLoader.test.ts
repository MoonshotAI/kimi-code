import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';
import { join } from 'pathe';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AsyncEmitter, Emitter, Event } from '#/_base/event';
import { SyncDescriptor } from '#/_base/di/descriptors';
import type { ServiceIdentifier } from '#/_base/di/instantiation';
import { InstantiationService } from '#/_base/di/instantiationService';
import { ServiceCollection } from '#/_base/di/serviceCollection';
import { ILogService } from '#/_base/log/log';
import { EXTRA_AGENT_DIRS_SECTION } from '#/project/projectAgentProfileLoader/configSection';
import * as agentRoots from '#/project/projectAgentProfileLoader/internal/agentRoots';
import { UserAgentProfileLoaderService } from '#/project/projectAgentProfileLoader/userAgentProfileLoaderService';
import type { PluginAgentRoot, PluginReloadEvent } from '#/features/plugin/app/types';
import {
  DEFAULT_AGENT_PROFILE_NAME,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import { agentProfileRegistryInContext, IAgentProfileRegistry } from '#/app/agentProfileCatalog/agentProfileRegistry';
import { AgentProfileRegistryService } from '#/app/agentProfileCatalog/agentProfileRegistryService';
import { IBuiltinAgentProfileLoader } from '#/app/agentProfileCatalog/builtinAgentProfileLoader';
import { BuiltinAgentProfileLoaderService } from '#/app/agentProfileCatalog/builtinAgentProfileLoaderService';
import { AGENT_PROFILE_SOURCE_PRIORITY } from '#/app/agentProfileCatalog/agentProfileContribution';
import {
  _clearAgentProfileContributionsForTests,
  registerAgentProfile,
} from '#/app/agentProfileCatalog/contribution';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IPluginService } from '#/features/plugin/app/plugin';
import { PluginAgentProfileLoaderService } from '#/project/projectAgentProfileLoader/pluginAgentProfileLoaderService';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { SessionAgentProfileCatalogService } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalogService';
import type { ISessionAgentProfileCatalogSeed } from '#/session/sessionAgentProfileCatalog/agentProfileCatalogSeed';
import { ExplicitAgentProfileLoaderService } from '#/project/projectAgentProfileLoader/explicitAgentProfileLoaderService';
import { ExtraAgentProfileLoaderService } from '#/project/projectAgentProfileLoader/extraAgentProfileLoaderService';
import { ProjectAgentProfileLoaderService } from '#/project/projectAgentProfileLoader/projectAgentProfileLoaderService';
import { IProjectContext } from '#/project/projectContext/projectContext';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';
import { IUserAgentProfileLoader } from '#/project/projectAgentProfileLoader/userAgentProfileLoader';
import { IPluginAgentProfileLoader } from '#/project/projectAgentProfileLoader/pluginAgentProfileLoader';
import { IProjectAgentProfileLoader } from '#/project/projectAgentProfileLoader/projectAgentProfileLoader';
import { IExtraAgentProfileLoader } from '#/project/projectAgentProfileLoader/extraAgentProfileLoader';
import { IExplicitAgentProfileLoader } from '#/project/projectAgentProfileLoader/explicitAgentProfileLoader';

import { stubBootstrap } from '../../app/bootstrap/stubs';

useFileWatching();

const watchMockState = vi.hoisted(() => ({ mode: 'inert' as 'inert' | 'real', calls: [] as string[] }));

vi.mock('#human/utils/watch', async (importOriginal) => {
  const original = await importOriginal<typeof import('#human/utils/watch')>();
  const watch = (path: string, options?: Parameters<typeof original.watch>[1]) => {
    if (watchMockState.mode === 'real') return original.watch(path, options);
    watchMockState.calls.push(path);
    return {
      ready: Promise.resolve(),
      onDidChange: () => ({ dispose: () => {} }),
      dispose: () => {},
    };
  };
  return {
    ...original,
    watch,
    watchCandidates: (
      root: string,
      candidates: readonly string[],
      options?: Parameters<typeof original.watch>[1],
    ) =>
      watchMockState.mode === 'real'
        ? original.watchCandidates(root, candidates, options)
        : watch(root, options),
  };
});

function configStub(): IConfigService & {
  setExtraAgentDirs(dirs: readonly string[]): void;
  fireSectionChange(domain: string): void;
} {
  let extraAgentDirs: readonly string[] = [];
  const sectionChangeListeners: Array<(event: unknown) => void> = [];
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    onDidSectionChange: (listener: (event: unknown) => void) => {
      sectionChangeListeners.push(listener);
      return { dispose: () => {} };
    },
    get: (domain: string) =>
      domain === EXTRA_AGENT_DIRS_SECTION ? [...extraAgentDirs] : undefined,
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
    setExtraAgentDirs: (dirs: readonly string[]) => {
      extraAgentDirs = [...dirs];
    },
    fireSectionChange: (domain: string) => {
      for (const listener of sectionChangeListeners) {
        listener({ domain, source: 'set', value: undefined, previousValue: undefined });
      }
    },
  } as unknown as IConfigService & {
    setExtraAgentDirs(dirs: readonly string[]): void;
    fireSectionChange(domain: string): void;
  };
}

function workspaceContextStub(workDir: string): IProjectContext {
  return {
    _serviceBrand: undefined,
    workspaceId: 'wd_test',
    cwd: workDir,
    source: 'local',
    meta: { id: 'wd_test', root: workDir, name: 'test', kind: 'implicit', createdAt: 0, lastOpenedAt: 0 },
    persistenceScope: 'sessions/wd_test',
  };
}

function workspaceDirsStub(workDir: string, onDidChange: IProjectDirs['onDidChange'] = Event.None as Event<void>): IProjectDirs {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    primary: workDir,
    additionalDirs: [],
    primaryByWorkspace: {},
    onDidChange,
  } as unknown as IProjectDirs;
}

function agentMd(name: string, description: string, override = false): string {
  const overrideLine = override ? 'override: true\n' : '';
  return `---\nname: ${name}\ndescription: ${description}\n${overrideLine}---\n\nYou are ${name}.\n`;
}

interface Fixture {
  readonly homeDir: string;
  readonly osHomeDir: string;
  readonly workDir: string;
  readonly extraDir: string;
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'agent-profile-loader-'));
  try {
    const make = async (dir: string): Promise<string> => {
      const p = join(root, dir);
      await mkdir(p, { recursive: true });
      return realpath(p);
    };
    const [homeDir, osHomeDir, workDir, extraDir] = await Promise.all([
      make('kimi-home'),
      make('os-home'),
      make('work'),
      make('extra-agents'),
    ]);
    await run({ homeDir, osHomeDir, workDir, extraDir });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeAgent(dir: string, fileName: string, content: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, fileName);
  await writeFile(filePath, content);
  return filePath;
}

function logStub(warnings?: string[]): ILogService {
  return {
    _serviceBrand: undefined,
    warn: (message: unknown) => {
      warnings?.push(String(message));
    },
    info: () => {},
    error: () => {},
    debug: () => {},
    trace: () => {},
    setLevel: () => {},
  } as unknown as ILogService;
}

function pluginStub(
  agentRoots: readonly PluginAgentRoot[] = [],
  reloadEmitter?: Emitter<PluginReloadEvent>,
  managedAgentRoots: readonly PluginAgentRoot[] = [],
): IPluginService {
  return {
    _serviceBrand: undefined,
    onDidReload: reloadEmitter !== undefined ? reloadEmitter.event : () => ({ dispose: () => {} }),
    onDidMutate: () => ({ dispose: () => {} }),
    withMcpServersSuspended: async (_id, task) => task(),
    listPlugins: async () => [],
    pluginOrigin: () => undefined,
    installPlugin: async () => ({ id: '' }) as never,
    setPluginEnabled: async () => {},
    setPluginMcpServerEnabled: async () => {},
    removePlugin: async () => {},
    reloadPlugins: async () => ({ added: [], removed: [], errors: [] }),
    reconcileAvailability: async () => {},
    getPluginInfo: async () => {
      throw new Error('getPluginInfo is not used by these tests');
    },
    previewPlugin: async () => ({ skills: [], mcpServers: [] }),
    listPluginCommands: async () => [],
    checkUpdates: async () => [],
    pluginSkillRoots: async () => [],
    managedPluginSkillRoots: async () => [],
    pluginAgentRoots: async () => agentRoots,
    managedPluginAgentRoots: async () => managedAgentRoots,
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

function waitForEvent(event: Event<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const disposable = event(() => {
      disposable.dispose();
      resolve();
    });
  });
}

function failingReaddirFs(
  hostFs: HostFileSystem,
  shouldFail: (path: string) => boolean,
): HostFileSystem {
  const failing = Object.create(hostFs) as HostFileSystem;
  failing.readdir = async (path: string) => {
    if (shouldFail(path)) {
      throw new HostFsError(
        OsFsErrors.codes.OS_FS_UNAVAILABLE,
        `injected readdir failure for ${path}`,
      );
    }
    return hostFs.readdir(path);
  };
  return failing;
}

interface StackOptions {
  readonly extraAgentDirs?: readonly string[];
  readonly explicitFiles?: readonly string[];
  readonly pluginAgentRoots?: readonly PluginAgentRoot[];
  readonly managedPluginAgentRoots?: readonly PluginAgentRoot[];
  readonly pluginReloadEmitter?: Emitter<PluginReloadEvent>;
  readonly hostFs?: HostFileSystem;
}

function makeStack(fixture: Fixture, opts?: StackOptions) {
  const warnings: string[] = [];
  const log = logStub(warnings);
  const config = configStub();
  if (opts?.extraAgentDirs !== undefined) config.setExtraAgentDirs(opts.extraAgentDirs);
  const bootstrap: IBootstrapService = {
    ...stubBootstrap(fixture.homeDir, {}, { agentFiles: opts?.explicitFiles }),
    osHomeDir: fixture.osHomeDir,
  };
  const hostFs = opts?.hostFs ?? new HostFileSystem();
  const workspaceContext = workspaceContextStub(fixture.workDir);
  const dirsChanges = new Emitter<void>();
  const workspaceDirs = workspaceDirsStub(workspaceContext.cwd, dirsChanges.event);
  Object.defineProperty(workspaceDirs, 'primary', { get: () => workspaceContext.cwd });

  const container = new InstantiationService(
    new ServiceCollection(
      [ILogService, log],
      [IConfigService, config],
      [IBootstrapService, bootstrap],
      [IHostFileSystem, hostFs],
      [IProjectContext, workspaceContext],
      [IProjectDirs, workspaceDirs],
      [
        IPluginService,
        pluginStub(
          opts?.pluginAgentRoots ?? [],
          opts?.pluginReloadEmitter,
          opts?.managedPluginAgentRoots ?? [],
        ),
      ],
      [IAgentProfileRegistry, new SyncDescriptor(AgentProfileRegistryService)],
      [IBuiltinAgentProfileLoader, new SyncDescriptor(BuiltinAgentProfileLoaderService)],
      [IUserAgentProfileLoader, new SyncDescriptor(UserAgentProfileLoaderService)],
      [IPluginAgentProfileLoader, new SyncDescriptor(PluginAgentProfileLoaderService)],
      [IProjectAgentProfileLoader, new SyncDescriptor(ProjectAgentProfileLoaderService)],
      [IExtraAgentProfileLoader, new SyncDescriptor(ExtraAgentProfileLoaderService)],
      [IExplicitAgentProfileLoader, new SyncDescriptor(ExplicitAgentProfileLoaderService)],
    ),
    true,
  );
  const get = <T>(id: ServiceIdentifier<T>): T =>
    container.invokeFunction((accessor) => accessor.get(id));
  const registry = get(IAgentProfileRegistry);
  const builtinLoader = get(IBuiltinAgentProfileLoader);
  const userLoader = get(IUserAgentProfileLoader);
  const pluginLoader = get(IPluginAgentProfileLoader);
  const workspaceLoader = get(IProjectAgentProfileLoader);
  const extraLoader = get(IExtraAgentProfileLoader);
  const explicitLoader = get(IExplicitAgentProfileLoader);
  const managedPluginLoader =
    opts?.managedPluginAgentRoots === undefined
      ? undefined
      : container.invokeFunction(
          (accessor) =>
            new PluginAgentProfileLoaderService(
              accessor.get(IPluginService),
              accessor.get(IHostFileSystem),
              log,
              userLoader,
              workspaceContext,
              registry,
              true,
            ),
        );
  const seed: ISessionAgentProfileCatalogSeed = {
    _serviceBrand: undefined,
    workspaceKey: workspaceContext.workspaceId,
  };
  const catalog = new SessionAgentProfileCatalogService(registry, seed, log);

  return {
    registry,
    builtinLoader,
    userLoader,
    pluginLoader,
    workspaceLoader,
    extraLoader,
    explicitLoader,
    catalog,
    config,
    dirsChanges,
    workspaceContext,
    warnings,
    async ready(): Promise<void> {
      await Promise.all([
        userLoader.ready,
        pluginLoader.ready,
        workspaceLoader.ready,
        extraLoader.ready,
        explicitLoader.ready,
        managedPluginLoader?.ready,
      ]);
      await catalog.ready;
    },
    dispose(): void {
      managedPluginLoader?.dispose();
      catalog.dispose();
      container.dispose();
    },
  };
}

type Stack = ReturnType<typeof makeStack>;

async function withStack(
  fixture: Fixture,
  opts: StackOptions | undefined,
  run: (stack: Stack) => Promise<void>,
): Promise<void> {
  const stack = makeStack(fixture, opts);
  try {
    await run(stack);
  } finally {
    stack.dispose();
  }
}

describe('agent profile loaders + session catalog', () => {
  beforeEach(() => {
    watchMockState.mode = 'inert';
    _clearAgentProfileContributionsForTests();
    const builtinDefault: AgentProfile = {
      name: DEFAULT_AGENT_PROFILE_NAME,
      description: 'builtin default',
      renderSystemPrompt: (ctx) => ({ text: 'BUILTIN PROMPT', environment: { cwd: ctx.cwd ?? '' } }),
    };
    registerAgentProfile(builtinDefault);
  });

  it('lists builtin profiles when no agent directories exist', async () => {
    await withFixture(async (fixture) => {
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        expect(stack.catalog.get(DEFAULT_AGENT_PROFILE_NAME)?.description).toBe('builtin default');
        expect(stack.catalog.getDefault().name).toBe(DEFAULT_AGENT_PROFILE_NAME);
        expect(stack.catalog.list().length).toBeGreaterThan(0);
        expect(stack.catalog.inspect(DEFAULT_AGENT_PROFILE_NAME)?.sourceId).toBe('builtin');
      });
    });
  });

  it('merges user and workspace agents; workspace wins on name collision', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(join(fixture.homeDir, 'agents'), 'shared.md', agentMd('shared', 'from user'));
      await writeAgent(join(fixture.homeDir, 'agents'), 'user-only.md', agentMd('user-only', 'user agent'));
      await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'shared.md',
        agentMd('shared', 'from project'),
      );
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        expect(stack.catalog.get('shared')?.description).toBe('from project');
        expect(stack.catalog.get('user-only')?.description).toBe('user agent');
        const inspection = stack.catalog.inspect('shared');
        expect(inspection?.sourceId).toBe('workspace');
        expect(inspection?.suppressed).toContainEqual({
          sourceId: 'user',
          priority: 10,
          reason: 'priority',
        });
      });
    });
  });

  it('orders sources user < extra < workspace < explicit', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(join(fixture.homeDir, 'agents'), 'shared.md', agentMd('shared', 'from user'));
      await writeAgent(join(fixture.homeDir, 'agents'), 'user-extra.md', agentMd('user-extra', 'from user'));
      await writeAgent(fixture.extraDir, 'shared.md', agentMd('shared', 'from extra'));
      await writeAgent(fixture.extraDir, 'user-extra.md', agentMd('user-extra', 'from extra'));
      await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'shared.md',
        agentMd('shared', 'from project'),
      );
      const explicitFile = await writeAgent(
        fixture.workDir,
        'explicit.md',
        agentMd('shared', 'from explicit'),
      );
      await withStack(
        fixture,
        { extraAgentDirs: [fixture.extraDir], explicitFiles: [explicitFile] },
        async (stack) => {
          await stack.ready();

          expect(stack.catalog.get('shared')?.description).toBe('from explicit');
          expect(stack.catalog.get('user-extra')?.description).toBe('from extra');
          expect(stack.catalog.inspect('shared')?.sourceId).toBe('explicit');
        },
      );
    });
  });

  it('orders managed-plugin agents above explicit, workspace, user, and plugin agents', async () => {
    await withFixture(async (fixture) => {
      const pluginDir = join(fixture.extraDir, 'plugin-agents');
      const managedDir = join(fixture.extraDir, 'managed-plugin-agents');
      await writeAgent(pluginDir, 'shared.md', agentMd('shared', 'from plugin'));
      await writeAgent(join(fixture.homeDir, 'agents'), 'shared.md', agentMd('shared', 'from user'));
      await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'shared.md',
        agentMd('shared', 'from project'),
      );
      const explicitFile = await writeAgent(
        fixture.workDir,
        'explicit.md',
        agentMd('shared', 'from explicit'),
      );
      await writeAgent(managedDir, 'shared.md', agentMd('shared', 'from managed-plugin'));
      await withStack(
        fixture,
        {
          extraAgentDirs: [fixture.extraDir],
          explicitFiles: [explicitFile],
          pluginAgentRoots: [{ path: pluginDir, source: 'plugin' }],
          managedPluginAgentRoots: [{ path: managedDir, source: 'plugin' }],
        },
        async (stack) => {
          await stack.ready();
          expect(stack.catalog.get('shared')?.description).toBe('from managed-plugin');
          expect(stack.catalog.inspect('shared')?.sourceId).toBe('managed-plugin');
          expect(stack.catalog.inspect('shared')?.suppressed).toContainEqual({
            sourceId: 'explicit',
            priority: 40,
            reason: 'priority',
          });
        },
      );
    });
  });

  it('merges plugin agents below user; user wins on name collision', async () => {
    await withFixture(async (fixture) => {
      const pluginAgentsDir = join(fixture.extraDir, 'plugin-agents');
      await writeAgent(pluginAgentsDir, 'shared.md', agentMd('shared', 'from plugin'));
      await writeAgent(pluginAgentsDir, 'plugin-only.md', agentMd('plugin-only', 'from plugin'));
      await writeAgent(join(fixture.homeDir, 'agents'), 'shared.md', agentMd('shared', 'from user'));
      await withStack(
        fixture,
        { pluginAgentRoots: [{ path: pluginAgentsDir, source: 'plugin' }] },
        async (stack) => {
          await stack.ready();

          expect(stack.catalog.get('shared')?.description).toBe('from user');
          expect(stack.catalog.get('plugin-only')?.description).toBe('from plugin');
        },
      );
    });
  });

  it('reloads the plugin loader when plugins reload', async () => {
    await withFixture(async (fixture) => {
      const pluginAgentsDir = join(fixture.extraDir, 'plugin-agents');
      await mkdir(pluginAgentsDir, { recursive: true });
      const reloadEmitter = new AsyncEmitter<PluginReloadEvent>();
      await withStack(
        fixture,
        {
          pluginAgentRoots: [{ path: pluginAgentsDir, source: 'plugin' }],
          pluginReloadEmitter: reloadEmitter,
        },
        async (stack) => {
          await stack.ready();
          expect(stack.catalog.get('late')).toBeUndefined();

          await writeAgent(pluginAgentsDir, 'late.md', agentMd('late', 'late plugin agent'));
          const changed = waitForEvent(stack.catalog.onDidChange);
          await reloadEmitter.fireAsyncConcurrent(
            { added: [], removed: [], errors: [] },
            new AbortController().signal,
          );
          await changed;

          expect(stack.catalog.get('late')?.description).toBe('late plugin agent');
        },
      );
    });
  });

  it.each([false, true])('waits for normal and managed profile scans, including initial load: %s', async (initial) => {
    await withFixture(async (fixture) => {
      const files = await Promise.all(['plugin', 'managed'].map((name) =>
        writeAgent(join(fixture.extraDir, name), `${name}.md`, agentMd(name, 'before')),
      ));
      const hostFs = new HostFileSystem();
      const readText = hostFs.readText.bind(hostFs);
      let blocked = initial;
      const deferred = () => {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => { resolve = done; });
        return { promise, resolve };
      };
      const gates = files.map(deferred);
      const started = files.map(deferred);
      hostFs.readText = async (path) => {
        const index = files.indexOf(path);
        if (blocked && index !== -1) {
          started[index]!.resolve();
          await gates[index]!.promise;
        }
        return readText(path);
      };
      const reloadEmitter = new AsyncEmitter<PluginReloadEvent>();
      await withStack(fixture, {
        hostFs,
        pluginAgentRoots: [{ path: join(fixture.extraDir, 'plugin'), source: 'plugin' }],
        managedPluginAgentRoots: [{ path: join(fixture.extraDir, 'managed'), source: 'plugin' }],
        pluginReloadEmitter: reloadEmitter,
      }, async (stack) => {
        try {
          if (!initial) await stack.ready();
          blocked = true;
          let delivered = false;
          const delivery = Promise.all([0, 1].map(() => reloadEmitter.fireAsyncConcurrent(
            { added: [], removed: [], errors: [] }, new AbortController().signal,
          ))).then(() => { delivered = true; });
          await Promise.all(started.map((gate) => gate.promise));
          await Promise.all(files.map((path, index) =>
            writeFile(path, agentMd(index === 0 ? 'plugin' : 'managed', 'after')),
          ));
          expect(delivered).toBe(false);
          expect(stack.catalog.get('plugin')?.description).toBe(initial ? undefined : 'before');
          expect(stack.catalog.get('managed')?.description).toBe(initial ? undefined : 'before');

          gates[0]!.resolve();
          await stack.pluginLoader.ready;
          expect(stack.catalog.get('plugin')?.description).toBe('after');
          expect(delivered).toBe(false);
          gates[1]!.resolve();
          await delivery;
          expect(stack.catalog.get('managed')?.description).toBe('after');
        } finally {
          for (const gate of gates) gate.resolve();
        }
      });
    });
  });

  it('settles plugin reload delivery after a failed profile scan and retains its previous contribution', async () => {
    await withFixture(async (fixture) => {
      const pluginDir = join(fixture.extraDir, 'plugin');
      const managedDir = join(fixture.extraDir, 'managed');
      await writeAgent(pluginDir, 'plugin.md', agentMd('plugin', 'before'));
      const managedFile = await writeAgent(managedDir, 'managed.md', agentMd('managed', 'before'));
      let fail = false;
      const hostFs = failingReaddirFs(new HostFileSystem(), (path) => fail && path === pluginDir);
      const reloadEmitter = new AsyncEmitter<PluginReloadEvent>();
      await withStack(fixture, {
        hostFs,
        pluginAgentRoots: [{ path: pluginDir, source: 'plugin' }],
        managedPluginAgentRoots: [{ path: managedDir, source: 'plugin' }],
        pluginReloadEmitter: reloadEmitter,
      }, async (stack) => {
        await stack.ready();
        fail = true;
        await writeFile(managedFile, agentMd('managed', 'after'));

        await expect(reloadEmitter.fireAsyncConcurrent(
          { added: [], removed: [], errors: [] }, new AbortController().signal,
        )).resolves.toBeUndefined();

        expect(stack.catalog.get('plugin')?.description).toBe('before');
        expect(stack.catalog.get('managed')?.description).toBe('after');
        expect(stack.warnings.some((warning) => warning.includes('"plugin" load failed'))).toBe(true);
      });
    });
  });

  it('fails ready when an explicit agent file is invalid', async () => {
    await withFixture(async (fixture) => {
      const bad = await writeAgent(
        fixture.workDir,
        'bad.md',
        '---\nname: bad\n---\n\nbody\n',
      );
      await withStack(fixture, { explicitFiles: [bad] }, async (stack) => {
        await expect(stack.explicitLoader.ready).rejects.toThrow(/description/i);
      });
    });
  });

  it('fails ready when an explicit agent file does not exist', async () => {
    await withFixture(async (fixture) => {
      await withStack(
        fixture,
        { explicitFiles: [join(fixture.workDir, 'missing.md')] },
        async (stack) => {
          await expect(stack.explicitLoader.ready).rejects.toMatchObject({
            code: 'os.fs.not_found',
          });
        },
      );
    });
  });

  it('recovers ready after a reload fixes a previously fatal explicit file', async () => {
    await withFixture(async (fixture) => {
      const bad = await writeAgent(
        fixture.workDir,
        'bad.md',
        '---\nname: bad\n---\n\nbody\n',
      );
      await withStack(fixture, { explicitFiles: [bad] }, async (stack) => {
        await expect(stack.explicitLoader.ready).rejects.toThrow(/description/i);

        await writeFile(bad, agentMd('fixed', 'fixed agent'));
        await stack.explicitLoader.reload();

        await expect(stack.explicitLoader.ready).resolves.toBeUndefined();
        expect(stack.catalog.get('fixed')?.description).toBe('fixed agent');
      });
    });
  });

  it('resolves relative explicit files against the workspace root', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(
        join(fixture.workDir, 'agents'),
        'solo.md',
        agentMd('solo', 'relative explicit'),
      );
      await withStack(fixture, { explicitFiles: ['agents/solo.md'] }, async (stack) => {
        await stack.ready();

        expect(stack.catalog.get('solo')?.description).toBe('relative explicit');
      });
    });
  });

  it('reloads the extra loader when extraAgentDirs changes', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(fixture.extraDir, 'from-extra.md', agentMd('from-extra', 'extra agent'));
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();
        expect(stack.catalog.get('from-extra')).toBeUndefined();

        stack.config.setExtraAgentDirs([fixture.extraDir]);
        const changed = waitForEvent(stack.catalog.onDidChange);
        stack.config.fireSectionChange(EXTRA_AGENT_DIRS_SECTION);
        await changed;

        expect(stack.catalog.get('from-extra')?.description).toBe('extra agent');
      });
    });
  });

  it('skips invalid workspace files and still loads valid ones', async () => {
    await withFixture(async (fixture) => {
      const badPath = await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'bad.md',
        '---\nname: bad\n---\n\nbody\n',
      );
      await writeAgent(join(fixture.workDir, '.kimi-code', 'agents'), 'good.md', agentMd('good', 'valid'));
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        expect(stack.catalog.get('good')?.description).toBe('valid');
        expect(stack.catalog.get('bad')).toBeUndefined();
        const workspaceEntry = stack.registry.entries().find((e) => e.sourceId === 'workspace');
        expect(workspaceEntry?.contribution.skipped).toHaveLength(1);
        expect(workspaceEntry?.contribution.skipped?.[0]?.path).toBe(badPath);
      });
    });
  });

  it('keeps the builtin default when a same-name file does not opt in to override', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'agent.md',
        agentMd('agent', 'project default override'),
      );
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        expect(stack.catalog.getDefault().description).toBe('builtin default');
        expect(stack.catalog.getDefault().description).not.toBe('project default override');
        const inspection = stack.catalog.inspect(DEFAULT_AGENT_PROFILE_NAME);
        expect(inspection?.sourceId).toBe('builtin');
        expect(inspection?.suppressed).toContainEqual({
          sourceId: 'workspace',
          priority: 30,
          reason: 'builtin-override-required',
        });
      });
    });
  });

  it('lets a file profile explicitly override the builtin default', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'agent.md',
        agentMd('agent', 'project default override', true),
      );
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        expect(stack.catalog.getDefault().description).toBe('project default override');
        expect(stack.catalog.inspect(DEFAULT_AGENT_PROFILE_NAME)?.sourceId).toBe('workspace');
      });
    });
  });

  it('falls back to a valid lower-priority override when the higher candidate does not opt in', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(
        join(fixture.homeDir, 'agents'),
        'agent.md',
        agentMd('agent', 'user default override', true),
      );
      await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'agent.md',
        agentMd('agent', 'project default without override'),
      );
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        expect(stack.catalog.getDefault().description).toBe('user default override');
        expect(stack.catalog.getDefault().description).not.toBe('project default without override');
        expect(stack.catalog.inspect(DEFAULT_AGENT_PROFILE_NAME)?.sourceId).toBe('user');
      });
    });
  });

  it('keeps builtin profiles and warns when a non-fatal loader fails its first load', async () => {
    await withFixture(async (fixture) => {
      await mkdir(join(fixture.homeDir, 'agents'), { recursive: true });
      const hostFs = failingReaddirFs(new HostFileSystem(), () => true);
      await withStack(fixture, { hostFs }, async (stack) => {
        await stack.ready();

        expect(stack.catalog.get(DEFAULT_AGENT_PROFILE_NAME)?.description).toBe('builtin default');
        expect(stack.warnings.some((w) => w.includes('"user"') && w.includes('load failed'))).toBe(
          true,
        );
        expect(stack.registry.entries().some((e) => e.sourceId === 'user')).toBe(false);
      });
    });
  });

  it('keeps the previous contribution when a non-fatal loader reload fails', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(
        join(fixture.homeDir, 'agents'),
        'file-agent.md',
        agentMd('file-agent', 'from file'),
      );
      let fail = false;
      const hostFs = failingReaddirFs(new HostFileSystem(), () => fail);
      await withStack(fixture, { hostFs }, async (stack) => {
        await stack.ready();
        expect(stack.catalog.get('file-agent')?.description).toBe('from file');

        fail = true;
        await stack.userLoader.reload();

        expect(stack.warnings.some((w) => w.includes('load failed'))).toBe(true);
        expect(stack.catalog.get('file-agent')?.description).toBe('from file');
        const userEntry = stack.registry.entries().find((e) => e.sourceId === 'user');
        expect(userEntry?.contribution.profiles.map((p) => p.name)).toContain('file-agent');
      });
    });
  });

  it('warns and keeps stale data when a fatal loader reload fails', async () => {
    await withFixture(async (fixture) => {
      const explicitFile = await writeAgent(
        fixture.workDir,
        'explicit.md',
        agentMd('exp-agent', 'explicit'),
      );
      await withStack(fixture, { explicitFiles: [explicitFile] }, async (stack) => {
        await stack.ready();
        expect(stack.catalog.get('exp-agent')?.description).toBe('explicit');

        await rm(explicitFile, { force: true });
        void stack.explicitLoader
          .reload()
          .catch((error) =>
            stack.warnings.push(`agent profile loader "explicit" reload failed: ${String(error)}`),
          );
        await vi.waitFor(() => {
          expect(stack.warnings.some((w) => w.includes('reload failed'))).toBe(true);
        });

        expect(stack.catalog.get('exp-agent')?.description).toBe('explicit');
        const explicitEntry = stack.registry.entries().find((e) => e.sourceId === 'explicit');
        expect(explicitEntry?.contribution.profiles.map((p) => p.name)).toContain('exp-agent');
      });
    });
  });

  it('replaces the builtin default system prompt with user-level SYSTEM.md', async () => {
    await withFixture(async (fixture) => {
      await writeFile(
        join(fixture.homeDir, 'SYSTEM.md'),
        'You are a custom main agent. cwd=${cwd} unknown=${nope}',
      );
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        const prompt = stack.catalog.getDefault().renderSystemPrompt({ cwd: '/work/dir' }).text;
        expect(prompt).toContain('You are a custom main agent.');
        expect(prompt).toContain('cwd=${cwd}');
        expect(prompt).toContain('unknown=${nope}');
      });
    });
  });

  it('lets SYSTEM.md win over a same-name scanned user agent file', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(
        join(fixture.homeDir, 'agents'),
        'agent.md',
        agentMd('agent', 'user agents dir default', true),
      );
      await writeFile(join(fixture.homeDir, 'SYSTEM.md'), 'system md prompt');
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        const defaultProfile = stack.catalog.getDefault();
        expect(defaultProfile.renderSystemPrompt({}).text).toContain('system md prompt');
        expect(defaultProfile.renderSystemPrompt({}).text).not.toContain('You are agent.');
      });
    });
  });

  it('lets a same-name workspace agent file win over user-level SYSTEM.md', async () => {
    await withFixture(async (fixture) => {
      await writeFile(join(fixture.homeDir, 'SYSTEM.md'), 'system md prompt');
      await writeAgent(
        join(fixture.workDir, '.kimi-code', 'agents'),
        'agent.md',
        agentMd('agent', 'project default override', true),
      );
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        expect(stack.catalog.getDefault().description).toBe('project default override');
        expect(stack.catalog.getDefault().renderSystemPrompt({}).text).not.toContain('system md prompt');
      });
    });
  });

  it('lets an explicit agent file win over user-level SYSTEM.md', async () => {
    await withFixture(async (fixture) => {
      await writeFile(join(fixture.homeDir, 'SYSTEM.md'), 'system md prompt');
      const explicitFile = await writeAgent(
        fixture.workDir,
        'explicit.md',
        agentMd('agent', 'explicit default override', true),
      );
      await withStack(fixture, { explicitFiles: [explicitFile] }, async (stack) => {
        await stack.ready();

        expect(stack.catalog.getDefault().description).toBe('explicit default override');
        expect(stack.catalog.getDefault().renderSystemPrompt({}).text).not.toContain('system md prompt');
      });
    });
  });

  it('rescans the workspace source when a project agent file changes on disk', async () => {
    watchMockState.mode = 'real';
    await withFixture(async (fixture) => {
      await mkdir(join(fixture.workDir, '.kimi-code', 'agents'), { recursive: true });
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();
        expect(stack.catalog.get('watched-agent')).toBeUndefined();

        const refreshed = new Promise<string>((resolvePromise) => {
          const d = stack.catalog.onDidChange((sourceId) => {
            if (sourceId !== 'workspace') return;
            const description = stack.catalog.get('watched-agent')?.description;
            if (description === undefined) return;
            d.dispose();
            resolvePromise(description);
          });
        });
        const timedOut = new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error('watch-driven refresh timed out')), 10000);
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        await writeAgent(
          join(fixture.workDir, '.kimi-code', 'agents'),
          'watched-agent.md',
          agentMd('watched-agent', 'from watch'),
        );

        await expect(Promise.race([refreshed, timedOut])).resolves.toBe('from watch');
      });
    });
  }, 15000);

  it('lands every loader’s provided record in the registry entries', async () => {
    await withFixture(async (fixture) => {
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();

        const bySourceId = new Map(stack.registry.entries().map((entry) => [entry.sourceId, entry]));
        expect([...bySourceId.keys()].toSorted()).toEqual([
          'builtin',
          'explicit',
          'extra',
          'plugin',
          'user',
          'workspace',
        ]);
        expect(bySourceId.get('builtin')?.workspaceKey).toBeUndefined();
        expect(bySourceId.get('builtin')?.priority).toBe(AGENT_PROFILE_SOURCE_PRIORITY.builtin);
        for (const sourceId of ['explicit', 'extra', 'plugin', 'user', 'workspace'] as const) {
          expect(bySourceId.get(sourceId)?.workspaceKey).toBe('wd_test');
          expect(bySourceId.get(sourceId)?.priority).toBe(AGENT_PROFILE_SOURCE_PRIORITY[sourceId]);
        }
      });
    });
  });

  it('does not let a load that finishes after disposal withdraw the profiles of its successor', async () => {
    await withFixture(async (fixture) => {
      const explicitFile = await writeAgent(fixture.extraDir, 'late.md', agentMd('late', 'explicit'));
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();
        const hostFs = new HostFileSystem();
        let openGate!: () => void;
        const gate = new Promise<void>((resolve) => {
          openGate = resolve;
        });
        const slowFs = Object.create(hostFs) as HostFileSystem;
        slowFs.readText = async (path: string) => {
          await gate;
          return hostFs.readText(path);
        };
        const loader = (fs: HostFileSystem) =>
          new ExplicitAgentProfileLoaderService(
            stack.workspaceContext,
            workspaceDirsStub(fixture.workDir),
            stubBootstrap(fixture.homeDir, {}, { agentFiles: [explicitFile] }),
            fs,
            logStub(),
            stack.userLoader,
            agentProfileRegistryInContext(stack.registry, 'view'),
          );
        const released = loader(slowFs);
        released.dispose();
        const successor = loader(hostFs);
        await successor.ready;

        openGate();
        await released.ready;

        const profiles = () =>
          stack.registry.entries()
            .filter((entry) => entry.contextKey === 'view')
            .flatMap((entry) => entry.contribution.profiles.map((profile) => profile.name));
        expect(profiles()).toEqual(['late']);
        successor.dispose();
        expect(profiles()).toEqual([]);
      });
    });
  });

  it('withdraws a loader’s record (and re-projects the catalog) when the loader is disposed', async () => {
    await withFixture(async (fixture) => {
      await writeAgent(
        join(fixture.homeDir, 'agents'),
        'user-only.md',
        agentMd('user-only', 'user agent'),
      );
      await withStack(fixture, undefined, async (stack) => {
        await stack.ready();
        expect(stack.catalog.get('user-only')).toBeDefined();

        (stack.userLoader as unknown as { dispose(): void }).dispose();

        expect(stack.registry.entries().some((entry) => entry.sourceId === 'user')).toBe(false);
        expect(stack.catalog.get('user-only')).toBeUndefined();
        expect(stack.catalog.get(DEFAULT_AGENT_PROFILE_NAME)?.description).toBe('builtin default');
      });
    });
  });
});

describe('workspace primary changes', () => {
  beforeEach(() => {
    watchMockState.mode = 'inert';
    _clearAgentProfileContributionsForTests();
    registerAgentProfile({
      name: DEFAULT_AGENT_PROFILE_NAME,
      description: 'builtin default',
      renderSystemPrompt: (ctx) => ({ text: 'BUILTIN PROMPT', environment: { cwd: ctx.cwd ?? '' } }),
    });
  });

  it('reloads workspace profiles and moves the project watcher when primary changes', async () => {
    await withFixture(async (fixture) => {
      await mkdir(join(fixture.workDir, '.kimi-code', 'agents'), { recursive: true });
      await writeFile(
        join(fixture.workDir, '.kimi-code', 'agents', 'first.md'),
        agentMd('first', 'first'),
      );
      const stack = makeStack(fixture);
      try {
        await stack.ready();
        expect(stack.catalog.list().map((profile) => profile.name)).toContain('first');
        const next = join(fixture.workDir, 'next');
        await mkdir(join(next, '.kimi-code', 'agents'), { recursive: true });
        await writeFile(join(next, '.kimi-code', 'agents', 'next.md'), agentMd('next', 'next'));

        watchMockState.calls = [];
        Object.defineProperty(stack.workspaceContext, 'cwd', { get: () => next });
        stack.dirsChanges.fire();
        await vi.waitFor(() => {
          expect(stack.catalog.list().map((profile) => profile.name)).toContain('next');
        });
        expect(stack.catalog.list().map((profile) => profile.name)).not.toContain('first');
        expect(watchMockState.calls.some((path) => path === next || path.startsWith(`${next}/`))).toBe(true);
      } finally {
        stack.dispose();
      }
    });
  });

  it('serializes initial watcher discovery with a primary change', async () => {
    await withFixture(async (fixture) => {
      let releaseInitial!: () => void;
      let markInitialStarted!: () => void;
      const initialGate = new Promise<void>((resolve) => {
        releaseInitial = resolve;
      });
      const initialStarted = new Promise<void>((resolve) => {
        markInitialStarted = resolve;
      });
      const candidates = vi.spyOn(agentRoots, 'projectAgentRootCandidates').mockImplementation(
        async (_fs, primary) => {
          if (primary === fixture.workDir) {
            markInitialStarted();
            await initialGate;
          }
          return { projectRoot: primary, candidates: [primary] };
        },
      );
      const stack = makeStack(fixture);
      try {
        await initialStarted;
        watchMockState.calls = [];
        const next = join(fixture.workDir, 'next');
        Object.defineProperty(stack.workspaceContext, 'cwd', { get: () => next });
        stack.dirsChanges.fire();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(watchMockState.calls).not.toContain(next);

        releaseInitial();
        await stack.ready();
        expect(watchMockState.calls.at(-1)).toBe(next);
      } finally {
        releaseInitial();
        stack.dispose();
        candidates.mockRestore();
      }
    });
  });
});

describe('workspace loader watchEnabled', () => {
  function userStub(): IUserAgentProfileLoader {
    return {
      getDefaultProfile: () => ({ renderSystemPrompt: () => 'prompt' }),
    } as unknown as IUserAgentProfileLoader;
  }

  it('registers a project watcher only when watchEnabled is set', async () => {
    await withFixture(async (fixture) => {
      const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
      const make = (watchEnabled: boolean) =>
        new ProjectAgentProfileLoaderService(
          workspaceContextStub(fixture.workDir),
          new HostFileSystem(),
          workspaceDirsStub(fixture.workDir),
          logStub(),
          userStub(),
          undefined,
          watchEnabled,
        );

      watchMockState.calls = [];
      const disabled = make(false);
      await disabled.ready;
      await flush();
      expect(watchMockState.calls).toEqual([]);
      disabled.dispose();

      const enabled = make(true);
      await enabled.ready;
      await flush();
      expect(watchMockState.calls.length).toBeGreaterThan(0);
      enabled.dispose();
    });
  });
});
