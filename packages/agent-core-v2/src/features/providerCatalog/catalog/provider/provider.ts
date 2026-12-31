import type { ApiKeyCommand } from '#/features/providerCatalog/config/api-key-command';

export type ProviderType = string;

export interface OAuthRef {
  storage: 'file' | 'keyring';
  key: string;
  oauthHost?: string;
}

export type ModelSource = 'static' | 'discover' | 'oauth-catalog';

export interface ProviderConfig {
  displayName?: string;
  modelSource?: ModelSource;

  baseUrl?: string;
  searchUrl?: string;
  feedbackUrl?: string;
  customHeaders?: Record<string, string>;
  defaultModel?: string;

  type?: ProviderType;
  apiKey?: string;
  apiKeyEnv?: string;
  apiKeyCommand?: ApiKeyCommand;
  oauth?: OAuthRef;
  env?: Record<string, string>;
  registry?: string;
}

export type ProvidersSection = Record<string, ProviderConfig>;

export interface ProviderRegistryConfig {
  url: string;
  apiKey?: string;
  apiKeyEnv?: string;
  exclude?: string[];
}

export type ProviderRegistriesSection = Record<string, ProviderRegistryConfig>;

export interface ProvidersChangedEvent {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
}

export interface DefaultProviderChangedEvent {
  readonly id: string | undefined;
}

export interface AcpProviderTransportConfig {
  readonly kind: 'acp';
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly scrubEnv?: readonly string[];
}

export interface BackendProviderTransportConfig {
  readonly kind: 'backend';
  readonly pluginId: string;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface HttpProviderTransportConfig {
  readonly kind: 'http';
  readonly protocol: 'openai' | 'openai_responses' | 'anthropic' | 'google-genai';
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly allowedOrigins?: readonly string[];
}

export type RuntimeProviderTransportConfig =
  | AcpProviderTransportConfig
  | BackendProviderTransportConfig
  | HttpProviderTransportConfig;

export interface RuntimeProviderModelConfig {
  readonly id: string;
  readonly name?: string;
  readonly wireModel?: string;
  readonly maxContextSize?: number;
  readonly capabilities?: readonly string[];
  readonly supportEfforts?: readonly string[];
  readonly defaultEffort?: string;
  readonly effortWireModels?: Readonly<Partial<Record<string, string>>>;
}

export interface RuntimeProviderRegistration {
  readonly id: string;
  readonly name: string;
  readonly ownerPluginId: string;
  readonly transport: RuntimeProviderTransportConfig;
  readonly models: readonly RuntimeProviderModelConfig[];
}

