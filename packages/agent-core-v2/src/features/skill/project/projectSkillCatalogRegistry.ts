import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable, DisposableStore } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { sameDir } from '#/_base/utils/workdir-slug';
import { IAppStateService } from '#/app/state/appState';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IEventService } from '#/app/event/event';
import { IPluginService } from '#/app/plugin/plugin';
import { IProjectService } from '#/app/project/project';
import { IProjectPersistence } from '#/app/project/projectPersistence';
import { LifecycleScope } from '#/app/scopes';
import { LOCAL_ENVIRONMENT_ID, environmentBindingId } from '#/environment/environment';
import { IBuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import {
  type ISkillSource,
  type SkillContribution,
} from '#/features/skill/catalog/skillSource';
import { IUserFileSkillSource } from '#/features/skill/catalog/userFileSkillSource';
import { SkillsChanged } from '#/features/skill/skillEvents';
import { isWatchEnabled } from '#/human/utils/watch';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { FileProjectLocalConfigService } from '#/persistence/backends/node-fs/projectLocalConfigService';
import type { IProjectContext, ProjectMeta } from '#/project/projectContext/projectContext';
import { ProjectDirsService } from '#/project/projectDirs/projectDirsService';
import { ProjectStateService } from '#/project/state/projectStateService';

import { EnvironmentSkillDiscovery } from './environmentSkillDiscovery';
import { ExplicitFileSkillSource } from './explicitFileSkillSource';
import { ExtraFileSkillSource } from './extraFileSkillSource';
import { PluginSkillSource } from './pluginSkillSource';
import type { IProjectSkillCatalog } from './projectSkillCatalog';
import { ProjectSkillCatalogService } from './projectSkillCatalogService';
import { ProjectRootSkillSource, WORKSPACE_ROOT_SKILL_SOURCE_ID } from './rootFileSkillSource';

export interface IProjectSkillCatalogRegistry {
  readonly _serviceBrand: undefined;

  acquire(workspace: ProjectMeta, cwd?: string, followsPrimary?: boolean): IProjectSkillCatalog;
}

export const IProjectSkillCatalogRegistry: ServiceIdentifier<IProjectSkillCatalogRegistry> =
  createDecorator<IProjectSkillCatalogRegistry>('workspaceSkillCatalogRegistry');

const SKILLS_CHANGED_FLUSH_DELAY_MS = 10;

interface ProjectSkillCatalogEntry {
  readonly key: string;
  readonly workspaceId: string;
  readonly cwd: string;
  readonly followsPrimary: boolean;
  readonly catalog: ProjectSkillCatalogService;
  readonly disposables: DisposableStore;
  fingerprint?: string;
  initialized: boolean;
  disposed: boolean;
}

export class ProjectSkillCatalogRegistry extends Disposable implements IProjectSkillCatalogRegistry {
  declare readonly _serviceBrand: undefined;

  private readonly entries = new Map<string, ProjectSkillCatalogEntry>();
  private readonly builtin: ISkillSource;
  private readonly user: ISkillSource;
  private readonly plugin: ISkillSource;
  private readonly managedPlugin: ISkillSource;
  private readonly workspaceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private globalTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    @IBuiltinSkillSource builtin: IBuiltinSkillSource,
    @IUserFileSkillSource user: IUserFileSkillSource,
    @IPluginService plugins: IPluginService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IConfigService private readonly config: IConfigService,
    @IEventService private readonly events: IEventService,
    @IAppStateService private readonly appState: IAppStateService,
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
    @IProjectService private readonly projects: IProjectService,
    @IProjectPersistence private readonly projectStore: IProjectPersistence,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    const discovery = new EnvironmentSkillDiscovery(this.log, this.hostFs);
    this.builtin = this.shareSource(builtin);
    this.user = this.shareSource(user);
    this.plugin = this.shareSource(new PluginSkillSource(discovery, plugins));
    this.managedPlugin = this.shareSource(new PluginSkillSource(discovery, plugins, true));
    this._register(
      this.projectStore.onDidChange(() => {
        void this.reconcileWorkspaces();
      }),
    );
  }

  acquire(workspace: ProjectMeta, cwd?: string, followsPrimary?: boolean): IProjectSkillCatalog {
    const pinned = followsPrimary === undefined
      ? cwd !== undefined && !sameDir(cwd, workspace.root)
      : !followsPrimary;
    const primary = pinned ? (cwd ?? workspace.root) : workspace.root;
    const bindingKey = environmentBindingId(LOCAL_ENVIRONMENT_ID, primary);
    const key = pinned ? `${workspace.id}\0${bindingKey}\0pinned` : `${workspace.id}\0${bindingKey}`;
    const existing = this.entries.get(key);
    if (existing !== undefined && (pinned || sameDir(existing.cwd, workspace.root))) {
      return existing.catalog;
    }
    if (existing !== undefined) this.disposeEntry(existing);

    const disposables = new DisposableStore();
    const context: IProjectContext = {
      _serviceBrand: undefined,
      workspaceId: workspace.id,
      cwd: primary,
      source: 'local',
      meta: workspace,
      persistenceScope: `${this.bootstrap.scope('sessions')}/${workspace.id}`,
    };
    const state = disposables.add(new ProjectStateService(this.appState));
    const localConfig = new FileProjectLocalConfigService(this.bootstrap, this.hostFs);
    const dirs = disposables.add(new ProjectDirsService(
      context,
      localConfig,
      this.projects,
      this.projectStore,
      this.log,
      state,
      LOCAL_ENVIRONMENT_ID,
      !pinned,
    ));
    const discovery = new EnvironmentSkillDiscovery(this.log, this.hostFs);
    const explicit = disposables.add(new ExplicitFileSkillSource(discovery, context, this.bootstrap, this.hostFs, this.log));
    const extra = disposables.add(new ExtraFileSkillSource(discovery, this.config, context, dirs, this.bootstrap, this.hostFs, this.log));
    const project = disposables.add(new ProjectRootSkillSource(
      discovery,
      context,
      this.config,
      this.bootstrap,
      dirs,
      this.hostFs,
      this.log,
      isWatchEnabled(),
    ));
    const catalog = disposables.add(new ProjectSkillCatalogService(
      this.builtin,
      this.user,
      explicit,
      extra,
      project,
      this.plugin,
      state,
      this.config,
      this.hostFs,
      this.log,
      this.managedPlugin,
    ));
    const entry: ProjectSkillCatalogEntry = {
      key,
      workspaceId: workspace.id,
      cwd: primary,
      followsPrimary: !pinned,
      catalog,
      disposables,
      initialized: false,
      disposed: false,
    };
    this.entries.set(key, entry);
    disposables.add(
      catalog.onDidChange((sourceId) => {
        if (!entry.initialized || entry.disposed) return;
        if (sourceId === WORKSPACE_ROOT_SKILL_SOURCE_ID) {
          this.scheduleProjectBroadcast(entry);
        } else {
          this.scheduleGlobalBroadcast();
        }
      }),
    );
    void catalog.ready.then(
      () => {
        if (entry.disposed) return;
        entry.fingerprint = fingerprintOf(catalog);
        entry.initialized = true;
      },
      () => undefined,
    );
    return catalog;
  }

  override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.globalTimer !== undefined) clearTimeout(this.globalTimer);
    for (const timer of this.workspaceTimers.values()) clearTimeout(timer);
    this.workspaceTimers.clear();
    for (const entry of Array.from(this.entries.values())) this.disposeEntry(entry);
    super.dispose();
  }

  private shareSource(source: ISkillSource): ISkillSource {
    const cacheEnabled = isWatchEnabled();
    const emitter = this._register(new Emitter<void>());
    let current: SkillContribution | undefined;
    let tail: Promise<SkillContribution> | undefined;
    const reload = (): Promise<SkillContribution> => {
      tail ??= source.load().then(
        (next) => {
          const changed = current !== undefined && !sameSkillContribution(current, next);
          current = next;
          tail = undefined;
          if (changed && !this.disposed) emitter.fire();
          return next;
        },
        (error: unknown) => {
          tail = undefined;
          throw error;
        },
      );
      return tail;
    };
    if (source.onDidChange) {
      this._register(
        source.onDidChange(() => {
          void reload().catch((error: unknown) => {
            this.log.warn(`skill source "${source.id}" reload failed: ${String(error)}`);
          });
        }),
      );
    }
    return {
      _serviceBrand: undefined,
      id: source.id,
      priority: source.priority,
      onDidChange: emitter.event,
      load: () => {
        if (!cacheEnabled) return reload();
        return tail ?? (current !== undefined ? Promise.resolve(current) : reload());
      },
    };
  }

  private scheduleProjectBroadcast(entry: ProjectSkillCatalogEntry): void {
    if (this.disposed) return;
    const existing = this.workspaceTimers.get(entry.key);
    if (existing !== undefined) clearTimeout(existing);
    this.workspaceTimers.set(
      entry.key,
      setTimeout(() => {
        this.workspaceTimers.delete(entry.key);
        if (this.disposed || entry.disposed) return;
        if (this.refreshFingerprint(entry)) {
          this.events.publish(new SkillsChanged({ payload: { workspaceId: entry.workspaceId } }));
        }
      }, SKILLS_CHANGED_FLUSH_DELAY_MS),
    );
  }

  private scheduleGlobalBroadcast(): void {
    if (this.disposed || this.globalTimer !== undefined) return;
    this.globalTimer = setTimeout(() => {
      this.globalTimer = undefined;
      if (this.disposed) return;
      let changed = false;
      for (const entry of this.entries.values()) {
        if (entry.initialized && !entry.disposed && this.refreshFingerprint(entry)) {
          changed = true;
        }
      }
      if (changed) this.events.publish(new SkillsChanged({ payload: {} }));
    }, SKILLS_CHANGED_FLUSH_DELAY_MS);
  }

  private refreshFingerprint(entry: ProjectSkillCatalogEntry): boolean {
    const next = fingerprintOf(entry.catalog);
    if (next === entry.fingerprint) return false;
    entry.fingerprint = next;
    return true;
  }

  private async reconcileWorkspaces(): Promise<void> {
    for (const entry of Array.from(this.entries.values())) {
      if (entry.disposed) continue;
      try {
        const workspace = await this.projects.get(entry.workspaceId);
        if (workspace === undefined || (entry.followsPrimary && !sameDir(workspace.root, entry.cwd))) {
          this.disposeEntry(entry);
        }
      } catch (error) {
        this.log.warn(`workspace skill catalog reconcile failed for ${entry.workspaceId}: ${String(error)}`);
      }
    }
  }

  private disposeEntry(entry: ProjectSkillCatalogEntry): void {
    if (entry.disposed) return;
    entry.disposed = true;
    const timer = this.workspaceTimers.get(entry.key);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.workspaceTimers.delete(entry.key);
    }
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    entry.disposables.dispose();
  }
}

function fingerprintOf(catalog: IProjectSkillCatalog): string {
  const skills = catalog.catalog.listSkills().map((skill) => [
    skill.name,
    skill.path,
    skill.description,
    skill.metadata.disableModelInvocation === true ? '1' : '0',
    skill.scopes?.join(',') ?? '',
  ]);
  const skipped = catalog.catalog.getSkippedByPolicy().map((item) => [item.path, item.reason]);
  return JSON.stringify([skills, skipped]);
}

function sameSkillContribution(a: SkillContribution, b: SkillContribution): boolean {
  return JSON.stringify(a.skills) === JSON.stringify(b.skills) &&
    JSON.stringify(a.variants ?? []) === JSON.stringify(b.variants ?? []) &&
    JSON.stringify(a.skipped ?? []) === JSON.stringify(b.skipped ?? []) &&
    JSON.stringify(a.scannedRoots ?? []) === JSON.stringify(b.scannedRoots ?? []);
}

registerScopedService(
  LifecycleScope.App,
  IProjectSkillCatalogRegistry,
  ProjectSkillCatalogRegistry,
  ScopeActivation.OnScopeCreated,
  'projectSkillCatalogRegistry',
);
