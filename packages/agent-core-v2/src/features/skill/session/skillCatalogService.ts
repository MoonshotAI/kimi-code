import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { LifecycleScope } from '#/app/scopes';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import type { SkillContribution } from '#/features/skill/catalog/skillSource';
import {
  normalizeSkillName,
  summarizeSkill,
  type SkillCatalog,
  type SkillCatalogUsage,
  type SkillSummary,
} from '#/features/skill/catalog/types';
import { ISessionStateService } from '#/session/state/sessionState';
import { defineState } from '#/state/state';

import { ISessionSkillCatalog, type ISkillCatalogSink } from './skillCatalog';
import { ISessionSkillCatalogData } from './skillCatalogData';

export const skillCatalogContributionsKey = defineState<
  Map<string, { readonly c: SkillContribution; readonly priority: number }>
>('sessionSkillCatalog.contributions', () => new Map());
export const skillCatalogMergedKey = defineState<InMemorySkillCatalog>(
  'sessionSkillCatalog.merged',
  () => new InMemorySkillCatalog(),
);
export const skillCatalogUsageKey = defineState<Map<string, SkillCatalogUsage>>(
  'sessionSkillCatalog.usage',
  () => new Map(),
);
export const skillCatalogWindowMsKey = defineState<number | undefined>(
  'sessionSkillCatalog.windowMs',
  () => undefined as number | undefined,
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
  ) {
    super();
    this.states.contributeState(skillCatalogContributionsKey);
    this.states.contributeState(skillCatalogMergedKey);
    this.states.contributeState(skillCatalogUsageKey);
    this.states.contributeState(skillCatalogWindowMsKey);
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

  private get usage(): Map<string, SkillCatalogUsage> {
    return this.states.get(skillCatalogUsageKey);
  }

  private get windowMs(): number | undefined {
    return this.states.get(skillCatalogWindowMsKey);
  }

  private set windowMs(value: number | undefined) {
    this.states.set(skillCatalogWindowMsKey, value);
  }

  getCatalogWindowMs(nowMs: number = Date.now()): number {
    const existing = this.windowMs;
    if (existing !== undefined) return existing;
    this.windowMs = nowMs;
    return nowMs;
  }

  resetCatalogWindow(): void {
    this.windowMs = undefined;
  }

  recordUsage(skillName: string, nowMs: number = Date.now()): void {
    const key = normalizeSkillName(skillName);
    const prev = this.usage.get(key);
    this.usage.set(key, {
      useCount: (prev?.useCount ?? 0) + 1,
      lastUsedAtMs: nowMs,
      firstSeenAtMs: prev?.firstSeenAtMs ?? nowMs,
    });
  }

  getUsageSnapshot(): ReadonlyMap<string, SkillCatalogUsage> {
    return new Map(this.usage);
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
    const m = new InMemorySkillCatalog();
    const base = this.data.catalog;
    for (const skill of base.listDefaultSkills()) m.register(skill, { replace: true });
    m.registerVariants(base.listSkills(), { replace: true });
    m.addRoots(base.getSkillRoots());
    m.recordSkipped(base.getSkippedByPolicy());
    const ordered = [...this.contributions.values()].toSorted((a, b) => a.priority - b.priority);
    for (const { c } of ordered) {
      for (const skill of c.skills) m.register(skill, { replace: true });
      m.registerVariants(c.variants ?? c.skills, { replace: true });
      m.addRoots(c.scannedRoots ?? []);
      m.recordSkipped(c.skipped ?? []);
    }
    this.merged = m;
    const seenAt = Date.now();
    for (const skill of m.listSkills()) {
      const key = normalizeSkillName(skill.name);
      if (!this.usage.has(key)) {
        this.usage.set(key, {
          useCount: 0,
          firstSeenAtMs: seenAt,
        });
      }
    }
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionSkillCatalog,
  SessionSkillCatalogService,
  ScopeActivation.OnScopeCreated,
  'sessionSkillCatalog',
);
