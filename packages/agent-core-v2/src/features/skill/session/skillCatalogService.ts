import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { defineState } from '#/state/state';
import { IConfigService } from '#/app/config/config';
import {
  SKILLS_SECTION,
  type SkillsConfig,
} from '#/features/skill/catalog/configSection';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import type { SkillContribution } from '#/features/skill/catalog/skillSource';
import { summarizeSkill, type SkillCatalog, type SkillSummary } from '#/features/skill/catalog/types';
import { ISessionStateService } from '#/session/state/sessionState';

import { ISessionSkillCatalog, type ISkillCatalogSink } from './skillCatalog';
import { ISessionSkillCatalogData } from './skillCatalogData';

export const skillCatalogContributionsKey = defineState<
  Map<string, { readonly c: SkillContribution; readonly priority: number }>
>('sessionSkillCatalog.contributions', () => new Map());
export const skillCatalogMergedKey = defineState<InMemorySkillCatalog>(
  'sessionSkillCatalog.merged',
  () => new InMemorySkillCatalog(),
);

export class SessionSkillCatalogService
  extends Service
  implements ISessionSkillCatalog, ISkillCatalogSink
{
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  private readonly onDidChangeEmitter = this._register(new Emitter<string>());
  readonly onDidChange: Event<string> = this.onDidChangeEmitter.event;

  constructor(
    @ISessionSkillCatalogData private readonly data: ISessionSkillCatalogData,
    @ISessionStateService private readonly states: ISessionStateService,
    @IConfigService private readonly configService: IConfigService,
  ) {
    super();
    this.states.contributeState(skillCatalogContributionsKey);
    this.states.contributeState(skillCatalogMergedKey);
    this._register(
      this.data.onDidChange((sourceId) => {
        this.remerge();
        this.onDidChangeEmitter.fire(sourceId);
      }),
    );
    this.remerge();
    this.ready = this.data.ready.then(() => this.remerge());
  }

  private get contributions(): Map<
    string,
    { readonly c: SkillContribution; readonly priority: number }
  > {
    return this.states.get(skillCatalogContributionsKey);
  }

  private get merged(): InMemorySkillCatalog {
    return this.states.get(skillCatalogMergedKey);
  }

  private set merged(value: InMemorySkillCatalog) {
    this.states.set(skillCatalogMergedKey, value);
  }

  get catalog(): SkillCatalog {
    return this.merged;
  }

  async load(): Promise<void> {
    await this.ready;
  }

  async reload(): Promise<void> {
    await this.ready;
    this.remerge();
    this.onDidChangeEmitter.fire('catalog');
  }

  async list(): Promise<readonly SkillSummary[]> {
    await this.ready;
    return this.catalog.listSkills().map(summarizeSkill);
  }

  set(id: string, c: SkillContribution, { priority }: { readonly priority: number }): void {
    this.contributions.set(id, { c, priority });
    this.remerge();
    this.onDidChangeEmitter.fire(id);
  }

  remove(id: string): void {
    this.contributions.delete(id);
    this.remerge();
    this.onDidChangeEmitter.fire(id);
  }

  private remerge(): void {
    const base = this.data.catalog;
    const disablePolicy =
      this.data.disablePolicy ??
      new SkillDisablePolicy(this.configService.get<SkillsConfig>(SKILLS_SECTION));
    const m = new InMemorySkillCatalog(disablePolicy, base);
    for (const skill of base.listDefaultSkills()) m.register(skill, { replace: true });
    m.registerVariants(base.listSkills(), { replace: true });
    m.addRoots(base.getSkillRoots());
    m.recordSkipped(base.getSkippedByPolicy());
    const ordered = [...this.contributions.values()].toSorted((a, b) => a.priority - b.priority);
    for (const { c } of ordered) m.applyContribution(c);
    this.merged = m;
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionSkillCatalog,
  SessionSkillCatalogService,
  ScopeActivation.OnScopeCreated,
  'sessionSkillCatalog',
);
