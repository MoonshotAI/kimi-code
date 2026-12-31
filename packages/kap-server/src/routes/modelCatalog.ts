import {
  createProvider,
  deleteProvider,
  deleteProviderRegistry,
  fetchProviderModels,
  getCatalogProvider,
  getProvider,
  importCatalogProvider,
  importProviderRegistry,
  KapError,
  listCatalogProviders,
  listModels,
  listProviders,
  refreshAllProviderModels,
  refreshOAuthProviderModels,
  refreshProvider,
  replaceProvider,
  setDefaultModel,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import type { FetchProviderModelsResult } from '@moonshot-ai/kimi-code-product/provider-models';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { replyWithKapError, replyWithOperation } from '../lib/kapOperation';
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
import { type ActionTable, runAction } from './action-dispatch';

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

interface OperationRequest {
  readonly id: string;
}

type OperationReply = { send(payload: unknown): unknown };

/** Answers 201 with what the operation created. */
async function replyCreated<T>(req: OperationRequest, reply: OperationReply, run: () => Promise<T>): Promise<void> {
  let created: T;
  try {
    created = await run();
  } catch (error) {
    if (replyWithKapError(req, reply, error)) return;
    throw error;
  }
  (reply as unknown as StatusReply).code(201).send(okEnvelope(created, req.id));
}

/** Answers 204 with no body once the operation is done. */
async function replyNoContent(req: OperationRequest, reply: OperationReply, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (replyWithKapError(req, reply, error)) return;
    throw error;
  }
  (reply as unknown as StatusReply).code(204).send();
}

export function registerModelCatalogRoutes(app: ModelCatalogRouteHost, core: Scope): void {
  const context: KapOperationContext = { core };
  const listModelsRoute = defineRoute(
    {
      method: 'GET',
      path: '/models',
      success: { data: listModelsResponseSchema },
      description: 'List configured model aliases',
      tags: ['models'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await listModels(context), req.id));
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
      await replyWithOperation(req, reply, () => setDefaultModel(context, req.params));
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
      reply.send(okEnvelope(await listProviders(context), req.id));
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
      await replyCreated(req, reply, () => createProvider(context, req.body));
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
      await replyWithOperation(req, reply, () => replaceProvider(context, req.params, req.body));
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
        extra: { context, req, reply },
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
        'Fetch the model list of a custom OpenAI/Anthropic-compatible provider from the server host. Used by Web clients so browser CORS, Content Security Policy, mixed-content, and client-vs-server network location do not block discovery. Credentials come from `api_key`, or from the saved `provider_id` (`api_key` / `api_key_env` and `custom_headers`) when `api_key` is omitted or blank. Tries `/v1/models` and compatibility-suffix fallbacks with a bounded timeout and a 2 MiB response limit; upstream and network failures are returned as a structured result whose `detail` never echoes the API key.',
      tags: ['providers'],
      operationId: 'fetchProviderModels',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () =>
        fetchProviderModels(context, req.body, async (request) => {
          try {
            return toFetchModelsWire(await fetchCustomProviderModels(request));
          } catch (error) {
            if (error instanceof InvalidModelsBaseUrlError) {
              throw new KapError(ErrorCode.VALIDATION_FAILED, error.message);
            }
            throw error;
          }
        }),
      );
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
      await replyWithOperation(req, reply, () => refreshProvider(context, req.params));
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
      await replyWithOperation(req, reply, () => getProvider(context, req.params));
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
      await replyNoContent(req, reply, () => deleteProvider(context, req.params));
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
      await replyNoContent(req, reply, () => deleteProviderRegistry(context, req.params));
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
      await replyWithOperation(req, reply, () => listCatalogProviders(context));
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
      await replyWithOperation(req, reply, () => getCatalogProvider(context, req.params));
    },
  );
  app.get(
    getCatalogProviderRoute.path,
    getCatalogProviderRoute.options,
    getCatalogProviderRoute.handler as Parameters<ModelCatalogRouteHost['get']>[2],
  );
}

type ProviderCollectionActionExtra = {
  readonly context: KapOperationContext;
  readonly req: {
    readonly id: string;
    readonly body: ProviderCollectionActionBody | undefined;
  };
  readonly reply: { readonly send: (payload: unknown) => unknown };
};

const providerCollectionActions: ActionTable<
  'refresh_oauth' | 'refresh' | 'import_catalog' | 'import_registry',
  ProviderCollectionActionExtra
> = {
  refresh_oauth: {
    handle: ({ context, req, reply }) => replyWithOperation(req, reply, () => refreshOAuthProviderModels(context)),
  },
  refresh: {
    handle: ({ context, req, reply }) => replyWithOperation(req, reply, () => refreshAllProviderModels(context)),
  },
  import_catalog: {
    handle: ({ context, req, reply }) => replyCreated(req, reply, () => importCatalogProvider(context, req.body)),
  },
  import_registry: {
    handle: ({ context, req, reply }) => replyCreated(req, reply, () => importProviderRegistry(context, req.body)),
  },
};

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
