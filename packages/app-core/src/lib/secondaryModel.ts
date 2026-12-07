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
  const items = arrangeProviderModels(listed, groups, allProviders);
  const lone = config.defaultModel ?? (config.models === undefined ? config.model : undefined);
  if (lone !== undefined && !items.some((item) => item.alias === lone)) {
    items.push({ alias: lone, description: '', effort: '' });
  }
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
  const providerAliases = groups
    .filter((group) => providers.has(group.provider))
    .flatMap((group) => group.options.map((option) => option.id));
  const locked = new Set(providerAliases);
  const byAlias = new Map(items.map((item) => [item.alias, item]));
  return [
    ...items.filter((item) => !item.providerLocked && !locked.has(item.alias)),
    ...providerAliases.map((alias) => ({
      ...(byAlias.get(alias) ?? { alias, description: '', effort: '' }),
      providerLocked: true,
    })),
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
  if (selection.items.length === 0 && allProviders.length === 0) return null;
  const config: SecondaryModelConfig = {};
  const models: Record<string, SecondaryModelEntry> = {};
  for (const item of selection.items) {
    const entry = serializeSecondaryModelEntry(item);
    if (item.providerLocked === true && entry === '') continue;
    models[item.alias] = entry;
  }
  if (selection.followMain) config.followMain = true;
  if (allProviders.length > 0) config.providers = allProviders;
  if (Object.keys(models).length > 0 || allProviders.length === 0) config.models = models;
  const rule = selection.rule?.trim();
  if (rule) config.rule = rule;
  return config;
}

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
