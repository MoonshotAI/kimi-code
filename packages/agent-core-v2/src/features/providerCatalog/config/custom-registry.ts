import { readApiErrorMessage, KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import {
  KIMI_CODE_PLATFORM_ID,
  type ManagedKimiConfigShape,
  type ManagedKimiModelAlias,
  type ManagedKimiProviderRegistry,
} from './managedModels';
import { CUSTOM_REGISTRY_MODEL_FIELDS, mergeRefreshedModelAlias } from './model-alias-merge';
import { OPEN_PLATFORMS } from './open-platform';
import { credentialConflictMessage, nonEmptyString } from './provider-credential';
import { isPlainObject as isRecord } from '#/app/config/configPure';

export type { ManagedKimiConfigShape, ManagedKimiProviderRegistry };

export interface CustomRegistryRequest {
  readonly url: string;
  readonly apiKey: string;
}

export interface CustomRegistryTarget {
  readonly id: string;
  readonly registry: ManagedKimiProviderRegistry;
}

export function providerRegistryIdOf(provider: unknown): string | undefined {
  return isRecord(provider) ? nonEmptyString(provider['registry']) : undefined;
}

export function withProviderRegistryCredential(
  provider: Readonly<Record<string, unknown>>,
  registry: ManagedKimiProviderRegistry,
): Record<string, unknown> {
  const { apiKey: _apiKey, apiKeyEnv: _apiKeyEnv, ...rest } = provider;
  const apiKey = nonEmptyString(registry.apiKey);
  const apiKeyEnv = nonEmptyString(registry.apiKeyEnv);
  return {
    ...rest,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
  };
}

export function syncProviderRegistryCredential<T extends object>(
  providers: Readonly<Record<string, T>>,
  registryId: string,
  registry: ManagedKimiProviderRegistry,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(providers).map(([providerId, provider]) => [
      providerId,
      providerRegistryIdOf(provider) === registryId
        ? (withProviderRegistryCredential(provider as Record<string, unknown>, registry) as T)
        : provider,
    ]),
  );
}

export function findProviderRegistryId(
  registries: Readonly<Record<string, unknown>> | undefined,
  url: string,
): string | undefined {
  for (const [id, registry] of Object.entries(registries ?? {})) {
    if (isRecord(registry) && registry['url'] === url) return id;
  }
  return undefined;
}

export function allocateProviderRegistryId(
  registries: Readonly<Record<string, unknown>> | undefined,
  url: string,
): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    host = url;
  }
  const base =
    host
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || 'registry';
  const taken = registries ?? {};
  if (!(base in taken)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${String(suffix)}`;
    if (!(candidate in taken)) return candidate;
  }
}

export function providerRegistryEnvMissingMessage(registryId: string, envName: string): string {
  return `Provider registry "${registryId}" declares api_key_env = "${envName}" in config.toml, but the environment variable is not set or is empty.`;
}

export function resolveProviderRegistryApiKey(
  registryId: string,
  registry: ManagedKimiProviderRegistry,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const apiKey = nonEmptyString(registry.apiKey);
  const apiKeyEnv = nonEmptyString(registry.apiKeyEnv);
  if (apiKey !== undefined && apiKeyEnv !== undefined) {
    throw new Error(credentialConflictMessage('Provider registry', registryId, 'apiKey', 'apiKeyEnv'));
  }
  if (apiKey !== undefined) return apiKey;
  if (apiKeyEnv === undefined) return '';
  const fromEnv = nonEmptyString(env[apiKeyEnv]);
  if (fromEnv === undefined) {
    throw new Error(providerRegistryEnvMissingMessage(registryId, apiKeyEnv));
  }
  return fromEnv;
}

export interface FetchCustomRegistryOptions {
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly userAgent?: string;
}

export type CustomRegistryProviderType =
  | 'anthropic'
  | 'openai'
  | 'openai_responses'
  | 'google-genai'
  | 'kimi';

export interface CustomRegistryModelUpgrade {
  readonly model: string;
  readonly migration_markdown: string;
  readonly retirement_at?: string | null;
}

export interface CustomRegistryModelEntry {
  readonly id: string;
  readonly name?: string;
  readonly limit?: { context?: number; output?: number };
  readonly tool_call?: boolean;
  readonly reasoning?: boolean;
  readonly modalities?: {
    input?: readonly string[];
    output?: readonly string[];
  };
  readonly support_efforts?: readonly string[];
  readonly default_effort?: string;
  readonly off_effort?: string;
  readonly always_thinking?: boolean;
  readonly upgrade?: CustomRegistryModelUpgrade;
}

export interface CustomRegistryProviderEntry {
  readonly id: string;
  readonly name: string;
  readonly api: string;
  readonly type: CustomRegistryProviderType;
  readonly env?: readonly string[];
  readonly search_url?: string;
  readonly feedback_url?: string;
  readonly models: Record<string, CustomRegistryModelEntry>;
}

export const CUSTOM_REGISTRY_DEFAULT_MAX_CONTEXT = 131072;
export const CUSTOM_REGISTRY_DEFAULT_CAPABILITIES = ['tool_use'] as const;

const ALLOWED_PROVIDER_TYPES: ReadonlySet<CustomRegistryProviderType> = new Set([
  'anthropic',
  'openai',
  'openai_responses',
  'google-genai',
  'kimi',
]);

const RESERVED_PROVIDER_IDS: ReadonlySet<string> = new Set([
  KIMI_CODE_PLATFORM_ID,
  KIMI_CODE_PROVIDER_NAME,
  ...OPEN_PLATFORMS.map((platform) => platform.id),
]);

export function isReservedProviderId(providerId: string): boolean {
  return RESERVED_PROVIDER_IDS.has(providerId);
}

export function reservedProviderIdMessage(providerId: string): string {
  return `Custom registry provider id "${providerId}" is reserved by Kimi Code.`;
}

export function oauthManagedProviderMessage(providerId: string): string {
  return `Custom registry provider "${providerId}" is managed by OAuth; log out before importing it.`;
}

function assertCustomRegistryProviderId(providerId: string): void {
  if (isReservedProviderId(providerId)) {
    throw new Error(reservedProviderIdMessage(providerId));
  }
}

function normalizedEndpoint(value: unknown): string | undefined {
  return nonEmptyString(value)?.replace(/\/+$/, '');
}

export class CustomRegistryApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'CustomRegistryApiError';
    this.status = status;
  }
}

function isAllowedProviderType(value: unknown): value is CustomRegistryProviderType {
  return typeof value === 'string' && ALLOWED_PROVIDER_TYPES.has(value as CustomRegistryProviderType);
}

function toStringArrayOrUndefined(value: unknown): readonly string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return undefined;
    out.push(item);
  }
  return out;
}

const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

function isValidRetirementAt(value: unknown): value is string | null | undefined {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && RFC3339_PATTERN.test(value) && Number.isFinite(Date.parse(value)))
  );
}

function toModelEntry(value: unknown): CustomRegistryModelEntry | undefined {
  if (!isRecord(value)) return undefined;
  const id = value['id'];
  if (typeof id !== 'string' || id.length === 0) return undefined;

  const entry: {
    id: string;
    name?: string;
    limit?: { context?: number; output?: number };
    tool_call?: boolean;
    reasoning?: boolean;
    modalities?: { input?: readonly string[]; output?: readonly string[] };
    support_efforts?: readonly string[];
    default_effort?: string;
    off_effort?: string;
    always_thinking?: boolean;
    upgrade?: CustomRegistryModelUpgrade;
  } = { id };

  const name = value['name'];
  if (typeof name === 'string' && name.length > 0) entry.name = name;

  const limit = value['limit'];
  if (isRecord(limit)) {
    const context = limit['context'];
    const output = limit['output'];
    const parsedLimit: { context?: number; output?: number } = {};
    if (typeof context === 'number' && Number.isFinite(context) && context > 0) {
      parsedLimit.context = Math.floor(context);
    }
    if (typeof output === 'number' && Number.isFinite(output) && output > 0) {
      parsedLimit.output = Math.floor(output);
    }
    if (parsedLimit.context !== undefined || parsedLimit.output !== undefined) {
      entry.limit = parsedLimit;
    }
  }

  if (typeof value['tool_call'] === 'boolean') entry.tool_call = value['tool_call'];
  if (typeof value['reasoning'] === 'boolean') entry.reasoning = value['reasoning'];

  const supportEfforts = toStringArrayOrUndefined(value['support_efforts']);
  if (supportEfforts !== undefined) entry.support_efforts = supportEfforts;
  const defaultEffort = value['default_effort'];
  if (typeof defaultEffort === 'string' && defaultEffort.length > 0) {
    entry.default_effort = defaultEffort;
  }
  const offEffort = nonEmptyString(value['off_effort']);
  if (offEffort !== undefined) entry.off_effort = offEffort;
  if (value['always_thinking'] === true) entry.always_thinking = true;

  const modalities = value['modalities'];
  if (isRecord(modalities)) {
    const input = toStringArrayOrUndefined(modalities['input']);
    const output = toStringArrayOrUndefined(modalities['output']);
    if (input !== undefined || output !== undefined) {
      entry.modalities = {
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
      };
    }
  }

  const rawUpgrade = value['upgrade'];
  if (rawUpgrade !== undefined && rawUpgrade !== null) {
    if (!isRecord(rawUpgrade)) {
      throw new Error(`Invalid upgrade for model "${id}": expected an object.`);
    }
    const targetModel = nonEmptyString(rawUpgrade['model']);
    if (targetModel === undefined) {
      throw new Error(`Invalid upgrade for model "${id}": expected a non-empty target model.`);
    }
    const migrationMarkdown = rawUpgrade['migration_markdown'];
    if (typeof migrationMarkdown !== 'string') {
      throw new TypeError(`Invalid upgrade for model "${id}": migration_markdown must be a string.`);
    }
    const retirementAt = rawUpgrade['retirement_at'];
    if (!isValidRetirementAt(retirementAt)) {
      throw new Error(`Invalid upgrade for model "${id}": retirement_at must be an RFC3339 timestamp or null.`);
    }
    entry.upgrade = {
      model: targetModel,
      migration_markdown: migrationMarkdown,
      retirement_at: retirementAt,
    };
  }

  return entry;
}

function toProviderEntry(value: unknown): CustomRegistryProviderEntry | undefined {
  if (!isRecord(value)) return undefined;
  const id = value['id'];
  const name = value['name'];
  const api = value['api'];
  const type = value['type'];
  const models = value['models'];

  if (typeof id !== 'string' || id.length === 0) return undefined;
  if (typeof name !== 'string' || name.length === 0) return undefined;
  if (typeof api !== 'string' || api.length === 0) return undefined;
  if (!isAllowedProviderType(type)) return undefined;
  if (!isRecord(models)) return undefined;

  const parsedModels: Record<string, CustomRegistryModelEntry> = {};
  for (const [key, raw] of Object.entries(models)) {
    const modelEntry = toModelEntry(raw);
    if (modelEntry === undefined) continue;
    parsedModels[key] = modelEntry;
  }

  const env = toStringArrayOrUndefined(value['env']);
  const searchUrl = nonEmptyString(value['search_url']);
  const feedbackUrl = nonEmptyString(value['feedback_url']);
  const entry: {
    id: string;
    name: string;
    api: string;
    type: CustomRegistryProviderType;
    env?: readonly string[];
    search_url?: string;
    feedback_url?: string;
    models: Record<string, CustomRegistryModelEntry>;
  } = {
    id,
    name,
    api,
    type,
    models: parsedModels,
  };
  if (env !== undefined) entry.env = env;
  if (searchUrl !== undefined) entry.search_url = searchUrl;
  if (feedbackUrl !== undefined) entry.feedback_url = feedbackUrl;

  return entry;
}

export async function fetchCustomRegistry(
  request: CustomRegistryRequest,
  options: FetchCustomRegistryOptions = {},
): Promise<Record<string, CustomRegistryProviderEntry>> {
  const { signal, fetchImpl = fetch, userAgent } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (userAgent !== undefined) {
    headers['User-Agent'] = userAgent;
  }
  if (request.apiKey.length > 0) {
    headers['Authorization'] = `Bearer ${request.apiKey}`;
  }

  const init: RequestInit = { headers };
  if (signal !== undefined) init.signal = signal;

  const response = await fetchImpl(request.url, init);
  if (!response.ok) {
    const message = await readApiErrorMessage(
      response,
      `Failed to fetch custom registry at ${request.url} (HTTP ${response.status}).`,
    );
    throw new CustomRegistryApiError(message, response.status);
  }

  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    throw new Error(
      `Unexpected custom registry response at ${request.url}: expected a JSON object keyed by provider id.`,
    );
  }

  const out: Record<string, CustomRegistryProviderEntry> = {};
  for (const [key, raw] of Object.entries(payload)) {
    const entry = toProviderEntry(raw);
    if (entry === undefined) {
      console.warn(
        `[custom-registry] Skipping invalid entry "${key}" at ${request.url}: missing required fields or unsupported type (id, name, api, type, models).`,
      );
      continue;
    }
    out[key] = entry;
  }

  return out;
}

export function capabilitiesFromCustomEntry(model: CustomRegistryModelEntry): string[] {
  const caps = new Set<string>();
  if (model.tool_call === true) caps.add('tool_use');
  if (
    model.reasoning === true ||
    model.always_thinking === true ||
    (model.support_efforts?.length ?? 0) > 0
  ) {
    caps.add('thinking');
  }
  if (model.always_thinking === true) caps.add('always_thinking');
  if (model.modalities?.input?.includes('image') === true) caps.add('image_in');
  if (model.modalities?.input?.includes('video') === true) caps.add('video_in');
  if (model.modalities?.output?.includes('image') === true) caps.add('image_out');
  if (model.modalities?.output?.includes('audio') === true) caps.add('audio_out');
  return [...caps];
}

function hasRichCapabilityHints(model: CustomRegistryModelEntry): boolean {
  return (
    typeof model.tool_call === 'boolean' ||
    typeof model.reasoning === 'boolean' ||
    model.always_thinking === true ||
    model.modalities !== undefined ||
    model.support_efforts !== undefined
  );
}

function resolveMaxContextSize(model: CustomRegistryModelEntry): number {
  const context = model.limit?.context;
  const output = model.limit?.output;
  if (typeof context === 'number' && Number.isInteger(context) && context > 0) {
    return context;
  }
  if (typeof output === 'number' && Number.isInteger(output) && output > 0) {
    return output;
  }
  return CUSTOM_REGISTRY_DEFAULT_MAX_CONTEXT;
}

function resolveMaxOutputSize(model: CustomRegistryModelEntry): number | undefined {
  const output = model.limit?.output;
  if (typeof output === 'number' && Number.isInteger(output) && output > 0) {
    return output;
  }
  return undefined;
}

function resolveCapabilities(model: CustomRegistryModelEntry): string[] {
  if (hasRichCapabilityHints(model)) {
    return capabilitiesFromCustomEntry(model);
  }
  return [...CUSTOM_REGISTRY_DEFAULT_CAPABILITIES];
}

function changedActiveEndpoint(previous: unknown, next: string | undefined): boolean {
  const nextNorm = normalizedEndpoint(next);
  return nextNorm !== undefined && normalizedEndpoint(previous) !== nextNorm;
}

function assertRegistryProviderWritable(
  existing: unknown,
  entry: CustomRegistryProviderEntry,
  target: CustomRegistryTarget,
): void {
  assertCustomRegistryProviderId(entry.id);
  if (isRecord(existing) && existing['oauth'] !== undefined) {
    throw new Error(oauthManagedProviderMessage(entry.id));
  }
  if (providerRegistryIdOf(existing) !== target.id || !isRecord(existing)) return;
  if (
    nonEmptyString(target.registry.apiKeyEnv) !== undefined &&
    (normalizedEndpoint(existing['baseUrl']) !== normalizedEndpoint(entry.api) ||
      changedActiveEndpoint(existing['searchUrl'], entry.search_url) ||
      changedActiveEndpoint(existing['feedbackUrl'], entry.feedback_url))
  ) {
    throw new Error(
      `Custom registry provider "${entry.id}" changed endpoint while [provider_registries.${target.id}] uses api_key_env. Remove api_key_env, re-import the registry, verify the new endpoint, then restore api_key_env.`,
    );
  }
}

export function applyCustomRegistryProvider(
  config: ManagedKimiConfigShape,
  entry: CustomRegistryProviderEntry,
  target: CustomRegistryTarget,
  priorProviders?: Readonly<Record<string, unknown>>,
): void {
  const providerKey = entry.id;
  const existing = priorProviders?.[providerKey] ?? config.providers[providerKey];
  assertRegistryProviderWritable(existing, entry, target);
  const providerRecord = withProviderRegistryCredential(
    { type: entry.type, baseUrl: entry.api, registry: target.id },
    target.registry,
  );
  if (entry.search_url !== undefined) providerRecord['searchUrl'] = entry.search_url;
  if (entry.feedback_url !== undefined) providerRecord['feedbackUrl'] = entry.feedback_url;
  if (isRecord(existing) && typeof existing['displayName'] === 'string') {
    providerRecord['displayName'] = existing['displayName'];
  }
  config.providers[providerKey] = providerRecord as ManagedKimiConfigShape['providers'][string];

  const existingModels = config.models ?? {};
  const upstreamKeys = new Set(
    Object.keys(entry.models).map((modelKey) => `${providerKey}/${modelKey}`),
  );
  for (const [key, alias] of Object.entries(existingModels)) {
    if (isRecord(alias) && alias['provider'] === providerKey && !upstreamKeys.has(key)) {
      delete existingModels[key];
    }
  }

  const modelEntries = Object.entries(entry.models);
  for (const [modelKey, model] of modelEntries) {
    const aliasKey = `${providerKey}/${modelKey}`;
    const maxContextSize = resolveMaxContextSize(model);
    const maxOutputSize = resolveMaxOutputSize(model);
    const capabilities = resolveCapabilities(model);
    const displayName =
      typeof model.name === 'string' && model.name.length > 0 ? model.name : model.id;
    const existing = isRecord(existingModels[aliasKey]) ? existingModels[aliasKey] : {};
    const upgrade = model.upgrade;
    const target =
      upgrade === undefined
        ? undefined
        : modelEntries.find(([, candidate]) => candidate.id === upgrade.model);
    const targetAlias =
      target === undefined || target[1].id === model.id ? undefined : `${providerKey}/${target[0]}`;

    const remoteAlias: ManagedKimiModelAlias = {
      provider: providerKey,
      model: model.id,
      maxContextSize,
      capabilities,
      displayName,
      maxOutputSize,
      supportEfforts: model.support_efforts,
      defaultEffort: model.default_effort,
      offEffort: model.off_effort,
      upgrade:
        targetAlias === undefined || upgrade === undefined
          ? undefined
          : {
              model: targetAlias,
              migrationMarkdown: upgrade.migration_markdown
                .replaceAll('{model_from}', model.id)
                .replaceAll('{model_to}', upgrade.model),
              retirementAt: upgrade.retirement_at ?? undefined,
            },
    };
    existingModels[aliasKey] = mergeRefreshedModelAlias(
      existing,
      remoteAlias,
      CUSTOM_REGISTRY_MODEL_FIELDS,
    );
  }

  config.models = existingModels;
}

export function removeCustomRegistryProvider(
  config: ManagedKimiConfigShape,
  providerId: string,
): void {
  delete config.providers[providerId];

  let removedDefault = false;
  const existingModels = config.models ?? {};
  for (const [key, alias] of Object.entries(existingModels)) {
    if (!isRecord(alias) || alias['provider'] !== providerId) continue;
    delete existingModels[key];
    if (config.defaultModel === key) removedDefault = true;
  }
  config.models = existingModels;

  if (removedDefault) {
    config.defaultModel = undefined;
  }

  if (config['defaultProvider'] === providerId) {
    config['defaultProvider'] = undefined;
  }
}

export function declaredUpgradeTarget(
  config: ManagedKimiConfigShape,
  alias: string | undefined,
): string | undefined {
  const model = alias === undefined ? undefined : config.models?.[alias];
  return isRecord(model) && isRecord(model['upgrade'])
    ? nonEmptyString(model['upgrade']['model'])
    : undefined;
}

export function credentialEnvHints(
  entries: readonly CustomRegistryProviderEntry[],
): Record<string, string> {
  const hints: Record<string, string> = {};
  for (const entry of entries) {
    for (const value of entry.env ?? []) {
      const envName = nonEmptyString(value);
      if (envName !== undefined) {
        hints[entry.id] = envName;
        break;
      }
    }
  }
  return hints;
}

export interface CustomRegistryRemoval {
  readonly prior: Readonly<Record<string, unknown>>;
  readonly previousDefault: string | undefined;
  readonly previousDefaultUpgrade: string | undefined;
  readonly previousDefaultProvider: string | undefined;
}

export function removeCustomRegistryEntries(
  config: ManagedKimiConfigShape,
  entries: Record<string, CustomRegistryProviderEntry>,
  registryId: string,
): CustomRegistryRemoval {
  const surviving = new Set(Object.values(entries).map((entry) => entry.id));
  const removal: CustomRegistryRemoval = {
    prior: { ...config.providers },
    previousDefault: config.defaultModel,
    previousDefaultUpgrade: declaredUpgradeTarget(config, config.defaultModel),
    previousDefaultProvider: config['defaultProvider'] as string | undefined,
  };
  for (const [providerId, provider] of Object.entries(config.providers)) {
    if (!isRecord(provider)) continue;
    if (provider['oauth'] !== undefined || isReservedProviderId(providerId)) continue;
    if (surviving.has(providerId) || providerRegistryIdOf(provider) === registryId) {
      removeCustomRegistryProvider(config, providerId);
    }
  }
  return removal;
}

export type CustomRegistryReplacementKeys = Readonly<Record<string, readonly string[]>>;

export function customRegistryReplacementKeys(
  config: ManagedKimiConfigShape,
  entries: Record<string, CustomRegistryProviderEntry>,
  registryId: string,
): CustomRegistryReplacementKeys {
  const providerIds = new Set(Object.values(entries).map((entry) => entry.id));
  for (const [providerId, provider] of Object.entries(config.providers)) {
    if (!isRecord(provider)) continue;
    if (provider['oauth'] !== undefined || isReservedProviderId(providerId)) continue;
    if (providerRegistryIdOf(provider) === registryId) providerIds.add(providerId);
  }
  const modelIds = new Set<string>();
  for (const [modelId, model] of Object.entries(config.models ?? {})) {
    if (isRecord(model) && providerIds.has(String(model['provider']))) modelIds.add(modelId);
  }
  for (const entry of Object.values(entries)) {
    for (const modelId of Object.keys(entry.models)) {
      modelIds.add(`${entry.id}/${modelId}`);
    }
  }
  return {
    providers: [...providerIds],
    providerRegistries: [registryId],
    models: [...modelIds],
    thinking: ['enabled', 'effort', 'keep'],
  };
}

export function applyCustomRegistryEntries(
  config: ManagedKimiConfigShape,
  entries: Record<string, CustomRegistryProviderEntry>,
  target: CustomRegistryTarget,
  removal?: CustomRegistryRemoval,
): void {
  const entryList = Object.values(entries);
  const priorProviders = removal?.prior ?? config.providers;
  for (const entry of entryList) {
    assertRegistryProviderWritable(priorProviders[entry.id], entry, target);
  }
  const r = removal ?? removeCustomRegistryEntries(config, entries, target.id);
  for (const entry of entryList) {
    applyCustomRegistryProvider(config, entry, target, r.prior);
  }
  config.providerRegistries = { ...config.providerRegistries, [target.id]: target.registry };

  config.defaultModel = [r.previousDefault, r.previousDefaultUpgrade].find(
    (alias) => alias !== undefined && config.models?.[alias] !== undefined,
  );
  config['defaultProvider'] =
    r.previousDefaultProvider !== undefined &&
    config.providers[r.previousDefaultProvider] !== undefined
      ? r.previousDefaultProvider
      : undefined;
  if (r.previousDefault !== undefined && config.defaultModel === undefined) {
    config.thinking = undefined;
  }
}
