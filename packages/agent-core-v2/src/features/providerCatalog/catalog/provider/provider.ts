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
  readonly models: readonly RuntimeProviderModelConfig[];
}

