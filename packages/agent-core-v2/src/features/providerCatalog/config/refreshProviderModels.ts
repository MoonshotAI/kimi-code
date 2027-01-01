import { errorStatusCode } from '@moonshot-ai/core/llm/protocol/errors';
import {
  KIMI_CODE_PROVIDER_NAME,
  resolveKimiCodeRuntimeAuth,
  type ManagedKimiOAuthRef,
  isManagedKimiCodeBaseUrl,
} from '@moonshot-ai/kimi-code-account';
import { isOAuthCatalogVendor } from '#/features/providerCatalog/catalog/provider/provider-definition';
import {
  applyCustomRegistryProvider,
  declaredUpgradeTarget,
  fetchCustomRegistry,
  isReservedProviderId,
  oauthManagedProviderMessage,
  providerRegistryIdOf,
  removeCustomRegistryProvider,
  reservedProviderIdMessage,
  resolveProviderRegistryApiKey,
} from './custom-registry';
import {
  applyManagedApiKeyProviderModels,
  fetchManagedKimiCodeModels,
  KIMI_CODE_PLATFORM_ID,
  type ManagedKimiConfigShape,
  type ManagedKimiModelAlias,
} from './managedModels';
import {
  applyOpenPlatformConfig,
  fetchOpenPlatformModels,
  filterModelsByPrefix,
  getOpenPlatformById,
  isOpenPlatformId,
} from './open-platform';
import {
  defaultApiKeyCommandStore,
  type ApiKeyCommand,
  type ApiKeyCommandStore,
} from '#/features/providerCatalog/config/api-key-command';
import {
  declaredProviderCredential,
  apiKeyEnvMissingMessage,
  credentialConflictMessage,
  nonEmptyString,
  type DeclaredProviderCredential,
} from './provider-credential';
import { isPlainObject as isRecord } from '#/app/config/configPure';

import {
  clampDanglingDefault,
  collectModelIdsForAliases,
  countModelChanges,
  providerAliasKeys,
  providerConfigEqual,
  providerModelsEqual,
  providerRefreshAliasKeys,
  readModel,
  reconcileManagedModels,
  reconcileProviderAliases,
  restoreDefaultSelection,
} from './modelSelection';

export interface RefreshProviderHost {
  getConfig(): Promise<ManagedKimiConfigShape>;
  removeProvider(providerId: string): Promise<ManagedKimiConfigShape>;
  setConfig(patch: ManagedKimiConfigShape): Promise<ManagedKimiConfigShape>;
  resolveOAuthToken(providerName: string, oauthRef?: ManagedKimiOAuthRef): Promise<string>;
  onDefaultRetired?(retired: RetiredDefaultModel): void;
  readonly userAgent?: string;
  readonly staticProviderIds?: ReadonlySet<string>;
}

export interface ProviderChange {
  readonly providerId: string;
  readonly providerName: string;
  readonly added: number;
  readonly removed: number;
}

export interface RefreshResult {
  readonly changed: readonly ProviderChange[];
  readonly unchanged: readonly string[];
  readonly failed: ReadonlyArray<{ readonly provider: string; readonly reason: string }>;
  readonly retiredDefault?: RetiredDefaultModel;
}

export interface RetiredDefaultModel {
  readonly from: string;
  readonly to: string;
  readonly fromModel: ManagedKimiModelAlias;
}

export type RefreshProviderScope = 'all' | 'oauth';

export interface RefreshProviderOptions {
  readonly scope?: RefreshProviderScope;
  readonly providerId?: string;
}

interface ProviderView {
  readonly type?: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly apiKeyEnv?: unknown;
  readonly apiKeyCommand?: unknown;
  readonly oauth?: ManagedKimiOAuthRef;
  readonly registry?: unknown;
  readonly env?: unknown;
}

export interface ProviderCredentialResolution {
  readonly declared: DeclaredProviderCredential;
  readonly apiKey: string | undefined;
}

async function resolveProviderApiKey(
  provider: ProviderView,
  providerName: string,
  commandStore: ApiKeyCommandStore,
): Promise<ProviderCredentialResolution> {
  const declared = declaredProviderCredential(provider, providerName);
  if (declared.kind === 'conflict') {
    throw new Error(declared.message);
  }
  if (declared.kind === 'inline') {
    return { declared, apiKey: declared.apiKey };
  }
  if (declared.kind === 'env') {
    const value = nonEmptyString(process.env[declared.apiKeyEnv]);
    if (value === undefined) {
      throw new Error(apiKeyEnvMissingMessage(providerName, declared.apiKeyEnv));
    }
    return { declared, apiKey: value };
  }
  if (declared.kind === 'command') {
    const credential = await commandStore.resolve(declared.apiKeyCommand, { providerName });
    return { declared, apiKey: credential.apiKey };
  }
  if (isRecord(provider.env)) {
    const fromEnv = nonEmptyString(provider.env['KIMI_API_KEY']);
    if (fromEnv !== undefined) {
      if (provider.oauth !== undefined) {
        throw new Error(credentialConflictMessage('Provider', providerName, 'apiKey', 'oauth'));
      }
      return { declared, apiKey: fromEnv };
    }
  }
  return { declared, apiKey: undefined };
}

async function fetchWithCommandRetry<T>(
  resolution: ProviderCredentialResolution,
  providerName: string,
  commandStore: ApiKeyCommandStore,
  fetchModels: (apiKey: string) => Promise<T>,
): Promise<T> {
  const apiKey = resolution.apiKey;
  if (apiKey === undefined) {
    throw new Error(`Provider "${providerName}" has no API key.`);
  }
  try {
    return await fetchModels(apiKey);
  } catch (error) {
    const { declared } = resolution;
    if (declared.kind !== 'command' || errorStatusCode(error) !== 401) throw error;
    const refreshed = await commandStore.refresh(declared.apiKeyCommand, { providerName });
    return fetchModels(refreshed.apiKey);
  }
}

function credentialForPersist(
  resolution: ProviderCredentialResolution,
  apiKey: string,
): { readonly apiKey: string } | { readonly apiKeyEnv: string } | { readonly apiKeyCommand: ApiKeyCommand } {
  const { declared } = resolution;
  if (declared.kind === 'command') return { apiKeyCommand: declared.apiKeyCommand };
  if (declared.kind === 'env') return { apiKeyEnv: declared.apiKeyEnv };
  return { apiKey };
}

function readProvider(
  config: ManagedKimiConfigShape,
  providerId: string,
): ProviderView | undefined {
  const provider = config.providers[providerId];
  if (provider === undefined) return undefined;
  return provider as ProviderView;
}

async function rebaseSelectionAfterFetch(
  host: RefreshProviderHost,
  config: ManagedKimiConfigShape,
): Promise<ManagedKimiConfigShape> {
  const fresh = await host.getConfig();
  return { ...config, defaultModel: fresh.defaultModel, thinking: fresh.thinking };
}

function followRetiredDefault(
  previous: ManagedKimiConfigShape,
  next: ManagedKimiConfigShape,
): RefreshResult['retiredDefault'] {
  const from = previous.defaultModel;
  if (from === undefined || readModel(next, from) !== undefined) return undefined;
  const fromModel = readModel(previous, from);
  const to = declaredUpgradeTarget(previous, from);
  if (fromModel === undefined || to === undefined || readModel(next, to) === undefined) {
    return undefined;
  }
  restoreDefaultSelection(next, to, previous.thinking?.enabled);
  return { from, to, fromModel };
}

function clearDefaultThinkingWhenDefaultRemoved(
  config: ManagedKimiConfigShape,
  previousDefaultModel: string | undefined,
): void {
  if (previousDefaultModel !== undefined && config.defaultModel === undefined) {
    config.thinking = undefined;
  }
}

function pickDefaultModel(
  config: ManagedKimiConfigShape,
  providerId: string,
  models: Array<{ id: string }>,
): string {
  const firstModel = models[0];
  if (firstModel === undefined) return '';

  const existingDefault = config.defaultModel;
  if (existingDefault !== undefined) {
    const alias = readModel(config, existingDefault);
    if (alias !== undefined && alias.provider === providerId) {
      const stillAvailable = models.find((m) => m.id === alias.model);
      if (stillAvailable !== undefined) {
        return stillAvailable.id;
      }
    }
  }
  return firstModel.id;
}

export async function refreshProviderModels(
  host: RefreshProviderHost,
  options: RefreshProviderOptions = {},
  commandStore: ApiKeyCommandStore = defaultApiKeyCommandStore(),
): Promise<RefreshResult> {
  const changed: ProviderChange[] = [];
  const unchanged: string[] = [];
  const failed: Array<{ provider: string; reason: string }> = [];
  let retiredDefault: RefreshResult['retiredDefault'];
  const scope = options.scope ?? 'all';
  const targetId = options.providerId;

  let config = await host.getConfig();

  async function persistProvider(
    providerId: string,
    providerName: string,
    next: ManagedKimiConfigShape,
    refreshedAliasKeys: ReadonlySet<string>,
    selection?: Pick<ManagedKimiConfigShape, 'defaultProvider'>,
  ): Promise<void> {
    clearDefaultThinkingWhenDefaultRemoved(next, config.defaultModel);
    if (providerModelsEqual(config, next, providerId, refreshedAliasKeys, 'sorted')) {
      unchanged.push(providerId);
      return;
    }
    const { added, removed } = countModelChanges(config, next, refreshedAliasKeys);
    await host.removeProvider(providerId);
    config = await host.setConfig({
      providers: next.providers,
      models: next.models,
      defaultModel: next.defaultModel,
      thinking: next.thinking,
      ...selection,
    });
    changed.push({ providerId, providerName, added, removed });
  }

  const managedProvider = readProvider(config, KIMI_CODE_PROVIDER_NAME);
  const managedWanted = targetId === undefined || targetId === KIMI_CODE_PROVIDER_NAME;
  if (
    managedWanted &&
    managedProvider !== undefined &&
    isOAuthCatalogVendor(managedProvider.type) &&
    managedProvider.oauth !== undefined
  ) {
    try {
      const declared = declaredProviderCredential(managedProvider, KIMI_CODE_PROVIDER_NAME);
      if (declared.kind === 'conflict') {
        throw new Error(declared.message);
      }
      const auth = resolveKimiCodeRuntimeAuth({
        configuredBaseUrl: managedProvider.baseUrl,
        configuredOAuthRef: managedProvider.oauth,
      });
      const accessToken = await host.resolveOAuthToken(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
      const models = await fetchManagedKimiCodeModels({
        accessToken,
        baseUrl: auth.baseUrl,
      });
      if (models.length > 0) {
        config = await rebaseSelectionAfterFetch(host, config);
        const { next, refreshedAliasKeys } = reconcileManagedModels(config, models, auth);
        await persistProvider(KIMI_CODE_PROVIDER_NAME, 'Kimi Code', next, refreshedAliasKeys);
      }
    } catch (error) {
      failed.push({
        provider: KIMI_CODE_PROVIDER_NAME,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (scope === 'oauth') {
    return { changed, unchanged, failed };
  }

  const openPlatformIds = Object.keys(config.providers).filter((id) => {
    if (!isOpenPlatformId(id)) return false;
    const provider = readProvider(config, id);
    return provider !== undefined && providerRegistryIdOf(provider) === undefined;
  });
  for (const providerId of openPlatformIds) {
    if (targetId !== undefined && targetId !== providerId) continue;
    const platform = getOpenPlatformById(providerId);
    if (platform === undefined) continue;

    const providerConfig = readProvider(config, providerId);
    if (providerConfig === undefined) continue;

    try {
      const resolution = await resolveProviderApiKey(providerConfig, providerId, commandStore);
      if (resolution.apiKey === undefined) continue;
      let models = await fetchWithCommandRetry(
        resolution,
        providerId,
        commandStore,
        (apiKey) => fetchOpenPlatformModels(platform, apiKey),
      );
      models = filterModelsByPrefix(models, platform);
      if (models.length === 0) continue;

      config = await rebaseSelectionAfterFetch(host, config);
      const selectedModelId = pickDefaultModel(config, providerId, models);
      const selectedModel = models.find((m) => m.id === selectedModelId);
      if (selectedModel === undefined) continue;
      const next = structuredClone(config);
      applyOpenPlatformConfig(next, {
        platform,
        models,
        selectedModel,
        thinking: false,
        credential: credentialForPersist(resolution, resolution.apiKey),
      });
      const refreshedAliasKeys = reconcileProviderAliases(config, next, providerId, `${providerId}/`);
      restoreDefaultSelection(next, config.defaultModel, config.thinking?.enabled);
      clampDanglingDefault(next);
      await persistProvider(providerId, platform.name, next, refreshedAliasKeys);
    } catch (error) {
      failed.push({
        provider: providerId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const providerId of Object.keys(config.providers)) {
    if (isOpenPlatformId(providerId)) continue;
    if (targetId !== undefined && targetId !== providerId) continue;
    const provider = readProvider(config, providerId);
    if (provider === undefined) continue;
    if (!isOAuthCatalogVendor(provider.type)) continue;
    if (providerRegistryIdOf(provider) !== undefined) continue;
    const earlyDeclared = declaredProviderCredential(provider, providerId);
    if (earlyDeclared.kind === 'conflict') {
      if (providerId !== KIMI_CODE_PROVIDER_NAME || provider.oauth === undefined) {
        failed.push({ provider: providerId, reason: earlyDeclared.message });
      }
      continue;
    }
    if (provider.oauth !== undefined) continue;
    if (!isManagedKimiCodeBaseUrl(provider.baseUrl)) continue;

    try {
      const resolution = await resolveProviderApiKey(provider, providerId, commandStore);
      if (resolution.apiKey === undefined) continue;
      const baseUrl = provider.baseUrl;
      const models = await fetchWithCommandRetry(resolution, providerId, commandStore, (apiKey) =>
        fetchManagedKimiCodeModels({
          accessToken: apiKey,
          baseUrl,
          credentialKind: 'apiKey',
        }),
      );
      if (models.length === 0) continue;

      config = await rebaseSelectionAfterFetch(host, config);
      const aliasPrefix =
        providerId === KIMI_CODE_PROVIDER_NAME ? `${KIMI_CODE_PLATFORM_ID}/` : `${providerId}/`;
      const next = structuredClone(config);
      applyManagedApiKeyProviderModels(next, providerId, models, aliasPrefix);
      const refreshedAliasKeys = reconcileProviderAliases(config, next, providerId, aliasPrefix);
      restoreDefaultSelection(next, config.defaultModel, config.thinking?.enabled);
      clampDanglingDefault(next);
      await persistProvider(providerId, providerId, next, refreshedAliasKeys, {
        defaultProvider: next['defaultProvider'],
      });
    } catch (error) {
      failed.push({
        provider: providerId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const [registryId, registry] of Object.entries(config.providerRegistries ?? {})) {
    const providerIds = Object.keys(config.providers).filter((providerId) => {
      const provider = readProvider(config, providerId);
      return (
        provider !== undefined &&
        provider.oauth === undefined &&
        providerRegistryIdOf(provider) === registryId
      );
    });
    if (targetId !== undefined && !providerIds.includes(targetId)) continue;
    try {
      const url = registry.url;
      const entries = await fetchCustomRegistry(
        { url, apiKey: resolveProviderRegistryApiKey(registryId, registry) },
        { userAgent: host.userAgent },
      );
      if (Object.keys(entries).length === 0) {
        throw new Error(`Custom registry at ${url} contained no usable providers.`);
      }
      config = await rebaseSelectionAfterFetch(host, config);
      const next = structuredClone(config);
      const target = { id: registryId, registry };
      const changedProviders: ProviderChange[] = [];
      const providersToRemoveBeforeSet = new Set<string>();
      let hasUnreportedConfigChange = false;
      const remoteEntries = Object.values(entries);
      const remoteEntriesByProviderId = new Map(
        remoteEntries.map((entry) => [entry.id, entry]),
      );
      const providerIdsToSync = new Set(providerIds);
      if (targetId === undefined) {
        for (const entry of remoteEntries) {
          if (providerIdsToSync.has(entry.id)) continue;
          if (registry.exclude?.includes(entry.id) === true) continue;
          if (host.staticProviderIds?.has(entry.id) === true) continue;
          if (isReservedProviderId(entry.id)) {
            failed.push({ provider: entry.id, reason: reservedProviderIdMessage(entry.id) });
            continue;
          }
          const existing = readProvider(config, entry.id);
          if (existing?.oauth !== undefined) {
            failed.push({ provider: entry.id, reason: oauthManagedProviderMessage(entry.id) });
            continue;
          }
          if (existing !== undefined) {
            failed.push({
              provider: entry.id,
              reason: `Custom registry at ${url} lists provider "${entry.id}", which is already configured outside provider registry "${registryId}"; it was left unchanged.`,
            });
            continue;
          }
          providerIdsToSync.add(entry.id);
        }
      }

      for (const providerId of providerIdsToSync) {
        if (targetId !== undefined && providerId !== targetId) continue;
        const entry = remoteEntriesByProviderId.get(providerId);
        if (entry === undefined) {
          const oldIds = collectModelIdsForAliases(config, providerAliasKeys(config, providerId));
          removeCustomRegistryProvider(next, providerId);
          changedProviders.push({
            providerId,
            providerName: providerId,
            added: 0,
            removed: oldIds.size,
          });
          providersToRemoveBeforeSet.add(providerId);
          continue;
        }

        const existingProvider = readProvider(config, providerId);
        if (existingProvider !== undefined) {
          const declared = declaredProviderCredential(existingProvider, providerId, registry);
          if (declared.kind === 'conflict') {
            failed.push({ provider: providerId, reason: declared.message });
            continue;
          }
        }
        const existed = existingProvider !== undefined;
        try {
          applyCustomRegistryProvider(next, entry, target);
        } catch (error) {
          failed.push({
            provider: providerId,
            reason: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        const refreshedAliasKeys = existed
          ? reconcileProviderAliases(config, next, providerId, `${providerId}/`)
          : providerRefreshAliasKeys(config, next, providerId, `${providerId}/`);

        if (existed && providerModelsEqual(config, next, providerId, refreshedAliasKeys, 'sorted')) {
          unchanged.push(providerId);
          if (!providerConfigEqual(config, next, providerId)) {
            providersToRemoveBeforeSet.add(providerId);
            hasUnreportedConfigChange = true;
          }
        } else {
          const { added, removed } = countModelChanges(config, next, refreshedAliasKeys);
          changedProviders.push({
            providerId,
            providerName: entry.name || providerId,
            added,
            removed,
          });
          if (existed) providersToRemoveBeforeSet.add(providerId);
        }
      }

      if (changedProviders.length > 0 || hasUnreportedConfigChange) {
        restoreDefaultSelection(next, config.defaultModel, config.thinking?.enabled);
        const retired = followRetiredDefault(config, next);
        clampDanglingDefault(next);
        clearDefaultThinkingWhenDefaultRemoved(next, config.defaultModel);
        for (const providerId of providersToRemoveBeforeSet) {
          await host.removeProvider(providerId);
        }
        config = await host.setConfig({
          providers: next.providers,
          models: next.models,
          defaultModel: next.defaultModel,
          thinking: next.thinking,
        });
        changed.push(...changedProviders);
        if (retired !== undefined) {
          retiredDefault = retired;
          host.onDefaultRetired?.(retired);
        }
      }
    } catch (error) {
      const reportedIds = targetId !== undefined ? [targetId] : providerIds;
      for (const providerId of reportedIds) {
        failed.push({
          provider: providerId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return { changed, unchanged, failed, retiredDefault };
}
