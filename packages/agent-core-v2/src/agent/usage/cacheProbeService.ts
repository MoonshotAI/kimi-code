import { Service } from '#/_base/di/service';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import {
  llmRequesterLastMeasuredRequestKey,
  type MeasuredRequest,
} from '#/agent/loop/requestObservation';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import type { PromptCacheProbeEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionUsageService } from '#/session/usage/sessionUsage';

import { cacheProbeUsage, IAgentCacheProbeService } from './cacheProbe';
import { type UsageRecordedContext } from './usage';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

export class AgentCacheProbeService extends Service implements IAgentCacheProbeService {
  declare readonly _serviceBrand: undefined;

  private readonly loadedAt = Date.now();
  private firstRecordSeen = false;
  private readonly parentId: string | undefined;

  private readonly parentRequest: MeasuredRequest | undefined;

  constructor(
    @ISessionUsageService usage: ISessionUsageService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IProviderCatalogService private readonly models: IProviderCatalogService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {
    super();
    this.parentId = scopeContext.forkedFrom;
    this.parentRequest =
      this.parentId === undefined
        ? undefined
        : agentLifecycle
            .handleOf(this.parentId)
            ?.accessor.get(IAgentStateService)
            .get(llmRequesterLastMeasuredRequestKey);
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
      this.probeResume(e, e.source.turnId);
      return;
    }
    if (this.scopeContext.forkedFrom !== undefined) this.probeFork(e, e.source.turnId);
  }

  private gapSinceLoadedRecord(e: UsageRecordedContext): number | undefined {
    const previous = e.previousRecordedAt;
    if (previous === undefined || e.requestStartedAt === undefined || previous >= this.loadedAt) {
      return undefined;
    }
    return e.requestStartedAt - previous;
  }

  private modelInfo(alias: string): { providerType?: string; protocol?: string } {
    try {
      const model = this.models.get(alias);
      return { providerType: model.providerType ?? model.protocol, protocol: model.protocol };
    } catch {
      return {};
    }
  }

  private probeResume(e: UsageRecordedContext, turnId: number): void {
    const { providerType, protocol } = this.modelInfo(e.model);
    const properties: PromptCacheProbeEvent = {
      source: 'resume',
      gap_ms: this.gapSinceLoadedRecord(e),
      turn_id: turnId,
      provider_type: providerType,
      protocol,
      ...cacheProbeUsage(e.usageReported ? e.usage : undefined),
    };
    this.telemetry.track2('prompt_cache_probe', properties);
  }

  private probeFork(e: UsageRecordedContext, turnId: number): void {
    const parentRevision =
      this.parentId === undefined
        ? undefined
        : this.agentLifecycle
            .handleOf(this.parentId)
            ?.accessor.get(IAgentContextMemoryService)
            .prefixRevision();
    const parent =
      this.parentRequest !== undefined && this.parentRequest.contextRevision === parentRevision
        ? this.parentRequest
        : undefined;
    const { providerType, protocol } = this.modelInfo(e.model);
    const own = this.states.get(llmRequesterLastMeasuredRequestKey);
    const sameModel = parent !== undefined && parent.modelAlias === e.model;
    const compared = sameModel && own !== undefined;
    this.telemetry.track2('prompt_cache_probe', {
      source: 'fork',
      turn_id: turnId,
      provider_type: providerType,
      protocol,
      ...cacheProbeUsage(e.usageReported ? e.usage : undefined),
      tools_match: compared ? own.toolsHash === parent.toolsHash : undefined,
      system_prompt_match: compared ? own.systemPromptHash === parent.systemPromptHash : undefined,
      parent_input_tokens: sameModel ? parent.inputTokens : undefined,
      parent_request_gap_ms: compared ? own.startedAt - parent.finishedAt : undefined,
    });
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentCacheProbeService,
  AgentCacheProbeService,
  ScopeActivation.OnScopeCreated,
  'cacheProbe',
);
