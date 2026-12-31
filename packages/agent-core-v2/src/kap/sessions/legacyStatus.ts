import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { isMissingConfiguredModelError } from '#/agent/profile/errors';
import { agentContextOf } from '#/agent/scopeContext/scopeContext';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import type { UsageStatus } from '#/features/usage/agent/usage';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

export interface LegacyStatusSnapshot {
  readonly usage?: UsageStatus;
  readonly contextTokens: number;
  readonly maxContextTokens?: number;
  readonly model: string;
}

export function readLegacyStatus(agent: IAgentScopeHandle): LegacyStatusSnapshot | undefined {
  const profile = agent.accessor.get(IAgentLoopService) as
    | IAgentLoopService
    | undefined;
  const usageService = agent.accessor.get(ISessionUsageService) as
    | ISessionUsageService
    | undefined;
  const tokenCounting = agent.accessor.get(ISessionTokenCountingService) as
    | ISessionTokenCountingService
    | undefined;
  if (profile === undefined || usageService === undefined || tokenCounting === undefined) {
    return undefined;
  }
  const context = agentContextOf(agent);
  const usage = usageService.status(context);
  const contextTokens = tokenCounting.statusSize(context);
  const model = profile.getModel();
  let modelSpec;
  try {
    modelSpec = model === '' ? undefined : profile.resolveModelContext().model;
  } catch (error) {
    if (!isMissingConfiguredModelError(error, model)) throw error;
  }
  let maxContextTokens = modelSpec?.maxInputSize ?? modelSpec?.maxContextSize ?? 0;
  if (maxContextTokens === 0) {
    maxContextTokens = defaultModelContextTokens(agent) ?? 0;
  }
  return {
    usage,
    contextTokens,
    maxContextTokens: maxContextTokens > 0 ? maxContextTokens : undefined,
    model,
  };
}

function defaultModelContextTokens(agent: IAgentScopeHandle): number | undefined {
  const catalog = agent.accessor.get(IProviderCatalogService) as IProviderCatalogService | undefined;
  const defaultModel = catalog?.getDefaultModelId();
  if (defaultModel === undefined || defaultModel.length === 0 || catalog === undefined) {
    return undefined;
  }
  try {
    const model = catalog.get(defaultModel);
    return model.spec.maxInputSize ?? model.spec.maxContextSize;
  } catch {
    return undefined;
  }
}
