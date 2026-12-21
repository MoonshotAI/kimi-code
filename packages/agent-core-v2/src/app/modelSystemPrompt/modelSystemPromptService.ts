import { KIMI_CODE_PROVIDER_NAME, OAuthUnauthorizedError } from '@moonshot-ai/kimi-code-account';

import { Disposable } from '#/_base/di/lifecycle';
import { abortable } from '#/_base/utils/abort';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService } from '#/features/auth/auth';
import { resolveManagedKimiCodeAuth } from '#/features/auth/managedKimiCodeAuth';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

import { cloudInstructionsEnabled } from './configSection';
import {
  fetchModelSystemPromptConfig,
  IModelSystemPromptService,
  matchModelSystemPromptRule,
  MODEL_SYSTEM_PROMPT_FETCH_TIMEOUT_MS,
  type ModelSystemPrompt,
  type ModelSystemPromptConfig,
} from './modelSystemPrompt';

const ENABLED_HOST_PLATFORMS = new Set(['kimi_code_cli', 'kimi_code_desktop']);

interface InFlightRefresh {
  readonly controller: AbortController;
  promise: Promise<void>;
}

export class ModelSystemPromptService extends Disposable implements IModelSystemPromptService {
  declare readonly _serviceBrand: undefined;

  private readonly enabled: boolean;
  private readonly startupReady: Promise<void>;
  private committed:
    | { readonly config: ModelSystemPromptConfig; readonly identityKey: string }
    | undefined;
  private inFlight: InFlightRefresh | undefined;
  private generation = 0;

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IConfigService private readonly config: IConfigService,
    @IOAuthService private readonly oauth: IOAuthService,
    @IProviderCatalogService private readonly providers: IProviderCatalogService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
  ) {
    super();
    this.enabled = ENABLED_HOST_PLATFORMS.has(bootstrap.clientIdentity.platform);
    this._register(
      oauth.onDidChangeIdentity((event) => {
        if (event.provider !== KIMI_CODE_PROVIDER_NAME) return;
        this.clear();
        if (event.kind === 'authenticated') this.refreshInBackground();
      }),
    );
    this._register({ dispose: () => this.clear() });
    this.startupReady = this.enabled ? this.refresh() : Promise.resolve();
  }

  async resolveForModel(model: Model): Promise<ModelSystemPrompt | undefined> {
    if (
      !this.enabled ||
      !cloudInstructionsEnabled(this.config) ||
      model.providerName !== KIMI_CODE_PROVIDER_NAME
    ) {
      return undefined;
    }
    await this.startupReady;
    const auth = resolveManagedKimiCodeAuth(this.providers, this.oauth, this.bootstrap);
    const committed =
      auth !== undefined && this.committed?.identityKey === auth.identityKey
        ? this.committed
        : undefined;
    this.refreshInBackground();
    if (committed === undefined) return undefined;
    const { platform, version } = this.bootstrap.clientIdentity;
    const rule = matchModelSystemPromptRule(committed.config, {
      platform,
      version,
      model: model.spec.name,
    });
    return rule === undefined
      ? undefined
      : { systemPrompt: rule.system_prompt, configVersion: committed.config.version };
  }

  private refreshInBackground(): void {
    if (!this.enabled || this.inFlight !== undefined) return;
    void this.refresh();
  }

  private refresh(): Promise<void> {
    const generation = this.generation;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(MODEL_SYSTEM_PROMPT_FETCH_TIMEOUT_MS),
    ]);
    const entry: InFlightRefresh = { controller, promise: Promise.resolve() };
    entry.promise = this.performRefresh(signal, generation)
      .catch(() => {})
      .finally(() => {
        if (this.inFlight === entry) this.inFlight = undefined;
      });
    this.inFlight = entry;
    return entry.promise;
  }

  private async performRefresh(signal: AbortSignal, generation: number): Promise<void> {
    await Promise.all([this.config.ready, this.providers.ready]);
    if (!cloudInstructionsEnabled(this.config)) return;
    const auth = resolveManagedKimiCodeAuth(this.providers, this.oauth, this.bootstrap);
    if (auth === undefined) return;
    const tokenProvider = this.oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
    if (tokenProvider === undefined) return;
    let accessToken: string;
    try {
      accessToken = await abortable(tokenProvider.getAccessToken(), signal);
    } catch (error) {
      if (error instanceof OAuthUnauthorizedError) return;
      throw error;
    }
    if (generation !== this.generation || accessToken.trim().length === 0) return;
    const startedAt = Date.now();
    const outcome = await fetchModelSystemPromptConfig({
      baseUrl: auth.baseUrl,
      accessToken,
      headers: this.bootstrap.args.requestHeaders,
      signal,
    });
    if (generation !== this.generation) return;
    this.telemetry.track2('model_system_prompt_refresh', {
      outcome: outcome.kind,
      duration_ms: Date.now() - startedAt,
    });
    if (outcome.kind === 'success') {
      this.committed = { config: outcome.config, identityKey: auth.identityKey };
    }
  }

  private clear(): void {
    this.generation += 1;
    this.inFlight?.controller.abort();
    this.inFlight = undefined;
    this.committed = undefined;
  }
}
