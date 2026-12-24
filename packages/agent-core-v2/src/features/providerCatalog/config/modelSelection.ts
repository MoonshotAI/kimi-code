import { KIMI_CODE_PROVIDER_NAME, type ManagedKimiRuntimeAuth } from '@moonshot-ai/kimi-code-account';
import { isPlainObject } from '#/app/config/configPure';
import {
  applyManagedKimiCodeConfig,
  KIMI_CODE_PLATFORM_ID,
  type ManagedKimiCodeModelInfo,
  type ManagedKimiConfigShape,
  type ManagedKimiModelAlias,
} from './managedModels';

export function reconcileManagedModels(
  config: ManagedKimiConfigShape,
  models: readonly ManagedKimiCodeModelInfo[],
  auth: ManagedKimiRuntimeAuth,
) {
  const next = structuredClone(config);
  applyManagedKimiCodeConfig(next, {
    models,
    baseUrl: auth.baseUrl,
    oauthKey: auth.oauthRef.key,
    oauthHost: auth.oauthRef.oauthHost,
    preserveDefaultModel: true,
  });
  const refreshedAliasKeys = reconcileProviderAliases(
    config,
    next,
    KIMI_CODE_PROVIDER_NAME,
    `${KIMI_CODE_PLATFORM_ID}/`,
  );
  restoreDefaultSelection(next, config.defaultModel, config.thinking?.enabled);
  clampDanglingDefault(next);
  return { next, refreshedAliasKeys };
}

export function readModel(
  config: ManagedKimiConfigShape,
  alias: string,
): ManagedKimiModelAlias | undefined {
  const model = config.models?.[alias];
  if (model === undefined) return undefined;
  return model as ManagedKimiModelAlias;
}

export function collectModelIdsForAliases(
  config: ManagedKimiConfigShape,
  aliasKeys: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>();
  for (const aliasKey of aliasKeys) {
    const alias = readModel(config, aliasKey);
    if (alias !== undefined && alias.model.length > 0) {
      ids.add(alias.model);
    }
  }
  return ids;
}

export function providerAliasKeys(config: ManagedKimiConfigShape, providerId: string): Set<string> {
  const keys = new Set<string>();
  for (const [alias, raw] of Object.entries(config.models ?? {})) {
    if ((raw as ManagedKimiModelAlias).provider === providerId) keys.add(alias);
  }
  return keys;
}

function generatedProviderAliasKeys(
  config: ManagedKimiConfigShape,
  providerId: string,
  aliasPrefix: string,
): Set<string> {
  const keys = new Set<string>();
  for (const [alias, raw] of Object.entries(config.models ?? {})) {
    const model = raw as ManagedKimiModelAlias;
    if (model.provider === providerId && alias.startsWith(aliasPrefix)) {
      keys.add(alias);
    }
  }
  return keys;
}

export function countModelChanges(
  previous: ManagedKimiConfigShape,
  next: ManagedKimiConfigShape,
  aliasKeys: ReadonlySet<string>,
): { added: number; removed: number } {
  const oldIds = collectModelIdsForAliases(previous, aliasKeys);
  const newIds = collectModelIdsForAliases(next, aliasKeys);
  let added = 0;
  for (const id of newIds) {
    if (!oldIds.has(id)) added++;
  }
  let removed = 0;
  for (const id of oldIds) {
    if (!newIds.has(id)) removed++;
  }
  return { added, removed };
}

interface ProviderModelSnapshot {
  readonly alias: string;
  readonly model: ManagedKimiModelAlias;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, sortKeysDeep(value[key])]),
  );
}

function providerModelSnapshot(
  config: ManagedKimiConfigShape,
  providerId: string,
  aliasKeys: ReadonlySet<string>,
  keyOrder: 'source' | 'sorted',
): string {
  const snapshots: ProviderModelSnapshot[] = [];
  for (const alias of aliasKeys) {
    const model = readModel(config, alias);
    if (model === undefined || model.provider !== providerId) continue;
    snapshots.push({
      alias,
      model: {
        ...model,
        capabilities: model.capabilities === undefined ? undefined : model.capabilities.toSorted(),
      },
    });
  }
  snapshots.sort((a, b) => a.alias.localeCompare(b.alias));
  const snapshot = { defaultModel: config.defaultModel ?? null, models: snapshots };
  return JSON.stringify(keyOrder === 'sorted' ? sortKeysDeep(snapshot) : snapshot);
}

export function providerModelsEqual(
  config: ManagedKimiConfigShape,
  nextConfig: ManagedKimiConfigShape,
  providerId: string,
  aliasKeys: ReadonlySet<string>,
  keyOrder: 'source' | 'sorted',
): boolean {
  return (
    providerModelSnapshot(config, providerId, aliasKeys, keyOrder) ===
    providerModelSnapshot(nextConfig, providerId, aliasKeys, keyOrder)
  );
}

function providerConfigSnapshot(config: ManagedKimiConfigShape, providerId: string): string {
  return JSON.stringify(sortKeysDeep(config.providers[providerId] ?? null));
}

export function providerConfigEqual(
  config: ManagedKimiConfigShape,
  nextConfig: ManagedKimiConfigShape,
  providerId: string,
): boolean {
  return providerConfigSnapshot(config, providerId) === providerConfigSnapshot(nextConfig, providerId);
}

export function providerRefreshAliasKeys(
  config: ManagedKimiConfigShape,
  next: ManagedKimiConfigShape,
  providerId: string,
  aliasPrefix: string,
): Set<string> {
  const keys = generatedProviderAliasKeys(config, providerId, aliasPrefix);
  for (const key of providerAliasKeys(next, providerId)) keys.add(key);
  return keys;
}

export function reconcileProviderAliases(
  config: ManagedKimiConfigShape,
  next: ManagedKimiConfigShape,
  providerId: string,
  aliasPrefix: string,
): Set<string> {
  const keys = providerRefreshAliasKeys(config, next, providerId, aliasPrefix);
  const preserved: Record<string, ManagedKimiModelAlias> = {};
  for (const [alias, raw] of Object.entries(config.models ?? {})) {
    const model = raw as ManagedKimiModelAlias;
    if (model.provider !== providerId || keys.has(alias)) continue;
    preserved[alias] = structuredClone(model);
  }
  if (Object.keys(preserved).length > 0) next.models = { ...next.models, ...preserved };
  return keys;
}

export function restoreDefaultSelection(
  config: ManagedKimiConfigShape,
  defaultModel: string | undefined,
  defaultEnabled: boolean | undefined,
): void {
  if (defaultModel === undefined || readModel(config, defaultModel) === undefined) return;
  config.defaultModel = defaultModel;
  const capabilities = readModel(config, defaultModel)?.capabilities ?? [];
  const enabled = capabilities.includes('always_thinking') ? true : defaultEnabled;
  if (enabled !== undefined) {
    config.thinking = { ...config.thinking, enabled };
  }
}

export function clampDanglingDefault(config: ManagedKimiConfigShape): void {
  if (config.defaultModel !== undefined && readModel(config, config.defaultModel) === undefined) {
    config.defaultModel = undefined;
    config.thinking = undefined;
  }
}
