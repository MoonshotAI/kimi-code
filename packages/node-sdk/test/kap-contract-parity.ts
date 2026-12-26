import type {
  Camelize,
  CapabilityStatusWire as KapCapabilityStatus,
  McpServerLocatorWire as KapMcpServerLocator,
  PluginMcpServerInfoWire as KapPluginMcpServerInfo,
  ProviderCatalogItem as KapProviderCatalogItem,
  RefreshProviderModelsResponse as KapRefreshProviderModelsResponse,
  SkillDescriptor as KapSkillDescriptor,
  TodoItemState as KapTodoItemState,
  Usage as KapUsage,
} from '@moonshot-ai/kap-server/contract';

import type {
  CapabilityStatus,
  ImportCustomRegistryResult,
  McpServerLocator,
  PluginMcpServerInfo,
  RefreshProviderModelsResponse,
  SessionTodoItem,
  SkillSummary,
  TokenUsage,
} from '../src/index';

type MutableDeep<T> = T extends readonly (infer U)[]
  ? MutableDeep<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: MutableDeep<T[K]> }
    : T;

type AssertExact<A, B> = ([MutableDeep<A>] extends [MutableDeep<B>] ? true : never) &
  ([MutableDeep<B>] extends [MutableDeep<A>] ? true : never);

type SdkRegistryImport = {
  providers: KapProviderCatalogItem[];
  modelsImported: number;
  credentialEnv: Record<string, string>;
};

export const _todoItem: AssertExact<SessionTodoItem, Camelize<KapTodoItemState>> = true;
export const _registryImport: AssertExact<ImportCustomRegistryResult, SdkRegistryImport> = true;
export const _refreshProviders: AssertExact<RefreshProviderModelsResponse, KapRefreshProviderModelsResponse> = true;
export const _mcpLocator: AssertExact<McpServerLocator, Camelize<KapMcpServerLocator>> = true;
export const _pluginMcpInfo: AssertExact<PluginMcpServerInfo, Camelize<KapPluginMcpServerInfo>> = true;

export const _usageKapToSdk: [MutableDeep<Camelize<KapUsage>>] extends [MutableDeep<TokenUsage>] ? true : never = true;
export const _capabilityKapToSdk: [MutableDeep<Omit<Camelize<KapCapabilityStatus>, 'id'>>] extends [MutableDeep<Omit<CapabilityStatus, 'id'>>] ? true : never = true;
export const _capabilitySdkToKap: [MutableDeep<CapabilityStatus>] extends [MutableDeep<Camelize<KapCapabilityStatus>>] ? true : never = true;
export const _skillSdkToKap: [MutableDeep<SkillSummary>] extends [MutableDeep<Camelize<KapSkillDescriptor>>] ? true : never = true;
