import type { LlmEndpoint, LlmModelSpec } from '@moonshot-ai/core/llm/request';
import type { Protocol, ProtocolProviderOptions } from '#/features/providerCatalog/catalog/protocol/protocol';
import type {
  AcpProviderTransportConfig,
  BackendProviderTransportConfig,
  ProviderConfig,
} from '../provider/provider';

import type { ModelRecord, ModelUpgrade } from './model';
import { effectiveModelConfig } from './model-auth';

export interface Model {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly protocol: Protocol;
  readonly spec: LlmModelSpec;
  readonly endpoint: LlmEndpoint;
  readonly maxOutputSize?: number;
  readonly displayName?: string;
  readonly reasoningKey?: string;
  readonly providerType?: string;
  readonly providerName: string;
  readonly providerOptions?: ProtocolProviderOptions;
  readonly rawModelId?: string;
  readonly effortWireModels?: Readonly<Partial<Record<string, string>>>;
  readonly acpTransport?: AcpProviderTransportConfig;
  readonly backendTransport?: BackendProviderTransportConfig;
  readonly ownerPluginId?: string;
}

export interface ModelCatalogItem {
  provider: string;
  model: string;
  display_name?: string;
  max_context_size: number;
  capabilities?: string[];
  support_efforts?: string[];
  default_effort?: string;
  fold: boolean;
  upgrade?: {
    model: string;
    migration_markdown: string;
    retirement_at?: string;
  };
}

export type ProviderCatalogStatus = 'connected' | 'error' | 'unconfigured';

export interface ProviderCatalogItem {
  id: string;
  display_name?: string;
  type: string;
  base_url?: string;
  default_model?: string;
  api_key_env?: string;
  has_api_key: boolean;
  status: ProviderCatalogStatus;
  models?: string[];
  registry?: ProviderRegistryRef;
}

export interface ProviderRegistryRef {
  id: string;
  url: string;
  excluded: string[];
}

export interface SetDefaultModelResponse {
  default_model: string;
  model: ModelCatalogItem;
}

export interface ProviderCredentialState {
  readonly hasApiKey: boolean;
  readonly hasOAuthToken: boolean;
  readonly supportsAmbientCredential: boolean;
  readonly hasCredentialConflict: boolean;
}

function toProtocolModelUpgrade(upgrade: ModelUpgrade | undefined) {
  if (upgrade === undefined) return undefined;
  return {
    model: upgrade.model,
    migration_markdown: upgrade.migrationMarkdown,
    retirement_at: upgrade.retirementAt,
  };
}

export function toProtocolModel(
  model: Model,
  record: ModelRecord,
  providerType?: string,
): ModelCatalogItem {
  const effective = effectiveModelConfig(record, providerType ?? model.providerType);
  return {
    provider: model.providerName,
    model: model.id,
    display_name: model.displayName ?? model.spec.name,
    max_context_size: model.spec.maxContextSize ?? 0,
    capabilities: effective.capabilities,
    support_efforts:
      model.spec.thinking?.supportEfforts === undefined
        ? undefined
        : [...model.spec.thinking.supportEfforts],
    default_effort: model.spec.thinking?.defaultEffort,
    fold: effective.fold ?? false,
    upgrade: toProtocolModelUpgrade(record.upgrade),
  };
}

export function toProtocolModelFallback(
  modelId: string,
  record: ModelRecord,
  providerType?: string,
): ModelCatalogItem {
  const effective = effectiveModelConfig(record, providerType);
  return {
    provider: effective.provider ?? '',
    model: modelId,
    display_name: effective.displayName ?? effective.model ?? modelId,
    max_context_size: effective.maxContextSize ?? 0,
    capabilities: effective.capabilities,
    support_efforts: effective.supportEfforts,
    default_effort: effective.defaultEffort,
    fold: effective.fold ?? false,
    upgrade: toProtocolModelUpgrade(record.upgrade),
  };
}

export function toProtocolProvider(
  providerId: string,
  provider: ProviderConfig,
  models: Readonly<Record<string, ModelRecord>>,
  globalDefaultModel: string | undefined,
  credential: ProviderCredentialState,
  registry?: ProviderRegistryRef,
): ProviderCatalogItem {
  const providerModels = modelIdsForProvider(models, providerId);
  const defaultModel =
    provider.defaultModel ?? globalDefaultForProvider(models, globalDefaultModel, providerId);
  return {
    id: providerId,
    display_name: provider.displayName === '' ? undefined : provider.displayName,
    type: provider.type ?? 'openai',
    base_url: provider.baseUrl,
    default_model: defaultModel,
    api_key_env: provider.apiKeyEnv,
    has_api_key: credential.hasApiKey,
    status: credential.hasCredentialConflict
      ? 'error'
      : credential.hasApiKey || credential.hasOAuthToken || credential.supportsAmbientCredential
        ? 'connected'
        : 'unconfigured',
    models: providerModels,
    ...(registry === undefined ? {} : { registry }),
  };
}

export function modelIdsForProvider(
  models: Readonly<Record<string, ModelRecord>>,
  providerId: string,
): string[] {
  return Object.entries(models)
    .filter(([, record]) => record.provider === providerId)
    .map(([modelId]) => modelId);
}

export function globalDefaultForProvider(
  models: Readonly<Record<string, ModelRecord>>,
  globalDefaultModel: string | undefined,
  providerId: string,
): string | undefined {
  if (globalDefaultModel === undefined) return undefined;
  const record = models[globalDefaultModel];
  return record?.provider === providerId ? globalDefaultModel : undefined;
}

