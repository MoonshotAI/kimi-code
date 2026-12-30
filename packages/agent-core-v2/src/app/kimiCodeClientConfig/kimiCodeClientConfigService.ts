import {
  type ClientConfigRequestFailure,
  type ClientConfigRequestResult,
  KIMI_CODE_PROVIDER_NAME,
  OAuthUnauthorizedError,
  requestClientConfigs,
  resolveClientConfigsBaseUrl,
  resolveKimiCodeRuntimeAuth,
  tokenIdentity,
  workspaceKindOf,
} from '@moonshot-ai/kimi-code-account';
import { KIMI_REGION_PROFILES } from '#/features/serviceRegion/profile';

import { Disposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { abortable } from '#/_base/utils/abort';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { kimiRegionEnv } from '#/features/serviceRegion/service';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService, IOAuthToolkit } from '#/features/auth/auth';
import type { OAuthRef } from '#/features/providerCatalog/catalog/provider/provider';
import { isOAuthCatalogVendor } from '#/features/providerCatalog/catalog/provider/provider-definition';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

import type {
  IKimiCodeClientConfigService,
  KimiCodeClientConfig,
  KimiCodeClientConfigOptions,
  KimiCodeClientConfigSnapshot,
} from './kimiCodeClientConfig';

const ENABLED_HOST_PLATFORMS = new Set(['kimi_code_cli', 'kimi_code_desktop']);
const FETCH_TIMEOUT_MS = 5_000;

interface Dependencies {
  readonly bootstrap: IBootstrapService;
  readonly config: IConfigService;
  readonly oauth: IOAuthService;
  readonly toolkit: IOAuthToolkit;
  readonly providers: IProviderCatalogService;
  readonly telemetry: ITelemetryService;
  readonly log: ILogService;
  readonly pendingBatches: Set<PendingBatch>;
}

interface ManagedKimiCodeAuth {
  readonly baseUrl: string;
  readonly oauthRef: OAuthRef;
  readonly slotKey: string;
}

interface PendingBatch {
  readonly slotKey: string;
  readonly accessToken: string;
  readonly readers: Map<AbortSignal, string>;
  readonly controller: AbortController;
  readonly response: Promise<{ result: ClientConfigRequestResult; batched: boolean }>;
}

type FetchOutcome<T> =
  | { readonly kind: 'success'; readonly config: T }
  | { readonly kind: ClientConfigRequestFailure | 'missing'; readonly status?: number };

export class KimiCodeClientConfigService implements IKimiCodeClientConfigService {
  declare readonly _serviceBrand: undefined;

  private readonly deps: Dependencies;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IConfigService config: IConfigService,
    @IOAuthService oauth: IOAuthService,
    @IOAuthToolkit toolkit: IOAuthToolkit,
    @IProviderCatalogService providers: IProviderCatalogService,
    @ITelemetryService telemetry: ITelemetryService,
    @ILogService log: ILogService,
  ) {
    this.deps = { bootstrap, config, oauth, toolkit, providers, telemetry, log, pendingBatches: new Set() };
  }

  async fetch(names: readonly string[]): Promise<ClientConfigRequestResult> {
    const { bootstrap, oauth } = this.deps;
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const auth = resolveManagedKimiCodeAuth(this.deps);
    const baseUrl = auth?.baseUrl ?? resolveClientConfigsBaseUrl(
      KIMI_REGION_PROFILES[oauth.getRegion()].baseUrl,
      kimiRegionEnv(bootstrap)['KIMI_CODE_BASE_URL'],
    );
    const provider = auth && oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
    const token = provider && await abortable(provider.getAccessToken(), signal).catch(() => undefined);
    return requestClientConfigs(baseUrl, names, {
      accessToken: token?.trim() ? token : undefined,
      headers: bootstrap.args.requestHeaders,
      signal,
      timeoutMs: FETCH_TIMEOUT_MS,
    });
  }

  track<T>(options: KimiCodeClientConfigOptions<T>): KimiCodeClientConfig<T> {
    if (!ENABLED_HOST_PLATFORMS.has(this.deps.bootstrap.clientIdentity.platform)) {
      return {
        ready: Promise.resolve(),
        onDidChange: () => Disposable.None,
        get: async () => undefined,
        peek: () => undefined,
        refreshInBackground: () => {},
        dispose: () => {},
      };
    }
    return new TrackedClientConfig(options, this.deps);
  }
}

class TrackedClientConfig<T> extends Disposable implements KimiCodeClientConfig<T> {
  readonly ready: Promise<void>;
  private readonly _onDidChange = this._register(new Emitter<void>());
  readonly onDidChange: Event<void> = this._onDidChange.event;
  private committed: KimiCodeClientConfigSnapshot<T> | undefined;
  private slotKey: string | undefined;
  private nextRefreshAt = 0;
  private inFlight: AbortController | undefined;
  private disposed = false;

  constructor(
    private readonly options: KimiCodeClientConfigOptions<T>,
    private readonly deps: Dependencies,
  ) {
    super();
    this._register(
      deps.oauth.onDidChangeIdentity((event) => {
        if (event.provider !== KIMI_CODE_PROVIDER_NAME) return;
        this.reset();
        if (event.kind === 'authenticated') this.refreshInBackground();
      }),
    );
    this._register({
      dispose: () => {
        this.disposed = true;
        this.reset();
      },
    });
    this.ready = this.refresh();
  }

  async get(): Promise<T | undefined> {
    await this.ready;
    const config = this.peek()?.config;
    this.refreshInBackground();
    return config;
  }

  peek(): KimiCodeClientConfigSnapshot<T> | undefined {
    if (!this.committed || this.disposed || this.options.enabled?.() === false) return undefined;
    return resolveManagedKimiCodeAuth(this.deps)?.slotKey === this.slotKey
      ? this.committed
      : undefined;
  }

  refreshInBackground(): void {
    if (this.disposed || this.options.enabled?.() === false) return;
    if (this.slotKey !== undefined && this.slotKey !== resolveManagedKimiCodeAuth(this.deps)?.slotKey) {
      this.reset();
    }
    if (this.inFlight || Date.now() < this.nextRefreshAt) return;
    void this.refresh();
  }

  private refresh(): Promise<void> {
    const controller = new AbortController();
    this.inFlight = controller;
    return this.performRefresh(controller)
      .catch((error: unknown) => {
        if (this.inFlight === controller) this.warn(error);
      })
      .finally(() => {
        if (this.inFlight === controller) this.inFlight = undefined;
      });
  }

  private async performRefresh(controller: AbortController): Promise<void> {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
    const { bootstrap, config, oauth, providers, telemetry } = this.deps;
    await Promise.all([config.ready, providers.ready]);
    if (this.inFlight !== controller || this.options.enabled?.() === false) return;
    const auth = resolveManagedKimiCodeAuth(this.deps);
    if (auth === undefined) return;
    this.slotKey = auth.slotKey;
    this.nextRefreshAt = Date.now() + (this.options.minRefreshIntervalMs ?? 0);
    const tokenProvider = oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
    if (tokenProvider === undefined) return;
    let accessToken: string;
    try {
      accessToken = await abortable(tokenProvider.getAccessToken(), signal);
    } catch (error) {
      if (error instanceof OAuthUnauthorizedError) return;
      throw error;
    }
    if (this.inFlight !== controller) return;
    if (accessToken.trim().length === 0) throw new Error('empty access token');
    if (this.options.workspace === 'business') {
      const isBusiness = await isBusinessWorkspace(this.deps.toolkit, auth);
      if (this.inFlight !== controller || !isBusiness) return;
    }
    const startedAt = Date.now();
    const outcome = await fetchClientConfig(this.deps, this.options, auth, accessToken, signal);
    if (this.inFlight !== controller) return;
    telemetry.track2('client_config_refresh', {
      name: this.options.name,
      outcome: outcome.kind,
      ...(outcome.kind !== 'success' && outcome.status !== undefined
        ? { status: outcome.status }
        : {}),
      duration_ms: Date.now() - startedAt,
    });
    if (outcome.kind !== 'success') {
      if (outcome.kind !== 'missing') this.warn(outcome.kind);
      return;
    }
    if (
      this.options.enabled?.() === false ||
      resolveManagedKimiCodeAuth(this.deps)?.slotKey !== auth.slotKey
    ) {
      return;
    }
    const { userId, businessId } = tokenIdentity(bootstrap.homeDir, accessToken);
    const identityKey = userId === undefined
      ? auth.slotKey
      : JSON.stringify([auth.slotKey, userId, businessId ?? '']);
    this.committed = { config: outcome.config, identityKey };
    this._onDidChange.fire();
  }

  private reset(): void {
    this.inFlight?.abort();
    this.inFlight = undefined;
    this.committed = undefined;
    this.slotKey = undefined;
    this.nextRefreshAt = 0;
    if (!this.disposed) this._onDidChange.fire();
  }

  private warn(reason: unknown): void {
    this.deps.log.warn('client config refresh failed', {
      name: this.options.name,
      reason: reason instanceof Error ? reason.message : reason,
    });
  }
}

function resolveManagedKimiCodeAuth({
  bootstrap,
  oauth,
  providers,
}: Dependencies): ManagedKimiCodeAuth | undefined {
  const provider = providers.getProviderConfig(KIMI_CODE_PROVIDER_NAME);
  if (
    provider === undefined ||
    !isOAuthCatalogVendor(provider.type) ||
    provider.oauth === undefined
  ) {
    return undefined;
  }
  const runtime = resolveKimiCodeRuntimeAuth({
    configuredBaseUrl: provider.baseUrl,
    configuredOAuthRef: provider.oauth,
    env: kimiRegionEnv(bootstrap),
  });
  const baseUrl = runtime.baseUrl ?? KIMI_REGION_PROFILES[oauth.getRegion()].baseUrl;
  return {
    baseUrl,
    oauthRef: runtime.oauthRef,
    slotKey: JSON.stringify([
      baseUrl,
      runtime.oauthRef.storage,
      runtime.oauthRef.key,
      runtime.oauthRef.oauthHost,
    ]),
  };
}

async function isBusinessWorkspace(
  toolkit: IOAuthToolkit,
  auth: ManagedKimiCodeAuth,
): Promise<boolean> {
  const identity = await toolkit
    .ensureIdentity(KIMI_CODE_PROVIDER_NAME, { oauthRef: auth.oauthRef, baseUrl: auth.baseUrl })
    .catch(() => null);
  return workspaceKindOf(identity) === 'business';
}

function pendingBatch(deps: Dependencies, auth: ManagedKimiCodeAuth, accessToken: string): PendingBatch {
  for (const batch of deps.pendingBatches) {
    if (batch.slotKey === auth.slotKey && batch.accessToken === accessToken) return batch;
  }

  const readers = new Map<AbortSignal, string>();
  const controller = new AbortController();
  const batch: PendingBatch = {
    slotKey: auth.slotKey,
    accessToken,
    readers,
    controller,
    // Collect ready readers for one microtask, without waiting for workspace discovery.
    response: Promise.resolve().then(async () => {
      deps.pendingBatches.delete(batch);
      const names = new Set<string>();
      for (const [signal, name] of readers) {
        if (!signal.aborted) names.add(name);
      }
      const result = await requestClientConfigs(auth.baseUrl, [...names], {
        accessToken,
        headers: deps.bootstrap.args.requestHeaders,
        signal: controller.signal,
        timeoutMs: FETCH_TIMEOUT_MS,
      });
      return { result, batched: names.size > 1 };
    }),
  };
  deps.pendingBatches.add(batch);
  return batch;
}

async function fetchClientConfig<T>(
  deps: Dependencies,
  options: KimiCodeClientConfigOptions<T>,
  auth: ManagedKimiCodeAuth,
  accessToken: string,
  signal: AbortSignal,
): Promise<FetchOutcome<T>> {
  if (signal.aborted) return { kind: 'timeout' };
  const batch = pendingBatch(deps, auth, accessToken);
  batch.readers.set(signal, options.name);
  try {
    let { result, batched } = await abortable(batch.response, signal);
    // Older deployments may serve only the single-config endpoint.
    if (batched && !result.ok && (result.status === 404 || result.status === 405 || result.status === 501)) {
      signal.throwIfAborted();
      result = await requestClientConfigs(auth.baseUrl, [options.name], {
        accessToken,
        headers: deps.bootstrap.args.requestHeaders,
        signal,
        timeoutMs: FETCH_TIMEOUT_MS,
      });
      batched = false;
    }
    if (!result.ok) return { kind: result.kind, status: result.status };
    if (!Object.hasOwn(result.configs, options.name)) {
      return { kind: batched ? 'missing' : 'invalid_schema' };
    }
    const parsed = options.schema.safeParse(result.configs[options.name]);
    return parsed.success ? { kind: 'success', config: parsed.data } : { kind: 'invalid_schema' };
  } catch (error) {
    if (signal.aborted) return { kind: 'timeout' };
    throw error;
  } finally {
    batch.readers.delete(signal);
    if (signal.aborted && batch.readers.size === 0) batch.controller.abort(signal.reason);
  }
}
