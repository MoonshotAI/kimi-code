import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { applySectionToToml } from '#/app/config/toml';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { PROVIDER_REGISTRIES_SECTION } from '#/features/providerCatalog/config/configSection';
import { IKosongConfigService } from '#/features/providerCatalog/config/kosongConfig';
import { declaredProviderCredential } from '#/features/providerCatalog/config/provider-credential';
import { secondaryModelConfigSavedProperties } from '#/features/subagent/session/secondaryModelTelemetry';

import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';
import { patchConfigRequestSchema, type ConfigResponse, type PatchConfigRequest } from '../protocol/rest-config';
import type { KapOperationContext } from './context';
import { parseOperationInput } from './input';

type ConfigContext = Pick<KapOperationContext, 'core'>;
type ProviderResponse = ConfigResponse['providers'][string];

/** The global configuration as clients see it, with secrets left out. */
export async function getConfig({ core }: ConfigContext): Promise<ConfigResponse> {
  const config = core.accessor.get(IConfigService);
  await config.ready;
  return toConfigResponse(config.getAll(), core.accessor.get(IConfigRegistry), config.diagnostics());
}

/**
 * Merges a patch into the global configuration and returns the result. A
 * section that cannot be saved refuses the whole call as a validation failure,
 * with what went wrong as its `cause`; sections saved before it stay saved.
 */
export async function updateConfig({ core }: ConfigContext, input: PatchConfigRequest): Promise<ConfigResponse> {
  const patch = parseOperationInput(patchConfigRequestSchema, input);
  try {
    const config = core.accessor.get(IConfigService);
    await config.ready;
    const camelPatch = convertKeysSnakeToCamel(patch) as Record<string, unknown>;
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
    return toConfigResponse(config.getAll(), core.accessor.get(IConfigRegistry), config.diagnostics());
  } catch (error) {
    const refusal = new KapError(ErrorCode.VALIDATION_FAILED, error instanceof Error ? error.message : String(error));
    refusal.cause = error;
    throw refusal;
  }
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
