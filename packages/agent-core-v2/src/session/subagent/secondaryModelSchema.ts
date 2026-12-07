import { z } from 'zod';

import { isPlainObject } from '#/app/config/configPure';
import { cloneRecord, setDefined } from '#/app/config/toml';

export const SecondaryModelEntryObjectSchema = z.object({
  description: z.string().optional(),
  effort: z.string().optional(),
});

export type SecondaryModelEntryObject = z.infer<typeof SecondaryModelEntryObjectSchema>;

export const SecondaryModelEntrySchema = z.union([
  z.string(),
  SecondaryModelEntryObjectSchema,
]);

export type SecondaryModelEntry = z.infer<typeof SecondaryModelEntrySchema>;

export const SecondaryModelConfigSchema = z.object({
  defaultModel: z.string().min(1).optional(),
  models: z.record(z.string(), SecondaryModelEntrySchema).optional(),
  model: z.string().min(1).optional(),
  followMain: z.boolean().optional(),
  providers: z.array(z.string().min(1)).optional(),
  rule: z.string().optional(),
});

export type SecondaryModelConfig = z.infer<typeof SecondaryModelConfigSchema>;

export const SecondaryModelConfigPatchSchema = z.object({
  defaultModel: z.string().min(1).nullable().optional(),
  models: z.record(z.string(), SecondaryModelEntrySchema.nullable()).nullable().optional(),
  model: z.string().min(1).nullable().optional(),
  followMain: z.boolean().nullable().optional(),
  providers: z.array(z.string().min(1)).nullable().optional(),
  rule: z.string().nullable().optional(),
});

export type SecondaryModelConfigPatch = z.infer<typeof SecondaryModelConfigPatchSchema>;

export function serializeSecondaryModelEntry(entry: SecondaryModelEntry): SecondaryModelEntry {
  if (typeof entry === 'string') return entry;
  const description = entry.description ?? '';
  const effort = entry.effort !== undefined && entry.effort.length > 0 ? entry.effort : undefined;
  if (effort === undefined) return description;
  return description.length > 0 ? { description, effort } : { effort };
}

function mergeSecondaryModelEntries(
  base: unknown,
  patch: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};
  for (const [alias, entry] of Object.entries(patch)) {
    if (entry === null) {
      delete out[alias];
    } else if (entry !== undefined) {
      out[alias] = entry;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function mergeSecondaryModelPatch(
  base: SecondaryModelConfig | undefined,
  patch: unknown,
): SecondaryModelConfig | undefined {
  if (patch === null) return undefined;
  if (!isPlainObject(patch)) return (patch ?? base) as SecondaryModelConfig | undefined;
  const out: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const next =
      key === 'models' && isPlainObject(value)
        ? mergeSecondaryModelEntries(out['models'], value)
        : key === 'providers' && Array.isArray(value)
          ? [...new Set(value)]
          : value;
    if (
      next === null ||
      next === undefined ||
      (key === 'providers' && Array.isArray(next) && next.length === 0)
    ) {
      delete out[key];
    } else {
      out[key] = next;
    }
  }
  return out as SecondaryModelConfig;
}

export const SECONDARY_MODEL_INLINE_ENTRY_TABLES = ['models'] as const;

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
