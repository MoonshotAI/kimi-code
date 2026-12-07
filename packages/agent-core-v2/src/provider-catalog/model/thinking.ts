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

export function usesTraitDrivenThinking(
  registry: IProviderCatalogService,
  protocol: Protocol,
  providerType?: string,
): boolean {
  return registry.resolveAdapterIdentity(protocol, providerType).thinkingDriven === true;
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

export function requiresReasoningEffortWithoutOff(
  protocol: Protocol | undefined,
  providerType: string | undefined,
  thinking:
    | { readonly supportEfforts?: readonly string[]; readonly offEffort?: string }
    | undefined,
): boolean {
  const usesReasoningEffort =
    protocol === 'openai_responses' ||
    (protocol === 'openai' && !drivesThinkingThroughTraits(providerType));
  return (
    usesReasoningEffort &&
    thinking?.supportEfforts !== undefined &&
    thinking.offEffort === undefined
  );
}
