import { Service } from '#/_base/di/service';
import type { Event } from '#/_base/event';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { summarizeSkill, type SkillCatalog, type SkillSummary } from '#/features/skill/catalog/types';

import { ISessionSkillCatalog } from './skillCatalog';
import { ISessionSkillCatalogData } from './skillCatalogData';

export class SessionSkillCatalogService extends Service implements ISessionSkillCatalog {
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly onDidChange: Event<string>;

  constructor(
    @ISessionSkillCatalogData private readonly data: ISessionSkillCatalogData,
  ) {
    super();
    this.ready = this.data.ready;
    this.onDidChange = this.data.onDidChange;
  }

  get catalog(): SkillCatalog {
    return this.data.catalog;
  }

  async load(): Promise<void> {
    await this.ready;
  }

  async reload(): Promise<void> {
    await this.ready;
  }

  async list(): Promise<readonly SkillSummary[]> {
    await this.ready;
    return this.catalog.listSkills().map(summarizeSkill);
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionSkillCatalog,
  SessionSkillCatalogService,
  ScopeActivation.OnScopeCreated,
  'sessionSkillCatalog',
);
