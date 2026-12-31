import type { Scope } from '#/_base/di/scope';
import { IConfigService } from '#/app/config/config';
import { isError2 } from '#/errors';
import { IOAuthService } from '#/features/auth/auth';
import type { ModelRecord, ModelsSection } from '#/features/providerCatalog/catalog/model/model';
import type {
  ProviderConfig,
  ProviderRegistriesSection,
  ProvidersSection,
} from '#/features/providerCatalog/catalog/provider/provider';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import {
  DEFAULT_MODEL_SECTION,
  DEFAULT_PROVIDER_SECTION,
  MODELS_SECTION,
  PROVIDER_REGISTRIES_SECTION,
  PROVIDERS_SECTION,
} from '#/features/providerCatalog/config/configSection';
import { syncProviderRegistryCredential } from '#/features/providerCatalog/config/custom-registry';
import { IProviderDiscoveryService } from '#/features/providerCatalog/config/discovery';
import { ModelsDevImportErrors } from '#/features/providerCatalog/config/errors';
import { IKosongConfigService } from '#/features/providerCatalog/config/kosongConfig';
import { IModelsDevImportService } from '#/features/providerCatalog/config/modelsDevImport';
import {
  apiKeyEnvMissingMessage,
  declaredProviderCredential,
  nonEmptyString,
  reconcileProviderCredentialUpdate,
} from '#/features/providerCatalog/config/provider-credential';

import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';
import {
  createProviderRequestSchema,
  fetchProviderModelsRequestSchema,
  replaceProviderRequestSchema,
  type CreateProviderRequest,
  type CreateProviderResponse,
  type FetchProviderModelsRequest,
  type FetchProviderModelsResponse,
  type GetCatalogProviderResponse,
  type GetProviderResponse,
  type ImportCatalogProviderResponse,
  type ImportCustomRegistryResponse,
  type ListCatalogProvidersResponse,
  type ListModelsResponse,
  type ListProvidersResponse,
  type ProviderCollectionActionBody,
  type RefreshProviderModelsResponse,
  type ReplaceProviderRequest,
  type ReplaceProviderResponse,
  type SetDefaultModelResponse,
} from '../protocol/rest-modelCatalog';
import { enqueueProviderWrite } from '../providers/providerWrites';
import { parseActionSuffix } from './actionSuffix';
import type { KapOperationContext } from './context';
import { parseOperationInput } from './input';

type ProviderContext = Pick<KapOperationContext, 'core'>;

async function loadCatalog(core: Scope): Promise<IProviderCatalogService> {
  await core.accessor.get(IConfigService).ready;
  return core.accessor.get(IProviderCatalogService);
}

async function loadConfig(core: Scope): Promise<IConfigService> {
  const config = core.accessor.get(IConfigService);
  await config.ready;
  await core.accessor.get(IKosongConfigService).ready;
  return config;
}

async function loadDiscovery(core: Scope): Promise<IProviderDiscoveryService> {
  await core.accessor.get(IConfigService).ready;
  return core.accessor.get(IProviderDiscoveryService);
}

async function loadOAuth(core: Scope): Promise<IOAuthService> {
  await core.accessor.get(IConfigService).ready;
  return core.accessor.get(IOAuthService);
}

function providerNotFound(providerId: string): KapError {
  return new KapError(ErrorCode.PROVIDER_NOT_FOUND, `provider ${providerId} does not exist`);
}

function oauthManaged(providerId: string): KapError {
  return new KapError(
    ErrorCode.PROVIDER_OAUTH_MANAGED,
    `provider ${providerId} is managed by OAuth login; use POST /oauth/logout instead`,
  );
}

function validationFailed(message: string): KapError {
  return new KapError(ErrorCode.VALIDATION_FAILED, message);
}

/** Reports an unknown provider or model in protocol terms; every other failure passes through as it is. */
async function reportingUnknownEntries<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isError2(error) && error.code === 'provider.not_found') {
      throw new KapError(ErrorCode.PROVIDER_NOT_FOUND, error.message);
    }
    if (isError2(error) && error.code === 'model.not_found') {
      throw new KapError(ErrorCode.MODEL_NOT_FOUND, error.message);
    }
    throw error;
  }
}

const MODELS_DEV_IMPORT_ERROR_CODES: Readonly<Record<string, ErrorCode>> = {
  [ModelsDevImportErrors.codes.CATALOG_UNAVAILABLE]: ErrorCode.CATALOG_UNAVAILABLE,
  [ModelsDevImportErrors.codes.CATALOG_ENTRY_NOT_FOUND]: ErrorCode.CATALOG_ENTRY_NOT_FOUND,
  [ModelsDevImportErrors.codes.CATALOG_IMPORT_INVALID]: ErrorCode.CATALOG_IMPORT_INVALID,
  [ModelsDevImportErrors.codes.REGISTRY_IMPORT_INVALID]: ErrorCode.REGISTRY_IMPORT_INVALID,
  [ModelsDevImportErrors.codes.PROVIDER_OAUTH_MANAGED]: ErrorCode.PROVIDER_OAUTH_MANAGED,
};

/** Reports a failure of the models.dev directory or of an import in protocol terms; every other failure passes through. */
async function reportingCatalogFailures<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const code = isError2(error) ? MODELS_DEV_IMPORT_ERROR_CODES[error.code] : undefined;
    if (code === undefined) throw error;
    throw new KapError(code, (error as Error).message);
  }
}

interface WritableProvider {
  readonly config: IConfigService;
  readonly providers: ProvidersSection;
  readonly target: NonNullable<ProvidersSection[string]>;
}

/** Runs one change to a provider the user may edit, after every provider change queued before it. */
function withWritableProvider<T>(
  core: Scope,
  providerId: string,
  write: (provider: WritableProvider) => Promise<T>,
): Promise<T> {
  return enqueueProviderWrite(async () => {
    const config = await loadConfig(core);
    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    const target = providers[providerId];
    if (target === undefined) throw providerNotFound(providerId);
    if (target.oauth !== undefined) throw oauthManaged(providerId);
    return write({ config, providers, target });
  });
}

async function seedDefaultModelWhenUnset(config: IConfigService, alias: string): Promise<void> {
  const current = config.inspect<string>(DEFAULT_MODEL_SECTION).userValue;
  if (current !== undefined && current.trim() !== '') return;
  await config.replace(DEFAULT_MODEL_SECTION, alias);
}

/** The configured model aliases. */
export async function listModels({ core }: ProviderContext): Promise<ListModelsResponse> {
  const items = await (await loadCatalog(core)).listModels();
  return { items: [...items] };
}

/** Makes a model alias the global default. `tail` is `<alias>:set_default`. */
export async function setDefaultModel(
  { core }: ProviderContext,
  { tail }: { readonly tail: string },
): Promise<SetDefaultModelResponse> {
  return reportingUnknownEntries(async () => {
    const parsed = parseActionSuffix({ tail, allowedActions: ['set_default'] as const, resourceLabel: 'model' });
    if (parsed.kind !== 'action') {
      throw validationFailed(parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`);
    }
    return (await loadCatalog(core)).setDefaultModel(parsed.id);
  });
}

/** The configured providers. Stored keys are never included. */
export async function listProviders({ core }: ProviderContext): Promise<ListProvidersResponse> {
  const items = await (await loadCatalog(core)).listProviders();
  return { items: [...items] };
}

/**
 * Creates a provider from its type, credentials and model list. When no
 * default model is configured at all, the new provider's default (or first)
 * model becomes it; an existing default is never changed.
 */
export async function createProvider(
  { core }: ProviderContext,
  input: CreateProviderRequest,
): Promise<CreateProviderResponse> {
  const body = parseOperationInput(createProviderRequestSchema, input);
  return enqueueProviderWrite(async () => {
    const config = await loadConfig(core);
    const { id } = body;
    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    if (providers[id] !== undefined) {
      throw new KapError(ErrorCode.PROVIDER_ALREADY_EXISTS, `provider ${id} already exists`);
    }

    const existingModels = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    const occupied = body.models
      .map((entry) => `${id}/${entry.model}`)
      .filter((aliasId) => existingModels[aliasId] !== undefined && existingModels[aliasId].provider !== id);
    if (occupied.length > 0) {
      throw validationFailed(`model alias key already owned by another provider: ${occupied.join(', ')}`);
    }

    const provider: ProviderConfig = { type: body.type };
    if (body.display_name !== undefined && body.display_name !== '') {
      provider.displayName = body.display_name;
    }
    const credential = reconcileProviderCredentialUpdate(
      {},
      { apiKey: body.api_key, apiKeyEnv: body.api_key_env },
      id,
    );
    if (!credential.ok) throw validationFailed(credential.message);
    if (credential.apiKey !== undefined) provider.apiKey = credential.apiKey;
    if (credential.apiKeyEnv !== undefined) provider.apiKeyEnv = credential.apiKeyEnv;
    if (body.base_url !== undefined) provider.baseUrl = body.base_url;
    if (body.default_model !== undefined) {
      provider.defaultModel = `${id}/${body.default_model}`;
    }
    await config.set(PROVIDERS_SECTION, { [id]: provider });

    const aliases: Record<string, ModelRecord> = {};
    for (const entry of body.models) {
      const alias: ModelRecord = {
        provider: id,
        model: entry.model,
        maxContextSize: entry.max_context_size,
      };
      if (entry.display_name !== undefined) alias.displayName = entry.display_name;
      if (entry.capabilities !== undefined) alias.capabilities = [...entry.capabilities];
      if (entry.protocol !== undefined) alias.protocol = entry.protocol;
      if (entry.max_output_size !== undefined) alias.maxOutputSize = entry.max_output_size;
      if (entry.support_efforts !== undefined) alias.supportEfforts = [...entry.support_efforts];
      if (entry.off_effort !== undefined) alias.offEffort = entry.off_effort;
      if (entry.adaptive_thinking !== undefined) alias.adaptiveThinking = entry.adaptive_thinking;
      aliases[`${id}/${entry.model}`] = alias;
    }
    await config.set(MODELS_SECTION, aliases);

    const firstModel = body.models[0];
    if (firstModel !== undefined) {
      await seedDefaultModelWhenUnset(config, provider.defaultModel ?? `${id}/${firstModel.model}`);
    }

    return core.accessor.get(IProviderCatalogService).getProvider(id);
  });
}

/**
 * Replaces a provider in one save: its type, endpoint, credentials and model
 * list. A provider that belongs to a provider registry only takes a new
 * credential, display name and default model; the rest comes from the registry.
 */
export async function replaceProvider(
  { core }: ProviderContext,
  { provider_id }: { readonly provider_id: string },
  input: ReplaceProviderRequest,
): Promise<ReplaceProviderResponse> {
  const body = parseOperationInput(replaceProviderRequestSchema, input);
  return withWritableProvider(core, provider_id, async ({ config, providers, target }) => {
    if (target.registry !== undefined) {
      const error = await replaceRegistryProvider(config, providers, provider_id, target, body);
      if (error !== undefined) throw validationFailed(error);
      return { provider: await core.accessor.get(IProviderCatalogService).getProvider(provider_id) };
    }

    const newId = body.new_id ?? provider_id;
    if (newId !== provider_id && providers[newId] !== undefined) {
      throw new KapError(ErrorCode.PROVIDER_ALREADY_EXISTS, `provider ${newId} already exists`);
    }

    const provider: ProviderConfig = { ...target, type: body.type };
    const credential = reconcileProviderCredentialUpdate(
      target,
      { apiKey: body.api_key, apiKeyEnv: body.api_key_env },
      provider_id,
    );
    if (!credential.ok) throw validationFailed(credential.message);
    provider.apiKey = credential.apiKey;
    provider.apiKeyEnv = credential.apiKeyEnv;
    provider.baseUrl = body.base_url;
    if (body.display_name !== undefined) {
      provider.displayName = body.display_name === '' ? undefined : body.display_name;
    }

    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    const ownedByModel = new Map(
      Object.entries(models)
        .filter(([, record]) => record.provider === provider_id && record.model !== undefined)
        .map(([aliasId, record]) => [record.model as string, { aliasId, record }] as const),
    );
    const renaming = newId !== provider_id;
    const aliasIdFor = (model: string): string =>
      renaming ? `${newId}/${model}` : ownedByModel.get(model)?.aliasId ?? `${newId}/${model}`;
    provider.defaultModel = body.default_model !== undefined ? aliasIdFor(body.default_model) : undefined;
    const nextProviders = Object.fromEntries(
      Object.entries(providers).map(([key, value]) => [key === provider_id ? newId : key, value]),
    );
    nextProviders[newId] = provider;

    const newAliasIds = body.models.map((entry) => aliasIdFor(entry.model));
    const newAliasKeys = new Set(newAliasIds);
    const shared = newAliasIds.filter((aliasId, index) => newAliasIds.indexOf(aliasId) !== index);
    if (shared.length > 0) {
      throw validationFailed(
        `model alias key would be used by more than one model: ${[...new Set(shared)].join(', ')}`,
      );
    }
    const colliding = Object.entries(models)
      .filter(([, record]) => record.provider !== provider_id)
      .map(([aliasId]) => aliasId)
      .filter((aliasId) => newAliasKeys.has(aliasId));
    if (colliding.length > 0) {
      throw validationFailed(`model alias key already owned by another provider: ${colliding.join(', ')}`);
    }

    const nextModels = Object.fromEntries(
      Object.entries(models).filter(([, record]) => record.provider !== provider_id),
    );
    for (const entry of body.models) {
      const previous = ownedByModel.get(entry.model)?.record;
      let upgrade = previous?.upgrade;
      if (upgrade !== undefined) {
        const targetModel = models[upgrade.model]?.model;
        const upgradeTarget = targetModel === undefined ? undefined : aliasIdFor(targetModel);
        upgrade =
          upgradeTarget !== undefined && newAliasKeys.has(upgradeTarget)
            ? { ...upgrade, model: upgradeTarget }
            : undefined;
      }
      const alias: ModelRecord = {
        ...previous,
        provider: newId,
        model: entry.model,
        maxContextSize: entry.max_context_size,
        upgrade,
      };
      Object.assign(alias, modelDisplayNameFields(previous, entry.display_name));
      alias.capabilities = entry.capabilities !== undefined ? [...entry.capabilities] : undefined;
      alias.protocol = entry.protocol;
      alias.maxOutputSize = entry.max_output_size !== undefined ? entry.max_output_size : undefined;
      alias.supportEfforts = entry.support_efforts !== undefined ? [...entry.support_efforts] : undefined;
      if (entry.off_effort !== undefined) alias.offEffort = entry.off_effort;
      alias.adaptiveThinking = entry.adaptive_thinking !== undefined ? entry.adaptive_thinking : undefined;
      nextModels[aliasIdFor(entry.model)] = alias;
    }
    const sections: Record<string, unknown> = {
      [PROVIDERS_SECTION]: nextProviders,
      [MODELS_SECTION]: nextModels,
    };
    if (renaming) {
      if (config.inspect<string>(DEFAULT_PROVIDER_SECTION).userValue === provider_id) {
        sections[DEFAULT_PROVIDER_SECTION] = newId;
      }
      const defaultModel = config.inspect<string>(DEFAULT_MODEL_SECTION).userValue;
      const defaultRecord = defaultModel === undefined ? undefined : models[defaultModel];
      const renamedDefault =
        defaultRecord?.provider === provider_id && defaultRecord.model !== undefined
          ? `${newId}/${defaultRecord.model}`
          : undefined;
      if (renamedDefault !== undefined && nextModels[renamedDefault] !== undefined) {
        sections[DEFAULT_MODEL_SECTION] = renamedDefault;
      }
    }
    await config.replaceSections(sections);

    return { provider: await core.accessor.get(IProviderCatalogService).getProvider(newId) };
  });
}

/** Refreshes the model lists of the providers a login manages. */
export async function refreshOAuthProviderModels({ core }: ProviderContext): Promise<RefreshProviderModelsResponse> {
  return (await loadOAuth(core)).refreshOAuthProviderModels();
}

/** Refreshes the model lists of every provider. */
export async function refreshAllProviderModels({ core }: ProviderContext): Promise<RefreshProviderModelsResponse> {
  return (await loadDiscovery(core)).refreshProviderModels({ scope: 'all' });
}

/** Refreshes the model list of one provider. `tail` is `<provider>:refresh`. */
export async function refreshProvider(
  { core }: ProviderContext,
  { tail }: { readonly tail: string },
): Promise<RefreshProviderModelsResponse> {
  return reportingUnknownEntries(async () => {
    const parsed = parseActionSuffix({ tail, allowedActions: ['refresh'] as const, resourceLabel: 'provider' });
    if (parsed.kind !== 'action') {
      throw validationFailed(parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`);
    }
    return (await loadDiscovery(core)).refreshProviderModels({ providerId: parsed.id });
  });
}

/**
 * Imports a models.dev directory entry as a configured provider. Importing an
 * id that already exists rewrites that provider and its aliases from the catalog.
 */
export async function importCatalogProvider(
  { core }: ProviderContext,
  body: ProviderCollectionActionBody | undefined,
): Promise<ImportCatalogProviderResponse> {
  return enqueueProviderWrite(() =>
    reportingCatalogFailures(async () => {
      if (body?.catalog_id === undefined) throw validationFailed('catalog_id is required for :import_catalog');
      const result = await core.accessor.get(IModelsDevImportService).importModelsDevProvider({
        catalogId: body.catalog_id,
        id: body.id,
        displayName: body.display_name,
        apiKey: body.api_key,
        baseUrl: body.base_url,
      });
      return { provider: result.provider, models_imported: result.modelsImported };
    }),
  );
}

/** Imports every provider of a models.dev-shaped private registry; its URL and key are stored once for all of them. */
export async function importProviderRegistry(
  { core }: ProviderContext,
  body: ProviderCollectionActionBody | undefined,
): Promise<ImportCustomRegistryResponse> {
  return enqueueProviderWrite(() =>
    reportingCatalogFailures(async () => {
      if (body?.url === undefined) throw validationFailed('url is required for :import_registry');
      const result = await core.accessor.get(IModelsDevImportService).importCustomRegistry({
        url: body.url,
        apiKey: body.api_key,
      });
      return {
        providers: [...result.providers],
        models_imported: result.modelsImported,
        credential_env: result.credentialEnv,
      };
    }),
  );
}

/** What a host fetches a custom provider's model list with. */
export interface ProviderModelsFetchRequest {
  readonly type: string;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

/**
 * Asks a custom provider for its model list. The network call itself is the
 * host's: this works out which key and headers to send, from the request or
 * from the saved provider, and hands them to `fetchModels`.
 */
export async function fetchProviderModels(
  { core }: ProviderContext,
  input: FetchProviderModelsRequest,
  fetchModels: (request: ProviderModelsFetchRequest) => Promise<FetchProviderModelsResponse>,
): Promise<FetchProviderModelsResponse> {
  const body = parseOperationInput(fetchProviderModelsRequestSchema, input);
  const { type, base_url: baseUrl, provider_id: providerId, headers, timeout_ms: timeoutMs } = body;
  let apiKey = body.api_key;
  let storedHeaders: Record<string, string> | undefined;
  if (providerId !== undefined) {
    const config = await loadConfig(core);
    const stored = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.[providerId];
    if (stored === undefined) throw providerNotFound(providerId);
    if (stored.oauth !== undefined) throw oauthManaged(providerId);
    storedHeaders = stored.customHeaders;
    if (nonEmptyString(apiKey) === undefined) {
      const registry =
        stored.registry === undefined
          ? undefined
          : config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue?.[stored.registry];
      const declared = declaredProviderCredential(stored, providerId, registry);
      if (declared.kind === 'conflict') throw validationFailed(declared.message);
      if (declared.kind === 'inline') {
        apiKey = declared.apiKey;
      } else if (declared.kind === 'env') {
        const fromEnv = nonEmptyString(process.env[declared.apiKeyEnv]);
        if (fromEnv === undefined) {
          return { ok: false, kind: 'auth', detail: apiKeyEnvMissingMessage(providerId, declared.apiKeyEnv) };
        }
        apiKey = fromEnv;
      }
    }
  }
  return fetchModels({
    type,
    baseUrl,
    ...(apiKey !== undefined ? { apiKey } : {}),
    headers: { ...storedHeaders, ...headers },
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}

/** One configured provider, with its stored key when it has one so an edit form can show it. */
export async function getProvider(
  { core }: ProviderContext,
  { provider_id }: { readonly provider_id: string },
): Promise<GetProviderResponse> {
  return reportingUnknownEntries(async () => {
    const provider = await (await loadCatalog(core)).getProvider(provider_id);
    const config = await loadConfig(core);
    const stored = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.[provider_id];
    const apiKey =
      stored?.registry === undefined
        ? stored?.apiKey
        : config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue?.[stored.registry]?.apiKey;
    return apiKey !== undefined && apiKey !== '' ? { ...provider, api_key: apiKey } : provider;
  });
}

/**
 * Deletes a provider and its model aliases. A provider that belongs to a
 * registry is remembered as excluded so a refresh does not bring it back; the
 * last provider of a registry takes the registry with it.
 */
export async function deleteProvider(
  { core }: ProviderContext,
  { provider_id }: { readonly provider_id: string },
): Promise<void> {
  await withWritableProvider(core, provider_id, async ({ config, providers, target }) => {
    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    const restProviders = { ...providers };
    delete restProviders[provider_id];
    const restModels = Object.fromEntries(
      Object.entries(models).filter(([, record]) => record.provider !== provider_id),
    );
    const registryId = target.registry;
    const registries = config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
    const registry = registryId === undefined ? undefined : registries[registryId];
    if (registryId !== undefined && registry !== undefined) {
      const nextRegistries = { ...registries };
      const lastOfRegistry = !Object.values(restProviders).some((provider) => provider.registry === registryId);
      if (lastOfRegistry) {
        delete nextRegistries[registryId];
      } else {
        const excluded = registry.exclude ?? [];
        nextRegistries[registryId] = {
          ...registry,
          exclude: excluded.includes(provider_id) ? excluded : [...excluded, provider_id],
        };
      }
      await config.replaceSections({
        [PROVIDERS_SECTION]: restProviders,
        [PROVIDER_REGISTRIES_SECTION]: nextRegistries,
        [MODELS_SECTION]: restModels,
      });
      return;
    }
    await config.replace(PROVIDERS_SECTION, restProviders);
    if (Object.keys(restModels).length !== Object.keys(models).length) {
      await config.replace(MODELS_SECTION, restModels);
    }
  });
}

/** Deletes a provider registry together with every provider that belongs to it and their model aliases. */
export async function deleteProviderRegistry(
  { core }: ProviderContext,
  { registry_id }: { readonly registry_id: string },
): Promise<void> {
  await enqueueProviderWrite(async () => {
    const config = await loadConfig(core);
    const registries = config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
    if (registries[registry_id] === undefined) {
      throw new KapError(ErrorCode.PROVIDER_NOT_FOUND, `provider registry ${registry_id} does not exist`);
    }
    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    const removed = new Set(
      Object.entries(providers)
        .filter(([, provider]) => provider.registry === registry_id)
        .map(([providerId]) => providerId),
    );
    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    const nextRegistries = { ...registries };
    delete nextRegistries[registry_id];
    await config.replaceSections({
      [PROVIDERS_SECTION]: Object.fromEntries(
        Object.entries(providers).filter(([providerId]) => !removed.has(providerId)),
      ),
      [PROVIDER_REGISTRIES_SECTION]: nextRegistries,
      [MODELS_SECTION]: Object.fromEntries(
        Object.entries(models).filter(([, record]) => !removed.has(record.provider ?? '')),
      ),
    });
  });
}

/** The models.dev directory, in upstream order, with what cannot be imported marked. */
export async function listCatalogProviders({ core }: ProviderContext): Promise<ListCatalogProvidersResponse> {
  return reportingCatalogFailures(async () => {
    const items = await core.accessor.get(IModelsDevImportService).listModelsDevProviders();
    return { items: [...items] } as ListCatalogProvidersResponse;
  });
}

/** One models.dev directory entry. */
export async function getCatalogProvider(
  { core }: ProviderContext,
  { catalog_id }: { readonly catalog_id: string },
): Promise<GetCatalogProviderResponse> {
  return reportingCatalogFailures(
    async () =>
      (await core.accessor.get(IModelsDevImportService).getModelsDevProvider(catalog_id)) as GetCatalogProviderResponse,
  );
}

function modelDisplayNameFields(
  previous: ModelRecord | undefined,
  displayName: string | undefined,
): Pick<ModelRecord, 'displayName' | 'overrides'> {
  if (previous === undefined) return { displayName, overrides: undefined };
  const overrides = {
    ...previous.overrides,
    displayName: displayName === previous.displayName ? undefined : displayName,
  };
  return {
    displayName: displayName === undefined ? undefined : previous.displayName,
    overrides: Object.values(overrides).some((value) => value !== undefined) ? overrides : undefined,
  };
}

async function replaceRegistryProvider(
  config: IConfigService,
  providers: ProvidersSection,
  providerId: string,
  target: ProviderConfig,
  body: ReplaceProviderRequest,
): Promise<string | undefined> {
  const registryId = target.registry as string;
  const registries =
    config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
  const registry = registries[registryId];
  if (registry === undefined) {
    return `provider ${providerId} references provider registry "${registryId}", which is not configured`;
  }
  const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
  const owned = Object.entries(models).filter(([, record]) => record.provider === providerId);
  const storedModelIds = owned.map(([, record]) => record.model ?? '').toSorted();
  const submittedModelIds = body.models.map((entry) => entry.model).toSorted();
  const registryOwnedField =
    body.new_id !== undefined && body.new_id !== providerId
      ? 'new_id'
      : body.type !== target.type
        ? 'type'
        : trimTrailingSlashes(body.base_url) !== trimTrailingSlashes(target.baseUrl)
          ? 'base_url'
          : JSON.stringify(storedModelIds) !== JSON.stringify(submittedModelIds)
            ? 'models'
            : undefined;
  if (registryOwnedField !== undefined) {
    return `provider ${providerId} is managed by provider registry "${registryId}"; ${registryOwnedField} comes from the registry and cannot be changed here`;
  }
  const credential = reconcileProviderCredentialUpdate(
    registry,
    { apiKey: body.api_key, apiKeyEnv: body.api_key_env },
    registryId,
  );
  if (!credential.ok) return credential.message;

  const provider: ProviderConfig = { ...target };
  if (body.display_name !== undefined) {
    provider.displayName = body.display_name === '' ? undefined : body.display_name;
  }
  provider.defaultModel =
    body.default_model === undefined
      ? undefined
      : (owned.find(([, record]) => record.model === body.default_model)?.[0] ??
        `${providerId}/${body.default_model}`);
  const nextRegistry = { ...registry, apiKey: credential.apiKey, apiKeyEnv: credential.apiKeyEnv };
  await config.replaceSections({
    [PROVIDERS_SECTION]: syncProviderRegistryCredential(
      { ...providers, [providerId]: provider },
      registryId,
      nextRegistry,
    ),
    [PROVIDER_REGISTRIES_SECTION]: { ...registries, [registryId]: nextRegistry },
  });
  return undefined;
}

function trimTrailingSlashes(value: string | undefined): string | undefined {
  return value?.replace(/\/+$/, '');
}
