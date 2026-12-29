import { Disposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { type AgentProfile, DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
    foldAgentProfileRegistrations,
    IAgentProfileRegistry,
    isVisibleAgentProfileSource,
    type AgentProfileInspection,
    type AgentProfileRegistration,
} from '#/app/agentProfileCatalog/agentProfileRegistry';
import { BugIndicatingError } from '#/errors';

import { ISessionAgentProfileCatalogSeed } from './agentProfileCatalogSeed';
import { ISessionAgentProfileCatalog } from './sessionAgentProfileCatalog';

export class SessionAgentProfileCatalogService
  extends Disposable
  implements ISessionAgentProfileCatalog
{
  declare readonly _serviceBrand: undefined;

  private merged = new Map<string, AgentProfile>();
  private inspections = new Map<string, AgentProfileInspection>();
  private readonly onDidChangeEmitter = this._register(new Emitter<string>());
  readonly onDidChange: Event<string> = this.onDidChangeEmitter.event;

  constructor(
    @IAgentProfileRegistry private readonly registry: IAgentProfileRegistry,
    @ISessionAgentProfileCatalogSeed private readonly seed: ISessionAgentProfileCatalogSeed,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.reproject();
    this._register(
      this.registry.onDidChange((change) => {
        if (!isVisibleAgentProfileSource(change, this.seed)) return;
        this.reproject();
        this.onDidChangeEmitter.fire(change.sourceId);
      }),
    );
  }

  get ready(): Promise<void> {
    return Promise.resolve();
  }

  get(name: string): AgentProfile | undefined {
    return this.merged.get(name);
  }

  getDefault(): AgentProfile {
    const profile = this.get(DEFAULT_AGENT_PROFILE_NAME);
    if (profile === undefined) {
      throw new BugIndicatingError(
        `Default agent profile "${DEFAULT_AGENT_PROFILE_NAME}" is not registered`,
      );
    }
    return profile;
  }

  list(): readonly AgentProfile[] {
    return [...this.merged.values()];
  }

  inspect(name: string): AgentProfileInspection | undefined {
    return this.inspections.get(name);
  }

  async load(): Promise<void> {
    await this.ready;
  }

  async reload(): Promise<void> {
    await this.ready;
    this.reproject();
    this.onDidChangeEmitter.fire('catalog');
  }

  private relevantEntries(): AgentProfileRegistration[] {
    return this.registry.entries().filter((entry) => isVisibleAgentProfileSource(entry, this.seed));
  }

  private reproject(): void {
    const folded = foldAgentProfileRegistrations(this.relevantEntries(), (message) => {
      this.log.warn(message);
    });
    this.merged = folded.merged;
    this.inspections = folded.inspections;
  }
}
