import type { AppConfig, SecondaryModelConfigPatch, SecondaryModelEntry } from '../api/types';

export type SecondaryModelConfig = NonNullable<AppConfig['secondaryModel']>;

export interface SecondaryModelProviderGroup {
  provider: string;
  options: ReadonlyArray<{ id: string }>;
}

export interface SecondaryModelSelectionItem {
  alias: string;
  description: string;
  effort: string;
  providerLocked?: boolean;
}

export interface SecondaryModelSelection {
  followMain: boolean;
  allProviders: string[];
  items: SecondaryModelSelectionItem[];
  rule: string;
}

export function normalizeSecondaryModelDescription(raw: string): string {
  return raw.replaceAll(/\s*\r?\n\s*/g, ' ').trim();
}

export function readSecondaryModelSelection(
  config: AppConfig['secondaryModel'],
  groups: readonly SecondaryModelProviderGroup[] = [],
): SecondaryModelSelection {
  const allProviders = [...new Set(config?.providers ?? [])];
  if (!config) return { followMain: true, allProviders, items: [], rule: '' };
  const listed: SecondaryModelSelectionItem[] = Object.entries(config.models ?? {}).map(
    ([alias, raw]) => ({ alias, ...readSecondaryModelEntry(raw) }),
  );
  const lone = config.defaultModel ?? (config.models === undefined ? config.model : undefined);
  if (lone !== undefined && !listed.some((item) => item.alias === lone)) {
    listed.push({ alias: lone, description: '', effort: '' });
  }
  const items = arrangeProviderModels(listed, groups, allProviders);
  return {
    followMain: (items.length === 0 && allProviders.length === 0) || config.followMain === true,
    allProviders,
    items,
    rule: config.rule ?? '',
  };
}

export function arrangeProviderModels(
  items: readonly SecondaryModelSelectionItem[],
  groups: readonly SecondaryModelProviderGroup[],
  allProviders: readonly string[],
): SecondaryModelSelectionItem[] {
  const providers = new Set(allProviders);
  const byAlias = new Map(items.map((item) => [item.alias, item]));
  const grouped = new Map<string, SecondaryModelSelectionItem>();
  for (const group of groups) {
    const locked = providers.has(group.provider);
    for (const { id } of group.options) {
      const item = byAlias.get(id);
      if (locked) {
        grouped.set(id, {
          ...(item ?? { alias: id, description: '', effort: '' }),
          providerLocked: true,
        });
      } else if (item !== undefined && !item.providerLocked) {
        grouped.set(id, item);
      }
    }
  }
  return [
    ...grouped.values(),
    ...items.filter((item) => !item.providerLocked && !grouped.has(item.alias)),
  ];
}

export function buildSecondaryModelConfig(selection: {
  followMain: boolean;
  allProviders?: readonly string[];
  items: ReadonlyArray<{
    alias: string;
    description?: string;
    effort?: string;
    providerLocked?: boolean;
  }>;
  rule?: string;
}): SecondaryModelConfig | null {
  const allProviders = [...new Set(selection.allProviders ?? [])];
  const rule = selection.rule?.trim();
  if (selection.items.length === 0 && allProviders.length === 0 && !rule) return null;
  const config: SecondaryModelConfig = {};
  const models: Record<string, SecondaryModelEntry> = {};
  for (const item of selection.items) {
    const entry = serializeSecondaryModelEntry(item);
    if (item.providerLocked === true && entry === '') continue;
    models[item.alias] = entry;
  }
  if (selection.followMain) config.followMain = true;
  if (allProviders.length > 0) config.providers = allProviders;
  if (Object.keys(models).length > 0) config.models = models;
  if (rule) config.rule = rule;
  return config;
}

function readSecondaryModelEntry(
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

function scalarPatch<T>(next: T | undefined, current: T | undefined): T | null | undefined {
  if (next !== undefined) return next;
  return current === undefined ? undefined : null;
}

export function toSecondaryModelConfigPatch(
  current: AppConfig['secondaryModel'],
  next: AppConfig['secondaryModel'],
): SecondaryModelConfigPatch | null {
  if (!next) return null;
  const patch: SecondaryModelConfigPatch = {
    model: scalarPatch(next.model, current?.model),
    defaultModel: scalarPatch(next.defaultModel, current?.defaultModel),
    followMain: scalarPatch(next.followMain, current?.followMain),
    providers: scalarPatch(next.providers, current?.providers),
    rule: scalarPatch(next.rule, current?.rule),
  };
  if (next.models !== undefined) {
    const models: Record<string, SecondaryModelEntry | null> = { ...next.models };
    for (const alias of Object.keys(current?.models ?? {})) {
      if (!Object.hasOwn(next.models, alias)) models[alias] = null;
    }
    patch.models = models;
  } else if (current?.models !== undefined) {
    patch.models = null;
  }
  return patch;
}
