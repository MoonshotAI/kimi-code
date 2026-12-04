import type {
  KimiHarness,
  ManagedAccountProfile,
  ManagedAccountProfileResult,
  ManagedWorkspace,
  RefreshProviderModelsOptions,
  RefreshProviderModelsResponse,
  Session,
  ThinkingEffort,
  WorkspaceTarget,
} from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';
import { refreshEffortSwitchConfig } from '#/utils/effort-switch-config';
import { refreshModelSwitchConfirmConfig } from '#/utils/model-switch-confirm-config';
import { refreshKimiRegion } from '#/utils/region';
import { confirmThenPerformModelSwitch, matchedModelSwitchRule } from '../commands/config';
import type { SlashCommandHost } from '../commands/dispatch';
import { DEFAULT_OAUTH_PROVIDER_NAME, getOauthLoginRequiredStartupNotice } from '../constant/kimi-tui';
import type { AppState, KimiTUIOptions, ManagedWorkspaceSummary } from '../types';
import {
  firstNonEmptyWorkspaceName,
  isBusinessMembershipRevokedResult,
  toManagedWorkspaceSummary,
} from '../utils/business-membership';
import { thinkingEffortFromConfig } from '../utils/thinking-config';

export interface WorkspaceSwitchSummary {
  readonly displayName: string;
  readonly warning?: string;
}

function switchedWorkspaceDisplayName(
  target: WorkspaceTarget,
  chosen: ManagedWorkspace,
  profile: ManagedAccountProfile | undefined,
): string {
  if (target.kind === 'business') {
    return profile?.workspaceName ?? chosen.name;
  }
  const nickname =
    profile?.nickname !== undefined && profile.nickname.length > 0
      ? profile.nickname
      : chosen.name;
  return nickname.length > 0 && nickname !== 'Personal'
    ? t('tui.commands.workspace.personalWorkspaceSuffix', { name: nickname })
    : t('tui.commands.workspace.personalWorkspace');
}

function resolvePreferredModel(
  startupModel: string | undefined,
  defaultModel: string | undefined,
  availableModels: Readonly<Record<string, unknown>>,
): string | undefined {
  if (startupModel !== undefined && availableModels[startupModel] !== undefined) {
    return startupModel;
  }
  return defaultModel;
}

export interface AuthFlowHost {
  session: Session | undefined;
  readonly harness: KimiHarness;
  readonly options: KimiTUIOptions;
  readonly state?: { readonly appState: AppState };

  setAppState(patch: Partial<AppState>): void;
  setAuthRequired?(required: boolean): void;
  setStartupReady(): void;
  resetSessionRuntime(): void;
  appendStartupNotice(extra: string): void;
  hydrateLazyConfigDefaults(): Promise<void>;
}

export class AuthFlowController {
  private workspaceRefreshGeneration = 0;
  private lastKnownBusinessWorkspaceName: string | undefined;
  private revokingLogoutFlight: { generation: number; promise: Promise<void> } | undefined;

  constructor(private readonly host: AuthFlowHost) {}

  lastBusinessWorkspaceName(): string | undefined {
    return this.lastKnownBusinessWorkspaceName;
  }

  waitForRevocationLogout(): Promise<void> {
    return this.revokingLogoutFlight?.promise ?? Promise.resolve();
  }

  async refreshAvailableModels(): Promise<void> {
    const config = await this.host.harness.getConfig({ reload: true });
    this.host.setAppState({
      availableModels: config.models ?? {},
      availableProviders: config.providers ?? {},
    });
  }

  enterLoginRequiredStartupState(): void {
    this.workspaceRefreshGeneration += 1;
    this.lastKnownBusinessWorkspaceName = undefined;
    this.host.resetSessionRuntime();
    this.host.setAppState({
      sessionId: '',
      model: '',
      thinkingEffort: 'off',
      contextTokens: 0,
      maxContextTokens: 0,
      contextUsage: 0,
      sessionTitle: null,
      managedWorkspace: null,
    });
    this.host.appendStartupNotice(getOauthLoginRequiredStartupNotice());
    this.host.setStartupReady();
  }

  captureWorkspaceGeneration(): number {
    return this.workspaceRefreshGeneration;
  }

  applyAccountProfile(
    profile: ManagedAccountProfile,
    expectedGeneration?: number,
  ): ManagedWorkspaceSummary {
    const summary = toManagedWorkspaceSummary(profile);
    if (
      expectedGeneration !== undefined &&
      expectedGeneration !== this.workspaceRefreshGeneration
    ) {
      return summary;
    }
    this.workspaceRefreshGeneration += 1;
    this.lastKnownBusinessWorkspaceName = summary.workspaceName;
    this.host.setAppState({ managedWorkspace: summary });
    return summary;
  }

  clearManagedWorkspace(): void {
    this.workspaceRefreshGeneration += 1;
    this.lastKnownBusinessWorkspaceName = undefined;
    this.host.setAppState({ managedWorkspace: null });
  }

  handleBusinessMembershipRevoked(
    workspaceNameFallback?: string,
    options?: { readonly useFallbackOnly?: boolean },
  ): Promise<void> {
    const workspaceName =
      options?.useFallbackOnly === true
        ? firstNonEmptyWorkspaceName(workspaceNameFallback)
        : firstNonEmptyWorkspaceName(
            this.host.state?.appState.managedWorkspace?.workspaceName,
            this.lastKnownBusinessWorkspaceName,
            workspaceNameFallback,
          );
    this.lastKnownBusinessWorkspaceName = workspaceName;
    const generation = ++this.workspaceRefreshGeneration;
    this.host.setAppState({ managedWorkspace: null });
    if (this.activeModelUsesManagedOAuth()) {
      this.host.setAuthRequired?.(true);
    }

    const existing = this.revokingLogoutFlight;
    if (existing !== undefined && existing.generation === generation - 1) {
      existing.generation = generation;
      return existing.promise;
    }

    const flight: { generation: number; promise: Promise<void> } = {
      generation,
      promise: Promise.resolve(),
    };
    const priorPromise = existing?.promise;
    flight.promise = (
      priorPromise === undefined
        ? this.performRevocationLogout(flight)
        : priorPromise.catch(() => null).then(() => this.performRevocationLogout(flight))
    ).finally(() => {
      if (this.revokingLogoutFlight === flight) {
        this.revokingLogoutFlight = undefined;
      }
    });
    this.revokingLogoutFlight = flight;
    return flight.promise;
  }

  private async performRevocationLogout(flight: { readonly generation: number }): Promise<void> {
    if (flight.generation !== this.workspaceRefreshGeneration) return;
    if (typeof this.host.harness.auth?.logout === 'function') {
      try {
        await this.host.harness.auth.logout(DEFAULT_OAUTH_PROVIDER_NAME);
      } catch {}
    }
    try {
      refreshKimiRegion();
    } catch {}
    if (flight.generation !== this.workspaceRefreshGeneration) return;
    if (typeof this.host.harness.getConfig === 'function') {
      try {
        const config = await this.host.harness.getConfig({ reload: true });
        if (flight.generation !== this.workspaceRefreshGeneration) return;
        this.host.setAppState({
          availableModels: config.models ?? {},
          availableProviders: config.providers ?? {},
          managedWorkspace: null,
        });
      } catch {}
    }
  }

  private activeModelUsesManagedOAuth(): boolean {
    const appState = this.host.state?.appState;
    if (appState === undefined) return true;
    const model = appState.model.trim();
    if (model.length === 0) return true;
    const alias = (appState.availableModels as AppState['availableModels'] | undefined)?.[model];
    return alias === undefined || alias.provider === DEFAULT_OAUTH_PROVIDER_NAME;
  }

  async refreshManagedWorkspaceInBackground(): Promise<void> {
    if (typeof this.host.harness.auth.getAccountProfile !== 'function') return;
    const generation = ++this.workspaceRefreshGeneration;
    let status: Awaited<ReturnType<KimiHarness['auth']['status']>>;
    try {
      status = await this.host.harness.auth.status(DEFAULT_OAUTH_PROVIDER_NAME);
    } catch {
      return;
    }
    if (generation !== this.workspaceRefreshGeneration) return;
    const hasToken = status.providers.some(
      (provider) => provider.providerName === DEFAULT_OAUTH_PROVIDER_NAME && provider.hasToken,
    );
    if (!hasToken) {
      this.lastKnownBusinessWorkspaceName = undefined;
      this.host.setAppState({ managedWorkspace: null });
      return;
    }
    let res: ManagedAccountProfileResult;
    try {
      res = await this.host.harness.auth.getAccountProfile(DEFAULT_OAUTH_PROVIDER_NAME);
    } catch {
      return;
    }
    if (generation !== this.workspaceRefreshGeneration) return;
    if (res.kind === 'error') {
      if (isBusinessMembershipRevokedResult(res)) {
        await this.handleBusinessMembershipRevoked();
      }
      return;
    }
    const summary = toManagedWorkspaceSummary(res.profile);
    this.lastKnownBusinessWorkspaceName = summary.workspaceName;
    this.host.setAppState({ managedWorkspace: summary });
  }

  async switchWorkspace(
    target: WorkspaceTarget,
    chosen: ManagedWorkspace,
  ): Promise<WorkspaceSwitchSummary> {
    const result = await this.host.harness.auth.switchWorkspace(
      target,
      DEFAULT_OAUTH_PROVIDER_NAME,
    );
    if (result.profile !== undefined) {
      this.applyAccountProfile(result.profile);
    } else {
      this.clearManagedWorkspace();
      this.lastKnownBusinessWorkspaceName =
        target.kind === 'business' ? firstNonEmptyWorkspaceName(chosen.name) : undefined;
      void this.refreshManagedWorkspaceInBackground();
    }

    const isStreaming =
      this.host.state !== undefined && this.host.state.appState.streamingPhase !== 'idle';
    const warnings: string[] = [];
    if (result.warning !== undefined) warnings.push(result.warning);

    try {
      const config = await this.host.harness.getConfig({ reload: true });
      const availableModels = config.models ?? {};
      const availableProviders = config.providers ?? {};
      const currentModel = this.host.state?.appState.model.trim() ?? '';
      const retainedModel =
        currentModel.length > 0 ? availableModels[currentModel] : undefined;
      if (retainedModel !== undefined) {
        try {
          const accessToken = await this.host.harness.auth.getCachedAccessToken();
          await Promise.all([
            refreshModelSwitchConfirmConfig({ accessToken }),
            refreshEffortSwitchConfig({ accessToken }),
          ]);
        } catch {}
        this.host.setAppState({
          availableModels,
          availableProviders,
          maxContextTokens: retainedModel.maxContextSize,
        });
        this.host.setAuthRequired?.(false);
      } else if (isStreaming) {
        const defaultModel = resolvePreferredModel(
          this.host.options.startup.model,
          config.defaultModel,
          availableModels,
        );
        const fallback = defaultModel !== undefined ? availableModels[defaultModel] : undefined;
        if (currentModel.length > 0 && defaultModel !== undefined && fallback !== undefined) {
          await this.activateModelAfterLogin(
            defaultModel,
            thinkingEffortFromConfig(config.thinking),
          );
          this.host.setAppState({
            availableModels,
            availableProviders,
            model: defaultModel,
            maxContextTokens: fallback.maxContextSize,
          });
        } else {
          this.host.setAppState({ availableModels, availableProviders });
        }
      } else {
        await this.refreshConfigAfterLogin(undefined, {
          skipWorkspaceRefresh: result.profile !== undefined,
        });
      }
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
    }

    const warning = warnings.length > 0 ? warnings.join(' ') : undefined;
    return {
      displayName: switchedWorkspaceDisplayName(target, chosen, result.profile),
      ...(warning !== undefined ? { warning } : {}),
    };
  }

  /**
   * Apply a model pick to the runtime. Returns whether the activation made
   * the engine emit `model_switch` — it reached an already-live session AND
   * changed the bound alias (both engines track the event only on an actual
   * alias change). `false` when no live session existed (session creation is
   * deferred to the first prompt) or the alias was already bound, so callers
   * mirroring the engine's telemetry must stay the producer for exactly
   * those paths. Thinking-effort changes are orthogonal: the engine's
   * `thinking_toggle` fires from `setThinking` regardless of this flag.
   */
  async activateModelAfterLogin(model: string, effort?: string): Promise<boolean> {
    const { host } = this;
    if (host.session !== undefined) {
      const session = host.session;
      const modelChanged = (await session.getStatus()).model !== model;
      await session.setModel(model);
      if (effort !== undefined) {
        await session.setThinking(effort);
      }
      return modelChanged;
    }

    // Lazy session creation (v2 engine): configure the model only; the
    // session is created on the first message. The effort is carried as the
    // first session's thinking override so a session-only choice (Alt+S)
    // made before any session exists is applied on creation.
    const patch: Partial<AppState> = { model };
    if (effort !== undefined) {
      patch.thinkingEffort = effort as ThinkingEffort;
      patch.lazySessionThinking = effort as ThinkingEffort;
    }
    host.setAppState(patch);
    return false;
  }

  /**
   * Re-read config and reactivate the persisted model after login or a
   * config-refreshing command. `effortOverride` is the caller's picked effort
   * and wins over the config-derived one when the confirmation gate mounts.
   * Returns whatever the activation reports (see {@link
   * activateModelAfterLogin}), 'gated' when a cloud rule handed the switch to
   * the confirmation dialog instead, and `false` when no activation ran.
   */
  async refreshConfigAfterLogin(
    effortOverride?: ThinkingEffort,
    options?: { readonly skipWorkspaceRefresh?: boolean },
  ): Promise<boolean | 'gated'> {
    const { host } = this;
    const config = await host.harness.getConfig({ reload: true });
    const availableModels = config.models ?? {};
    const availableProviders = config.providers ?? {};
    const defaultModel = resolvePreferredModel(
      host.options.startup.model,
      config.defaultModel,
      availableModels,
    );
    const selected = defaultModel !== undefined ? availableModels[defaultModel] : undefined;
    if (options?.skipWorkspaceRefresh !== true) {
      void this.refreshManagedWorkspaceInBackground();
    }

    if (defaultModel === undefined || selected === undefined) {
      if (host.session === undefined) {
        // Session-less v2: hydrate permission/plan defaults even without a
        // default model.
        await host.hydrateLazyConfigDefaults();
      }
      host.setAppState({ availableModels, availableProviders });
      return false;
    }

    const effort = thinkingEffortFromConfig(config.thinking);
    const slashHost = this.host as unknown as SlashCommandHost;
    host.setAppState({ availableModels, availableProviders });
    if (matchedModelSwitchRule(slashHost, defaultModel) !== undefined) {
      // A matching cloud rule gates the activation exactly like a picker
      // switch: the dialog's actions own the session switch ('session' scope —
      // the persisted default is already in config), so this refresh must not
      // force the model patch over the user's choice. The catalog refresh must
      // land BEFORE the match above, or an alias introduced by this login is
      // invisible to the matcher and the gate never fires.
      confirmThenPerformModelSwitch(
        slashHost,
        defaultModel,
        effortOverride ?? effort ?? slashHost.state.appState.thinkingEffort,
        'session',
      );
      return 'gated';
    }

    const activated = await this.activateModelAfterLogin(defaultModel, effort);
    if (host.session === undefined) {
      // Session-less v2: also hydrate permission/plan defaults from the
      // refreshed config, same as startup.
      await host.hydrateLazyConfigDefaults();
      host.setAppState({ availableModels, availableProviders });
      return activated;
    }
    const appStatePatch: Partial<AppState> = {
      availableModels,
      availableProviders,
      model: defaultModel,
      maxContextTokens: selected.maxContextSize,
    };
    host.setAppState(appStatePatch);
    return activated;
  }

  async refreshConfigAfterLogout(): Promise<void> {
    this.workspaceRefreshGeneration += 1;
    this.lastKnownBusinessWorkspaceName = undefined;
    const config = await this.host.harness.getConfig({ reload: true });
    const availableModels = config.models ?? {};
    const availableProviders = config.providers ?? {};

    if (this.host.session !== undefined) {
      this.host.setAppState({ availableModels, availableProviders, managedWorkspace: null });
      return;
    }

    this.host.setAppState({
      availableModels,
      availableProviders,
      model: '',
      thinkingEffort: 'off',
      maxContextTokens: 0,
      contextUsage: 0,
      contextTokens: 0,
      managedWorkspace: null,
    });
  }

  /**
   * Re-fetch model lists from every provider whose upstream supports it
   * (managed OAuth, open platforms, custom registries) and update local
   * config.  Runs best-effort: individual provider failures are collected
   * and returned instead of thrown.
   */
  async refreshProviderModels(
    options?: RefreshProviderModelsOptions,
  ): Promise<RefreshProviderModelsResponse> {
    const result = await this.host.harness.refreshProviderModels(options);
    // The engine persists provider-only config changes (type, baseUrl, …)
    // while reporting the provider as unchanged, so reload even when no model
    // changed.
    await this.refreshAvailableModels();
    return result;
  }

  async refreshOAuthProviderModels(): Promise<RefreshProviderModelsResponse> {
    const result = await this.host.harness.refreshProviderModels({ scope: 'oauth' });
    if (result.changed.length > 0) {
      await this.refreshAvailableModels();
    }
    return result;
  }
}
