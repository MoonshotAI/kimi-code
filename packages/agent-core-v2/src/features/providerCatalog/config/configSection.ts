import { z } from 'zod';

import {
  type ConfigDiagnostic,
  type ConfigStripEnv,
  envBindings,
} from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';
import {
  camelToSnake,
  cloneRecord,
  isPlainObject,
  plainObjectToToml,
  setDefined,
  snakeToCamel,
  transformPlainObject,
} from '#/app/config/toml';
import { type AssertExact, type Equal } from '#/_base/utils/typeEquality';
import {
  modelUpgradeSchema,
  type ModelOverride,
  type ModelRecord,
  type ModelsSection,
} from '#/features/providerCatalog/catalog/model/model';
import type { ThinkingConfig } from '#/features/providerCatalog/catalog/model/thinking';
import type {
  OAuthRef,
  ProviderConfig,
  ProviderRegistriesSection,
  ProviderRegistryConfig,
  ProvidersSection,
} from '#/features/providerCatalog/catalog/provider/provider';
import { ProtocolSchema } from '#/features/providerCatalog/catalog/protocol/protocol';
import { ProviderRegistryConfigSchema } from '#/features/providerCatalog/config/providerRegistryConfig';

export const PROVIDERS_SECTION = 'providers';

export const DEFAULT_PROVIDER_SECTION = 'defaultProvider';

export const ENV_MODEL_PROVIDER_KEY = '__kimi_env__';

export const ProviderTypeSchema = z.string();

export const OAuthRefSchema = z.object({
  storage: z.enum(['file', 'keyring']),
  key: z.string().min(1),
  oauthHost: z.string().min(1).optional(),
});

export const ModelSourceSchema = z.enum(['static', 'discover', 'oauth-catalog']);

const StringRecordSchema = z.record(z.string(), z.string());

export const ProviderConfigSchema = z.object({
  displayName: z.string().optional(),
  modelSource: ModelSourceSchema.optional(),

  baseUrl: z.string().optional(),
  searchUrl: z.string().optional(),
  feedbackUrl: z.string().optional(),
  customHeaders: StringRecordSchema.optional(),
  defaultModel: z.string().optional(),

  type: ProviderTypeSchema.optional(),
  apiKey: z.string().optional(),
  apiKeyEnv: z.string().optional(),
  apiKeyCommand: z.union([z.string(), z.array(z.string())]).optional(),
  oauth: OAuthRefSchema.optional(),
  env: StringRecordSchema.optional(),
  registry: z.string().optional(),
});

export const ProvidersSectionSchema = z.record(z.string(), ProviderConfigSchema);

type _AssertOAuthRef = AssertExact<Equal<z.infer<typeof OAuthRefSchema>, OAuthRef>>;
type _AssertProviderConfig = AssertExact<
  Equal<z.infer<typeof ProviderConfigSchema>, ProviderConfig>
>;
type _AssertProvidersSection = AssertExact<
  Equal<z.infer<typeof ProvidersSectionSchema>, ProvidersSection>
>;

export const providersEnvBindings = envBindings(ProvidersSectionSchema, {
  [ENV_MODEL_PROVIDER_KEY]: envBindings(ProviderConfigSchema, {
    apiKey: 'KIMI_MODEL_API_KEY',
    type: 'KIMI_MODEL_PROVIDER_TYPE',
    baseUrl: 'KIMI_MODEL_BASE_URL',
  }),
});

export const stripProvidersEnv: ConfigStripEnv<Record<string, unknown>> = (value) => {
  if (value === undefined || value === null || typeof value !== 'object') return value;
  if (!(ENV_MODEL_PROVIDER_KEY in value)) return value;
  const out = { ...value };
  delete out[ENV_MODEL_PROVIDER_KEY];
  return out;
};

export const providersFromToml = (rawSnake: unknown): unknown => {
  if (!isPlainObject(rawSnake)) return rawSnake;
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(rawSnake)) {
    out[name] = isPlainObject(entry) ? providerEntryFromToml(entry) : entry;
  }
  return out;
};

function providerEntryFromToml(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    const targetKey = snakeToCamel(key);
    if (targetKey === 'oauth') {
      out[targetKey] = isPlainObject(value) ? transformPlainObject(value) : value;
    } else if (targetKey === 'env' || targetKey === 'customHeaders') {
      out[targetKey] = isPlainObject(value) ? cloneRecord(value) : value;
    } else {
      out[targetKey] = value;
    }
  }
  return out;
}

function entriesToToml(
  value: unknown,
  rawSnake: unknown,
  entryToToml: (entry: Record<string, unknown>, rawEntry: unknown) => Record<string, unknown>,
): unknown {
  if (!isPlainObject(value)) return value;
  const rawSub = cloneRecord(rawSnake);
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) {
    out[name] = isPlainObject(entry) ? entryToToml(entry, rawSub[name]) : entry;
  }
  return out;
}

export const providersToToml = (value: unknown, rawSnake: unknown): unknown =>
  entriesToToml(value, rawSnake, providerEntryToToml);

function providerEntryToToml(
  provider: Record<string, unknown>,
  rawProvider: unknown,
): Record<string, unknown> {
  const out = cloneRecord(rawProvider);
  for (const key of PROVIDER_CREDENTIAL_FIELDS) {
    if (provider[key] === undefined) delete out[camelToSnake(key)];
  }
  for (const [key, value] of Object.entries(provider)) {
    if (key === 'oauth' && isPlainObject(value)) {
      out[camelToSnake(key)] = plainObjectToToml(value, undefined);
    } else if ((key === 'env' || key === 'customHeaders') && value !== undefined) {
      out[camelToSnake(key)] = cloneRecord(value);
    } else {
      setDefined(out, camelToSnake(key), value);
    }
  }
  return out;
}

const PROVIDER_CREDENTIAL_FIELDS = [
  'apiKey',
  'oauth',
  'apiKeyEnv',
  'apiKeyCommand',
  'searchUrl',
  'feedbackUrl',
  'registry',
] as const;

registerConfigSection(PROVIDERS_SECTION, ProvidersSectionSchema, {
  defaultValue: {},
  env: providersEnvBindings,
  stripEnv: stripProvidersEnv,
  fromToml: providersFromToml,
  toToml: providersToToml,
});

export const PROVIDER_REGISTRIES_SECTION = 'providerRegistries';

export { ProviderRegistryConfigSchema };

export const ProviderRegistriesSectionSchema = z.record(z.string(), ProviderRegistryConfigSchema);

type _AssertProviderRegistryConfig = AssertExact<
  Equal<z.infer<typeof ProviderRegistryConfigSchema>, ProviderRegistryConfig>
>;
type _AssertProviderRegistriesSection = AssertExact<
  Equal<z.infer<typeof ProviderRegistriesSectionSchema>, ProviderRegistriesSection>
>;

const PROVIDER_REGISTRY_OPTIONAL_FIELDS = ['apiKey', 'apiKeyEnv', 'exclude'] as const;

export const providerRegistriesFromToml = (rawSnake: unknown): unknown => {
  if (!isPlainObject(rawSnake)) return rawSnake;
  const out: Record<string, unknown> = {};
  for (const [id, entry] of Object.entries(rawSnake)) {
    out[id] = isPlainObject(entry) ? transformPlainObject(entry) : entry;
  }
  return out;
};

export const providerRegistriesToToml = (value: unknown, rawSnake: unknown): unknown =>
  entriesToToml(value, rawSnake, providerRegistryEntryToToml);

function providerRegistryEntryToToml(
  registry: Record<string, unknown>,
  rawRegistry: unknown,
): Record<string, unknown> {
  const out = cloneRecord(rawRegistry);
  for (const key of PROVIDER_REGISTRY_OPTIONAL_FIELDS) {
    if (registry[key] === undefined) delete out[camelToSnake(key)];
  }
  for (const [key, field] of Object.entries(registry)) {
    setDefined(out, camelToSnake(key), field);
  }
  return out;
}

registerConfigSection(PROVIDER_REGISTRIES_SECTION, ProviderRegistriesSectionSchema, {
  defaultValue: {},
  fromToml: providerRegistriesFromToml,
  toToml: providerRegistriesToToml,
});

export const MODELS_SECTION = 'models';

export const DEFAULT_MODEL_SECTION = 'defaultModel';

const ModelBaseSchema = z.object({
  providerId: z.string().optional(),

  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  oauth: OAuthRefSchema.optional(),

  protocol: ProtocolSchema.optional(),

  name: z.string().optional(),
  aliases: z.array(z.string()).optional(),

  provider: z.string().optional(),
  model: z.string().optional(),
  maxContextSize: z.number().int().min(1).optional(),
  maxInputSize: z.number().int().min(1).optional(),
  maxOutputSize: z.number().int().min(1).optional(),
  capabilities: z.array(z.string()).optional(),
  displayName: z.string().optional(),
  reasoningKey: z.string().optional(),
  adaptiveThinking: z.boolean().optional(),
  betaApi: z.boolean().optional(),
  supportEfforts: z.array(z.string()).optional(),
  defaultEffort: z.string().optional(),
  offEffort: z.string().optional(),
  fold: z.boolean().optional(),
  upgrade: modelUpgradeSchema.optional(),
});

export const ModelOverrideSchema = ModelBaseSchema.omit({
  providerId: true,
  baseUrl: true,
  apiKey: true,
  oauth: true,
  protocol: true,
  name: true,
  aliases: true,
  provider: true,
  model: true,
  betaApi: true,
  fold: true,
  upgrade: true,
}).partial();

export const ModelRecordSchema = ModelBaseSchema.extend({
  overrides: ModelOverrideSchema.optional(),
}).passthrough();

export const ModelsSectionSchema = z.record(z.string(), ModelRecordSchema);

type _AssertModelOverride = AssertExact<
  Equal<z.infer<typeof ModelOverrideSchema>, ModelOverride>
>;
type _AssertModelRecord = AssertExact<Equal<z.infer<typeof ModelRecordSchema>, ModelRecord>>;
type _AssertModelsSection = AssertExact<
  Equal<z.infer<typeof ModelsSectionSchema>, ModelsSection>
>;

const MODEL_OBJECT_FIELDS = new Set(
  Object.entries(ModelRecordSchema.shape)
    .filter(([, field]) => unwrapWrapperSchema(field as z.ZodTypeAny) instanceof z.ZodObject)
    .map(([key]) => camelToSnake(key)),
);

function unwrapWrapperSchema(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current = schema;
  while (
    current instanceof z.ZodOptional ||
    current instanceof z.ZodNullable ||
    current instanceof z.ZodDefault
  ) {
    current = current.unwrap() as z.ZodTypeAny;
  }
  return current;
}

function collectMalformedModelEntries(rawModels: unknown): ConfigDiagnostic[] {
  if (!isPlainObject(rawModels)) return [];
  const diagnostics: ConfigDiagnostic[] = [];
  for (const [alias, entry] of Object.entries(rawModels)) {
    if (!isPlainObject(entry)) continue;
    if (entry['model'] !== undefined || entry['name'] !== undefined) continue;
    diagnostics.push({
      domain: MODELS_SECTION,
      severity: 'warning',
      message: malformedModelMessage(alias, entry),
    });
  }
  return diagnostics;
}

function malformedModelMessage(alias: string, entry: Record<string, unknown>): string {
  const base = `[models] entry '${alias}' is missing the 'model' field and cannot be used as a model`;
  const dottedAlias = dottedAliasSuffix(alias, entry);
  if (dottedAlias === undefined) return `${base}.`;
  return `${base}; if the alias contains dots, quote the table name (e.g. [models."${dottedAlias}"]).`;
}

function dottedAliasSuffix(alias: string, entry: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(entry)) {
    if (MODEL_OBJECT_FIELDS.has(key) || !isPlainObject(value)) continue;
    return dottedAliasSuffix(`${alias}.${key}`, value) ?? `${alias}.${key}`;
  }
  return undefined;
}

export const modelsFromToml = (rawSnake: unknown): unknown => {
  if (!isPlainObject(rawSnake)) return rawSnake;
  const out: Record<string, unknown> = {};
  for (const [id, entry] of Object.entries(rawSnake)) {
    if (!isPlainObject(entry)) {
      out[id] = entry;
      continue;
    }
    const converted = transformPlainObject(entry);
    if (isPlainObject(converted['overrides'])) {
      converted['overrides'] = transformPlainObject(converted['overrides']);
    }
    if (isPlainObject(converted['upgrade'])) {
      converted['upgrade'] = transformPlainObject(converted['upgrade']);
    }
    out[id] = converted;
  }
  return out;
};

export const modelsToToml = (value: unknown, rawSnake: unknown): unknown => {
  if (!isPlainObject(value)) return value;
  const rawSub = cloneRecord(rawSnake);
  const out: Record<string, unknown> = {};
  for (const [id, entry] of Object.entries(value)) {
    if (!isPlainObject(entry)) {
      out[id] = entry;
      continue;
    }
    const merged = cloneRecord(rawSub[id]);
    if (!Object.hasOwn(entry, 'upgrade')) delete merged['upgrade'];
    if (!Object.hasOwn(entry, 'fold')) delete merged['fold'];
    for (const [key, field] of Object.entries(entry)) {
      if (key === 'capabilities' && Array.isArray(field)) {
        merged[camelToSnake(key)] = [...field];
      } else if (key === 'overrides' && isPlainObject(field)) {
        merged['overrides'] = modelOverridesToToml(field, merged['overrides']);
      } else if (key === 'upgrade') {
        merged['upgrade'] = isPlainObject(field) ? plainObjectToToml(field, undefined) : undefined;
      } else {
        setDefined(merged, camelToSnake(key), field);
      }
    }
    out[id] = merged;
  }
  return out;
};

function modelOverridesToToml(
  overrides: Record<string, unknown>,
  rawSnake: unknown,
): Record<string, unknown> {
  const out = cloneRecord(rawSnake);
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'capabilities' && Array.isArray(value)) {
      out[camelToSnake(key)] = [...value];
    } else {
      setDefined(out, camelToSnake(key), value);
    }
  }
  return out;
}

registerConfigSection(MODELS_SECTION, ModelsSectionSchema, {
  defaultValue: {},
  fromToml: modelsFromToml,
  toToml: modelsToToml,
  collectDiagnostics: collectMalformedModelEntries,
});

export const THINKING_SECTION = 'thinking';

export const ThinkingConfigSchema = z.object({
  enabled: z.boolean().optional(),
  effort: z.string().optional(),
  forcedEffort: z.string().optional(),
  keep: z.string().optional(),
});

type _AssertThinkingConfig = AssertExact<
  Equal<z.infer<typeof ThinkingConfigSchema>, ThinkingConfig>
>;

export const thinkingEnvBindings = envBindings(ThinkingConfigSchema, {
  forcedEffort: 'KIMI_MODEL_THINKING_EFFORT',
});

export const stripThinkingEnv: ConfigStripEnv<ThinkingConfig> = (value) => {
  const result = { ...value };
  delete result.forcedEffort;
  return result;
};

registerConfigSection(THINKING_SECTION, ThinkingConfigSchema, {
  env: thinkingEnvBindings,
  stripEnv: stripThinkingEnv,
});

export const MODEL_CATALOG_SECTION = 'modelCatalog';

export const ModelCatalogConfigSchema = z.object({
  refreshIntervalMs: z.number().int().min(0).optional(),
  refreshOnStart: z.boolean().optional(),
});

export type ModelCatalogConfig = z.infer<typeof ModelCatalogConfigSchema>;

registerConfigSection(MODEL_CATALOG_SECTION, ModelCatalogConfigSchema);

const MODEL_CATALOG_REFRESH_ON_START_ENV = 'KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START';

export function refreshesModelCatalogOnStart(env: NodeJS.ProcessEnv, config: ModelCatalogConfig | undefined): boolean {
  const raw = env[MODEL_CATALOG_REFRESH_ON_START_ENV];
  if (raw !== undefined && raw.trim().length > 0) {
    const normalized = raw.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  }
  return config?.refreshOnStart ?? true;
}
