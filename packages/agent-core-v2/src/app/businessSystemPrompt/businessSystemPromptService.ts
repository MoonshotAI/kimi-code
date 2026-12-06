import {
  KIMI_CODE_PROVIDER_NAME,
  KIMI_REGION_PROFILES,
  OAuthUnauthorizedError,
  resolveKimiCodeRuntimeAuth,
} from '@moonshot-ai/kimi-code-oauth';

import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IOAuthService } from '#/features/auth/auth';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { kimiRegionEnv } from '#/app/region/regionService';
import { LifecycleScope } from '#/app/scopes';
import { isOAuthCatalogVendor } from '#/features/providerCatalog/catalog/provider/provider-definition';
import type { OAuthRef } from '#/features/providerCatalog/catalog/provider/provider';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

import {
  BUSINESS_SYSTEM_PROMPT_FETCH_TIMEOUT_MS,
  fetchBusinessSystemPrompt,
  IBusinessSystemPromptService,
  type BusinessSystemPromptFetchOutcome,
  type BusinessSystemPromptRefreshReason,
  type FetchBusinessSystemPromptOptions,
} from './businessSystemPrompt';

const ENABLED_HOST_PLATFORMS = new Set(['kimi_code_cli', 'kimi_code_desktop']);

interface RefreshResult {
  readonly outcome:
    | BusinessSystemPromptFetchOutcome
    | { readonly kind: 'skipped' };
  readonly identityKey?: string;
}

interface InFlightRefresh {
  readonly controller: AbortController;
  promise: Promise<void>;
}

export class BusinessSystemPromptService
  extends Disposable
  implements IBusinessSystemPromptService
{
  declare readonly _serviceBrand: undefined;

  readonly startupReady: Promise<void>;

  private readonly enabled: boolean;
  private committedValue: string | undefined;
  private committedIdentityKey: string | undefined;
  private inFlight: InFlightRefresh | undefined;
  private generation = 0;
  private disposed = false;

  constructor(
    @IConfigService private readonly config: IConfigService,
    @IProviderCatalogService private readonly providers: IProviderCatalogService,
    @IOAuthService private readonly oauth: IOAuthService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.enabled = ENABLED_HOST_PLATFORMS.has(bootstrap.clientIdentity.platform);
    this._register(
      oauth.onDidChangeIdentity((event) => {
        if (event.provider !== KIMI_CODE_PROVIDER_NAME) return;
        if (event.kind === 'logged_out') {
          this.clear();
        } else {
          this.refreshInBackground('identity-changed');
        }
      }),
    );
    this._register({
      dispose: () => {
        this.disposed = true;
        this.invalidate();
      },
    });
    this.startupReady = this.enabled ? this.beginRefresh('startup') : Promise.resolve();
  }

  async captureForNewSession(): Promise<string | undefined> {
    await this.startupReady;
    if (!this.enabled || this.disposed) return undefined;
    this.reconcileConfiguredIdentity();
    const captured = this.committedValue;
    this.refreshInBackground('session-created');
    return captured;
  }

  refreshInBackground(reason: BusinessSystemPromptRefreshReason): void {
    if (!this.enabled || this.disposed) return;
    if (reason === 'identity-changed') {
      this.invalidate();
      this.committedValue = undefined;
      this.committedIdentityKey = undefined;
    } else if (this.inFlight !== undefined) {
      return;
    }
    void this.beginRefresh(reason);
  }

  clear(): void {
    this.invalidate();
    this.committedValue = undefined;
    this.committedIdentityKey = undefined;
  }

  protected fetchConfig(
    options: FetchBusinessSystemPromptOptions,
  ): Promise<BusinessSystemPromptFetchOutcome> {
    return fetchBusinessSystemPrompt(options);
  }

  private beginRefresh(reason: BusinessSystemPromptRefreshReason): Promise<void> {
    const generation = this.generation;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(BUSINESS_SYSTEM_PROMPT_FETCH_TIMEOUT_MS),
    ]);
    const entry: InFlightRefresh = { controller, promise: Promise.resolve() };
    const promise = this.performRefresh(signal, generation)
      .then((result) => {
        if (this.disposed || generation !== this.generation) return;
        if (result.outcome.kind === 'skipped') return;
        if (result.outcome.kind === 'success') {
          if (
            result.identityKey === undefined ||
            this.configuredIdentityKey() !== result.identityKey
          ) {
            return;
          }
          this.committedValue = result.outcome.value;
          this.committedIdentityKey = result.identityKey;
          return;
        }
        this.log.warn('business system prompt refresh failed', { reason, generation });
      })
      .catch(() => {
        if (!this.disposed && generation === this.generation) {
          this.log.warn('business system prompt refresh failed', { reason, generation });
        }
      })
      .finally(() => {
        if (this.inFlight === entry) this.inFlight = undefined;
      });
    entry.promise = promise;
    this.inFlight = entry;
    return promise;
  }

  private async performRefresh(signal: AbortSignal, generation: number): Promise<RefreshResult> {
    await Promise.all([this.config.ready, this.providers.ready]);
    if (this.disposed || generation !== this.generation || signal.aborted) {
      return { outcome: { kind: 'failure' } };
    }
    const auth = this.resolveManagedAuth();
    if (auth === undefined) return { outcome: { kind: 'skipped' } };
    const tokenProvider = this.oauth.resolveTokenProvider(
      KIMI_CODE_PROVIDER_NAME,
      auth.oauthRef,
    );
    if (tokenProvider === undefined) {
      return { outcome: { kind: 'skipped' }, identityKey: auth.identityKey };
    }
    let accessToken: string;
    try {
      accessToken = await raceWithSignal(tokenProvider.getAccessToken(), signal);
    } catch (error) {
      if (error instanceof OAuthUnauthorizedError) {
        return { outcome: { kind: 'skipped' }, identityKey: auth.identityKey };
      }
      throw error;
    }
    if (signal.aborted) return { outcome: { kind: 'failure' }, identityKey: auth.identityKey };
    if (accessToken.trim().length === 0) {
      return { outcome: { kind: 'failure' }, identityKey: auth.identityKey };
    }
    const outcome = await this.fetchConfig({
      baseUrl: auth.baseUrl,
      accessToken,
      headers: this.bootstrap.args.requestHeaders,
      signal,
    });
    return { outcome, identityKey: auth.identityKey };
  }

  private reconcileConfiguredIdentity(): void {
    const identityKey = this.configuredIdentityKey();
    if (
      this.committedIdentityKey === undefined ||
      identityKey === this.committedIdentityKey
    ) {
      return;
    }
    this.invalidate();
    this.committedValue = undefined;
    this.committedIdentityKey = undefined;
  }

  private configuredIdentityKey(): string | undefined {
    return this.resolveManagedAuth()?.identityKey;
  }

  private resolveManagedAuth(): {
    readonly baseUrl: string;
    readonly oauthRef: OAuthRef;
    readonly identityKey: string;
  } | undefined {
    const provider = this.providers.getProviderConfig(KIMI_CODE_PROVIDER_NAME);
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
      env: kimiRegionEnv(this.bootstrap),
    });
    const baseUrl =
      runtime.baseUrl ?? KIMI_REGION_PROFILES[this.oauth.getRegion()].baseUrl;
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

  private invalidate(): void {
    this.generation += 1;
    this.inFlight?.controller.abort();
    this.inFlight = undefined;
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(abortReason(signal));
  }
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => {
    signal.removeEventListener('abort', onAbort);
  });
}

registerScopedService(
  LifecycleScope.App,
  IBusinessSystemPromptService,
  BusinessSystemPromptService,
  ScopeActivation.OnScopeCreated,
  'businessSystemPrompt',
);
