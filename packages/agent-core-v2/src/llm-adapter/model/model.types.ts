import type { ModelCapability } from '../contract/capability';
import type { OAuthRef } from '../provider/provider';

export interface ModelOverrides {
  temperature?: number;
  topP?: number;
  thinkingKeep?: string;
  maxCompletionTokens?: number;
}

export interface ResolvedModelAuthMaterial {
  readonly apiKey?: string;
  readonly apiKeyEnv?: string;
  readonly oauth?: OAuthRef;
  readonly oauthProviderKey?: string;
  readonly aws?: AwsAuthMaterial;
}

export interface AwsAuthMaterial {
  readonly region?: string;
  readonly profile?: string;
}

export interface ThinkingDefaults {
  readonly enabled?: boolean;
  readonly effort?: string;
}

export interface ModelThinkingMetadata {
  readonly capabilities?: ModelCapability | readonly string[];
  readonly adaptiveThinking?: boolean;
  readonly alwaysThinking?: boolean;
  readonly supportEfforts?: readonly string[];
  readonly defaultEffort?: string;
}
