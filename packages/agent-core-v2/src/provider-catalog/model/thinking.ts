import {
  defaultThinkingEffortForModel,
  modelSupportsThinking,
  modelSupportsThinkingEffort,
  normalizeRequestedThinkingEffort,
} from '@moonshot-ai/core/llm/thinking';
import type { LlmModelSpec, ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { Protocol } from '#/provider-catalog/protocol/protocol';
import { getProviderDefinitions } from '../provider/provider-definition';
import type { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

export interface ThinkingConfig {
  enabled?: boolean;
  effort?: string;
  forcedEffort?: string;
  keep?: string;
}

export function drivesThinkingThroughTraits(providerType: string | undefined): boolean {
  if (providerType === undefined) return false;
  return getProviderDefinitions(providerType).some(
    (definition) => definition.thinkingDriven === true,
  );
}

export function requiresStrictThinkingValidation(
  registry: IProviderCatalogService,
  protocol: Protocol,
  providerType?: string,
): boolean {
  if (providerType === undefined) return false;
  return registry.resolveAdapterIdentity(protocol, providerType).strictThinkingValidation === true;
}

export function wireHasProtocolThinkingDisable(protocol: string | undefined): boolean {
  return protocol === 'anthropic' || protocol === 'kimi';
}

export function resolveDefaultThinkingEffort(
  config: ThinkingConfig | undefined,
  model: LlmModelSpec | undefined,
  isDefaultModel: boolean,
): ThinkingEffort {
  const fallback = defaultThinkingEffortForModel(model);
  if (!isDefaultModel) return fallback;
  const alwaysThinking = model?.thinking?.alwaysThinking === true;
  const configured = normalizeRequestedThinkingEffort(config?.effort);
  const requested = config?.enabled === false && !alwaysThinking ? 'off' : configured;
  if (requested === undefined || requested === 'on') return fallback;
  if (requested === 'off') return alwaysThinking ? fallback : 'off';
  const declaresEfforts = (model?.thinking?.supportEfforts?.length ?? 0) > 0;
  return modelSupportsThinking(model) && declaresEfforts && modelSupportsThinkingEffort(requested, model, true)
    ? requested
    : fallback;
}
