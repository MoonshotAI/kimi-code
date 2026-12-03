import { Service } from '#/_base/di/service';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { PromptCacheProbeEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ISessionUsageService } from '#/session/usage/sessionUsage';

import { cacheProbeUsage, IAgentCacheProbeService } from './cacheProbe';
import { type UsageRecordedContext } from './usage';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

type ProbeReason = Pick<PromptCacheProbeEvent, 'source' | 'gap_ms'>;

export class AgentCacheProbeService extends Service implements IAgentCacheProbeService {
  declare readonly _serviceBrand: undefined;

  private readonly loadedAt = Date.now();
  private firstRecordSeen = false;

  constructor(
    @ISessionUsageService usage: ISessionUsageService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IProviderCatalogService private readonly models: IProviderCatalogService,
  ) {
    super();
    this._register(
      usage.onDidRecord((e) => {
        if (e.agent.agentId === scopeContext.agentId) this.probeFirstRecord(e);
      }),
    );
  }

  private probeFirstRecord(e: UsageRecordedContext): void {
    if (this.firstRecordSeen) return;
    this.firstRecordSeen = true;
    if (e.source?.type !== 'turn') return;
    if (!e.firstRecord) {
      this.probe(e, e.source.turnId, { source: 'resume', gap_ms: this.gapSinceLoadedRecord(e) });
      return;
    }
    if (this.scopeContext.forkedFrom !== undefined) this.probe(e, e.source.turnId, { source: 'fork' });
  }

  private gapSinceLoadedRecord(e: UsageRecordedContext): number | undefined {
    const previous = e.previousRecordedAt;
    if (previous === undefined || e.requestStartedAt === undefined || previous >= this.loadedAt) return undefined;
    return e.requestStartedAt - previous;
  }

  private probe(e: UsageRecordedContext, turnId: number, reason: ProbeReason): void {
    let providerType: string | undefined;
    let protocol: string | undefined;
    try {
      const model = this.models.get(e.model);
      providerType = model.providerType ?? model.protocol;
      protocol = model.protocol;
    } catch { }
    const properties: PromptCacheProbeEvent = {
      ...reason,
      turn_id: turnId,
      provider_type: providerType,
      protocol,
      ...cacheProbeUsage(e.usageReported ? e.usage : undefined),
    };
    this.telemetry.track2('prompt_cache_probe', properties);
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentCacheProbeService,
  AgentCacheProbeService,
  ScopeActivation.OnScopeCreated,
  'cacheProbe',
);
