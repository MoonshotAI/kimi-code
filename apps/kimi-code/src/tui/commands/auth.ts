import {
  applyOpenPlatformConfig,
  describeManagedOAuthFailure,
  DeviceCodeExpiredError,
  DeviceCodeTimeoutError,
  fetchOpenPlatformModels,
  filterModelsByPrefix,
  getOpenPlatformById,
  OAuthAccessDeniedError,
  OpenPlatformApiError,
  type KimiRegion,
  type ManagedKimiCodeModelInfo,
  type ManagedKimiConfigShape,
  type OpenPlatformDefinition,
} from '@moonshot-ai/kimi-code-oauth';
import { log, type ManagedAccountProfile } from '@moonshot-ai/kimi-code-sdk';
import { flushTelemetry } from '@moonshot-ai/kimi-telemetry';

import type { ChoiceOption } from '../components/dialogs/choice-picker';
import {
  DEFAULT_OAUTH_PROVIDER_NAME,
  LOGOUT_TELEMETRY_FLUSH_TIMEOUT_MS,
  PRODUCT_NAME,
} from '../constant/kimi-tui';
import { formatErrorMessage } from '../utils/event-payload';
import { formatManagedLoginSuccessLabel } from '#/utils/login-workspace-label';
import {
  KIMI_CODE_GLOBAL_PLATFORM_VALUE,
  refreshKimiRegion,
} from '#/utils/region';
import type { LoginProgressSpinnerHandle } from '../types';
import {
  promptApiKey,
  promptLogoutProviderSelection,
  promptModelSelectionForOpenPlatform,
  promptPlatformSelection,
} from './prompts';
import type { SlashCommandHost } from './dispatch';

export async function handleLoginCommand(host: SlashCommandHost): Promise<void> {
  const releaseAuthBlock = host.beginAuthBlock();
  try {
    const platformId = await promptPlatformSelection(host);
    if (platformId === undefined) return;

    if (platformId === 'kimi-code' || platformId === KIMI_CODE_GLOBAL_PLATFORM_VALUE) {
      const region: KimiRegion = platformId === KIMI_CODE_GLOBAL_PLATFORM_VALUE ? 'global' : 'mainland-cn';
      await handleKimiCodeOAuthLogin(host, region);
      return;
    }

    const platform = getOpenPlatformById(platformId);
    if (platform === undefined) return;
    await handleOpenPlatformLogin(host, platform);
  } finally {
    releaseAuthBlock();
  }
}

async function handleKimiCodeOAuthLogin(
  host: SlashCommandHost,
  region: KimiRegion,
): Promise<void> {
  await host.authFlow?.waitForRevocationLogout?.();
  const status = await host.harness.auth.status(DEFAULT_OAUTH_PROVIDER_NAME);
  const alreadyLoggedIn = status.providers.some(
    (provider) => provider.providerName === DEFAULT_OAUTH_PROVIDER_NAME && provider.hasToken,
  );

  let spinner: LoginProgressSpinnerHandle | undefined;
  const startedAt = Date.now();
  const controller = new AbortController();
  const cancelLogin = (): void => {
    controller.abort();
  };
  host.cancelInFlight = cancelLogin;
  try {
    await host.harness.auth.login(DEFAULT_OAUTH_PROVIDER_NAME, {
      signal: controller.signal,
      region,
      onDeviceCode: (data) => {
        spinner = host.showLoginAuthorizationPrompt(data);
      },
    });
    refreshKimiRegion();
    if (host.state.appState.model.trim().length > 0) host.setAuthRequired(false);
    host.authFlow.clearManagedWorkspace();
    let appliedProfile: ManagedAccountProfile | undefined;
    if (typeof host.harness.auth.getAccountProfile === 'function') {
      const profileGen = host.authFlow.captureWorkspaceGeneration();
      try {
        const profileRes = await host.harness.auth.getAccountProfile(DEFAULT_OAUTH_PROVIDER_NAME);
        if (
          profileRes.kind === 'ok' &&
          host.authFlow.captureWorkspaceGeneration() === profileGen
        ) {
          host.authFlow.applyAccountProfile(profileRes.profile, profileGen);
          appliedProfile = profileRes.profile;
        }
      } catch {}
    }
    const loginLabel = formatManagedLoginSuccessLabel(appliedProfile, 'Logged in.');
    spinner?.stop({ ok: true, label: loginLabel });
    spinner = undefined;
    try {
      await host.authFlow.refreshConfigAfterLogin(undefined, {
        skipWorkspaceRefresh: appliedProfile !== undefined,
      });
    } catch (refreshError) {
      const message = formatErrorMessage(refreshError);
      host.showError(`Authentication successful, but failed to refresh config: ${message}`);
      return;
    }
    host.track('login', {
      provider: DEFAULT_OAUTH_PROVIDER_NAME,
      method: 'oauth',
      already_logged_in: alreadyLoggedIn,
    });
    host.track('oauth_login_finished', {
      provider: DEFAULT_OAUTH_PROVIDER_NAME,
      status: 'authenticated',
      duration_ms: Date.now() - startedAt,
      already_logged_in: alreadyLoggedIn,
    });
    if (alreadyLoggedIn) {
      host.showStatus('Already logged in. Model configuration refreshed.', 'success');
    }
  } catch (error) {
    const cancelled = controller.signal.aborted;
    const denied = error instanceof OAuthAccessDeniedError;
    const expired =
      error instanceof DeviceCodeExpiredError || error instanceof DeviceCodeTimeoutError;
    const failure = describeManagedOAuthFailure(error);
    host.track('oauth_login_finished', {
      provider: DEFAULT_OAUTH_PROVIDER_NAME,
      status: cancelled ? 'cancelled' : expired ? 'expired' : 'denied',
      duration_ms: Date.now() - startedAt,
      already_logged_in: false,
      ...(cancelled
        ? {}
        : {
            error_type:
              failure.errorCode ?? (error instanceof Error ? error.name : 'unknown'),
          }),
    });
    spinner?.stop({
      ok: false,
      label: cancelled || denied ? 'Login cancelled.' : 'Login failed.',
    });
    spinner = undefined;
    if (cancelled) return;
    const message = formatErrorMessage(error);
    if (denied) {
      host.showError(`Login cancelled: ${message}`);
      return;
    }
    log.warn('login failed', {
      providerName: DEFAULT_OAUTH_PROVIDER_NAME,
      alreadyLoggedIn,
      sessionId: host.session?.id,
      error,
    });
    host.showError(`Login failed: ${message}`);
  } finally {
    if (host.cancelInFlight === cancelLogin) {
      host.cancelInFlight = undefined;
    }
  }
}

async function handleOpenPlatformLogin(
  host: SlashCommandHost,
  platform: OpenPlatformDefinition,
): Promise<void> {
  const consoleHost = platform.consoleUrl?.replace(/^https?:\/\//, '') ?? '';
  const platformName = consoleHost.length > 0 ? `Kimi Platform (${consoleHost})` : 'Kimi Platform';
  const subtitleLines = [
    `${'base_url'.padEnd(12)}${platform.baseUrl}`,
    `${'saved to'.padEnd(12)}~/.kimi-code/config.toml`,
  ];
  const apiKey = await promptApiKey(host, platformName, subtitleLines);
  if (apiKey === undefined) return;

  const controller = new AbortController();
  const cancelLogin = (): void => {
    controller.abort();
  };
  host.cancelInFlight = cancelLogin;

  let models: ManagedKimiCodeModelInfo[];
  try {
    models = await fetchOpenPlatformModels(platform, apiKey, fetch, controller.signal);
    models = filterModelsByPrefix(models, platform);
  } catch (error) {
    if (controller.signal.aborted) return;
    const msg = formatErrorMessage(error);
    host.showError(`Failed to verify API key: ${msg}`);
    if (
      error instanceof OpenPlatformApiError &&
      error.status === 401
    ) {
      host.showStatus(
        'Hint: If your API key was obtained from Kimi Code, please select "Kimi Code" instead.',
      );
    }
    return;
  } finally {
    if (host.cancelInFlight === cancelLogin) {
      host.cancelInFlight = undefined;
    }
  }

  if (models.length === 0) {
    host.showError('No models available for this platform.');
    return;
  }

  const selection = await promptModelSelectionForOpenPlatform(host, models, platform);
  if (selection === undefined) return;

  const existingConfig = await host.harness.getConfig();
  if (existingConfig.providers[platform.id] !== undefined) {
    await host.harness.removeProvider(platform.id);
  }

  const config = await host.harness.getConfig();
  applyOpenPlatformConfig(config as ManagedKimiConfigShape, {
    platform,
    models,
    selectedModel: selection.model,
    thinking: selection.thinking !== 'off',
    effort:
      selection.thinking !== 'off' && selection.thinking !== 'on'
        ? selection.thinking
        : undefined,
    credential: { apiKey },
  });

  await host.harness.setConfig({
    providers: config.providers,
    models: config.models,
    defaultModel: config.defaultModel,
    thinking: config.thinking,
  });

  await host.authFlow.refreshConfigAfterLogin();
  host.track('login', { provider: platform.id, method: 'api_key' });
  host.showStatus(`Setup complete: ${platform.name} · ${selection.model.id}`);
}

export async function handleLogoutCommand(host: SlashCommandHost): Promise<void> {
  const oauthStatus = await host.harness.auth.status(DEFAULT_OAUTH_PROVIDER_NAME);
  const hasOAuthToken = oauthStatus.providers.some(
    (p) => p.providerName === DEFAULT_OAUTH_PROVIDER_NAME && p.hasToken,
  );
  const config = await host.harness.getConfig();
  const hasManagedRemnant =
    hasOAuthToken || config.providers[DEFAULT_OAUTH_PROVIDER_NAME] !== undefined;
  const apiKeyProviderIds = Object.keys(config.providers ?? {})
    .filter((id) => id !== DEFAULT_OAUTH_PROVIDER_NAME)
    .toSorted();

  const options: ChoiceOption[] = [];
  if (hasManagedRemnant) {
    options.push({
      value: DEFAULT_OAUTH_PROVIDER_NAME,
      label: PRODUCT_NAME,
      description: 'OAuth login',
    });
  }
  for (const id of apiKeyProviderIds) {
    const baseUrl = config.providers[id]?.baseUrl;
    options.push({
      value: id,
      label: id,
      description: typeof baseUrl === 'string' && baseUrl.length > 0 ? baseUrl : undefined,
    });
  }

  if (options.length === 0) {
    host.showStatus('Nothing to logout.');
    return;
  }

  const currentModel = host.state.appState.model.trim();
  const currentProvider = host.state.appState.availableModels[currentModel]?.provider;

  const target = await promptLogoutProviderSelection(host, options, currentProvider);
  if (target === undefined) return;

  host.track('logout', { provider: target, trigger: 'user' });
  await flushTelemetry({ timeoutMs: LOGOUT_TELEMETRY_FLUSH_TIMEOUT_MS });

  if (target === DEFAULT_OAUTH_PROVIDER_NAME) {
    await host.harness.auth.logout(DEFAULT_OAUTH_PROVIDER_NAME);
  } else {
    await host.harness.removeProvider(target);
  }

  if (target === currentProvider) {
    await host.authFlow.refreshConfigAfterLogout();
  } else {
    if (target === DEFAULT_OAUTH_PROVIDER_NAME) {
      host.authFlow.clearManagedWorkspace();
    }
    const updated = await host.harness.getConfig({ reload: true });
    host.setAppState({
      availableModels: updated.models ?? {},
      availableProviders: updated.providers ?? {},
    });
  }
  refreshKimiRegion();

  const label = target === DEFAULT_OAUTH_PROVIDER_NAME ? PRODUCT_NAME : target;
  host.showStatus(`Logged out from ${label}.`);
}
