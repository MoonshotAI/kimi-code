import type {
  ClientConfigCachePolicy,
  ClientConfigClient,
  ClientConfigFetchOptions,
  ClientConfigQuery,
} from '@moonshot-ai/kimi-code-account';
import { z } from 'zod';

import { CLIENT_UPGRADE_POLICY_CONFIG_NAME, clientUpgradePolicySchema } from './upgrade-policy';

export const MODEL_SWITCH_CONFIRM_CONFIG_NAME = 'model_switch_confirm';
export const EFFORT_SWITCH_CONFIG_NAME = 'effort_switch_confirm';
export const RECOMMENDED_EFFORT_CONFIG_NAME = 'recommended_effort';
export const ESTIMATED_CACHE_DURATION_CONFIG_NAME = 'estimated_cache_duration';

export type ModelSwitchSessionType = 'old' | 'new' | 'all';

export interface ModelSwitchLocalizedString {
  en?: string;
  zh?: string;
}

export interface ModelSwitchRule {
  from: string | string[];
  to: string | string[];
  session_type: ModelSwitchSessionType;
  model_id?: string | string[];
  hint?: ModelSwitchLocalizedString;
  warning?: ModelSwitchLocalizedString;
}

export interface ModelSwitchConfirmConfig {
  enable: boolean;
  rules: ModelSwitchRule[];
}

export const DEFAULT_MODEL_SWITCH_CONFIRM_CONFIG: ModelSwitchConfirmConfig = {
  enable: false,
  rules: [],
};

export type EffortSwitchRule = ModelSwitchRule;

export interface EffortSwitchConfig {
  descriptions: {
    enable: boolean;
    items: Record<string, ModelSwitchLocalizedString>;
  };
  confirm: ModelSwitchConfirmConfig;
}

export const DEFAULT_EFFORT_SWITCH_CONFIG: EffortSwitchConfig = {
  descriptions: { enable: false, items: {} },
  confirm: { enable: false, rules: [] },
};

export interface RecommendedEffortEntry {
  version: number;
  recommended_default_effort: string;
}

export type RecommendedEffortConfig = Record<string, RecommendedEffortEntry>;

const localizedStringSchema = z.object({
  en: z.string().optional(),
  zh: z.string().optional(),
});

const modelIdListSchema = z.union([z.string(), z.array(z.string()).min(1)]);

const switchRuleSchema = z.object({
  from: modelIdListSchema,
  to: modelIdListSchema,
  session_type: z.enum(['old', 'new', 'all']),
  model_id: modelIdListSchema.optional(),
  hint: localizedStringSchema.optional(),
  warning: localizedStringSchema.optional(),
});

function parseSwitchConfirm(raw: unknown): ModelSwitchConfirmConfig {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_MODEL_SWITCH_CONFIRM_CONFIG;
  const record = raw as Record<string, unknown>;
  const enable = z.boolean().safeParse(record['enable']);
  const rules: ModelSwitchRule[] = [];
  if (Array.isArray(record['rules'])) {
    for (const entry of record['rules']) {
      const parsed = switchRuleSchema.safeParse(entry);
      if (parsed.success) rules.push(parsed.data);
    }
  }
  return { enable: enable.success ? enable.data : false, rules };
}

function parseEffortDescriptions(raw: unknown): EffortSwitchConfig['descriptions'] {
  if (typeof raw !== 'object' || raw === null) return { enable: false, items: {} };
  const record = raw as Record<string, unknown>;
  const enable = z.boolean().safeParse(record['enable']);
  const items: Record<string, ModelSwitchLocalizedString> = {};
  const rawItems = record['items'];
  if (typeof rawItems === 'object' && rawItems !== null && !Array.isArray(rawItems)) {
    for (const [effort, value] of Object.entries(rawItems)) {
      const parsed = localizedStringSchema.safeParse(value);
      if (parsed.success) items[effort] = parsed.data;
    }
  }
  return { enable: enable.success ? enable.data : false, items };
}

export const modelSwitchConfirmConfigSchema = z
  .unknown()
  .transform((raw): ModelSwitchConfirmConfig => parseSwitchConfirm(raw));

export const effortSwitchConfigSchema = z.unknown().transform((raw): EffortSwitchConfig => {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_EFFORT_SWITCH_CONFIG;
  const record = raw as Record<string, unknown>;
  return {
    descriptions: parseEffortDescriptions(record['descriptions']),
    confirm: parseSwitchConfirm(record['confirm']),
  };
});

const recommendedEffortEntrySchema = z.object({
  version: z.number().int().min(0),
  recommended_default_effort: z.string(),
});

export const recommendedEffortConfigSchema = z
  .record(z.string(), z.unknown())
  .transform((record): RecommendedEffortConfig => {
    const config: RecommendedEffortConfig = {};
    for (const [model, rawEntry] of Object.entries(record)) {
      const parsed = recommendedEffortEntrySchema.safeParse(rawEntry);
      if (parsed.success) config[model] = parsed.data;
    }
    return config;
  });

export const cacheHintConfigSchema = z.object({
  version: z.literal(1),
  config: z.record(
    z.string(),
    z.object({
      min_tokens_to_hint: z.number(),
      cache_duration: z.number(),
    }),
  ),
});

export type CacheHintConfig = z.infer<typeof cacheHintConfigSchema>;

export const CLIENT_CONFIG_REGISTRY = {
  [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: { schema: modelSwitchConfirmConfigSchema, cache: 'memory' },
  [EFFORT_SWITCH_CONFIG_NAME]: { schema: effortSwitchConfigSchema, cache: 'memory' },
  [RECOMMENDED_EFFORT_CONFIG_NAME]: { schema: recommendedEffortConfigSchema, cache: 'disk' },
  [ESTIMATED_CACHE_DURATION_CONFIG_NAME]: { schema: cacheHintConfigSchema, cache: 'disk' },
  [CLIENT_UPGRADE_POLICY_CONFIG_NAME]: { schema: clientUpgradePolicySchema, cache: 'none' },
} as const satisfies Record<string, Omit<ClientConfigQuery, 'name'>>;

export type RegisteredClientConfigName = keyof typeof CLIENT_CONFIG_REGISTRY;

export type RegisteredClientConfigValue<K extends RegisteredClientConfigName> = z.infer<
  (typeof CLIENT_CONFIG_REGISTRY)[K]['schema']
>;

export function isRegisteredClientConfig(name: string): name is RegisteredClientConfigName {
  return Object.hasOwn(CLIENT_CONFIG_REGISTRY, name);
}

export interface ClientConfigReadOptions extends ClientConfigFetchOptions {
  readonly cache?: ClientConfigCachePolicy;
}

function queryFor(name: RegisteredClientConfigName, cache?: ClientConfigCachePolicy): ClientConfigQuery {
  const definition: Omit<ClientConfigQuery, 'name'> = CLIENT_CONFIG_REGISTRY[name];
  return { name, ...definition, ...(cache === undefined ? {} : { cache }) };
}

export async function getClientConfig<K extends RegisteredClientConfigName>(
  client: ClientConfigClient,
  name: K,
  options: ClientConfigReadOptions = {},
): Promise<RegisteredClientConfigValue<K> | undefined> {
  const { cache, ...fetchOptions } = options;
  const [value] = await client.getMany([queryFor(name, cache)], fetchOptions);
  return value as RegisteredClientConfigValue<K> | undefined;
}

export async function getClientConfigs<K extends RegisteredClientConfigName>(
  client: ClientConfigClient,
  names: readonly K[],
  options: ClientConfigReadOptions = {},
): Promise<{ [P in K]: RegisteredClientConfigValue<P> | undefined }> {
  const { cache, ...fetchOptions } = options;
  const unique = [...new Set(names)];
  const values = await client.getMany(
    unique.map((name) => queryFor(name, cache)),
    fetchOptions,
  );
  return Object.fromEntries(unique.map((name, index) => [name, values[index]])) as {
    [P in K]: RegisteredClientConfigValue<P> | undefined;
  };
}

export function peekClientConfig<K extends RegisteredClientConfigName>(
  client: ClientConfigClient,
  name: K,
  now?: number,
): RegisteredClientConfigValue<K> | undefined {
  return client.peek(name, CLIENT_CONFIG_REGISTRY[name].schema, now) as
    | RegisteredClientConfigValue<K>
    | undefined;
}
