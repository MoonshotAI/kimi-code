import type { ILogService } from '#/_base/log/log';
import { IConfigService } from '#/app/config/config';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import type { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import { realpathOrSelf } from '#/features/skill/catalog/skillRoots';
import { SkillCatalogStore, type SkillSourceContribution } from '#/features/skill/catalog/skillCatalogStore';
import type { SkillContribution } from '#/features/skill/catalog/skillSource';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import { IUserSkillCatalog } from '#/features/skill/catalog/userSkillCatalogService';
import type { ISessionSkillCatalogData } from '#/features/skill/session/skillCatalogData';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectStateService } from '#/project/state/projectState';
import { defineState } from '#/state/state';

import { IExplicitFileSkillSource } from './explicitFileSkillSource';
import { IExtraFileSkillSource } from './extraFileSkillSource';
import { IProjectSkillCatalog } from './projectSkillCatalog';
import { IProjectRootSkillSource } from './rootFileSkillSource';

export const projectSkillCatalogContributionsKey = defineState<
  Map<string, { readonly c: SkillContribution; readonly priority: number }>
>('workspaceSkillCatalog.contributions', () => new Map());
export const projectSkillCatalogMergedKey = defineState<InMemorySkillCatalog>(
  'workspaceSkillCatalog.merged',
  () => new InMemorySkillCatalog(),
);

export class ProjectSkillCatalogService extends SkillCatalogStore implements IProjectSkillCatalog {
  declare readonly _serviceBrand: undefined;

  private parentRefreshTail: Promise<void> = Promise.resolve();
  readonly ready: Promise<void>;

  constructor(
    @IUserSkillCatalog private readonly userCatalog: IUserSkillCatalog,
    @IExplicitFileSkillSource explicit: IExplicitFileSkillSource,
    @IExtraFileSkillSource extra: IExtraFileSkillSource,
    @IProjectRootSkillSource project: IProjectRootSkillSource,
    @IProjectStateService private readonly states: IProjectStateService,
    @IConfigService config: IConfigService,
    @IHostFileSystem hostFs: IHostFileSystem,
    log?: ILogService,
  ) {
    const sources = [explicit, extra, project].toSorted((a, b) => a.priority - b.priority);
    super(sources, config, (path) => realpathOrSelf(hostFs, path), log);
    this.states.contributeState(projectSkillCatalogContributionsKey);
    this.states.contributeState(projectSkillCatalogMergedKey);
    this._register(
      this.userCatalog.onDidChange((sourceId) => {
        const run = this.parentRefreshTail.then(async () => {
          await this.refreshDisablePolicy();
          this.remerge();
          this.onDidChangeEmitter.fire(sourceId);
        });
        this.parentRefreshTail = run.catch((error: unknown) => {
          log?.warn(`user skill catalog sync failed: ${String(error)}`);
        });
      }),
    );
    this.ready = this.start();
  }

  protected override get contributions(): Map<
    string,
    { readonly c: SkillContribution; readonly priority: number }
  > {
    return this.states.get(projectSkillCatalogContributionsKey);
  }

  protected override get merged(): InMemorySkillCatalog {
    return this.states.get(projectSkillCatalogMergedKey);
  }

  protected override set merged(value: InMemorySkillCatalog) {
    this.states.set(projectSkillCatalogMergedKey, value);
  }

  protected override async initialize(): Promise<void> {
    await this.userCatalog.ready;
    await super.initialize();
  }

  protected override allContributions(): readonly SkillSourceContribution[] {
    return [...this.userCatalog.getContributions(), ...super.allContributions()];
  }

  override async reload(): Promise<void> {
    await Promise.all([this.userCatalog.reload(), this.loadAll()]);
    await this.parentRefreshTail;
  }

  override async reloadSources(ids: readonly string[]): Promise<void> {
    await Promise.all([
      this.userCatalog.reloadSources(ids),
      super.reloadSources(ids),
    ]);
    await this.parentRefreshTail;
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
}
