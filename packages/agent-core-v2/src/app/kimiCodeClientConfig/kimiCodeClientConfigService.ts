import {
  type ClientConfigRequestResult,
  KIMI_CODE_PROVIDER_NAME,
  OAuthUnauthorizedError,
  requestClientConfigs,
  resolveClientConfigsBaseUrl,
  resolveKimiCodeRuntimeAuth,
  workspaceKindOf,
} from '@moonshot-ai/kimi-code-account';
import { KIMI_REGION_PROFILES } from '#/features/serviceRegion/profile';

import { Disposable } from '#/_base/di/lifecycle';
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
}

interface ManagedKimiCodeAuth {
  readonly baseUrl: string;
  readonly oauthRef: OAuthRef;
  readonly identityKey: string;
}

type FetchOutcome<T> =
  | { readonly kind: 'success'; readonly config: T }
  | { readonly kind: 'http_error' | 'timeout' | 'network_error' | 'invalid_schema' };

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
    this.deps = { bootstrap, config, oauth, toolkit, providers, telemetry, log };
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
      return { get: async () => undefined, dispose: () => {} };
    }
    return new TrackedClientConfig(options, this.deps);
  }
}

class TrackedClientConfig<T> extends Disposable implements KimiCodeClientConfig<T> {
  private readonly startup: Promise<void>;
  private committed: { readonly config: T; readonly identityKey: string } | undefined;
  private inFlight: { readonly controller: AbortController; identityKey?: string } | undefined;
  private generation = 0;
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
    this.startup = this.refresh();
  }

  async get(): Promise<T | undefined> {
    await this.startup;
    if (this.disposed || this.options.enabled?.() === false) return undefined;
    const currentIdentityKey = resolveManagedKimiCodeAuth(this.deps)?.identityKey;
    if (
      (this.committed !== undefined && this.committed.identityKey !== currentIdentityKey) ||
      (this.inFlight?.identityKey !== undefined &&
        this.inFlight.identityKey !== currentIdentityKey)
    ) {
      this.reset();
    }
    const config = this.committed?.config;
    this.refreshInBackground();
    return config;
  }

  private refreshInBackground(): void {
    if (this.disposed || this.inFlight !== undefined) return;
    void this.refresh();
  }

  private refresh(): Promise<void> {
    const generation = this.generation;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
    const entry: { readonly controller: AbortController; identityKey?: string } = { controller };
    this.inFlight = entry;
    return this.performRefresh(entry, signal, generation)
      .catch((error: unknown) => {
        if (generation === this.generation) this.warn(error);
      })
      .finally(() => {
        if (this.inFlight === entry) this.inFlight = undefined;
      });
  }

  private async performRefresh(
    entry: { readonly controller: AbortController; identityKey?: string },
    signal: AbortSignal,
    generation: number,
  ): Promise<void> {
    const { bootstrap, config, oauth, providers, telemetry } = this.deps;
    await Promise.all([config.ready, providers.ready]);
    if (generation !== this.generation || this.options.enabled?.() === false) return;
    const auth = resolveManagedKimiCodeAuth(this.deps);
    if (auth === undefined) return;
    entry.identityKey = auth.identityKey;
    const tokenProvider = oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
    if (tokenProvider === undefined) return;
    let accessToken: string;
    try {
      accessToken = await abortable(tokenProvider.getAccessToken(), signal);
    } catch (error) {
      if (error instanceof OAuthUnauthorizedError) return;
      throw error;
    }
    if (generation !== this.generation) return;
    if (accessToken.trim().length === 0) throw new Error('empty access token');
    if (this.options.workspace === 'business') {
      const isBusiness = await isBusinessWorkspace(this.deps.toolkit, auth);
      if (generation !== this.generation || !isBusiness) return;
    }
    const startedAt = Date.now();
    const outcome = await fetchClientConfig(this.options, {
      baseUrl: auth.baseUrl,
      accessToken,
      headers: bootstrap.args.requestHeaders,
      signal,
    });
    if (generation !== this.generation) return;
    telemetry.track2('client_config_refresh', {
      name: this.options.name,
      outcome: outcome.kind,
      duration_ms: Date.now() - startedAt,
    });
    if (outcome.kind !== 'success') {
      this.warn(outcome.kind);
      return;
    }
    if (
      this.options.enabled?.() === false ||
      resolveManagedKimiCodeAuth(this.deps)?.identityKey !== auth.identityKey
    ) {
      return;
    }
    this.committed = { config: outcome.config, identityKey: auth.identityKey };
  }

  private reset(): void {
    this.generation += 1;
    this.inFlight?.controller.abort();
    this.inFlight = undefined;
    this.committed = undefined;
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
    identityKey: JSON.stringify([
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

async function fetchClientConfig<T>(
  options: KimiCodeClientConfigOptions<T>,
  request: {
    readonly baseUrl: string;
    readonly accessToken: string;
    readonly headers: Readonly<Record<string, string>> | undefined;
    readonly signal: AbortSignal;
  },
): Promise<FetchOutcome<T>> {
  const result = await requestClientConfigs(request.baseUrl, [options.name], {
    accessToken: request.accessToken,
    headers: request.headers,
    signal: request.signal,
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  if (!result.ok) return { kind: result.kind };
  if (!Object.hasOwn(result.configs, options.name)) return { kind: 'invalid_schema' };
  const parsed = options.schema.safeParse(result.configs[options.name]);
  return parsed.success ? { kind: 'success', config: parsed.data } : { kind: 'invalid_schema' };
}
