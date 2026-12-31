import {
  defaultApiKeyCommandStore,
  type ApiKeyCommand,
  IConfigService,
  IKosongConfigService,
  IOAuthService,
  IProviderDiscoveryService,
  IModelsDevImportService,
  isError2,
  ModelsDevImportErrors,
  type ModelRecord,
  type ModelsSection,
  type ProviderConfig,
  type ProviderRegistriesSection,
  type ProvidersSection,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { syncProviderRegistryCredential } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/custom-registry';
import {
  apiKeyEnvMissingMessage,
  declaredProviderCredential,
  nonEmptyString,
  reconcileProviderCredentialUpdate,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/provider-credential';
import type { FetchProviderModelsResult } from '@moonshot-ai/kimi-code-product/provider-models';
import {
  DEFAULT_MODEL_SECTION,
  DEFAULT_PROVIDER_SECTION,
  MODELS_SECTION,
  PROVIDER_REGISTRIES_SECTION,
  PROVIDERS_SECTION,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/configSection';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute, type DeleteRouteHost, type GetRouteHost, type PostRouteHost, type PutRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  createProviderRequestSchema,
  createProviderResponseSchema,
  fetchProviderModelsRequestSchema,
  fetchProviderModelsResponseSchema,
  type FetchProviderModelsResponse,
  getCatalogProviderResponseSchema,
  getProviderResponseSchema,
  importCatalogProviderResponseSchema,
  importCustomRegistryResponseSchema,
  listCatalogProvidersResponseSchema,
  listModelsResponseSchema,
  listProvidersResponseSchema,
  providerCollectionActionBodySchema,
  refreshProviderModelsResponseSchema,
  replaceProviderRequestSchema,
  replaceProviderResponseSchema,
  setDefaultModelResponseSchema,
  type ProviderCollectionActionBody,
} from '../protocol/rest-modelCatalog';
import {
  fetchCustomProviderModels,
  InvalidModelsBaseUrlError,
} from '../services/providerModelsFetch';
import { enqueueProviderWrite } from '../services/providerWrites';
import { type ActionTable, runAction } from './action-dispatch';
import { parseActionSuffix } from './action-suffix';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

type ModelCatalogRouteHost = GetRouteHost & PostRouteHost & PutRouteHost & DeleteRouteHost;

interface StatusReply {
  code(status: number): StatusReply;
  send(payload?: unknown): unknown;
}

const providerIdParamSchema = z.object({
  provider_id: z.string().min(1),
});

const providerRegistryIdParamSchema = z.object({
  registry_id: z.string().min(1),
});

const modelActionTailParamSchema = z.object({
  tail: z.string().min(1),
});

const providerActionTailParamSchema = z.object({
  tail: z.string().min(1),
});

const providerCollectionActionParamSchema = z.object({
  action: z.string().min(1),
});

const catalogIdParamSchema = z.object({
  catalog_id: z.string().min(1),
});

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

interface WritableProvider {
  readonly config: IConfigService;
  readonly providers: ProvidersSection;
  readonly target: NonNullable<ProvidersSection[string]>;
}

function withWritableProvider(
  core: Scope,
  providerId: string,
  reply: { send(payload: unknown): unknown },
  requestId: string,
  write: (provider: WritableProvider) => Promise<void>,
): Promise<void> {
  return enqueueProviderWrite(async () => {
    const config = await loadConfig(core);
    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    const target = providers[providerId];
    if (target === undefined) {
      reply.send(errEnvelope(ErrorCode.PROVIDER_NOT_FOUND, `provider ${providerId} does not exist`, requestId));
      return;
    }
    if (target.oauth !== undefined) {
      reply.send(
        errEnvelope(
          ErrorCode.PROVIDER_OAUTH_MANAGED,
          `provider ${providerId} is managed by OAuth login; use POST /oauth/logout instead`,
          requestId,
        ),
      );
      return;
    }
    await write({ config, providers, target });
  });
}

async function loadDiscovery(core: Scope): Promise<IProviderDiscoveryService> {
  await core.accessor.get(IConfigService).ready;
  return core.accessor.get(IProviderDiscoveryService);
}

async function loadOAuth(core: Scope): Promise<IOAuthService> {
  await core.accessor.get(IConfigService).ready;
  return core.accessor.get(IOAuthService);
}

async function seedDefaultModelWhenUnset(config: IConfigService, alias: string): Promise<void> {
  const current = config.inspect<string>(DEFAULT_MODEL_SECTION).userValue;
  if (current !== undefined && current.trim() !== '') return;
  await config.replace(DEFAULT_MODEL_SECTION, alias);
}

export function registerModelCatalogRoutes(app: ModelCatalogRouteHost, core: Scope): void {
  const listModelsRoute = defineRoute(
    {
      method: 'GET',
      path: '/models',
      success: { data: listModelsResponseSchema },
      description: 'List configured model aliases',
      tags: ['models'],
    },
    async (req, reply) => {
      const items = await (await loadCatalog(core)).listModels();
      reply.send(okEnvelope({ items }, req.id));
    },
  );
  app.get(
    listModelsRoute.path,
    listModelsRoute.options,
    listModelsRoute.handler as Parameters<ModelCatalogRouteHost['get']>[2],
  );

  const setDefaultModelRoute = defineRoute(
    {
      method: 'POST',
      path: '/models/{tail}',
      params: modelActionTailParamSchema,
      success: { data: setDefaultModelResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.MODEL_NOT_FOUND]: {},
      },
      description: 'Set the global default model alias',
      tags: ['models'],
      operationId: 'setDefaultModel',
    },
    async (req, reply) => {
      try {
        const { tail } = req.params;
        const parsed = parseActionSuffix({
          tail,
          allowedActions: ['set_default'] as const,
          resourceLabel: 'model',
        });
        if (parsed.kind !== 'action') {
          const message =
            parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`;
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, message, req.id));
          return;
        }
        const result = await (await loadCatalog(core)).setDefaultModel(parsed.id);
        reply.send(okEnvelope(result, req.id));
      } catch (error) {
        if (sendMappedError(reply, req.id, error)) return;
        throw error;
      }
    },
  );
  app.post(
    setDefaultModelRoute.path,
    setDefaultModelRoute.options,
    setDefaultModelRoute.handler as Parameters<ModelCatalogRouteHost['post']>[2],
  );

  const listProvidersRoute = defineRoute(
    {
      method: 'GET',
      path: '/providers',
      success: { data: listProvidersResponseSchema },
      description: 'List configured providers',
      tags: ['providers'],
    },
    async (req, reply) => {
      const items = await (await loadCatalog(core)).listProviders();
      reply.send(okEnvelope({ items }, req.id));
    },
  );
  app.get(
    listProvidersRoute.path,
    listProvidersRoute.options,
    listProvidersRoute.handler as Parameters<ModelCatalogRouteHost['get']>[2],
  );

  const createProviderRoute = defineRoute(
    {
      method: 'POST',
      path: '/providers',
      body: createProviderRequestSchema,
      success: { data: createProviderResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROVIDER_ALREADY_EXISTS]: {},
      },
      description:
        'Create a provider manually (type + credentials + model list). `id` is the provider key in config.toml and never changes afterwards; `display_name` is an optional name shown in clients instead of the key. Credentials are either `api_key` (stored inline) or `api_key_env` (name of an environment variable to read the key from); they are mutually exclusive — submitting both fails validation. When no global default_model is configured (fresh setup), it is seeded with the new provider default (or first) model; an existing default is never modified.',
      tags: ['providers'],
      operationId: 'createProvider',
    },
    async (req, reply) => {
      await enqueueProviderWrite(async () => {
        const config = await loadConfig(core);
        const { id } = req.body;
        const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
        if (providers[id] !== undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.PROVIDER_ALREADY_EXISTS,
              `provider ${id} already exists`,
              req.id,
            ),
          );
          return;
        }

        const existingModels = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
        const occupied = req.body.models
          .map((entry) => `${id}/${entry.model}`)
          .filter((aliasId) => existingModels[aliasId] !== undefined && existingModels[aliasId].provider !== id);
        if (occupied.length > 0) {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              `model alias key already owned by another provider: ${occupied.join(', ')}`,
              req.id,
            ),
          );
          return;
        }

        const provider: ProviderConfig = { type: req.body.type };
        if (req.body.display_name !== undefined && req.body.display_name !== '') {
          provider.displayName = req.body.display_name;
        }
        const credential = reconcileProviderCredentialUpdate(
          {},
          { apiKey: req.body.api_key, apiKeyEnv: req.body.api_key_env },
          id,
        );
        if (!credential.ok) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, credential.message, req.id));
          return;
        }
        if (credential.apiKey !== undefined) provider.apiKey = credential.apiKey;
        if (credential.apiKeyEnv !== undefined) provider.apiKeyEnv = credential.apiKeyEnv;
        if (req.body.base_url !== undefined) provider.baseUrl = req.body.base_url;
        if (req.body.default_model !== undefined) {
          provider.defaultModel = `${id}/${req.body.default_model}`;
        }
        await config.set(PROVIDERS_SECTION, { [id]: provider });

        const aliases: Record<string, ModelRecord> = {};
        for (const entry of req.body.models) {
          const alias: ModelRecord = {
            provider: id,
            model: entry.model,
            maxContextSize: entry.max_context_size,
          };
          if (entry.display_name !== undefined) alias.displayName = entry.display_name;
          if (entry.capabilities !== undefined) alias.capabilities = [...entry.capabilities];
          if (entry.protocol !== undefined) alias.protocol = entry.protocol;
          if (entry.max_output_size !== undefined) alias.maxOutputSize = entry.max_output_size;
          if (entry.support_efforts !== undefined)
            alias.supportEfforts = [...entry.support_efforts];
          if (entry.off_effort !== undefined) alias.offEffort = entry.off_effort;
          if (entry.adaptive_thinking !== undefined)
            alias.adaptiveThinking = entry.adaptive_thinking;
          aliases[`${id}/${entry.model}`] = alias;
        }
        await config.set(MODELS_SECTION, aliases);

        const firstModel = req.body.models[0];
        if (firstModel !== undefined) {
          await seedDefaultModelWhenUnset(
            config,
            provider.defaultModel ?? `${id}/${firstModel.model}`,
          );
        }

        const created = await core.accessor.get(IProviderCatalogService).getProvider(id);
        (reply as unknown as StatusReply).code(201).send(okEnvelope(created, req.id));
      });
    },
  );
  app.post(
    createProviderRoute.path,
    createProviderRoute.options,
    createProviderRoute.handler as Parameters<ModelCatalogRouteHost['post']>[2],
  );

  const replaceProviderRoute = defineRoute(
    {
      method: 'PUT',
      path: '/providers/{provider_id}',
      params: providerIdParamSchema,
      body: replaceProviderRequestSchema,
      success: { data: replaceProviderResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROVIDER_OAUTH_MANAGED]: {},
        [ErrorCode.PROVIDER_NOT_FOUND]: {},
        [ErrorCode.PROVIDER_ALREADY_EXISTS]: {},
      },
      description:
        'Replace a provider in one save (type + base_url + model list). `display_name` is tri-state: omitted keeps the stored name, "" clears it so clients show the key, any other value replaces it; clients rename a provider by changing this name. `new_id` is deprecated: it renames the provider key itself, and the providers key, its model aliases, default_provider and a default_model pointing at an old alias all migrate; sessions and other references to the old aliases are not migrated. `api_key` is tri-state: omitted keeps the stored key, "" clears it, any other value replaces it. `api_key_env` (name of an environment variable to read the key from instead of storing it) is likewise tri-state and mutually exclusive with `api_key` — setting one clears the other, submitting both fails validation. The provider\'s models are rebuilt from `models`: without `new_id`, a model already configured keeps its alias key and a new one gets `<provider>/<model>`; with `new_id`, every alias becomes `<new_id>/<model>`. For a model already configured, a `display_name` that differs from its stored name is saved as a user override, so provider model refreshes keep it; an omitted `display_name` clears both. Aliases no longer listed disappear from config.toml, other providers\' aliases are untouched, and a rebuild that would reuse another provider\'s alias key or give two models the same key fails validation. Beyond the `new_id` migration, the global default pointers are never modified. Answers 200 with `{provider}`. OAuth-managed providers are rejected: log out via /oauth/logout instead. A provider that belongs to a provider registry (imported from an api.json registry) is partly owned by that registry: `api_key` / `api_key_env` update the registry credential, which every provider of the registry shares; `display_name` and `default_model` apply as usual; `type`, `base_url`, `new_id` and the set of model ids must match the stored values or the call fails validation, and per-model fields are left to the registry.',
      tags: ['providers'],
      operationId: 'replaceProvider',
    },
    async (req, reply) => {
      const { provider_id } = req.params;
      await withWritableProvider(core, provider_id, reply, req.id, async ({ config, providers, target }) => {
        if (target.registry !== undefined) {
          const error = await replaceRegistryProvider(config, providers, provider_id, target, req.body);
          if (error !== undefined) {
            reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, error, req.id));
            return;
          }
          const saved = await core.accessor.get(IProviderCatalogService).getProvider(provider_id);
          reply.send(okEnvelope({ provider: saved }, req.id));
          return;
        }

        const newId = req.body.new_id ?? provider_id;
        if (newId !== provider_id && providers[newId] !== undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.PROVIDER_ALREADY_EXISTS,
              `provider ${newId} already exists`,
              req.id,
            ),
          );
          return;
        }

        const provider: ProviderConfig = { ...target, type: req.body.type };
        const credential = reconcileProviderCredentialUpdate(
          target,
          { apiKey: req.body.api_key, apiKeyEnv: req.body.api_key_env },
          provider_id,
        );
        if (!credential.ok) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, credential.message, req.id));
          return;
        }
        provider.apiKey = credential.apiKey;
        provider.apiKeyEnv = credential.apiKeyEnv;
        provider.apiKeyCommand = credential.apiKeyCommand;
        provider.baseUrl = req.body.base_url;
        if (req.body.display_name !== undefined) {
          provider.displayName = req.body.display_name === '' ? undefined : req.body.display_name;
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
        provider.defaultModel =
          req.body.default_model !== undefined ? aliasIdFor(req.body.default_model) : undefined;
        const nextProviders = Object.fromEntries(
          Object.entries(providers).map(([key, value]) => [
            key === provider_id ? newId : key,
            value,
          ]),
        );
        nextProviders[newId] = provider;

        const newAliasIds = req.body.models.map((entry) => aliasIdFor(entry.model));
        const newAliasKeys = new Set(newAliasIds);
        const shared = newAliasIds.filter((aliasId, index) => newAliasIds.indexOf(aliasId) !== index);
        if (shared.length > 0) {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              `model alias key would be used by more than one model: ${[...new Set(shared)].join(', ')}`,
              req.id,
            ),
          );
          return;
        }
        const colliding = Object.entries(models)
          .filter(([, record]) => record.provider !== provider_id)
          .map(([aliasId]) => aliasId)
          .filter((aliasId) => newAliasKeys.has(aliasId));
        if (colliding.length > 0) {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              `model alias key already owned by another provider: ${colliding.join(', ')}`,
              req.id,
            ),
          );
          return;
        }

        const nextModels = Object.fromEntries(
          Object.entries(models).filter(([, record]) => record.provider !== provider_id),
        );
        for (const entry of req.body.models) {
          const previous = ownedByModel.get(entry.model)?.record;
          let upgrade = previous?.upgrade;
          if (upgrade !== undefined) {
            const targetModel = models[upgrade.model]?.model;
            const target = targetModel === undefined ? undefined : aliasIdFor(targetModel);
            upgrade =
              target !== undefined && newAliasKeys.has(target)
                ? { ...upgrade, model: target }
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
          alias.capabilities =
            entry.capabilities !== undefined ? [...entry.capabilities] : undefined;
          alias.protocol = entry.protocol;
          alias.maxOutputSize = entry.max_output_size !== undefined ? entry.max_output_size : undefined;
          alias.supportEfforts =
            entry.support_efforts !== undefined ? [...entry.support_efforts] : undefined;
          if (entry.off_effort !== undefined) alias.offEffort = entry.off_effort;
          alias.adaptiveThinking =
            entry.adaptive_thinking !== undefined ? entry.adaptive_thinking : undefined;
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

        const saved = await core.accessor.get(IProviderCatalogService).getProvider(newId);
        reply.send(okEnvelope({ provider: saved }, req.id));
      });
    },
  );
  app.put(
    replaceProviderRoute.path,
    replaceProviderRoute.options,
    replaceProviderRoute.handler as Parameters<ModelCatalogRouteHost['put']>[2],
  );

  const refreshProvidersRoute = defineRoute(
    {
      method: 'POST',
      path: '/providers:action',
      params: providerCollectionActionParamSchema,
      body: providerCollectionActionBodySchema.optional(),
      success: {
        data: z.union([
          refreshProviderModelsResponseSchema,
          importCatalogProviderResponseSchema,
          importCustomRegistryResponseSchema,
        ]),
      },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.CATALOG_IMPORT_INVALID]: {},
        [ErrorCode.REGISTRY_IMPORT_INVALID]: {},
        [ErrorCode.PROVIDER_OAUTH_MANAGED]: {},
        [ErrorCode.CATALOG_ENTRY_NOT_FOUND]: {},
        [ErrorCode.CATALOG_UNAVAILABLE]: {},
      },
      description:
        'Provider collection actions. Use `:refresh` for all providers or `:refresh_oauth` for OAuth-backed providers only. Use `:import_catalog` to import a models.dev directory entry as a configured provider (201): the wire protocol and endpoint come from the catalog resolution (`base_url` overrides it; required when the entry resolves to needs-base-url), all catalogued models are written as aliases, and importing an id that already exists is a refresh — the provider entry and its aliases are rewritten from the catalog (OAuth-managed providers are rejected instead). `id` overrides the catalog id as the local provider id. `display_name` is tri-state: omitted keeps the name an existing provider already has, "" clears it, any other value sets it. Use `:import_registry` to import a models.dev-shaped private registry (api.json `url` + optional Bearer `api_key`, 201): the URL and key are stored once under `[provider_registries.<id>]` and every listed provider is written with `registry = "<id>"`, so scheduled refreshes rediscover them and all of them read that one key; re-importing the same URL reuses the registry, replaces its key when `api_key` is sent (keeping the stored credential otherwise), and removes providers that disappeared upstream (the URL is the stable registry identity). For both imports the global default_provider/default_model pointers are never modified — except that a default_model is seeded from the first imported model when none is configured at all (fresh setup).',
      tags: ['providers'],
      operationId: 'providerCollectionAction',
    },
    async (req, reply) => {
      const raw = req.params.action;
      const action = raw.startsWith(':') ? raw.slice(1) : raw;
      const handled = await runAction({
        action,
        id: '',
        actions: providerCollectionActions,
        extra: { core, req, reply },
      });
      if (!handled) {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, `unsupported action: ${raw}`, req.id));
      }
    },
  );
  app.post(
    refreshProvidersRoute.path,
    refreshProvidersRoute.options,
    refreshProvidersRoute.handler as Parameters<ModelCatalogRouteHost['post']>[2],
  );

  const fetchProviderModelsRoute = defineRoute(
    {
      method: 'POST',
      path: '/providers::fetch_models',
      body: fetchProviderModelsRequestSchema,
      success: { data: fetchProviderModelsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROVIDER_OAUTH_MANAGED]: {},
        [ErrorCode.PROVIDER_NOT_FOUND]: {},
      },
      description:
        'Fetch the model list of a custom OpenAI/Anthropic-compatible provider from the server host. Used by Web clients so browser CORS, Content Security Policy, mixed-content, and client-vs-server network location do not block discovery. Credentials come from `api_key`, or from the saved `provider_id` (`api_key` / `api_key_env` / a user-configured `api_key_command`, and `custom_headers`; a command credential is re-run once on HTTP 401) when `api_key` is omitted or blank. Tries `/v1/models` and compatibility-suffix fallbacks with a bounded timeout and a 2 MiB response limit; upstream and network failures are returned as a structured result whose `detail` never echoes the API key.',
      tags: ['providers'],
      operationId: 'fetchProviderModels',
    },
    async (req, reply) => {
      const {
        type,
        base_url: baseUrl,
        provider_id: providerId,
        headers,
        timeout_ms: timeoutMs,
      } = req.body;
      let apiKey = req.body.api_key;
      let commandCredential: { readonly command: ApiKeyCommand } | undefined;
      let storedHeaders: Record<string, string> | undefined;
      if (providerId !== undefined) {
        const config = await loadConfig(core);
        const stored = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.[providerId];
        if (stored === undefined) {
          reply.send(
            errEnvelope(ErrorCode.PROVIDER_NOT_FOUND, `provider ${providerId} does not exist`, req.id),
          );
          return;
        }
        if (stored.oauth !== undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.PROVIDER_OAUTH_MANAGED,
              `provider ${providerId} is managed by OAuth login; use POST /oauth/logout instead`,
              req.id,
            ),
          );
          return;
        }
        storedHeaders = stored.customHeaders;
        if (nonEmptyString(apiKey) === undefined) {
          const registry =
            stored.registry === undefined
              ? undefined
              : config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue?.[
                  stored.registry
                ];
          const declared = declaredProviderCredential(stored, providerId, registry);
          if (declared.kind === 'conflict') {
            reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, declared.message, req.id));
            return;
          }
          if (declared.kind === 'inline') {
            apiKey = declared.apiKey;
          } else if (declared.kind === 'command') {
            commandCredential = { command: declared.apiKeyCommand };
            try {
              apiKey = (
                await defaultApiKeyCommandStore().resolve(declared.apiKeyCommand, {
                  providerName: providerId,
                })
              ).apiKey;
            } catch (error) {
              reply.send(
                okEnvelope(
                  {
                    ok: false,
                    kind: 'auth',
                    detail: error instanceof Error ? error.message : String(error),
                  },
                  req.id,
                ),
              );
              return;
            }
          } else if (declared.kind === 'env') {
            const fromEnv = nonEmptyString(process.env[declared.apiKeyEnv]);
            if (fromEnv === undefined) {
              reply.send(
                okEnvelope(
                  {
                    ok: false,
                    kind: 'auth',
                    detail: apiKeyEnvMissingMessage(providerId, declared.apiKeyEnv),
                  },
                  req.id,
                ),
              );
              return;
            }
            apiKey = fromEnv;
          }
        }
      }
      try {
        const requestModels = (key: string | undefined) =>
          fetchCustomProviderModels({
            type,
            baseUrl,
            ...(key !== undefined ? { apiKey: key } : {}),
            headers: { ...storedHeaders, ...headers },
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          });
        let result = await requestModels(apiKey);
        if (
          commandCredential !== undefined &&
          !result.ok &&
          result.kind === 'auth' &&
          result.status === 401
        ) {
          try {
            const refreshed = await defaultApiKeyCommandStore().refresh(commandCredential.command, {
              providerName: providerId ?? 'unknown',
            });
            result = await requestModels(refreshed.apiKey);
          } catch (error) {
            result = {
              ok: false,
              kind: 'auth',
              detail: error instanceof Error ? error.message : String(error),
            };
          }
        }
        reply.send(okEnvelope(toFetchModelsWire(result), req.id));
      } catch (error) {
        if (error instanceof InvalidModelsBaseUrlError) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, error.message, req.id));
          return;
        }
        throw error;
      }
    },
  );
  app.post(
    fetchProviderModelsRoute.path,
    fetchProviderModelsRoute.options,
    fetchProviderModelsRoute.handler as Parameters<ModelCatalogRouteHost['post']>[2],
  );

  const refreshProviderRoute = defineRoute(
    {
      method: 'POST',
      path: '/providers/{tail}',
      params: providerActionTailParamSchema,
      success: { data: refreshProviderModelsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROVIDER_NOT_FOUND]: {},
      },
      description: 'Refresh model metadata for a single provider',
      tags: ['providers'],
      operationId: 'refreshProvider',
    },
    async (req, reply) => {
      try {
        const { tail } = req.params;
        const parsed = parseActionSuffix({
          tail,
          allowedActions: ['refresh'] as const,
          resourceLabel: 'provider',
        });
        if (parsed.kind !== 'action') {
          const message =
            parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`;
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, message, req.id));
          return;
        }
        const result = await (await loadDiscovery(core)).refreshProviderModels({
          providerId: parsed.id,
        });
        reply.send(okEnvelope(result, req.id));
      } catch (error) {
        if (sendMappedError(reply, req.id, error)) return;
        throw error;
      }
    },
  );
  app.post(
    refreshProviderRoute.path,
    refreshProviderRoute.options,
    refreshProviderRoute.handler as Parameters<ModelCatalogRouteHost['post']>[2],
  );

  const getProviderRoute = defineRoute(
    {
      method: 'GET',
      path: '/providers/{provider_id}',
      params: providerIdParamSchema,
      success: { data: getProviderResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROVIDER_NOT_FOUND]: {},
      },
      description:
        'Get a configured provider by ID. Unlike the list route, the response reveals the stored `api_key` when one is set, so local clients can prefill an edit form. For a provider that belongs to a provider registry this is the registry key.',
      tags: ['providers'],
    },
    async (req, reply) => {
      try {
        const { provider_id } = req.params;
        const provider = await (await loadCatalog(core)).getProvider(provider_id);
        const config = await loadConfig(core);
        const stored = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.[provider_id];
        const apiKey =
          stored?.registry === undefined
            ? stored?.apiKey
            : config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue?.[
                stored.registry
              ]?.apiKey;
        reply.send(
          okEnvelope(
            apiKey !== undefined && apiKey !== '' ? { ...provider, api_key: apiKey } : provider,
            req.id,
          ),
        );
      } catch (error) {
        if (sendMappedError(reply, req.id, error)) return;
        throw error;
      }
    },
  );
  app.get(
    getProviderRoute.path,
    getProviderRoute.options,
    getProviderRoute.handler as Parameters<ModelCatalogRouteHost['get']>[2],
  );

  const deleteProviderRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/providers/{provider_id}',
      params: providerIdParamSchema,
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROVIDER_OAUTH_MANAGED]: {},
        [ErrorCode.PROVIDER_NOT_FOUND]: {},
      },
      rawResponse: {
        204: { description: 'Provider deleted.' },
      },
      description:
        'Delete a provider and all of its model aliases (204, no body). The global default_provider/default_model pointers are left untouched — they are the user\'s settings, not this endpoint\'s to garbage-collect. OAuth-managed providers are rejected: log out via /oauth/logout instead. Deleting a provider that belongs to a provider registry records its id in the registry\'s `exclude` list so refreshes do not bring it back (re-importing the registry URL clears the list); deleting the last provider of a registry removes the registry too.',
      tags: ['providers'],
      operationId: 'deleteProvider',
    },
    async (req, reply) => {
      const { provider_id } = req.params;
      await withWritableProvider(core, provider_id, reply, req.id, async ({ config, providers, target }) => {

        const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
        const restProviders = { ...providers };
        delete restProviders[provider_id];
        const restModels = Object.fromEntries(
          Object.entries(models).filter(([, record]) => record.provider !== provider_id),
        );
        const registryId = target.registry;
        const registries =
          config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
        const registry = registryId === undefined ? undefined : registries[registryId];
        if (registryId !== undefined && registry !== undefined) {
          const nextRegistries = { ...registries };
          const lastOfRegistry = !Object.values(restProviders).some(
            (provider) => provider.registry === registryId,
          );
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
          (reply as unknown as StatusReply).code(204).send();
          return;
        }
        await config.replace(PROVIDERS_SECTION, restProviders);
        if (Object.keys(restModels).length !== Object.keys(models).length) {
          await config.replace(MODELS_SECTION, restModels);
        }
        (reply as unknown as StatusReply).code(204).send();
      });
    },
  );
  app.delete(
    deleteProviderRoute.path,
    deleteProviderRoute.options,
    deleteProviderRoute.handler as Parameters<ModelCatalogRouteHost['delete']>[2],
  );

  const deleteProviderRegistryRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/provider_registries/{registry_id}',
      params: providerRegistryIdParamSchema,
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROVIDER_NOT_FOUND]: {},
      },
      rawResponse: {
        204: { description: 'Provider registry deleted.' },
      },
      description:
        'Delete a provider registry (an imported api.json source, `registry_id` as in `provider.registry.id`) together with every provider that belongs to it and their model aliases (204, no body). Like provider deletion, the global default_provider/default_model pointers are left untouched.',
      tags: ['providers'],
      operationId: 'deleteProviderRegistry',
    },
    async (req, reply) => {
      await enqueueProviderWrite(async () => {
        const config = await loadConfig(core);
        const { registry_id } = req.params;
        const registries =
          config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
        if (registries[registry_id] === undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.PROVIDER_NOT_FOUND,
              `provider registry ${registry_id} does not exist`,
              req.id,
            ),
          );
          return;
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
        (reply as unknown as StatusReply).code(204).send();
      });
    },
  );
  app.delete(
    deleteProviderRegistryRoute.path,
    deleteProviderRegistryRoute.options,
    deleteProviderRegistryRoute.handler as Parameters<ModelCatalogRouteHost['delete']>[2],
  );

  const listCatalogProvidersRoute = defineRoute(
    {
      method: 'GET',
      path: '/catalog/providers',
      success: { data: listCatalogProvidersResponseSchema },
      errors: { [ErrorCode.CATALOG_UNAVAILABLE]: {} },
      description:
        'Browse the models.dev directory (server-proxied, 10-minute in-memory cache, built-in snapshot fallback). Entries the server cannot import carry `rejected: true` with a machine-readable `reject_reason`; entries with `needs_base_url: true` require a base URL at import time. Items keep the upstream directory order.',
      tags: ['providers'],
      operationId: 'listCatalogProviders',
    },
    async (req, reply) => {
      try {
        const items = await core.accessor.get(IModelsDevImportService).listModelsDevProviders();
        reply.send(okEnvelope({ items }, req.id));
      } catch (error) {
        if (sendModelsDevImportError(reply, req.id, error)) return;
        throw error;
      }
    },
  );
  app.get(
    listCatalogProvidersRoute.path,
    listCatalogProvidersRoute.options,
    listCatalogProvidersRoute.handler as Parameters<ModelCatalogRouteHost['get']>[2],
  );

  const getCatalogProviderRoute = defineRoute(
    {
      method: 'GET',
      path: '/catalog/providers/{catalog_id}',
      params: catalogIdParamSchema,
      success: { data: getCatalogProviderResponseSchema },
      errors: {
        [ErrorCode.CATALOG_ENTRY_NOT_FOUND]: {},
        [ErrorCode.CATALOG_UNAVAILABLE]: {},
      },
      description: 'Get one models.dev directory entry by catalog id.',
      tags: ['providers'],
      operationId: 'getCatalogProvider',
    },
    async (req, reply) => {
      try {
        const { catalog_id } = req.params;
        const item = await core.accessor.get(IModelsDevImportService).getModelsDevProvider(catalog_id);
        reply.send(okEnvelope(item, req.id));
      } catch (error) {
        if (sendModelsDevImportError(reply, req.id, error)) return;
        throw error;
      }
    },
  );
  app.get(
    getCatalogProviderRoute.path,
    getCatalogProviderRoute.options,
    getCatalogProviderRoute.handler as Parameters<ModelCatalogRouteHost['get']>[2],
  );
}

function sendMappedError(
  reply: { send(payload: unknown): unknown },
  requestId: string,
  err: unknown,
): boolean {
  if (!isError2(err)) return false;
  if (err.code === 'provider.not_found') {
    reply.send(errEnvelope(ErrorCode.PROVIDER_NOT_FOUND, err.message, requestId));
    return true;
  }
  if (err.code === 'model.not_found') {
    reply.send(errEnvelope(ErrorCode.MODEL_NOT_FOUND, err.message, requestId));
    return true;
  }
  return false;
}

const MODELS_DEV_IMPORT_ERROR_CODES: Record<string, number> = {
  [ModelsDevImportErrors.codes.CATALOG_UNAVAILABLE]: ErrorCode.CATALOG_UNAVAILABLE,
  [ModelsDevImportErrors.codes.CATALOG_ENTRY_NOT_FOUND]: ErrorCode.CATALOG_ENTRY_NOT_FOUND,
  [ModelsDevImportErrors.codes.CATALOG_IMPORT_INVALID]: ErrorCode.CATALOG_IMPORT_INVALID,
  [ModelsDevImportErrors.codes.REGISTRY_IMPORT_INVALID]: ErrorCode.REGISTRY_IMPORT_INVALID,
  [ModelsDevImportErrors.codes.PROVIDER_OAUTH_MANAGED]: ErrorCode.PROVIDER_OAUTH_MANAGED,
};

function sendModelsDevImportError(
  reply: { send(payload: unknown): unknown },
  requestId: string,
  err: unknown,
): boolean {
  if (!isError2(err)) return false;
  const numeric = MODELS_DEV_IMPORT_ERROR_CODES[err.code];
  if (numeric === undefined) return false;
  reply.send(errEnvelope(numeric, err.message, requestId));
  return true;
}

async function handleImportCatalog(
  req: { id: string; body: ProviderCollectionActionBody | undefined },
  reply: { send(payload: unknown): unknown },
  core: Scope,
): Promise<void> {
  try {
    const body = req.body;
    if (body?.catalog_id === undefined) {
      reply.send(
        errEnvelope(
          ErrorCode.VALIDATION_FAILED,
          'catalog_id is required for :import_catalog',
          req.id,
        ),
      );
      return;
    }

    const result = await core.accessor.get(IModelsDevImportService).importModelsDevProvider({
      catalogId: body.catalog_id,
      id: body.id,
      displayName: body.display_name,
      apiKey: body.api_key,
      baseUrl: body.base_url,
    });
    (reply as unknown as StatusReply)
      .code(201)
      .send(
        okEnvelope(
          { provider: result.provider, models_imported: result.modelsImported },
          req.id,
        ),
      );
  } catch (error) {
    if (sendModelsDevImportError(reply, req.id, error)) return;
    throw error;
  }
}

async function handleImportRegistry(
  req: { id: string; body: ProviderCollectionActionBody | undefined },
  reply: { send(payload: unknown): unknown },
  core: Scope,
): Promise<void> {
  try {
    const body = req.body;
    if (body?.url === undefined) {
      reply.send(
        errEnvelope(ErrorCode.VALIDATION_FAILED, 'url is required for :import_registry', req.id),
      );
      return;
    }
    const result = await core.accessor.get(IModelsDevImportService).importCustomRegistry({
      url: body.url,
      apiKey: body.api_key,
    });
    (reply as unknown as StatusReply)
      .code(201)
      .send(
        okEnvelope(
          {
            providers: result.providers,
            models_imported: result.modelsImported,
            credential_env: result.credentialEnv,
          },
          req.id,
        ),
      );
  } catch (error) {
    if (sendModelsDevImportError(reply, req.id, error)) return;
    throw error;
  }
}

type ProviderCollectionActionExtra = {
  readonly core: Scope;
  readonly req: {
    readonly id: string;
    readonly body: ProviderCollectionActionBody | undefined;
  };
  readonly reply: { readonly send: (payload: unknown) => unknown };
};

type ProviderCollectionActionCtx = ProviderCollectionActionExtra & {
  readonly id: string;
  readonly body: unknown;
};

const providerCollectionActions: ActionTable<
  'refresh_oauth' | 'refresh' | 'import_catalog' | 'import_registry',
  ProviderCollectionActionExtra
> = {
  refresh_oauth: { handle: refreshOAuthProvidersAction },
  refresh: { handle: refreshProvidersAction },
  import_catalog: { handle: importCatalogProviderAction },
  import_registry: { handle: importRegistryProviderAction },
};

async function refreshOAuthProvidersAction(ctx: ProviderCollectionActionCtx): Promise<void> {
  const result = await (await loadOAuth(ctx.core)).refreshOAuthProviderModels();
  ctx.reply.send(okEnvelope(result, ctx.req.id));
}

async function refreshProvidersAction(ctx: ProviderCollectionActionCtx): Promise<void> {
  const result = await (await loadDiscovery(ctx.core)).refreshProviderModels({ scope: 'all' });
  ctx.reply.send(okEnvelope(result, ctx.req.id));
}

async function importCatalogProviderAction(ctx: ProviderCollectionActionCtx): Promise<void> {
  await enqueueProviderWrite(() => handleImportCatalog(ctx.req, ctx.reply, ctx.core));
}

async function importRegistryProviderAction(ctx: ProviderCollectionActionCtx): Promise<void> {
  await enqueueProviderWrite(() => handleImportRegistry(ctx.req, ctx.reply, ctx.core));
}

function toFetchModelsWire(result: FetchProviderModelsResult): FetchProviderModelsResponse {
  if (result.ok) {
    return {
      ok: true,
      models: result.models.map((model) => ({
        id: model.id,
        ...(model.ownedBy !== undefined ? { owned_by: model.ownedBy } : {}),
      })),
    };
  }
  const kind =
    result.kind === 'notFound'
      ? 'not_found'
      : result.kind === 'tooLarge'
        ? 'too_large'
        : result.kind;
  return {
    ok: false,
    kind,
    ...(result.status !== undefined ? { status: result.status } : {}),
    ...(result.detail !== undefined ? { detail: result.detail } : {}),
  };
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
  body: z.infer<typeof replaceProviderRequestSchema>,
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
