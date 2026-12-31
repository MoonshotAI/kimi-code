import {
  isBusinessMembershipRevokedCode,
  KIMI_CODE_PROVIDER_NAME,
  parseKimiCodeCustomHeaders,
} from '@moonshot-ai/kimi-code-account';
import { OPEN_PLATFORMS } from '#/features/providerCatalog/config/open-platform';
import { KIMI_REGION_PROFILES } from '#/features/serviceRegion/profile';
import {
  isBlockedLoopbackTargetUrl,
  isUrlAllowedAgainstOriginList,
} from '#/features/plugin/app/uiContract';
import {
  apiKeyEnvMissingMessage,
  declaredProviderCredential,
  type DeclaredProviderCredential,
} from '#/features/providerCatalog/config/provider-credential';

import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import {
  createDecorator,
  IInstantiationService,
  type ServiceIdentifier,
} from '#/_base/di/instantiation';
import { Error2, ErrorCodes } from '#/errors';
import type { Event, IWaitUntil } from '#/_base/event';

import {
  createProviderCatalogSync,
  type CatalogModel,
  type CatalogModelDefinition,
  type CatalogProviderInfo,
  type ProviderCatalog,
  type ProviderCatalogChanged,
} from '#human/provider-catalog/catalog';
import type { LlmRemoteErrorMessage } from '@moonshot-ai/core/llm/response';
import {
  ApiKeyCommandError,
  createApiKeyCommandCredentialProvider,
  normalizeApiKeyCommand,
} from '#/features/providerCatalog/config/api-key-command';
import {
  createOAuthCredentialProvider,
  createStaticCredentialProvider,
} from '#human/credentials/credentials';
import {
  modelKey,
  type LlmCredentialProvider,
  type LlmEndpoint,
  type LlmReachability,
  type LlmModelSpec,
  type LlmRequest,
  type ModelCapability,
} from '@moonshot-ai/core/llm/request';
import { createBedrockTokenProvider } from '@moonshot-ai/core/llm/builtin/provider/bedrock/credentials';
import {
  contentsOf,
  createRequester as createCoreRequester,
  requesterContents,
  type InitializedLlmRequester,
  type InitializedLlmRequestPart,
  type LlmRequester,
  type LlmRequestPart,
} from '@moonshot-ai/core/llm/requester';
import { SyntaxRequestFormatError } from '@moonshot-ai/core/llm/protocol/errors';
import { createLlmHeadersTimeoutFetch } from '@moonshot-ai/core/llm/transport/headers-timeout';
import {
  createLlmRequesterExecution,
  runLlmRequest,
  type LlmRequesterExecution,
} from '@moonshot-ai/core/llm/policy/policy';
import { CONFIG_INVALID_ERROR_CODE } from '#/features/providerCatalog/catalog/errors';
import type { Protocol, ProtocolProviderOptions } from './protocol/protocol';
import {
  getProtocolBase,
  listProtocolBases,
  type ProtocolBaseId,
  type ResolvedAdapterIdentity,
} from './protocol/protocol-base';
import type {
  DefaultProviderChangedEvent,
  ProviderConfig,
  ProviderRegistriesSection,
  ProviderRegistryConfig,
  ProvidersChangedEvent,
  ProvidersSection,
  RuntimeProviderModelConfig,
  RuntimeProviderRegistration,
} from './provider/provider';
import {
  coreProviderRequesters,
  getProviderDefinition,
  resolveProviderEndpoint,
} from './provider/provider-definition';

import { ConfigurationRecordStore } from './configuration-store';
import { deepEqual } from './record-diff';
import { routeFor, type ProviderRequesterPresets } from './requester';
import {
  bucketOfRecord,
  rawRecordOf,
  toCatalogModelDefinition,
  toCatalogProviderInfo,
} from './model/catalog-runtime';
import {
  type Model,
  type ModelCatalogItem,
  type ProviderCatalogItem,
  type ProviderCredentialState,
  type SetDefaultModelResponse,
  toProtocolModel,
  toProtocolModelFallback,
  toProtocolProvider,
} from './model/catalog';
import { ModelCatalogErrors } from './model/errors';
import { IHostRequestHeaders } from './model/host-request-headers';
import type {
  DefaultModelChangedEvent,
  ModelRecord,
  ModelsChangedEvent,
  ModelsSection,
} from './model/model';
import {
  deriveProviderId,
  nonEmpty,
  resolveEndpointBaseUrl,
  resolveModelAuthMaterial,
  resolveModelProtocol,
  withAnthropicProfile,
} from './model/model-auth';
import { IModelOAuthTokens } from './model/model-oauth';
import type { ResolvedModelAuthMaterial } from './model/model.types';

type MutableProtocolProviderOptions = {
  -readonly [K in keyof ProtocolProviderOptions]: ProtocolProviderOptions[K];
};

interface DesiredBucket {
  readonly info?: CatalogProviderInfo;
  readonly models: readonly CatalogModelDefinition[];
}

export interface IProviderCatalogService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly onDidChangeModels: Event<ModelsChangedEvent & IWaitUntil>;
  readonly onDidChangeDefaultModel: Event<DefaultModelChangedEvent & IWaitUntil>;
  readonly onDidChangeProviders: Event<ProvidersChangedEvent & IWaitUntil>;
  readonly onDidChangeDefaultProvider: Event<DefaultProviderChangedEvent & IWaitUntil>;

  getModelRecord(id: string): ModelRecord | undefined;
  listModelRecords(): Readonly<Record<string, ModelRecord>>;
  setModelRecord(id: string, model: ModelRecord): Promise<void>;
  deleteModelRecord(id: string): Promise<void>;
  loadModelRecords(models: ModelsSection, defaultModel: string | undefined): void;
  replaceModelRecords(models: ModelsSection): Promise<void>;
  getDefaultModelId(): string | undefined;
  setDefaultModelId(id: string | undefined): Promise<void>;

  getProviderConfig(name: string): ProviderConfig | undefined;
  listProviderConfigs(): Readonly<Record<string, ProviderConfig>>;
  setProviderConfig(name: string, config: ProviderConfig): Promise<void>;
  deleteProviderConfig(name: string): Promise<void>;
  loadProviderConfigs(providers: ProvidersSection, defaultProvider: string | undefined): void;
  replaceProviderConfigs(providers: ProvidersSection): Promise<void>;
  getDefaultProviderId(): string | undefined;
  setDefaultProviderId(id: string | undefined): Promise<void>;

  getProviderRegistry(id: string | undefined): ProviderRegistryConfig | undefined;
  loadProviderRegistries(registries: ProviderRegistriesSection): void;

  registerRuntimeProvider(registration: RuntimeProviderRegistration): readonly string[];
  unregisterRuntimeProvider(providerId: string, ownerPluginId?: string): boolean;
  unregisterPluginRuntimeProviders(ownerPluginId: string): readonly string[];
  getRuntimeProvider(providerId: string): RuntimeProviderRegistration | undefined;
  listRuntimeProviders(): readonly RuntimeProviderRegistration[];
  isRuntimeModel(modelId: string): boolean;
  isKnownDynamicProvider(providerId: string): boolean;
  recordKnownDynamicProvider(providerId: string): void;
  resolveWireModelName(model: Model, effort: string | undefined): string;

  get(id: string): Model;
  findByName(name: string): readonly string[];
  listModels(): Promise<readonly ModelCatalogItem[]>;
  listProviders(): Promise<readonly ProviderCatalogItem[]>;
  getProvider(providerId: string): Promise<ProviderCatalogItem>;
  setDefaultModel(modelId: string): Promise<SetDefaultModelResponse>;
  notifyConfigChanged(): void;

  sync(): void;
  resync(): void;
  aliases(): readonly string[];
  providerIds(): readonly string[];
  providerInfo(providerId: string): CatalogProviderInfo | undefined;
  lookup(alias: string): CatalogModel | undefined;
  onChanged(listener: (event: ProviderCatalogChanged) => void): IDisposable;

  supportedProtocols(): readonly Protocol[];
  resolveAdapterIdentity(protocol: Protocol, providerType?: string): ResolvedAdapterIdentity;
  resolveProviderBaseId(protocol: Protocol, providerType?: string): ProtocolBaseId;
  resolveCapability(
    protocol: Protocol,
    modelName: string,
    providerType?: string,
  ): ModelCapability | undefined;

  createRequester(
    model: Model,
    part?: InitializedLlmRequestPart,
    execution?: LlmRequesterExecution,
  ): InitializedLlmRequester;
}

export const IProviderCatalogService: ServiceIdentifier<IProviderCatalogService> =
  createDecorator<IProviderCatalogService>('providerCatalogService');

const defaultOAuthTokens: IModelOAuthTokens = {
  _serviceBrand: undefined,
  hasCachedAccessToken: () => Promise.resolve(false),
  getAccessToken: () => Promise.reject(new Error('auth.login_required')),
};

const defaultHostRequestHeaders: IHostRequestHeaders = {
  headers: {},
  thirdPartyHeaders: {},
};

export class ProviderCatalogService extends Disposable implements IProviderCatalogService {
  declare readonly _serviceBrand: undefined;

  private readonly modelStore = this._register(
    new ConfigurationRecordStore<ModelRecord>(false, () => this.markDirty()),
  );
  private readonly providerStore = this._register(
    new ConfigurationRecordStore<ProviderConfig>(
      true,
      () => this.markDirty(),
      () => this.markDirty(),
    ),
  );

  readonly ready = Promise.all([this.modelStore.ready, this.providerStore.ready]).then(
    () => undefined,
  );
  readonly onDidChangeModels: Event<ModelsChangedEvent & IWaitUntil> =
    this.modelStore.onDidChangeRecords;
  readonly onDidChangeDefaultModel: Event<DefaultModelChangedEvent & IWaitUntil> =
    this.modelStore.onDidChangeDefaultId;
  readonly onDidChangeProviders: Event<ProvidersChangedEvent & IWaitUntil> =
    this.providerStore.onDidChangeRecords;
  readonly onDidChangeDefaultProvider: Event<DefaultProviderChangedEvent & IWaitUntil> =
    this.providerStore.onDidChangeDefaultId;

  private registries: Readonly<ProviderRegistriesSection> = {};
  private readonly catalog: ProviderCatalog = createProviderCatalogSync();
  private readonly synced = new Map<string, DesiredBucket>();
  private routing = new Map<string, string>();
  private aliasOrder: readonly string[] = [];
  private providerOrder: readonly string[] = [];
  private dirty = true;
  private readonly cache = new Map<string, Model>();
  private readonly detectedReasoningKeys = new Map<string, string>();
  private readonly answeredOrigins = new Set<string>();
  private readonly presets: ProviderRequesterPresets = coreProviderRequesters;
  private readonly runtimeProviders = new Map<string, RuntimeProviderRegistration>();
  private readonly knownDynamicProviders = new Set<string>();
  private readonly runtimeModelsByAlias = new Map<
    string,
    {
      readonly provider: RuntimeProviderRegistration;
      readonly model: RuntimeProviderModelConfig;
    }
  >();

  constructor(
    @IInstantiationService private readonly instantiation?: IInstantiationService,
  ) {
    super();
    this._register(
      this.onChanged((event) => {
        this.invalidate(event.providers);
      }),
    );
    this._register({
      dispose: () => {
        this.catalog.stop();
      },
    });
  }

  protected get oauth(): IModelOAuthTokens {
    return this.instantiation?.invokeFunction((accessor) => accessor.get(IModelOAuthTokens)) ??
      defaultOAuthTokens;
  }

  protected get hostRequestHeaders(): IHostRequestHeaders {
    return this.instantiation?.invokeFunction((accessor) => accessor.get(IHostRequestHeaders)) ??
      defaultHostRequestHeaders;
  }

  getModelRecord(id: string): ModelRecord | undefined {
    return this.modelStore.get(id);
  }

  listModelRecords(): Readonly<Record<string, ModelRecord>> {
    return this.modelStore.list();
  }

  setModelRecord(id: string, model: ModelRecord): Promise<void> {
    return this.modelStore.set(id, model);
  }

  deleteModelRecord(id: string): Promise<void> {
    return this.modelStore.delete(id);
  }

  loadModelRecords(models: ModelsSection, defaultModel: string | undefined): void {
    this.modelStore.load(models, defaultModel);
  }

  replaceModelRecords(models: ModelsSection): Promise<void> {
    return this.modelStore.replace(models);
  }

  getDefaultModelId(): string | undefined {
    return this.modelStore.getDefaultId();
  }

  setDefaultModelId(id: string | undefined): Promise<void> {
    return this.modelStore.setDefaultId(id);
  }

  getProviderConfig(name: string): ProviderConfig | undefined {
    return this.providerStore.get(name);
  }

  listProviderConfigs(): Readonly<Record<string, ProviderConfig>> {
    return this.providerStore.list();
  }

  setProviderConfig(name: string, config: ProviderConfig): Promise<void> {
    return this.providerStore.set(name, config);
  }

  deleteProviderConfig(name: string): Promise<void> {
    return this.providerStore.delete(name);
  }

  loadProviderConfigs(providers: ProvidersSection, defaultProvider: string | undefined): void {
    this.providerStore.load(providers, defaultProvider);
  }

  replaceProviderConfigs(providers: ProvidersSection): Promise<void> {
    return this.providerStore.replace(providers);
  }

  getDefaultProviderId(): string | undefined {
    return this.providerStore.getDefaultId();
  }

  setDefaultProviderId(id: string | undefined): Promise<void> {
    return this.providerStore.setDefaultId(id);
  }

  getProviderRegistry(id: string | undefined): ProviderRegistryConfig | undefined {
    return id === undefined ? undefined : this.registries[id];
  }

  loadProviderRegistries(registries: ProviderRegistriesSection): void {
    const previous = this.registries;
    this.registries = { ...registries };
    const changed = new Set(
      [...Object.keys(previous), ...Object.keys(registries)].filter(
        (id) => !deepEqual(previous[id], registries[id]),
      ),
    );
    if (changed.size === 0) return;
    const affected = Object.entries(this.listProviderConfigs())
      .filter(([, config]) => config.registry !== undefined && changed.has(config.registry))
      .map(([providerId]) => providerId);
    this.invalidate(affected);
  }

  registerRuntimeProvider(registration: RuntimeProviderRegistration): readonly string[] {
    const id = registration.id.trim();
    if (
      id === 'kimi' ||
      id === KIMI_CODE_PROVIDER_NAME ||
      this.providerStore.get(id) !== undefined
    ) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Provider "${id}" conflicts with a built-in or configured static provider and cannot be overridden`,
        { details: { providerId: id } },
      );
    }
    const existing = this.runtimeProviders.get(id);
    if (existing !== undefined && existing.ownerPluginId !== registration.ownerPluginId) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Provider "${id}" is already registered by another plugin`,
        { details: { providerId: id, ownerPluginId: existing.ownerPluginId } },
      );
    }
    const modelIds: string[] = [];
    for (const model of registration.models) {
      const alias = `${id}/${model.id}`;
      if (this.modelStore.get(alias) !== undefined) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Model "${alias}" conflicts with a static model configured in config.toml`,
          { details: { providerId: id, modelId: alias } },
        );
      }
      modelIds.push(alias);
    }
    const normalized: RuntimeProviderRegistration = {
      id,
      name: registration.name,
      ownerPluginId: registration.ownerPluginId,
      transport: structuredClone(registration.transport),
      models: registration.models.map((item) => structuredClone(item)),
    };
    this.runtimeProviders.set(id, normalized);
    this.knownDynamicProviders.add(id);
    this.invalidate([id]);
    this.resync();
    return modelIds;
  }

  unregisterRuntimeProvider(providerId: string, ownerPluginId?: string): boolean {
    const id = providerId.trim();
    const existing = this.runtimeProviders.get(id);
    if (existing === undefined) return false;
    if (ownerPluginId !== undefined && existing.ownerPluginId !== ownerPluginId) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Provider "${id}" is owned by another plugin and cannot be unregistered`,
        { details: { providerId: id } },
      );
    }
    this.runtimeProviders.delete(id);
    this.invalidate([id]);
    this.resync();
    return true;
  }

  unregisterPluginRuntimeProviders(ownerPluginId: string): readonly string[] {
    const removed: string[] = [];
    for (const [id, entry] of this.runtimeProviders) {
      if (entry.ownerPluginId === ownerPluginId) {
        this.runtimeProviders.delete(id);
        removed.push(id);
      }
    }
    if (removed.length > 0) {
      this.invalidate(removed);
      this.resync();
    }
    return removed;
  }

  getRuntimeProvider(providerId: string): RuntimeProviderRegistration | undefined {
    return this.runtimeProviders.get(providerId);
  }

  listRuntimeProviders(): readonly RuntimeProviderRegistration[] {
    return [...this.runtimeProviders.values()];
  }

  isRuntimeModel(modelId: string): boolean {
    this.sync();
    return this.runtimeModelsByAlias.has(modelId);
  }

  isKnownDynamicProvider(providerId: string): boolean {
    const clean = providerId.trim();
    if (!clean) return false;
    return this.runtimeProviders.has(clean) || this.knownDynamicProviders.has(clean);
  }

  recordKnownDynamicProvider(providerId: string): void {
    const clean = providerId.trim();
    if (clean) this.knownDynamicProviders.add(clean);
  }

  resolveWireModelName(model: Model, effort: string | undefined): string {
    return resolveModelWireNameForEffort(model, effort);
  }

  notifyConfigChanged(): void {
    this.resync();
  }

  sync(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.syncAll();
  }

  resync(): void {
    this.dirty = false;
    this.syncAll();
  }

  aliases(): readonly string[] {
    this.sync();
    return this.aliasOrder;
  }

  providerIds(): readonly string[] {
    this.sync();
    return this.providerOrder;
  }

  providerInfo(providerId: string): CatalogProviderInfo | undefined {
    this.sync();
    return this.catalog.providerInfo(providerId);
  }

  lookup(alias: string): CatalogModel | undefined {
    this.sync();
    const bucket = this.routing.get(alias);
    if (bucket === undefined) return undefined;
    return this.catalog.models(bucket).find((model) => model.id === alias);
  }

  onChanged(listener: (event: ProviderCatalogChanged) => void): IDisposable {
    const unsubscribe = this.catalog.onChanged(listener);
    return {
      dispose: () => {
        unsubscribe();
      },
    };
  }

  private markDirty(): void {
    this.dirty = true;
  }

  private syncAll(): void {
    const providers = this.listProviderConfigs();
    const models = this.listModelRecords();
    const defaultProvider = this.getDefaultProviderId();
    const desired = new Map<string, { info?: CatalogProviderInfo; models: CatalogModelDefinition[] }>();
    for (const [providerId, config] of Object.entries(providers)) {
      desired.set(providerId, { info: toCatalogProviderInfo(config), models: [] });
    }
    const routing = new Map<string, string>();
    for (const [alias, record] of Object.entries(models)) {
      const bucket = bucketOfRecord(record, defaultProvider);
      routing.set(alias, bucket);
      let entry = desired.get(bucket);
      if (entry === undefined) {
        entry = { models: [] };
        desired.set(bucket, entry);
      }
      entry.models.push(toCatalogModelDefinition(alias, record, bucket));
    }

    this.runtimeModelsByAlias.clear();
    const activeRuntimeProviderIds: string[] = [];
    for (const [providerId, runtime] of this.runtimeProviders) {
      if (Object.hasOwn(providers, providerId)) continue;
      activeRuntimeProviderIds.push(providerId);
      const entry = {
        info: toRuntimeCatalogProviderInfo(runtime),
        models: [] as CatalogModelDefinition[],
      };
      desired.set(providerId, entry);
      for (const runtimeModel of runtime.models) {
        const alias = `${providerId}/${runtimeModel.id}`;
        if (Object.hasOwn(models, alias)) continue;
        this.runtimeModelsByAlias.set(alias, { provider: runtime, model: runtimeModel });
        const record = toRuntimeModelRecord(runtime, runtimeModel);
        routing.set(alias, providerId);
        entry.models.push(toCatalogModelDefinition(alias, record, providerId));
      }
    }

    this.routing = routing;
    this.aliasOrder = [...routing.keys()];
    this.providerOrder = [...Object.keys(providers), ...activeRuntimeProviderIds];

    for (const [providerId, bucket] of desired) {
      const next: DesiredBucket = { info: bucket.info, models: bucket.models };
      const previous = this.synced.get(providerId);
      if (previous !== undefined && deepEqual(previous, next)) continue;
      this.synced.set(providerId, next);
      this.catalog.upsertEntry({ providerId, info: bucket.info, models: bucket.models });
    }
    for (const providerId of this.synced.keys()) {
      if (desired.has(providerId)) continue;
      this.synced.delete(providerId);
      this.catalog.remove(providerId);
    }
  }

  private invalidate(providerIds: readonly string[]): void {
    if (providerIds.length === 0) return;
    const changed = new Set(providerIds);
    for (const [alias, model] of this.cache) {
      if (changed.has(model.providerName)) {
        this.cache.delete(alias);
      }
    }
  }

  get(id: string): Model {
    return this.entry(id);
  }

  findByName(name: string): readonly string[] {
    const out: string[] = [];
    for (const alias of this.aliases()) {
      const definition = this.lookup(alias);
      if (definition === undefined) continue;
      const record = rawRecordOf(definition);
      if (record.name === name || record.model === name || (record.aliases ?? []).includes(name)) {
        out.push(alias);
      }
    }
    return out;
  }

  private entry(id: string): Model {
    this.sync();
    const cached = this.cache.get(id);
    if (cached !== undefined) return cached;
    const model = this.buildModel(id);
    this.cache.set(id, model);
    return model;
  }

  async listModels(): Promise<readonly ModelCatalogItem[]> {
    const out: ModelCatalogItem[] = [];
    for (const modelId of this.aliases()) {
      const definition = this.lookup(modelId);
      if (definition === undefined) continue;
      const record = rawRecordOf(definition);
      const providerType = this.providerTypeOf(record);
      try {
        out.push(toProtocolModel(this.get(modelId), record, providerType));
      } catch {
        out.push(toProtocolModelFallback(modelId, record, providerType));
      }
    }
    return out;
  }

  async listProviders(): Promise<readonly ProviderCatalogItem[]> {
    const records = this.allRecords();
    const globalDefaultModel = this.getDefaultModelId();
    const out: ProviderCatalogItem[] = [];
    for (const providerId of this.providerIds()) {
      const provider = this.providerInfo(providerId);
      if (provider === undefined) continue;
      out.push(await this.toCatalogProvider(providerId, provider, records, globalDefaultModel));
    }
    return out;
  }

  async getProvider(providerId: string): Promise<ProviderCatalogItem> {
    const provider = this.providerInfo(providerId);
    if (provider === undefined) {
      throw new Error2(
        ModelCatalogErrors.codes.PROVIDER_NOT_FOUND,
        `provider ${providerId} does not exist`,
      );
    }
    return this.toCatalogProvider(
      providerId,
      provider,
      this.allRecords(),
      this.getDefaultModelId(),
    );
  }

  async setDefaultModel(modelId: string): Promise<SetDefaultModelResponse> {
    const definition = this.lookup(modelId);
    if (definition === undefined) {
      throw new Error2(
        ModelCatalogErrors.codes.MODEL_NOT_FOUND,
        `model ${modelId} does not exist`,
      );
    }
    const record = rawRecordOf(definition);
    const model = this.get(modelId);
    await this.setDefaultModelId(modelId);
    return {
      default_model: modelId,
      model: toProtocolModel(model, record, this.providerTypeOf(record)),
    };
  }

  private allRecords(): Readonly<Record<string, ModelRecord>> {
    const out: Record<string, ModelRecord> = {};
    for (const alias of this.aliases()) {
      const definition = this.lookup(alias);
      if (definition !== undefined) out[alias] = rawRecordOf(definition);
    }
    return out;
  }

  private async toCatalogProvider(
    providerId: string,
    provider: CatalogProviderInfo,
    models: Readonly<Record<string, ModelRecord>>,
    globalDefaultModel: string | undefined,
  ): Promise<ProviderCatalogItem> {
    const credential = await this.resolveCredential(providerId, provider);
    const registry = this.getProviderRegistry(provider.registry);
    if (provider.registry === undefined || registry === undefined) {
      return toProtocolProvider(providerId, provider, models, globalDefaultModel, credential);
    }
    return toProtocolProvider(
      providerId,
      { ...provider, apiKeyEnv: registry.apiKeyEnv },
      models,
      globalDefaultModel,
      credential,
      { id: provider.registry, url: registry.url, excluded: [...(registry.exclude ?? [])] },
    );
  }

  private async resolveCredential(
    providerId: string,
    provider: CatalogProviderInfo,
  ): Promise<ProviderCredentialState> {
    const runtime = this.runtimeProviders.get(providerId);
    if (runtime !== undefined) {
      const hasApiKey =
        runtime.transport.kind === 'http' && nonEmpty(runtime.transport.apiKey) !== undefined;
      return {
        hasApiKey,
        hasOAuthToken: false,
        supportsAmbientCredential: true,
        hasCredentialConflict: false,
      };
    }
    const declared = declaredProviderCredential(
      provider,
      providerId,
      this.getProviderRegistry(provider.registry),
    );
    const hasApiKey =
      provider.registry === undefined ? hasConfiguredApiKey(provider) : hasDeclaredApiKey(declared);
    const hasOAuthToken = await this.hasCachedToken(providerId, provider);
    return {
      hasApiKey,
      hasOAuthToken,
      supportsAmbientCredential: provider.type === 'bedrock' && !hasApiKey && !hasOAuthToken,
      hasCredentialConflict: declared.kind === 'conflict',
    };
  }

  private async hasCachedToken(providerId: string, provider: CatalogProviderInfo): Promise<boolean> {
    if (provider.oauth === undefined) return false;
    return this.oauth.hasCachedAccessToken(providerId, provider.oauth);
  }

  private providerTypeOf(record: ModelRecord): string | undefined {
    const providerId =
      record.providerId ?? record.provider ?? this.getDefaultProviderId();
    return this.providerInfo(providerId ?? '')?.type ?? record.protocol;
  }

  private buildModel(id: string): Model {
    const runtimeEntry = this.runtimeModelsByAlias.get(id);
    if (runtimeEntry !== undefined) {
      return this.buildRuntimeModel(id, runtimeEntry.provider, runtimeEntry.model);
    }
    const definition = this.lookup(id);
    if (definition === undefined) {
      throw new Error2(
        CONFIG_INVALID_ERROR_CODE,
        `Model "${id}" is not configured in config.toml.`,
        { details: { model: id } },
      );
    }
    const configuredModel = rawRecordOf(definition);

    const { providerConfig, providerName, resolvedBaseUrl: rawBaseUrl } =
      this.resolveProviderContext(id, configuredModel);

    const protocol = this.resolveProtocol(id, configuredModel, providerConfig);
    const model = withAnthropicProfile(
      effectiveRecordOf(definition),
      providerConfig?.type ?? configuredModel.protocol,
    );
    const wireName = model.name ?? model.model;

    const auth = resolveModelAuthMaterial({
      modelId: id,
      model,
      provider: providerConfig,
      providerName,
      registry: this.getProviderRegistry(providerConfig?.registry),
    });
    const credentialProvider = this.buildCredentialProvider(providerName, auth);

    const providerType = providerConfig?.type ?? protocol;
    const resolvedBaseUrl =
      protocol === 'anthropic' && rawBaseUrl !== undefined
        ? stripTrailingV1(rawBaseUrl)
        : rawBaseUrl;
    if (wireName === undefined) {
      throw new Error2(
        CONFIG_INVALID_ERROR_CODE,
        `Model "${id}" must define a wire-facing name in config.toml.`,
      );
    }
    if (model.maxContextSize === undefined) {
      throw new Error2(
        CONFIG_INVALID_ERROR_CODE,
        `Model "${id}" must define a positive max_context_size in config.toml.`,
      );
    }

    const detectedCapability = this.resolveCapability(
      protocol,
      wireName,
      providerType,
    );
    const capabilities = resolveModelCapabilities(model.capabilities, detectedCapability);
    const providerOptions = buildProtocolProviderOptions(
      model,
      protocol,
      providerConfig,
      resolvedBaseUrl,
    );
    const declared = new Set((model.capabilities ?? []).map((c) => c.trim().toLowerCase()));

    return {
      id,
      aliases: model.aliases ?? [],
      protocol,
      spec: {
        provider: providerType ?? protocol,
        name: wireName,
        capability: capabilities,
        thinking: {
          supportEfforts: model.supportEfforts,
          defaultEffort: model.defaultEffort,
          offEffort: providerOptions?.offEffort,
          alwaysThinking: declared.has('always_thinking'),
          adaptiveThinking: providerOptions?.adaptiveThinking,
        },
        maxContextSize: model.maxContextSize,
        maxInputSize: model.maxInputSize,
      },
      endpoint: {
        baseUrl: resolvedBaseUrl,
        headers: resolveOutboundHeaders(
          providerConfig?.type,
          resolvedBaseUrl,
          providerConfig?.customHeaders,
          this.hostRequestHeaders,
        ),
        credentials: credentialProvider,
      },
      maxOutputSize: model.maxOutputSize,
      displayName: model.displayName,
      reasoningKey: model.reasoningKey,
      providerType,
      providerName,
      providerOptions,
    };
  }

  private buildRuntimeModel(
    id: string,
    runtimeProvider: RuntimeProviderRegistration,
    runtimeModel: RuntimeProviderModelConfig,
  ): Model {
    const record = toRuntimeModelRecord(runtimeProvider, runtimeModel);
    const wireName = nonEmpty(runtimeModel.wireModel) ?? runtimeModel.id;
    const maxContextSize = runtimeModel.maxContextSize ?? DEFAULT_RUNTIME_MODEL_MAX_CONTEXT_SIZE;
    const declared = new Set((record.capabilities ?? []).map((c) => c.trim().toLowerCase()));

    if (
      runtimeProvider.transport.kind === 'acp' ||
      runtimeProvider.transport.kind === 'backend'
    ) {
      const capabilities = resolveModelCapabilities(record.capabilities, {
        image_in: declared.has('image_in'),
        video_in: declared.has('video_in'),
        audio_in: false,
        thinking: declared.has('thinking') || declared.has('always_thinking'),
        tool_use: true,
        dynamically_loaded_tools: false,
      });
      return {
        id,
        aliases: [],
        protocol: 'openai',
        spec: {
          provider: runtimeProvider.transport.kind,
          name: wireName,
          capability: capabilities,
          thinking: {
            supportEfforts: record.supportEfforts,
            defaultEffort: record.defaultEffort,
            alwaysThinking: declared.has('always_thinking'),
          },
          maxContextSize,
        },
        endpoint: {
          headers: {},
          credentials: createStaticCredentialProvider(undefined),
        },
        displayName: runtimeModel.name ?? runtimeModel.id,
        providerType: runtimeProvider.transport.kind,
        providerName: runtimeProvider.id,
        rawModelId: runtimeModel.id,
        ...(runtimeModel.effortWireModels !== undefined
          ? { effortWireModels: { ...runtimeModel.effortWireModels } }
          : {}),
        ...(runtimeProvider.transport.kind === 'acp'
          ? { acpTransport: runtimeProvider.transport }
          : { backendTransport: runtimeProvider.transport }),
        ownerPluginId: runtimeProvider.ownerPluginId,
      };
    }

    const transport = runtimeProvider.transport;
    const protocol = transport.protocol;
    const providerInfo = toRuntimeCatalogProviderInfo(runtimeProvider);
    const resolvedBaseUrl =
      protocol === 'anthropic' ? stripTrailingV1(transport.baseUrl) : transport.baseUrl;
    const detectedCapability = this.resolveCapability(protocol, wireName, protocol);
    const capabilities = resolveModelCapabilities(record.capabilities, detectedCapability);
    const providerOptions = buildProtocolProviderOptions(
      record,
      protocol,
      providerInfo,
      resolvedBaseUrl,
    );

    return {
      id,
      aliases: [],
      protocol,
      spec: {
        provider: protocol,
        name: wireName,
        capability: capabilities,
        thinking: {
          supportEfforts: record.supportEfforts,
          defaultEffort: record.defaultEffort,
          offEffort: providerOptions?.offEffort,
          alwaysThinking: declared.has('always_thinking'),
          adaptiveThinking: providerOptions?.adaptiveThinking,
        },
        maxContextSize,
      },
      endpoint: {
        baseUrl: resolvedBaseUrl,
        headers: resolveOutboundHeaders(
          undefined,
          resolvedBaseUrl,
          transport.headers,
          this.hostRequestHeaders,
        ),
        credentials: createStaticCredentialProvider(nonEmpty(transport.apiKey)),
      },
      displayName: runtimeModel.name ?? runtimeModel.id,
      providerType: protocol,
      providerName: runtimeProvider.id,
      ...(providerOptions !== undefined ? { providerOptions } : {}),
      rawModelId: runtimeModel.id,
      ...(runtimeModel.effortWireModels !== undefined
        ? { effortWireModels: { ...runtimeModel.effortWireModels } }
        : {}),
      ownerPluginId: runtimeProvider.ownerPluginId,
    };
  }

  private resolveProviderContext(
    id: string,
    model: ModelRecord,
  ): {
    readonly providerConfig: CatalogProviderInfo | undefined;
    readonly providerName: string;
    readonly resolvedBaseUrl: string | undefined;
  } {
    const providerId =
      model.providerId ?? model.provider ?? this.getDefaultProviderId();
    if (providerId !== undefined) {
      const providerConfig = this.providerInfo(providerId);
      if (providerConfig === undefined) {
        throw new Error2(
          CONFIG_INVALID_ERROR_CODE,
          `Provider "${providerId}" referenced by model "${id}" is not configured.`,
          { details: { model: id, provider: providerId } },
        );
      }
      return {
        providerConfig,
        providerName: providerId,
        resolvedBaseUrl: resolveEndpointBaseUrl(model, providerConfig, providerId),
      };
    }

    const modelBaseUrl = nonEmpty(model.baseUrl);
    if (modelBaseUrl === undefined) {
      throw new Error2(
        CONFIG_INVALID_ERROR_CODE,
        `Model "${id}" must set either providerId or baseUrl in config.toml.`,
      );
    }
    return {
      providerConfig: undefined,
      providerName: deriveProviderId(modelBaseUrl),
      resolvedBaseUrl: modelBaseUrl,
    };
  }

  private resolveProtocol(
    id: string,
    model: ModelRecord,
    provider: CatalogProviderInfo | undefined,
  ): Protocol {
    const protocol = resolveModelProtocol(model, provider);
    if (protocol === undefined) {
      throw new Error2(
        CONFIG_INVALID_ERROR_CODE,
        `Model "${id}" must declare a wire protocol (config: models.<id>.protocol).`,
      );
    }
    return protocol;
  }

  private buildCredentialProvider(
    providerName: string,
    auth: ResolvedModelAuthMaterial,
  ): LlmCredentialProvider {
    if (auth.apiKey !== undefined) {
      return createStaticCredentialProvider(auth.apiKey);
    }
    if (auth.apiKeyCommand !== undefined) {
      const inner = createApiKeyCommandCredentialProvider(auth.apiKeyCommand, {
        providerName,
      });
      return {
        resolve: async () => {
          try {
            return await inner.resolve();
          } catch (error) {
            if (error instanceof ApiKeyCommandError) {
              const wrapped = new Error2(CONFIG_INVALID_ERROR_CODE, error.message, {
                cause: error,
              });
              throw Object.assign(wrapped, {
                toLlmErrorMessage: (): LlmRemoteErrorMessage => ({
                  kind: 'provider',
                  message: wrapped.message,
                  retryable: false,
                  code: CONFIG_INVALID_ERROR_CODE,
                  name: wrapped.name,
                }),
              });
            }
            throw error;
          }
        },
        canRecover: (error) => inner.canRecover?.(error) === true,
        invalidate: () => inner.invalidate?.(),
      };
    }
    if (auth.apiKeyEnv !== undefined) {
      const envName = auth.apiKeyEnv;
      return {
        resolve: () => {
          const apiKey = nonEmpty(process.env[envName]);
          if (apiKey === undefined) {
            throw new Error2(
              CONFIG_INVALID_ERROR_CODE,
              apiKeyEnvMissingMessage(providerName, envName),
            );
          }
          return { apiKey };
        },
      };
    }
    if (auth.oauth !== undefined) {
      const oauthRef = auth.oauth;
      const providerKey = auth.oauthProviderKey ?? providerName;
      const tokens = this.oauth;
      return createOAuthCredentialProvider(
        (options) => tokens.getAccessToken(providerKey, oauthRef, { force: options?.force === true }),
        { isNonRecoverableCode: isBusinessMembershipRevokedCode },
      );
    }
    if (auth.aws !== undefined) {
      return createBedrockTokenProvider({
        region: auth.aws.region,
        profile: auth.aws.profile,
      });
    }
    return createStaticCredentialProvider(undefined);
  }

  supportedProtocols(): readonly Protocol[] {
    return listProtocolBases().map((base) => base.id);
  }

  resolveAdapterIdentity(protocol: Protocol, providerType?: string): ResolvedAdapterIdentity {
    const definition =
      providerType === undefined ? undefined : getProviderDefinition(providerType, protocol);
    const baseId: ProtocolBaseId = definition?.baseProtocol ?? protocol;
    return {
      baseId,
      thinkingDriven: definition?.thinkingDriven,
      strictThinkingValidation: definition?.strictThinkingValidation,
    };
  }

  resolveProviderBaseId(protocol: Protocol, providerType?: string): ProtocolBaseId {
    const definition =
      providerType === undefined ? undefined : getProviderDefinition(providerType, protocol);
    return definition?.baseProtocol ?? protocol;
  }

  resolveCapability(
    protocol: Protocol,
    modelName: string,
    providerType?: string,
  ): ModelCapability | undefined {
    const identity = this.resolveAdapterIdentity(protocol, providerType);
    const definition =
      providerType === undefined ? undefined : getProviderDefinition(providerType, protocol);
    return (
      definition?.capability?.(modelName) ??
      getProtocolBase(identity.baseId)?.capability?.(modelName)
    );
  }

  createRequester(
    model: Model,
    part?: InitializedLlmRequestPart,
    execution: LlmRequesterExecution = createLlmRequesterExecution(),
  ): InitializedLlmRequester {
    const route = routeFor(model, this.presets);
    const base = contentsOf(route.requester);
    const protocol = base.protocol;
    if (protocol?.base === undefined) throw new TypeError('requester protocol is not initialized');
    const protocolBase = protocol.base;
    let options = route.options;
    if (model.protocol === 'openai') {
      const resolved = options as { readonly reasoningKey?: string } | undefined;
      if (resolved?.reasoningKey === undefined) {
        const key = modelKey(model.spec, model.endpoint);
        options = {
          ...resolved,
          detectedReasoningKey: () => this.detectedReasoningKeys.get(key),
          onReasoningKey: (reasoningKey: string) => {
            if (!this.detectedReasoningKeys.has(key)) {
              this.detectedReasoningKeys.set(key, reasoningKey);
            }
          },
        };
      }
    }
    const runtimeHttpProvider =
      model.ownerPluginId !== undefined ? this.runtimeProviders.get(model.providerName) : undefined;
    const lazyTimeoutFetch: EndpointFetchFn = (input, init) =>
      createLlmHeadersTimeoutFetch()(input, init);
    const endpointFetch: LlmEndpoint['fetch'] =
      protocolBase.usesEndpointFetch === false
        ? undefined
        : runtimeHttpProvider?.transport.kind === 'http'
          ? createGuardedPluginHttpFetch(lazyTimeoutFetch, () => {
              const latest = this.runtimeProviders.get(model.providerName);
              return latest?.transport.kind === 'http' ? (latest.transport.allowedOrigins ?? []) : [];
            })
          : lazyTimeoutFetch;
    const endpoint: LlmEndpoint = {
      ...base.endpoint,
      ...model.endpoint,
      fetch: endpointFetch,
      reachability: this.reachabilityOf(model.endpoint.baseUrl),
    };
    const initialized = createCoreRequester(execution).with(route.requester).with({
      protocol: {
        name: model.protocol,
        options,
        stream: true,
        recoveryKey: JSON.stringify([
          model.protocol,
          model.providerType,
          route.providerId,
          model.providerOptions?.betaApi === true,
          model.providerOptions?.vertexai === true,
        ]),
      },
      endpoint,
      model: {
        spec: { ...model.spec, provider: route.providerId },
      },
      attributes: {
        modelAlias: model.id,
        providerType: model.providerType,
        providerName: model.providerName,
      },
    });
    const resolved = initialized.with(part ?? {});
    const spec = contentsOf(resolved).model?.spec;
    if (spec === undefined) throw new TypeError('requester model is not initialized');
    const finalized = resolved.with({ model: { spec: { ...spec, provider: route.providerId } } });
    if (
      model.effortWireModels !== undefined ||
      (model.ownerPluginId !== undefined &&
        model.spec.thinking?.supportEfforts !== undefined &&
        model.spec.thinking.offEffort === undefined)
    ) {
      return applyRuntimeEffortModelToRequester(finalized, model, route.providerId, execution);
    }
    return finalized;
  }

  private reachabilityOf(baseUrl: string | undefined): LlmReachability {
    const origin = baseUrl === undefined ? undefined : (URL.parse(baseUrl)?.origin ?? baseUrl);
    return {
      confirmed: () => origin === undefined || isKimiApiOrigin(baseUrl) || this.answeredOrigins.has(origin),
      confirm: () => {
        if (origin !== undefined) this.answeredOrigins.add(origin);
      },
    };
  }
}

const KIMI_API_ORIGINS = new Set(
  [...OPEN_PLATFORMS, ...Object.values(KIMI_REGION_PROFILES)].map(({ baseUrl }) => new URL(baseUrl).origin),
);

function isKimiApiOrigin(baseUrl: string | undefined): boolean {
  const url = baseUrl === undefined ? null : URL.parse(baseUrl);
  return url?.protocol === 'https:' && KIMI_API_ORIGINS.has(url.origin);
}

export function resolveOutboundHeaders(
  providerType: string | undefined,
  baseUrl: string | undefined,
  customHeaders: Readonly<Record<string, string>> | undefined,
  host: Pick<IHostRequestHeaders, 'headers' | 'thirdPartyHeaders'>,
): Readonly<Record<string, string>> {
  const forwardsAll =
    providerType !== undefined &&
    getProviderDefinition(providerType)?.hostHeaders === 'full' &&
    isKimiApiOrigin(baseUrl);
  const hostLayer = forwardsAll ? host.headers : host.thirdPartyHeaders;
  return { ...parseKimiCodeCustomHeaders(), ...hostLayer, ...customHeaders };
}

function resolveModelCapabilities(
  declaredCapabilities: readonly string[] | undefined,
  detected: ModelCapability | undefined,
): ModelCapability {
  const declared = new Set((declaredCapabilities ?? []).map((c) => c.trim().toLowerCase()));
  return {
    image_in: declared.has('image_in') || detected?.image_in === true,
    video_in: declared.has('video_in') || detected?.video_in === true,
    audio_in: declared.has('audio_in') || detected?.audio_in === true,
    thinking:
      declared.has('thinking') || declared.has('always_thinking') || detected?.thinking === true,
    tool_use: declared.has('tool_use') || (detected !== undefined && detected.tool_use !== false),
    dynamically_loaded_tools:
      declared.has('dynamically_loaded_tools') || detected?.dynamically_loaded_tools === true,
  };
}

function stripTrailingV1(baseUrl: string): string {
  return baseUrl.replace(/\/v1\/?$/, '');
}

function effectiveRecordOf(definition: CatalogModel): ModelRecord {
  const raw = rawRecordOf(definition);
  const { overrides, ...base } = raw;
  return {
    ...base,
    capabilities: overrides?.capabilities ?? raw.capabilities,
    maxContextSize: definition.spec.maxContextSize,
    maxInputSize: definition.spec.maxInputSize,
    maxOutputSize: definition.maxOutputSize,
    displayName: definition.displayName,
    reasoningKey: definition.reasoningKey,
    adaptiveThinking: definition.spec.thinking?.adaptiveThinking,
    supportEfforts:
      definition.spec.thinking?.supportEfforts === undefined
        ? undefined
        : [...definition.spec.thinking.supportEfforts],
    defaultEffort: definition.spec.thinking?.defaultEffort,
    offEffort: definition.spec.thinking?.offEffort,
  };
}

function buildProtocolProviderOptions(
  model: ModelRecord,
  protocol: Protocol,
  provider: CatalogProviderInfo | undefined,
  baseUrl: string | undefined,
): ProtocolProviderOptions | undefined {
  const options: MutableProtocolProviderOptions = {};

  switch (protocol) {
    case 'anthropic':
      if (model.maxOutputSize !== undefined) options.defaultMaxTokens = model.maxOutputSize;
      if (model.supportEfforts !== undefined) options.supportEfforts = model.supportEfforts;
      if (model.adaptiveThinking !== undefined) options.adaptiveThinking = model.adaptiveThinking;
      if (model.betaApi !== undefined) options.betaApi = model.betaApi;
      break;
    case 'openai': {
      const reasoningKey = nonEmpty(model.reasoningKey);
      if (reasoningKey !== undefined) options.reasoningKey = reasoningKey;
      if (model.offEffort !== undefined) options.offEffort = model.offEffort;
      break;
    }
    case 'google-genai': {
      const project = vertexAIProject(provider);
      const location = vertexAILocation(provider, baseUrl);
      if (project !== undefined && location !== undefined) {
        options.vertexai = true;
        options.project = project;
        options.location = location;
      }
      break;
    }
    case 'openai_responses':
      if (model.offEffort !== undefined) options.offEffort = model.offEffort;
      break;
    default: {
      const _exhaustive: never = protocol;
    }
  }

  return Object.values(options).some((value) => value !== undefined)
    ? options
    : undefined;
}

function vertexAIProject(provider: CatalogProviderInfo | undefined): string | undefined {
  return envValue(provider?.env, 'GOOGLE_CLOUD_PROJECT');
}

function vertexAILocation(
  provider: CatalogProviderInfo | undefined,
  baseUrl: string | undefined,
): string | undefined {
  return envValue(provider?.env, 'GOOGLE_CLOUD_LOCATION') ?? locationFromVertexAIBaseUrl(baseUrl);
}

function envValue(env: Readonly<Record<string, string>> | undefined, key: string): string | undefined {
  return nonEmpty(env?.[key]);
}

function locationFromVertexAIBaseUrl(baseUrl: string | undefined): string | undefined {
  const url = nonEmpty(baseUrl);
  if (url === undefined) return undefined;
  try {
    const host = new URL(url).hostname;
    const suffix = '-aiplatform.googleapis.com';
    return host.endsWith(suffix) ? nonEmpty(host.slice(0, -suffix.length)) : undefined;
  } catch {
    return undefined;
  }
}

function hasDeclaredApiKey(declared: DeclaredProviderCredential): boolean {
  if (declared.kind === 'inline' || declared.kind === 'command') return true;
  if (declared.kind === 'env') return nonEmpty(process.env[declared.apiKeyEnv]) !== undefined;
  return false;
}

function hasConfiguredApiKey(provider: CatalogProviderInfo): boolean {
  if (nonEmpty(provider.apiKey) !== undefined || normalizeApiKeyCommand(provider.apiKeyCommand) !== undefined) {
    return true;
  }
  const apiKeyEnv = nonEmpty(provider.apiKeyEnv);
  if (apiKeyEnv !== undefined) return nonEmpty(process.env[apiKeyEnv]) !== undefined;
  if (provider.type === undefined) return false;
  return resolveProviderEndpoint(provider.type, provider.env ?? {}).apiKey !== undefined;
}

const DEFAULT_RUNTIME_MODEL_MAX_CONTEXT_SIZE = 200_000;

export function resolveModelWireNameForEffort(
  model: Pick<Model, 'spec' | 'rawModelId' | 'effortWireModels'>,
  effort: string | undefined,
): string {
  const normalized = effort?.trim().toLowerCase();
  if (normalized !== undefined && normalized.length > 0) {
    const mapped = model.effortWireModels?.[normalized];
    if (mapped !== undefined && mapped.trim().length > 0) {
      return mapped.trim();
    }
  }
  return nonEmpty(model.spec.name) ?? nonEmpty(model.rawModelId) ?? '';
}

function hasExplicitEffortWireModel(
  model: Pick<Model, 'effortWireModels'>,
  effort: string | undefined,
): boolean {
  const normalized = effort?.trim().toLowerCase();
  if (normalized === undefined || normalized.length === 0) return false;
  const mapped = model.effortWireModels?.[normalized];
  return mapped !== undefined && mapped.trim().length > 0;
}

function toRuntimeCatalogProviderInfo(runtime: RuntimeProviderRegistration): CatalogProviderInfo {
  if (runtime.transport.kind === 'http') {
    return {
      displayName: runtime.name,
      type: runtime.transport.protocol,
      baseUrl: runtime.transport.baseUrl,
      ...(runtime.transport.apiKey !== undefined ? { apiKey: runtime.transport.apiKey } : {}),
      ...(runtime.transport.headers !== undefined
        ? { customHeaders: { ...runtime.transport.headers } }
        : {}),
    };
  }
  return {
    displayName: runtime.name,
    type: runtime.transport.kind,
  };
}

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

function isRuntimeRedirectUrlAllowed(
  targetUrl: string,
  allowedOrigins: readonly string[],
): boolean {
  if (isBlockedLoopbackTargetUrl(targetUrl)) return false;
  if (isUrlAllowedAgainstOriginList(targetUrl, allowedOrigins)) return true;
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '[::1]' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return false;
  }
  for (const rawPattern of allowedOrigins) {
    try {
      if (parsed.origin.toLowerCase() === new URL(rawPattern.trim()).origin.toLowerCase()) {
        return true;
      }
    } catch {}
  }
  return false;
}

type EndpointFetchFn = NonNullable<LlmEndpoint['fetch']>;
type FetchInputArg = Parameters<EndpointFetchFn>[0];
type FetchInitArg = Parameters<EndpointFetchFn>[1];

function createGuardedPluginHttpFetch(
  baseFetch: EndpointFetchFn,
  getAllowedOrigins: () => readonly string[],
): EndpointFetchFn {
  return async (input: FetchInputArg, init?: FetchInitArg) => {
    const isReqObj = typeof Request !== 'undefined' && input instanceof Request;
    let currentUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    let method = (init?.method ?? (isReqObj ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(isReqObj ? input.headers : undefined);
    if (init?.headers !== undefined) {
      new Headers(init.headers).forEach((val, key) => headers.set(key, val));
    }
    let body: NonNullable<FetchInitArg>['body'] =
      init?.body !== undefined ? init.body : isReqObj ? input.body : undefined;

    for (let hop = 0; hop <= 10; hop += 1) {
      if (!isRuntimeRedirectUrlAllowed(currentUrl, getAllowedOrigins())) {
        throw new SyntaxRequestFormatError(
          `HOST_NOT_ALLOWED: HTTP provider target "${currentUrl}" is not in approved permissions.network`,
        );
      }
      const reqInit: RequestInit = {
        ...init,
        method,
        headers,
        redirect: 'manual',
        ...(body !== undefined ? { body } : {}),
      };
      if (body !== undefined && body !== null && typeof body === 'object' && 'getReader' in body) {
        (reqInit as RequestInit & { duplex?: string }).duplex = 'half';
      }
      const res = await baseFetch(currentUrl, reqInit);
      if (!REDIRECT_STATUS_CODES.has(res.status)) return res;
      const location = res.headers.get('location')?.trim();
      if (!location) return res;
      await res.body?.cancel().catch(() => undefined);
      if (hop === 10) {
        throw new SyntaxRequestFormatError('Too many HTTP redirects from plugin provider');
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new SyntaxRequestFormatError(
          `HOST_NOT_ALLOWED: Invalid redirect location "${location}"`,
        );
      }
      if (!isRuntimeRedirectUrlAllowed(nextUrl, getAllowedOrigins())) {
        throw new SyntaxRequestFormatError(
          `HOST_NOT_ALLOWED: Redirect target "${nextUrl}" is not in approved permissions.network`,
        );
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
        headers.delete('content-length');
        headers.delete('content-type');
      }
      currentUrl = nextUrl;
    }
    throw new SyntaxRequestFormatError('Too many HTTP redirects from plugin provider');
  };
}

function toRuntimeModelRecord(
  runtime: RuntimeProviderRegistration,
  model: RuntimeProviderModelConfig,
): ModelRecord {
  const rawEfforts = (model.supportEfforts ?? [])
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
  const nonOffEfforts = [...new Set(rawEfforts.filter((e) => e !== 'off'))];
  const capabilities = [...(model.capabilities ?? [])];
  const lowerCaps = new Set(capabilities.map((c) => c.trim().toLowerCase()));
  if (
    nonOffEfforts.length > 0 &&
    !lowerCaps.has('thinking') &&
    !lowerCaps.has('always_thinking')
  ) {
    capabilities.push('thinking');
  }
  const wireName = nonEmpty(model.wireModel) ?? model.id;
  return {
    provider: runtime.id,
    providerId: runtime.id,
    model: wireName,
    name: wireName,
    displayName: model.name ?? model.id,
    maxContextSize: model.maxContextSize ?? DEFAULT_RUNTIME_MODEL_MAX_CONTEXT_SIZE,
    ...(runtime.transport.kind === 'http'
      ? {
          protocol: runtime.transport.protocol,
          baseUrl: runtime.transport.baseUrl,
          ...(runtime.transport.apiKey !== undefined ? { apiKey: runtime.transport.apiKey } : {}),
        }
      : {
          protocol: 'openai',
        }),
    ...(capabilities.length > 0 ? { capabilities } : {}),
    ...(nonOffEfforts.length > 0 ? { supportEfforts: nonOffEfforts } : {}),
    ...(model.defaultEffort !== undefined ? { defaultEffort: model.defaultEffort } : {}),
  };
}

function rewriteRuntimeRequest(
  raw: LlmRequest,
  model: Model,
  providerId: string,
): LlmRequest {
  const effort = raw.model?.thinking?.effort;
  const wireName = resolveModelWireNameForEffort(model, effort);
  const baseSpec = raw.model?.spec ?? model.spec;
  const mappedWire = hasExplicitEffortWireModel(model, effort);
  const shouldSilenceThinking =
    mappedWire ||
    (effort === 'off' &&
      baseSpec.thinking?.offEffort === undefined &&
      baseSpec.thinking?.alwaysThinking !== true);
  const nextThinkingMeta =
    shouldSilenceThinking && baseSpec.thinking !== undefined
      ? {
          ...(baseSpec.thinking.defaultEffort !== undefined
            ? { defaultEffort: baseSpec.thinking.defaultEffort }
            : {}),
          ...(baseSpec.thinking.offEffort !== undefined
            ? { offEffort: baseSpec.thinking.offEffort }
            : {}),
          alwaysThinking: false,
        }
      : baseSpec.thinking;
  const nextSpec: LlmModelSpec = {
    ...baseSpec,
    provider: providerId,
    name: wireName,
    ...(nextThinkingMeta !== undefined ? { thinking: nextThinkingMeta } : {}),
  };
  const nextRequestThinking =
    mappedWire && effort !== undefined && effort !== 'off'
      ? { effort: 'on' as const, keep: raw.model?.thinking?.keep }
      : raw.model?.thinking;
  return {
    ...raw,
    model: {
      ...raw.model,
      spec: nextSpec,
      ...(nextRequestThinking !== undefined ? { thinking: nextRequestThinking } : {}),
    },
  };
}

function applyRuntimeEffortModelToRequester<F extends keyof LlmRequest>(
  inner: LlmRequester<F>,
  model: Model,
  providerId: string,
  execution: LlmRequesterExecution,
): LlmRequester<F> {
  return {
    get [requesterContents]() {
      const base = contentsOf(inner);
      if (base.model?.spec === undefined) return base;
      const rewritten = rewriteRuntimeRequest(base as LlmRequest, model, providerId);
      return {
        ...base,
        model: rewritten.model,
      };
    },
    with: ((part: LlmRequestPart | LlmRequester<keyof LlmRequest>) =>
      applyRuntimeEffortModelToRequester(
        inner.with(part as never) as LlmRequester<F>,
        model,
        providerId,
        execution,
      )) as LlmRequester<F>['with'],
    request: (rest) =>
      rewriteRuntimeRequest(inner.request(rest), model, providerId),
    generate: (rest, control) =>
      runLlmRequest(
        rewriteRuntimeRequest(inner.request(rest), model, providerId),
        control,
        execution,
      ),
  };
}

