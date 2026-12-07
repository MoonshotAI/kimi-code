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

export const SECONDARY_MODEL_FORCE_REMOVED_MESSAGE =
  "[secondary_model] 'force' is no longer supported and is ignored: a lone default_model already pins every Agent and AgentSwarm subagent to that model, and a [secondary_model.models] table only offers its own entries. Remove the key; run /update-config to fix it.";

export const SECONDARY_MODEL_DEFAULT_EFFORT_REMOVED_MESSAGE =
  "[secondary_model] 'default_effort' is no longer supported and is ignored: set the thinking effort on each [secondary_model.models] entry instead, for example \"<alias>\" = { effort = \"high\" }; entries without an effort use the bound model's own default. Remove the key; run /update-config to fix it.";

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
  if (rawSection['default_effort'] !== undefined) {
    messages.push(SECONDARY_MODEL_DEFAULT_EFFORT_REMOVED_MESSAGE);
  }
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
  'follow_main',
  'providers',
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
  if (section.followMain === true) out['follow_main'] = true;
  if (section.providers !== undefined && section.providers.length > 0) {
    out['providers'] = [...new Set(section.providers)];
  }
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
  readonly models: Record<string, NormalizedSubagentModelEntry>;
  readonly followMain?: boolean;
  readonly rule?: string;
}

function normalizedRule(rule: string | undefined): string | undefined {
  if (rule === undefined) return undefined;
  const trimmed = rule.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sectionDefaultModel(section: SecondaryModelConfig): string | undefined {
  if (section.defaultModel !== undefined) return section.defaultModel;
  if (section.models !== undefined) return undefined;
  return section.model;
}

function providerModelAliases(
  modelCatalog: IProviderCatalogService,
  providers: readonly string[],
): string[] {
  if (providers.length === 0) return [];
  const wanted = new Set(providers);
  const out: string[] = [];
  for (const alias of modelCatalog.aliases()) {
    const bucket = modelCatalog.lookup(alias)?.spec.provider;
    if (bucket !== undefined && wanted.has(bucket)) out.push(alias);
  }
  return out;
}

function expandSectionModels(
  section: SecondaryModelConfig,
  modelCatalog: IProviderCatalogService,
): Record<string, NormalizedSubagentModelEntry> {
  const explicit = normalizeSecondaryModelEntries(section.models);
  const expanded = providerModelAliases(modelCatalog, section.providers ?? []);
  const expandedSet = new Set(expanded);
  const models: Record<string, NormalizedSubagentModelEntry> = {};
  for (const [alias, entry] of Object.entries(explicit)) {
    if (!expandedSet.has(alias)) models[alias] = entry;
  }
  for (const alias of expanded) {
    models[alias] = explicit[alias] ?? UNANNOTATED_ENTRY;
  }
  const defaultModel = sectionDefaultModel(section);
  if (defaultModel !== undefined && !Object.hasOwn(models, defaultModel)) {
    models[defaultModel] = UNANNOTATED_ENTRY;
  }
  return models;
}

function emptySecondaryPoolMessage(providers: readonly string[] | undefined): string {
  return `[secondary_model].providers (${(providers ?? []).join(', ')}) currently expand to no models in [models], and follow_main is not enabled; add a model under the provider, enable follow_main, or remove it from [secondary_model].`;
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
): SubagentModelPool | undefined {
  return poolFromSection(
    config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION),
    modelCatalog,
  );
}

export function resolvePoolEntryThinking(
  entry: NormalizedSubagentModelEntry,
  modelSpec: Model['spec'] | undefined,
): string {
  return normalizeRequestedThinkingEffort(entry.effort) ?? defaultThinkingEffortForModel(modelSpec);
}

export function tryLookupSubagentModelSpec(
  modelCatalog: IProviderCatalogService,
  alias: string,
): Model['spec'] | undefined {
  try {
    return modelCatalog.get(alias).spec;
  } catch {
    return undefined;
  }
}

export interface SubagentCallerIdentity {
  readonly modelAlias: string;
  readonly thinkingLevel: string;
}

export function subagentModelCandidates(
  pool: SubagentModelPool,
  modelCatalog: IProviderCatalogService,
  caller: SubagentCallerIdentity | undefined,
): string[] {
  const aliases = Object.keys(pool.models);
  if (pool.followMain !== true || caller === undefined) return aliases;
  const entry = Object.hasOwn(pool.models, caller.modelAlias)
    ? pool.models[caller.modelAlias]
    : undefined;
  if (entry === undefined) return [INHERIT_SUBAGENT_MODEL, ...aliases];
  const poolThinking = resolvePoolEntryThinking(
    entry,
    tryLookupSubagentModelSpec(modelCatalog, caller.modelAlias),
  );
  if (poolThinking === caller.thinkingLevel) return aliases;
  return [INHERIT_SUBAGENT_MODEL, ...aliases];
}

export const SECONDARY_MODEL_LEGACY_MODEL_STRANDED_MESSAGE =
  '[secondary_model].model only applies when [secondary_model.models] is not set; set default_model instead';

export const SECONDARY_MODEL_RESERVED_INHERIT_MESSAGE = `Model alias "${INHERIT_SUBAGENT_MODEL}" is reserved for [secondary_model].follow_main and cannot be configured as a pool entry.`;

export const SECONDARY_MODEL_RESERVED_INHERIT_CATALOG_MESSAGE = `Model alias "${INHERIT_SUBAGENT_MODEL}" in [models] conflicts with [secondary_model].follow_main; rename the [models] entry or disable follow_main.`;

function assertCoherentSection(section: SecondaryModelConfig | null | undefined): void {
  if (section?.model !== undefined && sectionDefaultModel(section) === undefined) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, SECONDARY_MODEL_LEGACY_MODEL_STRANDED_MESSAGE, {
      details: { section: SECONDARY_MODEL_SECTION, field: 'model' },
    });
  }
  if (
    section?.defaultModel === INHERIT_SUBAGENT_MODEL ||
    section?.model === INHERIT_SUBAGENT_MODEL ||
    (section?.models !== undefined && Object.hasOwn(section.models, INHERIT_SUBAGENT_MODEL))
  ) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, SECONDARY_MODEL_RESERVED_INHERIT_MESSAGE, {
      details: { section: SECONDARY_MODEL_SECTION, model: INHERIT_SUBAGENT_MODEL },
    });
  }
}

export function assertValidSubagentModelConfig(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
): void {
  const section = config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION);
  if (!section) return;
  assertCoherentSection(section);
  if (section.providers !== undefined && section.providers.length > 0) {
    const knownProviders = new Set(modelCatalog.providerIds());
    for (const alias of modelCatalog.aliases()) {
      const bucket = modelCatalog.lookup(alias)?.spec.provider;
      if (bucket !== undefined) knownProviders.add(bucket);
    }
    for (const provider of section.providers) {
      if (!knownProviders.has(provider)) {
        throw new Error2(
          ErrorCodes.CONFIG_INVALID,
          `[secondary_model].providers entry "${provider}" is not a configured provider.`,
          { details: { section: SECONDARY_MODEL_SECTION, field: 'providers', provider } },
        );
      }
    }
  }
  const defaultModel = sectionDefaultModel(section);
  const models = expandSectionModels(section, modelCatalog);
  if (Object.hasOwn(models, INHERIT_SUBAGENT_MODEL)) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, SECONDARY_MODEL_RESERVED_INHERIT_MESSAGE, {
      details: { section: SECONDARY_MODEL_SECTION, model: INHERIT_SUBAGENT_MODEL },
    });
  }
  if (section.followMain === true && modelCatalog.aliases().includes(INHERIT_SUBAGENT_MODEL)) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, SECONDARY_MODEL_RESERVED_INHERIT_CATALOG_MESSAGE, {
      details: { section: SECONDARY_MODEL_SECTION, model: INHERIT_SUBAGENT_MODEL },
    });
  }
  if (
    Object.keys(models).length === 0 &&
    section.providers !== undefined &&
    section.providers.length > 0 &&
    section.followMain !== true
  ) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, emptySecondaryPoolMessage(section.providers), {
      details: { section: SECONDARY_MODEL_SECTION, field: 'providers' },
    });
  }
  const resolved = new Map<string, Model>();
  for (const alias of Object.keys(models)) {
    try {
      resolved.set(alias, modelCatalog.get(alias));
    } catch (error) {
      const source =
        !Object.hasOwn(section.models ?? {}, alias) && alias !== defaultModel
          ? '[secondary_model].providers'
          : '[secondary_model.models]';
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `${source} entry "${alias}" could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error, details: { model: alias } },
      );
    }
  }
  for (const [alias, model] of resolved) {
    const entryEffort = models[alias]?.effort;
    if (entryEffort !== undefined) assertModelSupportsEntryEffort(entryEffort, alias, model);
  }
}

function assertModelSupportsEntryEffort(configured: string, alias: string, model: Model): void {
  const effort = normalizeRequestedThinkingEffort(configured);
  if (effort === undefined) return;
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
    const usesReasoningEffort =
      model.protocol === 'openai_responses' ||
      (model.protocol === 'openai' && !drivesThinkingThroughTraits(model.providerType));
    if (
      usesReasoningEffort &&
      model.spec.thinking?.supportEfforts !== undefined &&
      model.spec.thinking.offEffort === undefined
    ) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `${key} "off" requires model "${alias}" to declare off_effort (for example "none") because it reasons by default and its protocol has no thinking toggle.`,
        { details },
      );
    }
    return;
  }
  if (modelSupportsThinkingEffort(effort, model.spec, true)) return;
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

export type SubagentModelSource = 'inherited' | 'secondary_pool';

type SubagentBinding = { model: string; thinking: string; modelSource: SubagentModelSource };

export function resolveSubagentBinding(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
  own: SubagentCallerIdentity,
  requested?: string,
): SubagentBinding {
  const section = config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION);
  assertCoherentSection(section);
  const pool = poolFromSection(section, modelCatalog);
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
  const available = subagentModelCandidates(pool, modelCatalog, own);
  if (available.length === 0) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, emptySecondaryPoolMessage(section?.providers), {
      details: { section: SECONDARY_MODEL_SECTION, field: 'providers' },
    });
  }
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
  const inPool = Object.hasOwn(pool.models, choice);
  if (pool.followMain === true && !inPool && choice === own.modelAlias) {
    return inherited;
  }
  if (!inPool) {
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
  const poolThinking = resolvePoolEntryThinking(entry, model.spec);
  if (
    pool.followMain === true &&
    choice === own.modelAlias &&
    entry.effort === undefined &&
    poolThinking === own.thinkingLevel
  ) {
    return inherited;
  }
  return {
    model: choice,
    thinking: poolThinking,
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

export interface SecondaryModelCatalogSnapshot {
  readonly providers?: Readonly<Record<string, unknown>>;
  readonly models?: Readonly<Record<string, unknown>>;
}

export interface SecondaryModelCatalogChange {
  readonly previous: SecondaryModelCatalogSnapshot;
  readonly next: SecondaryModelCatalogSnapshot;
  readonly renamedProvider?: { readonly from: string; readonly to: string };
  readonly removedProviders?: readonly string[];
}

export interface ReconciledSecondaryModel {
  readonly changed: boolean;
  readonly value?: SecondaryModelConfig;
}

function snapshotProviderIds(snapshot: SecondaryModelCatalogSnapshot): Set<string> {
  const out = new Set(Object.keys(snapshot.providers ?? {}));
  for (const record of Object.values(snapshot.models ?? {})) {
    if (
      isPlainObject(record) &&
      typeof record['provider'] === 'string' &&
      record['provider'].length > 0
    ) {
      out.add(record['provider']);
    }
  }
  return out;
}

export function reconcileSecondaryModelCatalogChange(
  current: SecondaryModelConfig | undefined,
  change: SecondaryModelCatalogChange,
): ReconciledSecondaryModel {
  if (!current) return { changed: false, value: current };

  const prevKnownProviders = snapshotProviderIds(change.previous);
  const nextKnownProviders = snapshotProviderIds(change.next);
  const renamed =
    change.renamedProvider !== undefined && change.renamedProvider.from !== change.renamedProvider.to
      ? change.renamedProvider
      : undefined;

  let providersChanged = false;
  let nextProvidersList: string[] | undefined = current.providers;
  if (current.providers !== undefined) {
    const filtered: string[] = [];
    for (const provider of current.providers) {
      if (renamed !== undefined && provider === renamed.from) {
        providersChanged = true;
        if (nextKnownProviders.has(renamed.to) && !filtered.includes(renamed.to)) {
          filtered.push(renamed.to);
        }
        continue;
      }
      if (
        change.removedProviders?.includes(provider) === true ||
        (prevKnownProviders.has(provider) && !nextKnownProviders.has(provider))
      ) {
        providersChanged = true;
        continue;
      }
      if (!filtered.includes(provider)) {
        filtered.push(provider);
      } else {
        providersChanged = true;
      }
    }
    if (providersChanged) {
      nextProvidersList = filtered.length > 0 ? filtered : undefined;
    }
  }

  const prevModels = change.previous.models ?? {};
  const afterModels = change.next.models ?? {};

  function reconcileAlias(alias: string): string | null {
    if (Object.hasOwn(afterModels, alias)) return alias;
    if (!Object.hasOwn(prevModels, alias)) return alias;
    const prevRecord = prevModels[alias];
    if (!isPlainObject(prevRecord)) return null;
    if (
      renamed !== undefined &&
      prevRecord['provider'] === renamed.from &&
      typeof prevRecord['model'] === 'string' &&
      prevRecord['model'].length > 0
    ) {
      const candidate = `${renamed.to}/${prevRecord['model']}`;
      if (Object.hasOwn(afterModels, candidate)) return candidate;
    }
    const upgrade = prevRecord['upgrade'];
    if (isPlainObject(upgrade)) {
      const target = upgrade['model'];
      if (typeof target === 'string' && target.length > 0 && Object.hasOwn(afterModels, target)) {
        return target;
      }
    }
    return null;
  }

  let modelsChanged = false;
  let nextModelsMap: Record<string, SecondaryModelEntry> | undefined = current.models;
  if (current.models !== undefined) {
    const rebuilt: Record<string, SecondaryModelEntry> = {};
    for (const [alias, entry] of Object.entries(current.models)) {
      const mapped = reconcileAlias(alias);
      if (mapped === null) {
        modelsChanged = true;
        continue;
      }
      if (mapped !== alias) {
        modelsChanged = true;
        if (Object.hasOwn(current.models, mapped) || Object.hasOwn(rebuilt, mapped)) {
          continue;
        }
      }
      rebuilt[mapped] = entry;
    }
    if (modelsChanged) {
      nextModelsMap = Object.keys(rebuilt).length > 0 ? rebuilt : undefined;
    }
  }

  const mappedDefault =
    current.defaultModel === undefined ? undefined : reconcileAlias(current.defaultModel);
  const defaultChanged =
    current.defaultModel !== undefined && mappedDefault !== current.defaultModel;
  const nextDefaultModel = mappedDefault ?? undefined;

  const mappedLegacyModel =
    current.model === undefined ? undefined : reconcileAlias(current.model);
  const legacyModelChanged =
    current.model !== undefined && mappedLegacyModel !== current.model;
  const nextLegacyModel = mappedLegacyModel ?? undefined;

  const changed = providersChanged || modelsChanged || defaultChanged || legacyModelChanged;
  if (!changed) return { changed: false, value: current };

  const effectiveLegacyModel =
    defaultChanged && nextDefaultModel === undefined && nextModelsMap !== undefined
      ? undefined
      : nextLegacyModel;

  const hasCandidates =
    (nextProvidersList !== undefined && nextProvidersList.length > 0) ||
    (nextModelsMap !== undefined && Object.keys(nextModelsMap).length > 0) ||
    nextDefaultModel !== undefined ||
    effectiveLegacyModel !== undefined;

  if (!hasCandidates) return { changed: true };

  const out: SecondaryModelConfig = {};
  if (nextDefaultModel !== undefined) out.defaultModel = nextDefaultModel;
  if (nextModelsMap !== undefined) out.models = nextModelsMap;
  if (effectiveLegacyModel !== undefined) out.model = effectiveLegacyModel;
  if (current.followMain !== undefined) out.followMain = current.followMain;
  if (nextProvidersList !== undefined) out.providers = nextProvidersList;
  if (current.rule !== undefined) out.rule = current.rule;
  return { changed: true, value: out };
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
