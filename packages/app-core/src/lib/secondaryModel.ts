import type { AppConfig, SecondaryModelEntry } from '../api/types';

export type SecondaryModelConfig = NonNullable<AppConfig['secondaryModel']>;

export function readSecondaryModelEntry(
  entry: SecondaryModelEntry | undefined,
): { description: string; effort: string } {
  if (typeof entry === 'string') return { description: entry, effort: '' };
  if (entry !== undefined) {
    return {
      description: entry.description ?? '',
      effort: entry.effort ?? '',
    };
  }
  return { description: '', effort: '' };
}

export function serializeSecondaryModelEntry(entry: {
  description?: string;
  effort?: string;
}): SecondaryModelEntry {
  const description = entry.description ?? '';
  const effort = entry.effort ?? '';
  if (!effort) return description;
  return description.length > 0 ? { description, effort } : { effort };
}

export function buildSecondaryModelPatch(
  current: AppConfig['secondaryModel'],
  choice: { model: string; effort?: string },
): SecondaryModelConfig {
  const patch: SecondaryModelConfig = { defaultModel: choice.model };
  const effort = choice.effort ?? '';
  const models = current?.models;
  const listed = models !== undefined && Object.hasOwn(models, choice.model);
  const existing = readSecondaryModelEntry(listed ? models[choice.model] : undefined);
  if (listed && existing.effort === effort) return patch;
  if (models === undefined && !effort) return patch;
  patch.models = {
    ...models,
    [choice.model]: serializeSecondaryModelEntry({ description: existing.description, effort }),
  };
  return patch;
}
