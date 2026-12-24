import { IConfigRegistry, IConfigService, ITelemetryService, type Scope } from '@moonshot-ai/agent-core-v2';
import { applySectionToToml } from '@moonshot-ai/agent-core-v2/app/config/toml';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { PROVIDER_REGISTRIES_SECTION } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/configSection';
import { IKosongConfigService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/kosongConfig';
import { ICloudSecondaryModelService } from '@moonshot-ai/agent-core-v2/features/subagent/session/cloudSecondaryModel';
import type { SecondaryModelConfig } from '@moonshot-ai/agent-core-v2/features/subagent/session/configSection';
import { secondaryModelConfigSavedProperties } from '@moonshot-ai/agent-core-v2/features/subagent/session/secondaryModelTelemetry';
import { declaredProviderCredential } from '@moonshot-ai/kimi-code-account/provider-credential';

import { errEnvelope, okEnvelope } from '../envelope';
import { requestLog } from '../lib/requestLog';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { configResponseSchema, patchConfigRequestSchema } from '../protocol/rest-config';
import type { ConfigResponse } from '../protocol/rest-config';

type ProviderResponse = ConfigResponse['providers'][string];

interface ConfigRouteHost {
  get(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (
      req: { id: string },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
}

export function registerConfigRoutes(app: ConfigRouteHost, core: Scope): void {
  const registry = core.accessor.get(IConfigRegistry);
  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/config',
      success: { data: configResponseSchema },
      description: 'Get the global Kimi configuration (secrets redacted)',
      tags: ['config'],
    },
    async (req, reply) => {
      const config = core.accessor.get(IConfigService);
      await config.ready;
      reply.send(
        okEnvelope(
          withCloudSecondaryModel(core, toConfigResponse(config.getAll(), registry, config.diagnostics())),
          req.id,
        ),
      );
    },
  );
  app.get(getRoute.path, getRoute.options, getRoute.handler as Parameters<ConfigRouteHost['get']>[2]);

  const setRoute = defineRoute(
    {
      method: 'POST',
      path: '/config',
      body: patchConfigRequestSchema,
      success: { data: configResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description: 'Update the global Kimi configuration (merge semantics; null deletes a secondary_model key or pool entry)',
      tags: ['config'],
    },
    async (req, reply) => {
      try {
        const config = core.accessor.get(IConfigService);
        await config.ready;
        const camelPatch = convertKeysSnakeToCamel(req.body) as Record<string, unknown>;
        if (camelPatch['yolo'] === true) {
          camelPatch['defaultPermissionMode'] = 'yolo';
        }
        delete camelPatch['yolo'];
        for (const domain of Object.keys(camelPatch)) {
          if (domain !== 'secondaryModel') {
            await config.set(domain, camelPatch[domain]);
            continue;
          }
          await core.accessor.get(IKosongConfigService).ready;
          const catalog = core.accessor.get(IProviderCatalogService);
          const telemetry = core.accessor.get(ITelemetryService);
          try {
            await config.set(domain, camelPatch[domain]);
          } catch (error) {
            telemetry.track2(
              'secondary_model_config_saved',
              secondaryModelConfigSavedProperties(config, catalog, 'error', error),
            );
            throw error;
          }
          telemetry.track2(
            'secondary_model_config_saved',
            secondaryModelConfigSavedProperties(config, catalog, 'ok'),
          );
        }
        const response = withCloudSecondaryModel(
          core,
          toConfigResponse(config.getAll(), registry, config.diagnostics()),
        );
        const changedFields = Object.keys(req.body as Record<string, unknown>);
        requestLog(req)?.info({ changedFields }, 'config updated');
        reply.send(okEnvelope(response, req.id));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        requestLog(req)?.error({ err: error }, 'config update failed');
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, message, req.id));
      }
    },
  );
  app.post(setRoute.path, setRoute.options, setRoute.handler as Parameters<ConfigRouteHost['post']>[2]);
}

function withCloudSecondaryModel(core: Scope, response: ConfigResponse): ConfigResponse {
  const local = response['secondary_model'] as SecondaryModelConfig | null | undefined;
  const hasLocalPool =
    Object.keys(local?.models ?? {}).length > 0 || (local?.providers?.length ?? 0) > 0;
  const cloud = hasLocalPool
    ? undefined
    : core.accessor
        .get(ICloudSecondaryModelService)
        .resolvePool(core.accessor.get(IProviderCatalogService));
  return {
    ...response,
    secondary_model_cloud:
      cloud === undefined
        ? null
        : {
            version: cloud.version,
            models: cloud.pool.models,
            ...(cloud.pool.followMain === true ? { follow_main: true } : {}),
            ...(cloud.pool.rule !== undefined ? { rule: cloud.pool.rule } : {}),
          },
  };
}

export function toConfigResponse(
  resolved: Record<string, unknown>,
  registry: IConfigRegistry,
  diagnostics: readonly { domain?: string; message: string }[] = [],
): ConfigResponse {
  const wire: Record<string, unknown> = {};
  const registries = resolved[PROVIDER_REGISTRIES_SECTION];
  for (const [domain, value] of Object.entries(resolved)) {
    if (domain === PROVIDER_REGISTRIES_SECTION) continue;
    let output = value;
    if (domain === 'hosts') {
      const section: Record<string, unknown> = {};
      applySectionToToml(section, domain, value, registry);
      output = section['hosts'];
    }
    wire[camelToSnake(domain)] =
      domain === 'providers'
        ? toProviderResponses(value, registries)
        : domain === 'models'
          ? toModelResponses(value)
          : domain === 'services'
            ? toServiceResponses(value)
            : output;
  }
  const defaultPermissionMode = resolved['defaultPermissionMode'];
  if (typeof defaultPermissionMode === 'string') {
    wire['yolo'] = defaultPermissionMode === 'yolo';
  }
  if (wire['providers'] === undefined) {
    wire['providers'] = {};
  }
  if (diagnostics.length > 0) {
    wire['warnings'] = diagnostics.map((diagnostic) =>
      diagnostic.domain === undefined
        ? { message: diagnostic.message }
        : { domain: diagnostic.domain, message: diagnostic.message },
    );
  }
  return wire as ConfigResponse;
}

interface ProviderLike {
  readonly type?: unknown;
  readonly baseUrl?: unknown;
  readonly defaultModel?: unknown;
  readonly apiKey?: unknown;
  readonly apiKeyEnv?: unknown;
  readonly oauth?: unknown;
  readonly registry?: unknown;
}

function toProviderResponses(
  value: unknown,
  registries: unknown,
): Record<string, ProviderResponse> {
  const result: Record<string, ProviderResponse> = {};
  if (!isPlainObject(value)) return result;
  for (const [id, raw] of Object.entries(value)) {
    const provider = raw as ProviderLike;
    const registryId = nonEmpty(provider.registry);
    const registry =
      registryId !== undefined && isPlainObject(registries) && isPlainObject(registries[registryId])
        ? registries[registryId]
        : undefined;
    result[id] = {
      type: typeof provider.type === 'string' ? provider.type : '',
      base_url: nonEmpty(provider.baseUrl),
      default_model: nonEmpty(provider.defaultModel),
      api_key_env: nonEmpty(registryId === undefined ? provider.apiKeyEnv : registry?.['apiKeyEnv']),
      has_api_key:
        registryId === undefined
          ? hasProviderCredential(provider)
          : hasRegistryCredential(id, provider, registry),
    };
  }
  return result;
}

function hasRegistryCredential(
  id: string,
  provider: ProviderLike,
  registry: Record<string, unknown> | undefined,
): boolean {
  const declared = declaredProviderCredential(provider, id, registry);
  if (declared.kind === 'inline') return true;
  if (declared.kind === 'env') return nonEmpty(process.env[declared.apiKeyEnv]) !== undefined;
  return false;
}

function hasProviderCredential(provider: ProviderLike): boolean {
  if (nonEmpty(provider.apiKey) !== undefined) return true;
  const apiKeyEnv = nonEmpty(provider.apiKeyEnv);
  if (apiKeyEnv !== undefined) return nonEmpty(process.env[apiKeyEnv]) !== undefined;
  if (provider.oauth !== undefined) return true;
  return false;
}

interface ModelLike {
  readonly apiKey?: unknown;
  readonly oauth?: unknown;
}

function toModelResponses(value: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!isPlainObject(value)) return result;
  for (const [id, raw] of Object.entries(value)) {
    if (!isPlainObject(raw)) {
      result[id] = raw;
      continue;
    }
    const { apiKey: _apiKey, oauth: _oauth, ...rest } = raw as ModelLike & Record<string, unknown>;
    result[id] = { ...rest, has_api_key: hasModelCredential(raw as ModelLike) };
  }
  return result;
}

function hasModelCredential(model: ModelLike): boolean {
  if (nonEmpty(model.apiKey) !== undefined) return true;
  if (model.oauth !== undefined) return true;
  return false;
}

function toServiceResponses(value: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!isPlainObject(value)) return result;
  for (const [id, raw] of Object.entries(value)) {
    if (!isPlainObject(raw)) {
      result[id] = raw;
      continue;
    }
    const { apiKey: _apiKey, oauth: _oauth, customHeaders, ...rest } = raw as ModelLike & {
      customHeaders?: unknown;
    } & Record<string, unknown>;
    result[id] = {
      ...rest,
      has_api_key: hasModelCredential(raw as ModelLike),
      custom_header_keys: isPlainObject(customHeaders) ? Object.keys(customHeaders) : undefined,
    };
  }
  return result;
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAP_VALUED_CONFIG_KEYS = new Set(['providers', 'models']);
const VERBATIM_SUBTREE_CONFIG_KEYS = new Set(['experimental', 'raw']);

function convertKeysSnakeToCamel(
  obj: unknown,
  mode: 'camel' | 'map-keys' | 'verbatim' = 'camel',
): unknown {
  if (mode === 'verbatim') {
    if (Array.isArray(obj)) {
      return obj.map((item) => convertKeysSnakeToCamel(item, 'verbatim'));
    }
    if (isPlainObject(obj)) {
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(obj)) {
        result[key] = convertKeysSnakeToCamel(value, 'verbatim');
      }
      return result;
    }
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => convertKeysSnakeToCamel(item, 'camel'));
  }
  if (isPlainObject(obj)) {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      const nextMode =
        mode === 'camel' && VERBATIM_SUBTREE_CONFIG_KEYS.has(key)
          ? 'verbatim'
          : mode === 'camel' && MAP_VALUED_CONFIG_KEYS.has(key)
            ? 'map-keys'
            : 'camel';
      result[mode === 'map-keys' ? key : snakeToCamel(key)] = convertKeysSnakeToCamel(
        value,
        nextMode,
      );
    }
    return result;
  }
  return obj;
}

function snakeToCamel(str: string): string {
  return str.replaceAll(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function camelToSnake(str: string): string {
  return str.replaceAll(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}
