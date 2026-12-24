import { z } from 'zod';

import { Error2, ErrorCodes, isError2 } from '#/errors';
import { isPlainObject } from '#/app/config/toml';
import {
  type ConfigDiagnostic,
  type EnvBindings,
  envBindings,
  stripEnvBoundFields,
  type IConfigService,
} from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import {
  defaultThinkingEffortForModel,
  modelSupportsThinking,
  modelSupportsThinkingEffort,
  normalizeRequestedThinkingEffort,
} from '@moonshot-ai/core/llm/thinking';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { drivesThinkingThroughTraits } from '#/features/providerCatalog/catalog/model/thinking';

import {
  mergeSecondaryModelPatch,
  SecondaryModelConfigSchema,
  SecondaryModelEntryObjectSchema,
  SecondaryModelEntrySchema,
  secondaryModelFromToml,
  secondaryModelToToml,
  type SecondaryModelConfig,
  type SecondaryModelEntry,
  type SecondaryModelEntryObject,
} from './secondaryModelSchema';

export {
  SecondaryModelConfigSchema,
  SecondaryModelEntryObjectSchema,
  SecondaryModelEntrySchema,
  type SecondaryModelConfig,
  type SecondaryModelEntry,
  type SecondaryModelEntryObject,
};

export const SUBAGENT_SECTION = 'subagent';
export const SECONDARY_MODEL_SECTION = 'secondaryModel';
export const INHERIT_SUBAGENT_MODEL = 'inherit';

export const SubagentConfigSchema = z.object({
  timeoutMs: z.number().int().min(0).optional(),
});

export type SubagentConfig = z.infer<typeof SubagentConfigSchema>;

export const DEFAULT_SUBAGENT_TIMEOUT_MS = 2 * 60 * 60 * 1000;

export const SUBAGENT_TIMEOUT_ENV = 'KIMI_SUBAGENT_TIMEOUT_MS';

function parseTimeoutMsEnv(raw: string): number | undefined {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

export const subagentEnvBindings: EnvBindings<SubagentConfig> = envBindings(
  SubagentConfigSchema,
  {
    timeoutMs: { env: SUBAGENT_TIMEOUT_ENV, parse: parseTimeoutMsEnv },
  },
);

export const stripSubagentEnv = stripEnvBoundFields(subagentEnvBindings);

registerConfigSection(SUBAGENT_SECTION, SubagentConfigSchema, {
  defaultValue: { timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS },
  env: subagentEnvBindings,
  stripEnv: stripSubagentEnv,
});

const REMOVED_SECONDARY_MODEL_TUNING_KEYS = [
  'max_context_size',
  'max_input_size',
  'max_output_size',
  'capabilities',
  'display_name',
  'reasoning_key',
  'adaptive_thinking',
  'support_efforts',
  'off_effort',
] as const;

export function secondaryModelRemovedKeysMessage(keys: readonly string[]): string {
  return `[secondary_model] ${keys.join(', ')} ${keys.length === 1 ? 'is' : 'are'} ignored: subagents bind the [models] entry as configured. Set model tuning on the [models.<alias>] entry instead and remove ${keys.length === 1 ? 'this key' : 'these keys'} from [secondary_model].`;
}

function collectRemovedSecondaryModelKeys(rawSection: unknown): ConfigDiagnostic[] {
  if (!isPlainObject(rawSection)) return [];
  const tuningKeys = REMOVED_SECONDARY_MODEL_TUNING_KEYS.filter(
    (key) => rawSection[key] !== undefined,
  );
  if (tuningKeys.length === 0) return [];
  return [
    {
      domain: SECONDARY_MODEL_SECTION,
      severity: 'warning',
      message: secondaryModelRemovedKeysMessage(tuningKeys),
    },
  ];
}

registerConfigSection(SECONDARY_MODEL_SECTION, SecondaryModelConfigSchema, {
  merge: mergeSecondaryModelPatch,
  collectDiagnostics: collectRemovedSecondaryModelKeys,
  fromToml: secondaryModelFromToml,
  toToml: (value, rawSnake) => secondaryModelToToml(value, rawSnake, { dropRemovedKeys: true }),
});

export function resolveSubagentTimeoutMs(config: IConfigService): number {
  return (
    config.get<SubagentConfig | undefined>(SUBAGENT_SECTION)?.timeoutMs ??
    DEFAULT_SUBAGENT_TIMEOUT_MS
  );
}

export interface NormalizedSubagentModelEntry {
  readonly description: string;
  readonly effort?: string;
}

const UNANNOTATED_ENTRY: NormalizedSubagentModelEntry = { description: '' };

function normalizeSecondaryModelEntry(
  entry: SecondaryModelEntry,
): NormalizedSubagentModelEntry {
  if (typeof entry === 'string') return { description: entry };
  const effort = entry.effort !== undefined && entry.effort.length > 0 ? entry.effort : undefined;
  return {
    description: entry.description ?? '',
    ...(effort !== undefined ? { effort } : {}),
  };
}

function normalizeSecondaryModelEntries(
  models: SecondaryModelConfig['models'],
): Record<string, NormalizedSubagentModelEntry> {
  const out: Record<string, NormalizedSubagentModelEntry> = {};
  for (const [alias, entry] of Object.entries(models ?? {})) {
    out[alias] = normalizeSecondaryModelEntry(entry);
  }
  return out;
}

export interface SubagentModelPool {
  readonly models: Record<string, NormalizedSubagentModelEntry>;
  readonly followMain?: boolean;
  readonly rule?: string;
}

function normalizedRule(rule: string | undefined): string | undefined {
  if (rule === undefined) return undefined;
  const trimmed = rule.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function expandSectionModels(
  section: SecondaryModelConfig,
  modelCatalog: IProviderCatalogService,
): Record<string, NormalizedSubagentModelEntry> {
  const listed = normalizeSecondaryModelEntries(section.models);
  const providers = new Set(section.providers ?? []);
  const models: Record<string, NormalizedSubagentModelEntry> = {};
  for (const alias of modelCatalog.aliases()) {
    if (Object.hasOwn(listed, alias)) {
      models[alias] = listed[alias]!;
    } else if (providers.size > 0) {
      const provider = modelCatalog.lookup(alias)?.spec.provider;
      if (provider !== undefined && providers.has(provider)) models[alias] = UNANNOTATED_ENTRY;
    }
  }
  for (const [alias, entry] of Object.entries(listed)) {
    if (!Object.hasOwn(models, alias)) models[alias] = entry;
  }
  return models;
}

function poolFromSection(
  section: SecondaryModelConfig | null | undefined,
  modelCatalog: IProviderCatalogService,
): SubagentModelPool | undefined {
  if (!section) return undefined;
  const models = expandSectionModels(section, modelCatalog);
  if (Object.keys(models).length === 0 && (section.providers?.length ?? 0) === 0) {
    return undefined;
  }
  const rule = normalizedRule(section.rule);
  return {
    models,
    ...(section.followMain === true ? { followMain: true } : {}),
    ...(rule !== undefined ? { rule } : {}),
  };
}

export function resolveSubagentModelPool(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
  cloudPool?: SubagentModelPool,
): SubagentModelPool | undefined {
  return (
    poolFromSection(
      config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION),
      modelCatalog,
    ) ?? cloudPool
  );
}

export function resolvePoolEntryThinking(
  entry: NormalizedSubagentModelEntry,
  modelSpec: Model['spec'] | undefined,
): string {
  return normalizeRequestedThinkingEffort(entry.effort) ?? defaultThinkingEffortForModel(modelSpec);
}

export function subagentModelCandidates(pool: SubagentModelPool): string[] {
  const aliases = Object.keys(pool.models);
  return pool.followMain === true ? [INHERIT_SUBAGENT_MODEL, ...aliases] : aliases;
}

export const SECONDARY_MODEL_RESERVED_INHERIT_MESSAGE = `Model alias "${INHERIT_SUBAGENT_MODEL}" is reserved for [secondary_model].follow_main and cannot be configured as a pool entry.`;

function unknownProviders(
  providers: readonly string[],
  modelCatalog: IProviderCatalogService,
): string[] {
  const known = new Set(modelCatalog.providerIds());
  for (const alias of modelCatalog.aliases()) {
    const provider = modelCatalog.lookup(alias)?.spec.provider;
    if (provider !== undefined) known.add(provider);
  }
  return providers.filter((provider) => !known.has(provider));
}

function usablePoolFromSection(
  section: SecondaryModelConfig | null | undefined,
  modelCatalog: IProviderCatalogService,
): SubagentModelPool | undefined {
  const pool = poolFromSection(section, modelCatalog);
  if (pool === undefined) return undefined;
  if (Object.hasOwn(pool.models, INHERIT_SUBAGENT_MODEL)) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, SECONDARY_MODEL_RESERVED_INHERIT_MESSAGE, {
      details: { section: SECONDARY_MODEL_SECTION, model: INHERIT_SUBAGENT_MODEL },
    });
  }
  if (subagentModelCandidates(pool).length === 0) {
    const providers = section?.providers ?? [];
    const unknown = unknownProviders(providers, modelCatalog);
    if (unknown.length > 0) {
      const names = unknown.map((provider) => `"${provider}"`).join(', ');
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `[secondary_model].providers ${names} ${unknown.length === 1 ? 'is not a configured provider' : 'are not configured providers'}, and follow_main is not enabled, so no subagent model is available; fix or remove ${unknown.length === 1 ? 'it' : 'them'} in [secondary_model], or enable follow_main.`,
        { details: { section: SECONDARY_MODEL_SECTION, field: 'providers', providers: unknown } },
      );
    }
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `[secondary_model].providers (${providers.join(', ')}) currently expand to no models in [models], and follow_main is not enabled; add a model under the provider, enable follow_main, or remove it from [secondary_model].`,
      { details: { section: SECONDARY_MODEL_SECTION, field: 'providers' } },
    );
  }
  return pool;
}

function usesReasoningEffortWithoutToggle(model: Model): boolean {
  return (
    model.protocol === 'openai_responses' ||
    (model.protocol === 'openai' && !drivesThinkingThroughTraits(model.providerType))
  );
}

export function modelSupportsPoolEntryEffort(configured: string, model: Model): boolean {
  const effort = normalizeRequestedThinkingEffort(configured);
  if (effort === undefined) return true;
  if (effort === 'off') {
    if (model.spec.thinking?.alwaysThinking === true) return false;
    if (
      usesReasoningEffortWithoutToggle(model) &&
      model.spec.thinking?.supportEfforts !== undefined &&
      model.spec.thinking.offEffort === undefined
    ) {
      return false;
    }
    return true;
  }
  return modelSupportsThinkingEffort(effort, model.spec, true);
}

function assertModelSupportsEntryEffort(configured: string, alias: string, model: Model): void {
  if (modelSupportsPoolEntryEffort(configured, model)) return;
  const effort = normalizeRequestedThinkingEffort(configured)!;
  const key = `[secondary_model.models]."${alias}".effort`;
  const details = { section: SECONDARY_MODEL_SECTION, field: 'models', model: alias, effort };
  if (effort === 'off') {
    if (model.spec.thinking?.alwaysThinking === true) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `${key} "off" cannot disable thinking for model "${alias}", which always reasons. Choose a concrete thinking effort instead of "off".`,
        { details },
      );
    }
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `${key} "off" requires model "${alias}" to declare off_effort (for example "none") because it reasons by default and its protocol has no thinking toggle.`,
      { details },
    );
  }
  if (!modelSupportsThinking(model.spec)) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `${key} "${effort}" is set but model "${alias}" does not support thinking.`,
      { details },
    );
  }
  throw new Error2(
    ErrorCodes.CONFIG_INVALID,
    `${key} "${effort}" is not supported by model "${alias}". Supported efforts: ${model.spec.thinking?.supportEfforts?.join(', ')}.`,
    { details },
  );
}

export interface ConfiguredEffortSetting {
  readonly section: string;
  readonly field: string;
  readonly key: string;
}

export function assertModelSupportsConfiguredEffort(
  setting: ConfiguredEffortSetting,
  configured: string,
  alias: string,
  model: Model,
): void {
  const effort = normalizeRequestedThinkingEffort(configured);
  if (effort === undefined) return;
  const details = { section: setting.section, field: setting.field, model: alias, effort };
  if (effort === 'off' && model.spec.thinking?.alwaysThinking === true) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `${setting.key} "off" cannot disable thinking for model "${alias}", which always reasons. Choose a concrete thinking effort instead of "off".`,
      { details },
    );
  }
  if (modelSupportsThinkingEffort(effort, model.spec, true)) return;
  if (!modelSupportsThinking(model.spec)) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `${setting.key} "${effort}" is set but model "${alias}" does not support thinking.`,
      { details },
    );
  }
  throw new Error2(
    ErrorCodes.CONFIG_INVALID,
    `${setting.key} "${effort}" is not supported by model "${alias}". Supported efforts: ${model.spec.thinking?.supportEfforts?.join(', ')}.`,
    { details },
  );
}

export type SubagentModelSource = 'inherited' | 'secondary_pool';

type SubagentBinding = { model: string; thinking: string; modelSource: SubagentModelSource };

export function resolveSubagentBinding(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
  own: { modelAlias: string; thinkingLevel: string },
  requested?: string,
  cloudPool?: SubagentModelPool,
): SubagentBinding {
  const section = config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION);
  const pool = usablePoolFromSection(section, modelCatalog) ?? cloudPool;
  const inherited: SubagentBinding = {
    model: own.modelAlias,
    thinking: own.thinkingLevel,
    modelSource: 'inherited',
  };
  if (pool === undefined) {
    if (requested !== undefined) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `Invalid model "${requested}": no [secondary_model] pool is configured, so subagents inherit the caller's model (omit the model parameter).`,
        { details: { model: requested } },
      );
    }
    return inherited;
  }
  const available = subagentModelCandidates(pool);
  const choice = requested ?? (available.length === 1 ? available[0] : undefined);
  if (choice === undefined) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `The model parameter is required because multiple subagent models are configured. Available models: ${available.join(', ')}.`,
      { details: { availableModels: available } },
    );
  }
  if (pool.followMain === true && choice === INHERIT_SUBAGENT_MODEL) {
    return inherited;
  }
  if (!Object.hasOwn(pool.models, choice)) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `Invalid model "${choice}". Available models: ${available.join(', ')}.`,
      { details: { model: choice, availableModels: available } },
    );
  }
  const entry = pool.models[choice]!;
  let model: Model;
  try {
    model = modelCatalog.get(choice);
  } catch (error) {
    throw wrapSubagentModelError(error, choice, own.modelAlias);
  }
  if (entry.effort !== undefined) assertModelSupportsEntryEffort(entry.effort, choice, model);
  return {
    model: choice,
    thinking: resolvePoolEntryThinking(entry, model.spec),
    modelSource: 'secondary_pool',
  };
}

export function wrapSubagentModelError(
  error: unknown,
  boundModel: string,
  callerModelAlias: string | undefined,
): unknown {
  if (boundModel === callerModelAlias) return error;
  if (!isError2(error) || error.code !== ErrorCodes.CONFIG_INVALID) return error;
  if (error.details?.['model'] !== boundModel) return error;
  return new Error2(
    error.code,
    `${error.message} (subagent model "${boundModel}" comes from [secondary_model.models] — check that it names a valid [models] entry)`,
    {
      cause: error,
      name: error.name,
      details: {
        ...error.details,
        subagentModel: boundModel,
        subagentModelConfig: {
          section: 'secondary_model.models',
        },
      },
    },
  );
}

export function formatSubagentTimeoutDescription(ms: number): string {
  if (ms % (60 * 60 * 1000) === 0) {
    const h = ms / (60 * 60 * 1000);
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  if (ms % (60 * 1000) === 0) {
    const m = ms / (60 * 1000);
    return `${m} minute${m === 1 ? '' : 's'}`;
  }
  if (ms % 1000 === 0) {
    const s = ms / 1000;
    return `${s} second${s === 1 ? '' : 's'}`;
  }
  return `${ms} ms`;
}
