import {
  applyGoogleAIPlanConfig,
  applyOpenPlatformConfig,
  fetchOpenPlatformModels,
  filterModelsByPrefix,
  getOpenPlatformById,
  GOOGLE_AI_PLAN_DEFAULT_MODEL_ID,
  GoogleAIPlanOAuthManager,
  OAuthAccessDeniedError,
  OpenPlatformApiError,
  type KimiRegion,
  type ManagedKimiCodeModelInfo,
  type ManagedKimiConfigShape,
  type OpenPlatformDefinition,
} from '@moonshot-ai/kimi-code-oauth';
import { log, type ManagedAccountProfile } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';
import { KIMI_CODE_GLOBAL_PLATFORM_VALUE, refreshKimiRegion } from '#/utils/region';

import type { ChoiceOption } from '../components/dialogs/choice-picker';
import { DEFAULT_OAUTH_PROVIDER_NAME, PRODUCT_NAME } from '../constant/kimi-tui';
import type { LoginProgressSpinnerHandle } from '../types';
import { formatErrorMessage } from '../utils/event-payload';
import { formatManagedLoginSuccessLabel } from '#/utils/login-workspace-label';
import { openUrl } from '#/utils/open-url';
import type { SlashCommandHost } from './dispatch';
import {
  promptApiKey,
  promptLogoutProviderSelection,
  promptModelSelectionForOpenPlatform,
  promptPlatformSelection,
} from './prompts';

// ---------------------------------------------------------------------------
// Auth: login / logout
// ---------------------------------------------------------------------------

export async function handleLoginCommand(host: SlashCommandHost): Promise<void> {
  const platformId = await promptPlatformSelection(host);
  if (platformId === undefined) return;

  if (platformId === 'google-ai-plan') {
    await handleGoogleAIPlanLogin(host);
    return;
  }

  if (platformId === 'kimi-code' || platformId === KIMI_CODE_GLOBAL_PLATFORM_VALUE) {
    const region: KimiRegion =
      platformId === KIMI_CODE_GLOBAL_PLATFORM_VALUE ? 'global' : 'mainland-cn';
    await handleKimiCodeOAuthLogin(host, region);
    return;
  }

  const platform = getOpenPlatformById(platformId);
  if (platform === undefined) return;
  await handleOpenPlatformLogin(host, platform);
}

async function handleGoogleAIPlanLogin(host: SlashCommandHost): Promise<void> {
  const controller = new AbortController();
  const cancelLogin = (): void => {
    controller.abort();
  };
  host.cancelInFlight = cancelLogin;
  let spinner: LoginProgressSpinnerHandle | undefined;
  try {
    const manager = new GoogleAIPlanOAuthManager();
    await manager.startLoginFlow({
      signal: controller.signal,
      onAuthUrl: (url) => {
        spinner = host.showLoginAuthorizationPrompt({ verificationUriComplete: url });
        try {
          openUrl(url);
        } catch {
          host.showNotice(t('tui.statusMessages.loginBrowserOpenFailed'), url);
        }
      },
    });
    const config = await host.harness.getConfig();
    const applied = applyGoogleAIPlanConfig(config as ManagedKimiConfigShape, {
      selectedModel: GOOGLE_AI_PLAN_DEFAULT_MODEL_ID,
      thinking: true,
      effort: 'high',
    });
    await host.harness.setConfig({
      providers: config.providers,
      models: config.models,
      defaultModel: config.defaultModel,
      thinking: config.thinking,
    });
    await host.authFlow.refreshConfigAfterLogin();
    spinner?.stop({ ok: true, label: t('tui.commands.auth.loggedIn') });
    spinner = undefined;
    host.showStatus(
      t('tui.commands.auth.setupComplete', {
        name: t('tui.dialogs.platformSelector.googleAIPlan'),
        model: applied.defaultModel,
      }),
      'success',
    );
    host.track('login', { provider: 'google-ai-plan', method: 'oauth' });
  } catch (error) {
    const cancelled = controller.signal.aborted;
    spinner?.stop({
      ok: false,
      label: cancelled
        ? t('tui.commands.auth.loginCancelled')
        : t('tui.commands.auth.loginFailedLabel'),
    });
    spinner = undefined;
    if (cancelled) return;
    host.showError(t('tui.commands.auth.loginFailed', { error: formatErrorMessage(error) }));
  } finally {
    if (host.cancelInFlight === cancelLogin) {
      host.cancelInFlight = undefined;
    }
  }
}

async function handleKimiCodeOAuthLogin(host: SlashCommandHost, region: KimiRegion): Promise<void> {
  await host.authFlow?.waitForRevocationLogout?.();
  const status = await host.harness.auth.status(DEFAULT_OAUTH_PROVIDER_NAME);
  const alreadyLoggedIn = status.providers.some(
    (provider) => provider.providerName === DEFAULT_OAUTH_PROVIDER_NAME && provider.hasToken,
  );

  let spinner: LoginProgressSpinnerHandle | undefined;
  const controller = new AbortController();
  const cancelLogin = (): void => {
    controller.abort();
  };
  host.cancelInFlight = cancelLogin;
  try {
    // The facade maps region → profile hosts (env overrides keep priority);
    // 'mainland-cn' is passed explicitly too so switching back overrides a
    // persisted global login.
    await host.harness.auth.login(DEFAULT_OAUTH_PROVIDER_NAME, {
      signal: controller.signal,
      region,
      onDeviceCode: (data) => {
        spinner = host.showLoginAuthorizationPrompt(data);
      },
    });
    refreshKimiRegion();
    host.authFlow.clearManagedWorkspace();
    let appliedProfile: ManagedAccountProfile | undefined;
    if (typeof host.harness.auth.getAccountProfile === 'function') {
      const profileGen = host.authFlow.captureWorkspaceGeneration();
      const profileRes = await host.harness.auth
        .getAccountProfile(DEFAULT_OAUTH_PROVIDER_NAME)
        .catch(() => null);
      if (
        profileRes?.kind === 'ok' &&
        host.authFlow.captureWorkspaceGeneration() === profileGen
      ) {
        host.authFlow.applyAccountProfile(profileRes.profile, profileGen);
        appliedProfile = profileRes.profile;
      }
    }
    const loginLabel = formatManagedLoginSuccessLabel(
      appliedProfile,
      t('tui.commands.auth.loggedIn'),
    );
    spinner?.stop({ ok: true, label: loginLabel });
    spinner = undefined;
    try {
      await host.authFlow.refreshConfigAfterLogin(undefined, {
        skipWorkspaceRefresh: appliedProfile !== undefined,
      });
    } catch (refreshError) {
      const message = formatErrorMessage(refreshError);
      host.showError(t('tui.commands.auth.refreshConfigFailed', { error: message }));
      return;
    }
    host.track('login', {
      provider: DEFAULT_OAUTH_PROVIDER_NAME,
      method: 'oauth',
      already_logged_in: alreadyLoggedIn,
    });
    if (alreadyLoggedIn) {
      host.showStatus(t('tui.commands.auth.alreadyLoggedIn'), 'success');
    }
  } catch (error) {
    const cancelled = controller.signal.aborted;
    const denied = error instanceof OAuthAccessDeniedError;
    spinner?.stop({
      ok: false,
      label:
        cancelled || denied
          ? t('tui.commands.auth.loginCancelled')
          : t('tui.commands.auth.loginFailedLabel'),
    });
    spinner = undefined;
    if (cancelled) return;
    const message = formatErrorMessage(error);
    if (denied) {
      host.showError(t('tui.statusMessages.loginCancelledWithError', { error: message }));
      return;
    }
    log.warn('login failed', {
      providerName: DEFAULT_OAUTH_PROVIDER_NAME,
      alreadyLoggedIn,
      sessionId: host.session?.id,
      error,
    });
    host.showError(t('tui.commands.auth.loginFailed', { error: message }));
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
  const platformName =
    consoleHost.length > 0
      ? t('tui.statusMessages.kimiPlatformDisplayWithHost', { host: consoleHost })
      : t('tui.statusMessages.kimiPlatformDisplay');
  const subtitleLines = [
    `${'base_url'.padEnd(12)}${platform.baseUrl}`,
    `${t('tui.commands.auth.savedTo').padEnd(12)}~/.kimi-code/config.toml`,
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
    host.showError(t('tui.commands.auth.verifyApiKeyFailed', { error: msg }));
    if (error instanceof OpenPlatformApiError && error.status === 401) {
      host.showStatus(t('tui.commands.auth.apiKeyHint'));
    }
    return;
  } finally {
    if (host.cancelInFlight === cancelLogin) {
      host.cancelInFlight = undefined;
    }
  }

  if (models.length === 0) {
    host.showError(t('tui.commands.auth.noModelsAvailable'));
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
      selection.thinking !== 'off' && selection.thinking !== 'on' ? selection.thinking : undefined,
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
  host.showStatus(
    t('tui.commands.auth.setupComplete', { name: platform.name, model: selection.model.id }),
  );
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
      description: t('tui.commands.auth.oauthLogin'),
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
    host.showStatus(t('tui.commands.auth.nothingToLogout'));
    return;
  }

  const currentModel = host.state.appState.model.trim();
  const currentProvider = host.state.appState.availableModels[currentModel]?.provider;

  const target = await promptLogoutProviderSelection(host, options, currentProvider);
  if (target === undefined) return;

  if (target === DEFAULT_OAUTH_PROVIDER_NAME) {
    await host.harness.auth.logout(DEFAULT_OAUTH_PROVIDER_NAME);
  } else {
    host.track('logout', { provider: target, trigger: 'user' });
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
  host.showStatus(t('tui.commands.auth.loggedOutFrom', { provider: label }));
}
