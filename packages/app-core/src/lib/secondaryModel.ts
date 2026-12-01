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
  allModels: boolean;
}

export function readSecondaryModelSelection(
  config: AppConfig['secondaryModel'],
): SecondaryModelSelection {
  if (!config) {
    return { followMain: true, items: [], rule: '', defaultEffort: '', allModels: false };
  }
  const defaultEffort = config.defaultEffort ?? '';
  const allModels = config.allModels === true;
  const rule = config.rule ?? '';
  if (config.models !== undefined) {
    const items = Object.entries(config.models).map(([alias, raw]) => ({
      alias,
      ...readSecondaryModelEntry(raw),
    }));
    const defaultModel = config.defaultModel;
    if (defaultModel !== undefined) {
      const index = items.findIndex((item) => item.alias === defaultModel);
      if (index > 0) {
        const [item] = items.splice(index, 1);
        items.unshift(item!);
      } else if (index === -1) {
        items.unshift({ alias: defaultModel, description: '', effort: '' });
      }
    }
    return { followMain: defaultModel === undefined, items, rule, defaultEffort, allModels };
  }
  const loneModel = config.defaultModel ?? config.model;
  if (loneModel !== undefined) {
    return {
      followMain: false,
      items: [{ alias: loneModel, description: '', effort: '' }],
      rule,
      defaultEffort,
      allModels,
    };
  }
  return { followMain: true, items: [], rule, defaultEffort, allModels };
}

export function buildSecondaryModelConfig(selection: {
  followMain: boolean;
  items: ReadonlyArray<{ alias: string; description?: string; effort?: string }>;
  rule?: string;
  defaultEffort?: string;
  allModels?: boolean;
}): SecondaryModelConfig | null {
  if (selection.items.length === 0 && selection.allModels !== true) return null;
  const config: SecondaryModelConfig = {};
  if (!selection.followMain && selection.items.length > 0) {
    config.defaultModel = selection.items[0]!.alias;
  }
  if (selection.allModels === true) {
    config.allModels = true;
  } else if (selection.defaultEffort) {
    config.defaultEffort = selection.defaultEffort;
  }
  if (selection.items.length > 0) {
    const models: Record<string, SecondaryModelEntry> = {};
    for (const item of selection.items) {
      models[item.alias] = serializeSecondaryModelEntry(item);
    }
    config.models = models;
  }
  const rule = selection.rule?.trim();
  if (rule) config.rule = rule;
  return Object.keys(config).length > 0 ? config : null;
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
    allModels: scalarPatch(next.allModels, current?.allModels),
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
