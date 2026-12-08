import { Disposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import { defineState } from '#/state/state';
import { IConfigService } from '#/app/config/config';
import { IEventService } from '#/app/event/event';
import { IBuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import { SkillsChanged } from '#/features/skill/skillEvents';
import {
  SKILLS_SECTION,
  type SkillsConfig,
} from '#/features/skill/catalog/configSection';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import { realpathOrSelf } from '#/features/skill/catalog/skillRoots';
import type { ISkillSource, SkillContribution } from '#/features/skill/catalog/skillSource';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import { IUserFileSkillSource } from '#/features/skill/catalog/userFileSkillSource';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { ISessionSkillCatalogData } from '#/features/skill/session/skillCatalogData';
import { IProjectStateService } from '#/project/state/projectState';

import { IExplicitFileSkillSource } from './explicitFileSkillSource';
import { IExtraFileSkillSource } from './extraFileSkillSource';
import { IPluginSkillSource } from './pluginSkillSource';
import { IProjectRootSkillSource } from './rootFileSkillSource';
import { IProjectSkillCatalog } from './projectSkillCatalog';

export const projectSkillCatalogContributionsKey = defineState<
  Map<string, { readonly c: SkillContribution; readonly priority: number }>
>('workspaceSkillCatalog.contributions', () => new Map());
export const projectSkillCatalogMergedKey = defineState<InMemorySkillCatalog>(
  'workspaceSkillCatalog.merged',
  () => new InMemorySkillCatalog(),
);

const SKILLS_CHANGED_FLUSH_DELAY_MS = 10;

export class ProjectSkillCatalogService extends Disposable implements IProjectSkillCatalog {
  declare readonly _serviceBrand: undefined;

  private readonly sources: readonly ISkillSource[];
  private readonly sourceLoadTails = new Map<ISkillSource, Promise<void>>();
  private readonly changedSources: ISkillSource[] = [];
  private disablePolicy = new SkillDisablePolicy(undefined);
  private policyRefreshTail: Promise<void> = Promise.resolve();
  private skillsChangedTimer: ReturnType<typeof setTimeout> | undefined;
  private initialLoadCompleted = false;
  private disposed = false;
  readonly ready: Promise<void>;
  private readonly onDidChangeEmitter = this._register(new Emitter<string>());
  readonly onDidChange: Event<string> = this.onDidChangeEmitter.event;

  constructor(
    @IBuiltinSkillSource builtin: IBuiltinSkillSource,
    @IUserFileSkillSource user: IUserFileSkillSource,
    @IExplicitFileSkillSource explicit: IExplicitFileSkillSource,
    @IExtraFileSkillSource extra: IExtraFileSkillSource,
    @IProjectRootSkillSource project: IProjectRootSkillSource,
    @IPluginSkillSource plugin: IPluginSkillSource,
    @IProjectStateService private readonly states: IProjectStateService,
    @IConfigService private readonly config: IConfigService,
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
    @IEventService private readonly events: IEventService,
    private readonly log?: ILogService,
    managedPlugin?: ISkillSource,
  ) {
    super();
    this._register({
      dispose: () => {
        this.disposed = true;
        if (this.skillsChangedTimer !== undefined) clearTimeout(this.skillsChangedTimer);
      },
    });
    this._register(this.onDidChange(() => this.scheduleSkillsChangedBroadcast()));
    this.states.contributeState(projectSkillCatalogContributionsKey);
    this.states.contributeState(projectSkillCatalogMergedKey);
    this._register(
      this.config.onDidSectionChange((event) => {
        if (event.domain !== SKILLS_SECTION) return;
        this.queuePolicyRefresh();
      }),
    );
    this.sources = [
      builtin,
      user,
      explicit,
      extra,
      project,
      plugin,
      ...(managedPlugin === undefined ? [] : [managedPlugin]),
    ].toSorted((a, b) => a.priority - b.priority);
    for (const s of this.sources) {
      if (s.onDidChange) this._register(s.onDidChange(() => this.queueSourceChange(s)));
    }
    this.ready = this.loadAll();
    void this.ready.catch(() => undefined);
  }

  private get contributions(): Map<
    string,
    { readonly c: SkillContribution; readonly priority: number }
  > {
    return this.states.get(projectSkillCatalogContributionsKey);
  }

  private get merged(): InMemorySkillCatalog {
    return this.states.get(projectSkillCatalogMergedKey);
  }

  private set merged(value: InMemorySkillCatalog) {
    this.states.set(projectSkillCatalogMergedKey, value);
  }

  get catalog(): SkillCatalog {
    return this.merged;
  }

  async reload(): Promise<void> {
    await this.loadAll();
    this.onDidChangeEmitter.fire('catalog');
  }

  async reloadSources(ids: readonly string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.reloadSource(id)));
  }

  async load(): Promise<void> {
    await this.ready;
  }

  sessionData(): ISessionSkillCatalogData {
    const currentCatalog = (): SkillCatalog => this.merged;
    const currentPolicy = (): SkillDisablePolicy => this.disablePolicy;
    return {
      _serviceBrand: undefined,
      ready: this.ready,
      onDidChange: this.onDidChange,
      get catalog() {
        return currentCatalog();
      },
      get disablePolicy() {
        return currentPolicy();
      },
    };
  }

  private async loadAll(): Promise<void> {
    for (const s of this.sources) {
      await this.loadSource(s);
    }
    await this.refreshDisablePolicy();
    this.remerge();
    this.initialLoadCompleted = true;
  }

  private scheduleSkillsChangedBroadcast(): void {
    if (!this.initialLoadCompleted || this.disposed) return;
    if (this.skillsChangedTimer !== undefined) clearTimeout(this.skillsChangedTimer);
    this.skillsChangedTimer = setTimeout(() => {
      this.skillsChangedTimer = undefined;
      if (this.disposed) return;
      this.events.publish(new SkillsChanged({ payload: {} }));
    }, SKILLS_CHANGED_FLUSH_DELAY_MS);
  }

  private queuePolicyRefresh(): void {
    void this.refreshDisablePolicy().then(
      () => {
        this.remerge();
        this.onDidChangeEmitter.fire(SKILLS_SECTION);
      },
      (error: unknown) => {
        this.log?.warn(`skills config refresh failed: ${String(error)}`);
      },
    );
  }

  private refreshDisablePolicy(): Promise<void> {
    const run = this.policyRefreshTail.then(async () => {
      const knownPaths: string[] = [];
      for (const { c } of this.contributions.values()) {
        for (const skill of c.skills) knownPaths.push(skill.path);
        for (const skill of c.variants ?? []) knownPaths.push(skill.path);
      }
      this.disablePolicy = await SkillDisablePolicy.create(
        this.config.get<SkillsConfig>(SKILLS_SECTION),
        (path) => realpathOrSelf(this.hostFs, path),
        knownPaths,
      );
    });
    this.policyRefreshTail = run.catch(() => undefined);
    return run;
  }

  private queueSourceChange(source: ISkillSource): void {
    if (this.changedSources.length === 0) queueMicrotask(() => void this.reloadChangedSources());
    this.changedSources.push(source);
  }

  private async reloadChangedSources(): Promise<void> {
    const changed = this.changedSources.splice(0);
    const loaded = new Set<ISkillSource>();
    await Promise.all([...new Set(changed)].map(async (source) => {
      try {
        await this.loadSource(source);
        loaded.add(source);
      } catch (error) {
        this.log?.warn(`skill source "${source.id}" reload failed: ${String(error)}`);
      }
    }));
    if (loaded.size === 0) return;
    await this.refreshDisablePolicy();
    this.remerge();
    for (const source of changed) {
      if (loaded.has(source)) this.onDidChangeEmitter.fire(source.id);
    }
  }

  private async reloadSource(id: string): Promise<void> {
    const s = this.sources.find((x) => x.id === id);
    if (!s) return;
    await this.loadSource(s, true);
  }

  private loadSource(source: ISkillSource, fireChange = false): Promise<void> {
    const previous = this.sourceLoadTails.get(source) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(async () => {
      const contribution = await source.load();
      this.contributions.set(source.id, { c: contribution, priority: source.priority });
      if (fireChange) {
        await this.refreshDisablePolicy();
        this.remerge();
        this.onDidChangeEmitter.fire(source.id);
      }
    });
    this.sourceLoadTails.set(source, current);
    const clear = () => {
      if (this.sourceLoadTails.get(source) === current) {
        this.sourceLoadTails.delete(source);
      }
    };
    void current.then(clear, clear);
    return current;
  }

  private remerge(): void {
    const m = new InMemorySkillCatalog(this.disablePolicy);
    const ordered = [...this.contributions.values()].toSorted((a, b) => a.priority - b.priority);
    for (const { c } of ordered) m.applyContribution(c);
    this.merged = m;
  }
}

