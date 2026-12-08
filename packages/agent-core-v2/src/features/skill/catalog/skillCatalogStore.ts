import { Disposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { IConfigService } from '#/app/config/config';

import {
  SKILLS_SECTION,
  type SkillsConfig,
} from './configSection';
import { InMemorySkillCatalog } from './registry';
import { SkillDisablePolicy } from './skillDisablePolicy';
import type { ISkillSource, SkillContribution } from './skillSource';
import type { SkillCatalog } from './types';

export interface SkillSourceContribution {
  readonly id: string;
  readonly priority: number;
  readonly c: SkillContribution;
}

export interface ISkillCatalogStore {
  readonly ready: Promise<void>;
  readonly catalog: SkillCatalog;
  readonly onDidChange: Event<string>;
  load(): Promise<void>;
  reload(): Promise<void>;
  reloadSources(ids: readonly string[]): Promise<void>;
  getContributions(): readonly SkillSourceContribution[];
}

export abstract class SkillCatalogStore extends Disposable implements ISkillCatalogStore {
  private readonly sourceLoadTails = new Map<ISkillSource, Promise<void>>();
  private readonly changedSources: ISkillSource[] = [];
  private policyRefreshTail: Promise<void> = Promise.resolve();
  protected disablePolicy = new SkillDisablePolicy(undefined);
  protected readonly onDidChangeEmitter = this._register(new Emitter<string>());
  readonly onDidChange: Event<string> = this.onDidChangeEmitter.event;
  abstract readonly ready: Promise<void>;

  protected constructor(
    private readonly sources: readonly ISkillSource[],
    private readonly config: IConfigService,
    private readonly realpath: (path: string) => Promise<string>,
    private readonly log?: ILogService,
  ) {
    super();
    this._register(
      this.config.onDidSectionChange((event) => {
        if (event.domain !== SKILLS_SECTION) return;
        this.queuePolicyRefresh();
      }),
    );
    for (const s of this.sources) {
      if (s.onDidChange) this._register(s.onDidChange(() => this.queueSourceChange(s)));
    }
  }

  protected abstract get contributions(): Map<
    string,
    { readonly c: SkillContribution; readonly priority: number }
  >;

  protected abstract get merged(): InMemorySkillCatalog;
  protected abstract set merged(value: InMemorySkillCatalog);

  get catalog(): SkillCatalog {
    return this.merged;
  }

  async load(): Promise<void> {
    await this.ready;
  }

  async reload(): Promise<void> {
    await this.loadAll();
    this.onDidChangeEmitter.fire('catalog');
  }

  async reloadSources(ids: readonly string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.reloadSource(id)));
  }

  getContributions(): readonly SkillSourceContribution[] {
    return [...this.contributions.entries()].map(([id, entry]) => ({
      id,
      priority: entry.priority,
      c: entry.c,
    }));
  }

  protected start(): Promise<void> {
    const ready = this.initialize();
    void ready.catch(() => undefined);
    return ready;
  }

  protected async initialize(): Promise<void> {
    await this.loadAll();
  }

  protected async loadAll(): Promise<void> {
    for (const s of this.sources) {
      await this.loadSource(s);
    }
    await this.refreshDisablePolicy();
    this.remerge();
  }

  protected allContributions(): readonly SkillSourceContribution[] {
    return this.getContributions();
  }

  protected refreshDisablePolicy(): Promise<void> {
    const run = this.policyRefreshTail.then(async () => {
      const knownPaths: string[] = [];
      for (const { c } of this.allContributions()) {
        for (const skill of c.skills) knownPaths.push(skill.path);
        for (const skill of c.variants ?? []) knownPaths.push(skill.path);
      }
      this.disablePolicy = await SkillDisablePolicy.create(
        this.config.get<SkillsConfig>(SKILLS_SECTION),
        this.realpath,
        knownPaths,
      );
    });
    this.policyRefreshTail = run.catch(() => undefined);
    return run;
  }

  protected remerge(): void {
    const m = new InMemorySkillCatalog(this.disablePolicy);
    const ordered = [...this.allContributions()].toSorted((a, b) => a.priority - b.priority);
    for (const { c } of ordered) m.applyContribution(c);
    this.merged = m;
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

  private reloadSource(id: string): Promise<void> {
    const s = this.sources.find((x) => x.id === id);
    if (!s) return Promise.resolve();
    return this.loadSource(s, true);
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
}
