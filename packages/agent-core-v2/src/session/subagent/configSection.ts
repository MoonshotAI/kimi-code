import { z } from 'zod';

import { Error2, ErrorCodes, isError2 } from '#/errors';
import { cloneRecord, isPlainObject, setDefined } from '#/app/config/toml';
import {
  type ConfigDiagnostic,
  type EnvBindings,
  envBindings,
  stripEnvBoundFields,
  type IConfigService,
} from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';
import { THINKING_SECTION } from '#/app/kosongConfig/configSection';
import type { Model } from '#/provider-catalog/model/catalog';
import {
  declaredDefaultEffortForModel,
  modelSupportsThinking,
  modelSupportsThinkingEffort,
  normalizeRequestedThinkingEffort,
} from '@moonshot-ai/core/llm/thinking';
import type { ThinkingConfig } from '#/provider-catalog/model/thinking';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

import {
  mergeSecondaryModelPatch,
  SecondaryModelConfigSchema,
  SecondaryModelEntryObjectSchema,
  SecondaryModelEntrySchema,
  serializeSecondaryModelEntry,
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

export const SECONDARY_MODEL_FORCE_REMOVED_MESSAGE =
  "[secondary_model] 'force' is no longer supported and is ignored: a lone default_model already pins every Agent and AgentSwarm subagent to that model, and a [secondary_model.models] table only offers its own entries. Remove the key; run /update-config to fix it.";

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
  const messages: string[] = [];
  if (rawSection['force'] !== undefined) messages.push(SECONDARY_MODEL_FORCE_REMOVED_MESSAGE);
  const tuningKeys = REMOVED_SECONDARY_MODEL_TUNING_KEYS.filter(
    (key) => rawSection[key] !== undefined,
  );
  if (tuningKeys.length > 0) messages.push(secondaryModelRemovedKeysMessage(tuningKeys));
  return messages.map((message) => ({
    domain: SECONDARY_MODEL_SECTION,
    severity: 'warning',
    message,
  }));
}

const KNOWN_SECONDARY_MODEL_TOML_KEYS = [
  'default_model',
  'model',
  'default_effort',
  'all_models',
  'rule',
  'models',
] as const;

export function secondaryModelToToml(value: unknown, rawSnake: unknown): unknown {
  if (!isPlainObject(value)) return value;
  const section = value as SecondaryModelConfig;
  const out = cloneRecord(rawSnake);
  for (const key of KNOWN_SECONDARY_MODEL_TOML_KEYS) {
    delete out[key];
  }
  setDefined(out, 'default_model', section.defaultModel);
  setDefined(out, 'model', section.model);
  setDefined(out, 'default_effort', section.defaultEffort);
  if (section.allModels === true) out['all_models'] = true;
  if (section.rule !== undefined && section.rule.trim().length > 0) out['rule'] = section.rule;
  if (section.models !== undefined) {
    const models: Record<string, SecondaryModelEntry> = {};
    for (const [alias, entry] of Object.entries(section.models)) {
      models[alias] = serializeSecondaryModelEntry(entry);
    }
    out['models'] = models;
  }
  return out;
}

registerConfigSection(SECONDARY_MODEL_SECTION, SecondaryModelConfigSchema, {
  merge: mergeSecondaryModelPatch,
  collectDiagnostics: collectRemovedSecondaryModelKeys,
  toToml: secondaryModelToToml,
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
  readonly defaultModel?: string;
  readonly models: Record<string, NormalizedSubagentModelEntry>;
  readonly allModels?: boolean;
  readonly rule?: string;
}

function normalizedRule(rule: string | undefined): string | undefined {
  if (rule === undefined) return undefined;
  const trimmed = rule.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sectionDefaultModel(section: SecondaryModelConfig): string | undefined {
  if (section.defaultModel !== undefined) return section.defaultModel;
  if (section.models !== undefined || section.allModels === true) return undefined;
  return section.model;
}

export function resolveSubagentModelPool(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
): SubagentModelPool | undefined {
  const section = config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION);
  if (!section) return undefined;
  const defaultModel = sectionDefaultModel(section);
  const annotations = normalizeSecondaryModelEntries(section.models);
  const models: Record<string, NormalizedSubagentModelEntry> = {};
  if (section.allModels === true) {
    for (const alias of modelCatalog.aliases()) {
      models[alias] = annotations[alias] ?? UNANNOTATED_ENTRY;
    }
  }
  Object.assign(models, annotations);
  if (defaultModel !== undefined && !Object.hasOwn(models, defaultModel)) {
    models[defaultModel] = UNANNOTATED_ENTRY;
  }
  if (Object.keys(models).length === 0) return undefined;
  const rule = normalizedRule(section.rule);
  return {
    defaultModel,
    models,
    ...(section.allModels === true ? { allModels: true } : {}),
    ...(rule !== undefined ? { rule } : {}),
  };
}

export const SECONDARY_MODEL_LEGACY_MODEL_STRANDED_MESSAGE =
  '[secondary_model].model only applies when neither [secondary_model.models] nor all_models is set; set default_model instead';

export const SECONDARY_MODEL_ALL_MODELS_DEFAULT_EFFORT_MESSAGE =
  '[secondary_model].default_effort cannot be combined with all_models, because not every catalog model supports the same effort; set effort on [secondary_model.models] entries instead';

function assertCoherentSection(section: SecondaryModelConfig | null | undefined): void {
  if (section?.model !== undefined && sectionDefaultModel(section) === undefined) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, SECONDARY_MODEL_LEGACY_MODEL_STRANDED_MESSAGE, {
      details: { section: SECONDARY_MODEL_SECTION, field: 'model' },
    });
  }
  if (section?.allModels === true && section.defaultEffort !== undefined) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, SECONDARY_MODEL_ALL_MODELS_DEFAULT_EFFORT_MESSAGE, {
      details: { section: SECONDARY_MODEL_SECTION, field: 'defaultEffort' },
    });
  }
}

interface ConfiguredEffortSetting {
  readonly section: string;
  readonly field: string;
  readonly key: string;
}

const DEFAULT_EFFORT_SETTING: ConfiguredEffortSetting = {
  section: SECONDARY_MODEL_SECTION,
  field: 'defaultEffort',
  key: '[secondary_model].default_effort',
};

function entryEffortSetting(alias: string): ConfiguredEffortSetting {
  return {
    section: SECONDARY_MODEL_SECTION,
    field: 'models',
    key: `[secondary_model.models]."${alias}".effort`,
  };
}

export function assertValidSubagentModelConfig(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
): void {
  const section = config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION);
  if (!section) return;
  assertCoherentSection(section);
  const annotations = normalizeSecondaryModelEntries(section.models);
  const defaultModel = sectionDefaultModel(section);
  const named = Object.keys(annotations);
  if (defaultModel !== undefined && !Object.hasOwn(annotations, defaultModel)) {
    named.push(defaultModel);
  }
  const resolved = new Map<string, Model>();
  for (const alias of named) {
    try {
      resolved.set(alias, modelCatalog.get(alias));
    } catch (error) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `[secondary_model.models] entry "${alias}" could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error, details: { model: alias } },
      );
    }
  }
  for (const [alias, model] of resolved) {
    const entryEffort = annotations[alias]?.effort;
    if (entryEffort !== undefined) {
      assertModelSupportsConfiguredEffort(entryEffortSetting(alias), entryEffort, alias, model);
    } else if (section.defaultEffort !== undefined) {
      assertModelSupportsConfiguredEffort(DEFAULT_EFFORT_SETTING, section.defaultEffort, alias, model);
    }
  }
}

function assertModelSupportsConfiguredEffort(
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

type SubagentBinding = { model: string; thinking?: string; modelSource: SubagentModelSource };

export function resolveSubagentBinding(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
  own: { modelAlias: string; thinkingLevel: string },
  requested?: string,
): SubagentBinding {
  const section = config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION);
  assertCoherentSection(section);
  const pool = resolveSubagentModelPool(config, modelCatalog);
  if (pool === undefined) {
    if (requested !== undefined) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `Invalid model "${requested}": no [secondary_model] pool is configured, so subagents inherit the caller's model (omit the model parameter).`,
        { details: { model: requested } },
      );
    }
    return { model: own.modelAlias, thinking: own.thinkingLevel, modelSource: 'inherited' };
  }
  const followsCaller =
    pool.defaultModel === undefined &&
    requested !== undefined &&
    requested === own.modelAlias &&
    !Object.hasOwn(pool.models, requested);
  if (requested !== undefined && !Object.hasOwn(pool.models, requested) && !followsCaller) {
    const available = Object.keys(pool.models);
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `Invalid model "${requested}". Available models: ${available.join(', ')}.`,
      { details: { model: requested, availableModels: available } },
    );
  }
  const choice = requested ?? pool.defaultModel;
  if (choice === undefined || followsCaller) {
    return { model: own.modelAlias, thinking: own.thinkingLevel, modelSource: 'inherited' };
  }
  const entryEffort = pool.models[choice]?.effort;
  const thinking = entryEffort ?? section?.defaultEffort;
  if (thinking !== undefined) {
    let model: Model;
    try {
      model = modelCatalog.get(choice);
    } catch (error) {
      throw wrapSubagentModelError(error, choice, own.modelAlias);
    }
    assertModelSupportsConfiguredEffort(
      entryEffort === undefined ? DEFAULT_EFFORT_SETTING : entryEffortSetting(choice),
      thinking,
      choice,
      model,
    );
  }
  return { model: choice, thinking, modelSource: 'secondary_pool' };
}

export function resolveSubagentThinking(
  config: IConfigService,
  model: Model | undefined,
  explicit: string | undefined,
): string | undefined {
  if (explicit !== undefined) return explicit;
  if (config.get<ThinkingConfig>(THINKING_SECTION)?.enabled === false) return undefined;
  return declaredDefaultEffortForModel(model?.spec);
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
