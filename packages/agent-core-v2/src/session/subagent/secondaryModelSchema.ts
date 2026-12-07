import { z } from 'zod';

import { cloneRecord, isPlainObject, setDefined } from '#/app/config/toml';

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
});

export type SecondaryModelConfig = z.infer<typeof SecondaryModelConfigSchema>;

export function serializeSecondaryModelEntry(entry: SecondaryModelEntry): SecondaryModelEntry {
  if (typeof entry === 'string') return entry;
  const description = entry.description ?? '';
  const effort = entry.effort !== undefined && entry.effort.length > 0 ? entry.effort : undefined;
  if (effort === undefined) return description;
  return description.length > 0 ? { description, effort } : { effort };
}

export const SECONDARY_MODEL_INLINE_ENTRY_TABLES = ['models'] as const;

const KNOWN_SECONDARY_MODEL_TOML_KEYS = ['default_model', 'model', 'models'] as const;

export function secondaryModelToToml(value: unknown, rawSnake: unknown): unknown {
  if (!isPlainObject(value)) return value;
  const section = value as SecondaryModelConfig;
  const out = cloneRecord(rawSnake);
  for (const key of KNOWN_SECONDARY_MODEL_TOML_KEYS) {
    delete out[key];
  }
  setDefined(out, 'default_model', section.defaultModel);
  setDefined(out, 'model', section.model);
  if (section.models !== undefined) {
    const models: Record<string, SecondaryModelEntry> = {};
    for (const [alias, entry] of Object.entries(section.models)) {
      models[alias] = serializeSecondaryModelEntry(entry);
    }
    out['models'] = models;
  }
  return out;
}
