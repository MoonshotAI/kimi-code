import { z } from 'zod';

import { isPlainObject } from '#/app/config/configPure';
import { cloneRecord, transformPlainObject } from '#/app/config/toml';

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
  models: z.record(z.string(), SecondaryModelEntrySchema).optional(),
  followMain: z.boolean().optional(),
  providers: z.array(z.string().min(1)).optional(),
  rule: z.string().optional(),
});

export type SecondaryModelConfig = z.infer<typeof SecondaryModelConfigSchema>;

export const SecondaryModelConfigPatchSchema = z.object({
  models: z.record(z.string(), SecondaryModelEntrySchema.nullable()).nullable().optional(),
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

export function hasSecondaryModelPool(section: SecondaryModelConfig | undefined): boolean {
  return Object.keys(section?.models ?? {}).length > 0 || (section?.providers?.length ?? 0) > 0;
}

export function mergeSecondaryModelPatch(
  local: SecondaryModelConfig | undefined,
  patch: unknown,
  fallback?: SecondaryModelConfig,
): SecondaryModelConfig | undefined {
  if (patch === null) return undefined;
  const base = fallback ?? local;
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
  if (fallback === undefined) return out as SecondaryModelConfig;
  const edited = SecondaryModelConfigSchema.parse(out);
  if (hasSecondaryModelPool(edited)) return edited;
  const rule = edited.rule?.trim();
  return rule && rule !== fallback.rule ? edited : undefined;
}

const KNOWN_SECONDARY_MODEL_TOML_KEYS = [
  'follow_main',
  'providers',
  'rule',
  'models',
] as const;

const REMOVED_SECONDARY_MODEL_TOML_KEYS = [
  'default_model',
  'model',
  'default_effort',
  'force',
] as const;

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function rawDefaultModel(rawSnake: Record<string, unknown>): string | undefined {
  if (rawSnake['models'] !== undefined || rawSnake['providers'] !== undefined) return undefined;
  return nonEmptyString(rawSnake['default_model']) ?? nonEmptyString(rawSnake['model']);
}

export function secondaryModelFromToml(rawSnake: unknown): unknown {
  if (!isPlainObject(rawSnake)) return rawSnake;
  const out = transformPlainObject(rawSnake);
  const defaultModel = rawDefaultModel(rawSnake);
  if (defaultModel !== undefined) {
    out['models'] = { [defaultModel]: '' };
  }
  return out;
}

function keepsRawDefaultModel(section: SecondaryModelConfig, rawSnake: unknown): boolean {
  if (!isPlainObject(rawSnake)) return false;
  const defaultModel = rawDefaultModel(rawSnake);
  if (defaultModel === undefined) return false;
  if (rawSnake['follow_main'] !== undefined || rawSnake['rule'] !== undefined) return false;
  if (
    section.followMain === true ||
    (section.providers !== undefined && section.providers.length > 0) ||
    (section.rule !== undefined && section.rule.trim().length > 0)
  ) {
    return false;
  }
  const entries = Object.entries(section.models ?? {});
  return entries.length === 1 && entries[0]![0] === defaultModel && entries[0]![1] === '';
}

function hasConfiguredSecondaryModelKeys(section: SecondaryModelConfig): boolean {
  return (
    section.followMain === true ||
    hasSecondaryModelPool(section) ||
    (section.rule !== undefined && section.rule.trim().length > 0)
  );
}

export function secondaryModelToToml(
  value: unknown,
  rawSnake: unknown,
  options?: { readonly dropRemovedKeys?: boolean },
): unknown {
  if (!isPlainObject(value)) return value;
  const section = value as SecondaryModelConfig;
  if (options?.dropRemovedKeys !== true && keepsRawDefaultModel(section, rawSnake)) {
    return cloneRecord(rawSnake);
  }
  const out = cloneRecord(rawSnake);
  for (const key of KNOWN_SECONDARY_MODEL_TOML_KEYS) {
    delete out[key];
  }
  if (options?.dropRemovedKeys === true || hasConfiguredSecondaryModelKeys(section)) {
    for (const key of REMOVED_SECONDARY_MODEL_TOML_KEYS) {
      delete out[key];
    }
  }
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
    if (Object.keys(models).length > 0) out['models'] = models;
  }
  return out;
}
