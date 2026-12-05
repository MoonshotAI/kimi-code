import { join } from 'node:path';

import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-oauth';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IOAuthService } from '#/app/auth/auth';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { fetchClientConfigResponse, resolveManagedKimiAuth } from '#/app/clientConfig/managedClientConfig';
import { IConfigService } from '#/app/config/config';
import {
  DEFAULT_MODEL_SECTION,
  MODELS_SECTION,
  PROVIDERS_SECTION,
  THINKING_SECTION,
} from '#/app/kosongConfig/configSection';
import { LifecycleScope } from '#/app/scopes';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

import {
  applyRecommendedEffort,
  parseRecommendedEffortResponse,
  RECOMMENDED_EFFORT_CONFIG_NAME,
  RECOMMENDED_EFFORT_STATE_FILE_NAME,
  type RecommendedEffortConfig,
  type RecommendedEffortConfigSnapshot,
} from './recommendedEffort';

const ENABLED_HOST_PLATFORMS = new Set(['kimi_code_cli', 'kimi_code_desktop']);

export interface IRecommendedEffortService {
  readonly _serviceBrand: undefined;
  readonly startupReady: Promise<void>;
}

export const IRecommendedEffortService: ServiceIdentifier<IRecommendedEffortService> =
  createDecorator<IRecommendedEffortService>('recommendedEffortService');

export class RecommendedEffortService extends Disposable implements IRecommendedEffortService {
  declare readonly _serviceBrand: undefined;

  readonly startupReady: Promise<void>;

  private running: Promise<void> | undefined;

  constructor(
    @IConfigService private readonly config: IConfigService,
    @IProviderCatalogService private readonly providers: IProviderCatalogService,
    @IOAuthService private readonly oauth: IOAuthService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
  ) {
    super();
    const { args, clientIdentity } = bootstrap;
    const enabled =
      ENABLED_HOST_PLATFORMS.has(clientIdentity.platform) &&
      args.nonInteractive !== true &&
      (args.uiCapabilities?.length ?? 0) > 0;
    if (enabled) {
      this._register(
        oauth.onDidChangeIdentity((event) => {
          if (event.provider === KIMI_CODE_PROVIDER_NAME && event.kind !== 'logged_out') void this.apply();
        }),
      );
    }
    this.startupReady = enabled ? this.apply() : Promise.resolve();
  }

  protected async fetchConfig(): Promise<RecommendedEffortConfig | undefined> {
    const auth = resolveManagedKimiAuth(this.providers, this.oauth, this.bootstrap);
    if (auth === undefined) return undefined;
    const tokenProvider = this.oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
    if (tokenProvider === undefined) return undefined;
    const accessToken = await tokenProvider.getAccessToken();
    if (accessToken.trim().length === 0) return undefined;
    return parseRecommendedEffortResponse(
      await fetchClientConfigResponse(RECOMMENDED_EFFORT_CONFIG_NAME, {
        baseUrl: auth.baseUrl,
        accessToken,
        headers: this.bootstrap.args.requestHeaders,
      }),
    );
  }

  private apply(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    await Promise.all([this.config.ready, this.providers.ready]);
    await applyRecommendedEffort({
      fetchConfig: () => this.fetchConfig(),
      getConfig: async () => this.snapshot(),
      setThinkingEffort: (effort) => this.config.set(THINKING_SECTION, { effort }),
      track: (event) => this.telemetry.track2('recommended_effort_applied', event),
      stateFile: join(this.bootstrap.homeDir, RECOMMENDED_EFFORT_STATE_FILE_NAME),
    });
  }

  private snapshot(): RecommendedEffortConfigSnapshot {
    return {
      thinking: this.config.get(THINKING_SECTION),
      defaultModel: this.config.get(DEFAULT_MODEL_SECTION),
      models: this.config.get(MODELS_SECTION),
      providers: this.config.get(PROVIDERS_SECTION),
    };
  }
}

registerScopedService(
  LifecycleScope.App,
  IRecommendedEffortService,
  RecommendedEffortService,
  ScopeActivation.OnScopeCreated,
  'recommendedEffort',
);
