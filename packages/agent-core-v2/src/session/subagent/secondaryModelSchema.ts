import { z } from 'zod';

import { isPlainObject } from '#/app/config/configPure';

export const SECONDARY_MODEL_SECTION = 'secondaryModel';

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
  defaultEffort: z.string().optional(),
  followMain: z.boolean().optional(),
  providers: z.array(z.string().min(1)).optional(),
  rule: z.string().optional(),
});

export type SecondaryModelConfig = z.infer<typeof SecondaryModelConfigSchema>;

export const SecondaryModelConfigPatchSchema = z.object({
  defaultModel: z.string().min(1).nullable().optional(),
  models: z.record(z.string(), SecondaryModelEntrySchema.nullable()).nullable().optional(),
  model: z.string().min(1).nullable().optional(),
  defaultEffort: z.string().nullable().optional(),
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

export interface SecondaryModelCatalogChangeInput {
  readonly current?: SecondaryModelConfig;
  readonly previousProviders?: Readonly<Record<string, unknown>>;
  readonly nextProviders?: Readonly<Record<string, unknown>>;
  readonly previousModels?: Readonly<Record<string, unknown>>;
  readonly nextModels?: Readonly<Record<string, unknown>>;
  readonly removedProviders?: readonly string[];
  readonly renamedProvider?: { readonly from: string; readonly to: string };
}

export interface ReconciledSecondaryModel {
  readonly changed: boolean;
  readonly value?: SecondaryModelConfig;
}

function collectKnownProviders(
  providers: Readonly<Record<string, unknown>> | undefined,
  models: Readonly<Record<string, unknown>> | undefined,
): Set<string> {
  const out = new Set<string>(Object.keys(providers ?? {}));
  for (const record of Object.values(models ?? {})) {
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
  input: SecondaryModelCatalogChangeInput,
): ReconciledSecondaryModel {
  const current = input.current;
  if (!current) return { changed: false, value: current };

  const prevKnownProviders = collectKnownProviders(input.previousProviders, input.previousModels);
  for (const id of input.removedProviders ?? []) prevKnownProviders.add(id);
  const nextKnownProviders = collectKnownProviders(input.nextProviders, input.nextModels);
  const explicitlyRemoved = new Set(input.removedProviders ?? []);
  const renamed =
    input.renamedProvider !== undefined && input.renamedProvider.from !== input.renamedProvider.to
      ? input.renamedProvider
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
        explicitlyRemoved.has(provider) ||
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

  const prevModels = input.previousModels ?? {};
  const afterModels = input.nextModels ?? {};

  function reconcileAlias(alias: string): string | null {
    if (Object.hasOwn(afterModels, alias)) return alias;
    if (!Object.hasOwn(prevModels, alias)) return alias;
    const prevRecord = prevModels[alias];
    if (
      renamed !== undefined &&
      isPlainObject(prevRecord) &&
      prevRecord['provider'] === renamed.from &&
      typeof prevRecord['model'] === 'string' &&
      prevRecord['model'].length > 0
    ) {
      const candidate = `${renamed.to}/${prevRecord['model']}`;
      if (Object.hasOwn(afterModels, candidate)) return candidate;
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
  if (current.defaultEffort !== undefined) out.defaultEffort = current.defaultEffort;
  if (current.followMain !== undefined) out.followMain = current.followMain;
  if (nextProvidersList !== undefined) out.providers = nextProvidersList;
  if (current.rule !== undefined) out.rule = current.rule;
  return { changed: true, value: out };
}
