import { z } from 'zod';

import {
  cloudSecondaryModelConfigSchema,
  SECONDARY_MODEL_CLIENT_CONFIG_NAME,
} from '@moonshot-ai/agent-core-v2/features/subagent/session/cloudSecondaryModelSchema';

import { CLIENT_UPGRADE_POLICY_CONFIG_NAME, clientUpgradePolicySchema } from './upgrade-policy';

export {
  SECONDARY_MODEL_CLIENT_CONFIG_NAME,
  type CloudSecondaryModelConfig,
  type CloudSecondaryModelEntry,
} from '@moonshot-ai/agent-core-v2/features/subagent/session/cloudSecondaryModelSchema';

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

export function parseModelSwitchConfirmConfig(raw: unknown): ModelSwitchConfirmConfig {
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

export function matchModelSwitchRule(
  config: ModelSwitchConfirmConfig | undefined,
  fromModelId: string,
  toModelId: string,
  sessionType: Exclude<ModelSwitchSessionType, 'all'>,
  modelId?: string,
): ModelSwitchRule | undefined {
  if (config?.enable !== true) return undefined;
  const hit = (ids: string | string[], id: string): boolean =>
    ids === '*' || (typeof ids === 'string' ? ids === id : ids.includes(id));
  return config.rules.find(
    (rule) =>
      (rule.session_type === 'all' || rule.session_type === sessionType) &&
      (rule.model_id === undefined || (modelId !== undefined && hit(rule.model_id, modelId))) &&
      hit(rule.from, fromModelId) &&
      hit(rule.to, toModelId),
  );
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
  .transform((raw): ModelSwitchConfirmConfig => parseModelSwitchConfirmConfig(raw));

export function parseEffortSwitchConfig(raw: unknown): EffortSwitchConfig {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_EFFORT_SWITCH_CONFIG;
  const record = raw as Record<string, unknown>;
  return {
    descriptions: parseEffortDescriptions(record['descriptions']),
    confirm: parseModelSwitchConfirmConfig(record['confirm']),
  };
}

export const effortSwitchConfigSchema = z
  .unknown()
  .transform((raw): EffortSwitchConfig => parseEffortSwitchConfig(raw));

export function matchEffortSwitchRule(
  config: EffortSwitchConfig | undefined,
  fromEffort: string,
  toEffort: string,
  sessionType: Exclude<ModelSwitchSessionType, 'all'>,
  modelId?: string,
): EffortSwitchRule | undefined {
  return matchModelSwitchRule(config?.confirm, fromEffort, toEffort, sessionType, modelId);
}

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

export const CLIENT_CONFIG_SCHEMAS = {
  [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: modelSwitchConfirmConfigSchema,
  [EFFORT_SWITCH_CONFIG_NAME]: effortSwitchConfigSchema,
  [RECOMMENDED_EFFORT_CONFIG_NAME]: recommendedEffortConfigSchema,
  [ESTIMATED_CACHE_DURATION_CONFIG_NAME]: cacheHintConfigSchema,
  [CLIENT_UPGRADE_POLICY_CONFIG_NAME]: clientUpgradePolicySchema,
  [SECONDARY_MODEL_CLIENT_CONFIG_NAME]: cloudSecondaryModelConfigSchema,
} as const;

export type RegisteredClientConfigName = keyof typeof CLIENT_CONFIG_SCHEMAS;

export type RegisteredClientConfigValue<K extends RegisteredClientConfigName> = z.infer<
  (typeof CLIENT_CONFIG_SCHEMAS)[K]
>;

export function isRegisteredClientConfig(name: string): name is RegisteredClientConfigName {
  return Object.hasOwn(CLIENT_CONFIG_SCHEMAS, name);
}
