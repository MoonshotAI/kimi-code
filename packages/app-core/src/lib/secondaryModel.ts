import type { AppConfig, SecondaryModelConfigPatch, SecondaryModelEntry } from '../api/types';

export type SecondaryModelConfig = NonNullable<AppConfig['secondaryModel']>;

export interface SecondaryModelSelectionItem {
  alias: string;
  description: string;
  effort: string;
}

export interface SecondaryModelSelection {
  followMain: boolean;
  items: SecondaryModelSelectionItem[];
  rule: string;
  defaultEffort: string;
}

export function readSecondaryModelSelection(
  config: AppConfig['secondaryModel'],
): SecondaryModelSelection {
  if (!config) return { followMain: true, items: [], rule: '', defaultEffort: '' };
  const items = Object.entries(config.models ?? {}).map(([alias, raw]) => ({
    alias,
    ...readSecondaryModelEntry(raw),
  }));
  const lone = config.defaultModel ?? (config.models === undefined ? config.model : undefined);
  if (lone !== undefined) {
    const index = items.findIndex((item) => item.alias === lone);
    if (index > 0) {
      const [item] = items.splice(index, 1);
      items.unshift(item!);
    } else if (index === -1) {
      items.unshift({ alias: lone, description: '', effort: '' });
    }
  }
  return {
    followMain: items.length === 0 || config.followMain === true,
    items,
    rule: config.rule ?? '',
    defaultEffort: config.defaultEffort ?? '',
  };
}

export function buildSecondaryModelConfig(selection: {
  followMain: boolean;
  items: ReadonlyArray<{ alias: string; description?: string; effort?: string }>;
  rule?: string;
  defaultEffort?: string;
}): SecondaryModelConfig | null {
  if (selection.items.length === 0) return null;
  const config: SecondaryModelConfig = {};
  if (selection.followMain) {
    config.followMain = true;
  } else {
    config.defaultModel = selection.items[0]!.alias;
  }
  if (selection.defaultEffort) config.defaultEffort = selection.defaultEffort;
  const models: Record<string, SecondaryModelEntry> = {};
  for (const item of selection.items) {
    models[item.alias] = serializeSecondaryModelEntry(item);
  }
  config.models = models;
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
    defaultEffort: scalarPatch(next.defaultEffort, current?.defaultEffort),
    followMain: scalarPatch(next.followMain, current?.followMain),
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
