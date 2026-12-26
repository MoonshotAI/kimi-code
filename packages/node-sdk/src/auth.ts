import {
  loadRuntimeConfigSafe,
  readConfigFile,
  readConfigFileForUpdate,
  writeConfigFile,
  type KimiConfig,
  type OAuthRef,
} from '#/config/index';
import { ManagedAuthFlow } from '@moonshot-ai/agent-core-v2/features/auth/managedAuthFlow';
import { timeoutOutcome } from '@moonshot-ai/agent-core-v2/_base/utils/promise';
import {
  describeManagedOAuthFailure,
  DeviceCodeExpiredError,
  DeviceCodeTimeoutError,
  isCompleteIdentity,
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  OAuthError,
  resolveKimiCodeLoginAuth,
  resolveKimiCodeRuntimeAuth,
  type AuthManagedUsageResult,
  type AuthManagedUserInfoResult,
  type AuthStatus,
  type BearerTokenProvider,
  type DeviceAuthorization,
  type KimiHostIdentity,
  type KimiOAuthLoginOptions,
  type KimiTokenIdentity,
  type ManagedAccountProfile,
  type ManagedAccountProfileResult,
  type ManagedWorkspacesResult,
  type OAuthRefreshOutcome,
  type WorkspaceTarget,
} from '@moonshot-ai/kimi-code-account';
import {
  kimiRegionLoginHosts,
  type KimiRegion,
} from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import {
  applyManagedKimiCodeConfig,
  applyManagedKimiCodeLogoutConfig,
  type ManagedKimiConfigAdapter,
  type ManagedKimiConfigShape,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/managedModels';

import { mapOAuthTokenError } from '#/oauth-error';
import type { TelemetryClient } from '#/telemetry';

export type KimiAuthLoginOptions = KimiOAuthLoginOptions & {
  /**
   * Explicit region choice from the login UI ('mainland-cn' / 'global'). Maps
   * to the region profile's OAuth/API hosts — including for 'mainland-cn', so
   * switching back overrides a persisted global login. Yields to
   * `KIMI_CODE_OAUTH_HOST` / `KIMI_CODE_BASE_URL` env overrides and to
   * explicit `oauthHost` / `baseUrl` options.
   */
  readonly region?: KimiRegion;
};

export interface KimiAuthLoginResult {
  readonly providerName: string;
  readonly ok: true;
  readonly defaultModel: string;
  readonly defaultThinking: boolean;
  readonly configPath?: string | undefined;
}

export interface KimiAuthLogoutResult {
  readonly providerName: string;
  readonly ok: true;
}

export interface KimiAuthWorkspaceSwitchResult {
  readonly providerName: string;
  readonly ok: true;
  readonly target: WorkspaceTarget;
  readonly defaultModel?: string;
  readonly defaultThinking?: boolean;
  readonly configPath?: string;
  readonly profile?: ManagedAccountProfile;
  readonly warning?: string;
}

export type KimiAuthIdentityChange =
  | { readonly providerName: string; readonly kind: 'authenticated' }
  | { readonly providerName: string; readonly kind: 'logged_out' };

export type KimiAuthConfigStore = Pick<
  ManagedKimiConfigAdapter<ManagedKimiConfigShape>,
  'read' | 'write'
>;

export interface KimiAuthFacadeOptions {
  readonly homeDir: string;
  readonly configPath: string;
  readonly configStore?: KimiAuthConfigStore;
  readonly identity?: KimiHostIdentity | undefined;
  readonly onConfigUpdated?: ((config: KimiConfig) => void) | undefined;
  readonly onRefresh?: ((outcome: OAuthRefreshOutcome) => void) | undefined;
  readonly onIdentityChanged?: ((change: KimiAuthIdentityChange) => void) | undefined;
  readonly telemetry?: TelemetryClient;
}

type SDKManagedConfig = KimiConfig & ManagedKimiConfigShape;

const LOGOUT_TELEMETRY_FLUSH_TIMEOUT_MS = 1_500;

export class KimiAuthFacade {
  private readonly flow: ManagedAuthFlow;
  private readonly toolkit: KimiOAuthToolkit;

  constructor(private readonly options: KimiAuthFacadeOptions) {
    const store: KimiAuthConfigStore = options.configStore ?? {
      read: () => readConfigFileForUpdate(options.configPath) as SDKManagedConfig,
      write: async (config) => {
        await writeConfigFile(options.configPath, config as SDKManagedConfig);
      },
    };
    const configAdapter: ManagedKimiConfigAdapter<ManagedKimiConfigShape> = {
      configPath: options.configPath,
      read: () => store.read(),
      write: (config) => store.write(config),
      apply: applyManagedKimiCodeConfig,
      remove: applyManagedKimiCodeLogoutConfig,
    };
    this.toolkit = new KimiOAuthToolkit({
      homeDir: options.homeDir,
      identity: options.identity,
      onRefresh: options.onRefresh,
    });
    this.flow = new ManagedAuthFlow(this.toolkit, configAdapter);
  }

  async status(providerName?: string): Promise<AuthStatus> {
    return this.toolkit.status(providerName, this.resolveRuntimeManagedAuth(providerName).oauthRef);
  }

  async login(
    providerName: string | undefined = KIMI_CODE_PROVIDER_NAME,
    options: KimiAuthLoginOptions = {},
  ): Promise<KimiAuthLoginResult> {
    const { region, ...loginOptions } = options;
    const regionHosts = region === undefined ? undefined : kimiRegionLoginHosts(region);
    const auth = this.resolveManagedAuth(providerName);
    const loginAuth = resolveKimiCodeLoginAuth({
      configuredBaseUrl: auth.baseUrl,
      configuredOAuthRef: auth.oauthRef,
      requestedBaseUrl: loginOptions.baseUrl ?? regionHosts?.baseUrl,
      requestedOAuthHost: loginOptions.oauthHost ?? regionHosts?.oauthHost,
    });
    const startedAt = Date.now();
    let deviceFlowStarted = false;
    const onDeviceCode = loginOptions.onDeviceCode;
    let result: Awaited<ReturnType<typeof this.flow.login>>;
    try {
      result = await this.flow.login(providerName, {
        ...loginOptions,
        baseUrl: loginAuth.baseUrl,
        oauthHost: loginAuth.oauthHost,
        oauthRef: loginOptions.oauthRef ?? loginAuth.oauthRef,
        onDeviceCode: async (auth: DeviceAuthorization) => {
          deviceFlowStarted = true;
          await onDeviceCode?.(auth);
        },
        onTokenGranted: () => {
          this.options.onIdentityChanged?.({
            providerName,
            kind: 'logged_out',
          });
        },
      });
    } catch (error) {
      const cancelled =
        loginOptions.signal?.aborted === true ||
        (error instanceof OAuthError && error.message.toLowerCase().includes('aborted'));
      const expired =
        error instanceof DeviceCodeExpiredError || error instanceof DeviceCodeTimeoutError;
      const failure = describeManagedOAuthFailure(error);
      this.options.telemetry?.track('oauth_login_finished', {
        provider: providerName ?? KIMI_CODE_PROVIDER_NAME,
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
      throw error;
    }
    await this.syncTelemetryIdentity(result.providerName, true);
    this.options.telemetry?.track('oauth_login_finished', {
      provider: result.providerName,
      status: 'authenticated',
      duration_ms: Date.now() - startedAt,
      already_logged_in: !deviceFlowStarted,
    });
    this.notifyConfigUpdated();
    this.options.onIdentityChanged?.({
      providerName: result.providerName,
      kind: 'authenticated',
    });
    return {
      providerName: result.providerName,
      ok: true,
      defaultModel: result.provision.defaultModel,
      defaultThinking: result.provision.defaultThinking,
      configPath: result.provision.configPath,
    };
  }

  async logout(
    providerName?: string,
    options?: { readonly reason?: 'revoked' },
  ): Promise<KimiAuthLogoutResult> {
    const oauthRef = this.resolveRuntimeManagedAuth(providerName).oauthRef;
    const telemetry = this.options.telemetry;
    if (
      telemetry !== undefined &&
      (await this.toolkit.getCachedAccessToken(providerName, oauthRef)) !== undefined
    ) {
      telemetry.track('logout', {
        provider: providerName ?? KIMI_CODE_PROVIDER_NAME,
        trigger: options?.reason === 'revoked' ? 'revoked' : 'user',
      });
      if (telemetry.flush !== undefined) {
        const deadline = timeoutOutcome(LOGOUT_TELEMETRY_FLUSH_TIMEOUT_MS, undefined);
        try {
          await Promise.race([telemetry.flush(), deadline]);
        } catch {} finally {
          deadline.clear();
        }
      }
    }
    const result = await this.flow.logout(providerName, oauthRef);
    if ((providerName ?? KIMI_CODE_PROVIDER_NAME) === KIMI_CODE_PROVIDER_NAME) {
      this.options.telemetry?.setIdentity?.(null);
    }
    this.notifyConfigUpdated();
    this.options.onIdentityChanged?.({
      providerName: result.providerName,
      kind: 'logged_out',
    });
    return {
      providerName: result.providerName,
      ok: result.ok,
    };
  }

  async getManagedUsage(providerName?: string): Promise<AuthManagedUsageResult> {
    const auth = this.resolveRuntimeManagedAuth(providerName);
    return this.toolkit.getManagedUsage(providerName, {
      oauthRef: auth.oauthRef,
      baseUrl: auth.baseUrl,
    });
  }

  async getManagedUserInfo(providerName?: string): Promise<AuthManagedUserInfoResult> {
    const auth = this.resolveRuntimeManagedAuth(providerName);
    return this.toolkit.getManagedUserInfo(providerName, {
      oauthRef: auth.oauthRef,
      baseUrl: auth.baseUrl,
    });
  }

  async listWorkspaces(providerName?: string): Promise<ManagedWorkspacesResult> {
    const auth = this.resolveRuntimeManagedAuth(providerName);
    return this.toolkit.listWorkspaces(providerName, {
      oauthRef: auth.oauthRef,
      ...(auth.baseUrl !== undefined ? { baseUrl: auth.baseUrl } : {}),
    });
  }

  async getAccountProfile(providerName?: string): Promise<ManagedAccountProfileResult> {
    const auth = this.resolveRuntimeManagedAuth(providerName);
    return this.toolkit.getAccountProfile(providerName, {
      oauthRef: auth.oauthRef,
      ...(auth.baseUrl !== undefined ? { baseUrl: auth.baseUrl } : {}),
    });
  }

  async switchWorkspace(
    target: WorkspaceTarget,
    providerName: string | undefined = KIMI_CODE_PROVIDER_NAME,
  ): Promise<KimiAuthWorkspaceSwitchResult> {
    const startedAt = Date.now();
    const auth = this.resolveRuntimeManagedAuth(providerName);
    let result: Awaited<ReturnType<typeof this.flow.switchWorkspace>>;
    try {
      result = await this.flow.switchWorkspace(target, providerName, {
        oauthRef: auth.oauthRef,
        ...(auth.baseUrl !== undefined ? { baseUrl: auth.baseUrl } : {}),
        ...(auth.oauthRef.oauthHost !== undefined ? { oauthHost: auth.oauthRef.oauthHost } : {}),
      });
    } catch (error) {
      const failure = describeManagedOAuthFailure(error);
      this.options.telemetry?.track('oauth_workspace_switch_finished', {
        provider: providerName ?? KIMI_CODE_PROVIDER_NAME,
        target_type: target.kind,
        business_id: target.kind === 'business' ? target.businessId : '',
        outcome: 'error',
        duration_ms: Date.now() - startedAt,
        error_type: failure.errorCode ?? (error instanceof Error ? error.name : 'unknown'),
      });
      throw error;
    }
    await this.syncTelemetryIdentity(result.providerName);
    this.options.telemetry?.track('oauth_workspace_switch_finished', {
      provider: result.providerName,
      target_type: target.kind,
      business_id: target.kind === 'business' ? target.businessId : '',
      outcome: 'ok',
      duration_ms: Date.now() - startedAt,
    });
    if (result.provision !== undefined) {
      this.notifyConfigUpdated();
    }
    this.options.onIdentityChanged?.({
      providerName: result.providerName,
      kind: 'authenticated',
    });
    return {
      providerName: result.providerName,
      ok: true,
      target: result.target,
      ...(result.provision !== undefined
        ? {
            defaultModel: result.provision.defaultModel,
            defaultThinking: result.provision.defaultThinking,
            ...(result.provision.configPath !== undefined
              ? { configPath: result.provision.configPath }
              : {}),
          }
        : {}),
      ...(result.profile !== undefined ? { profile: result.profile } : {}),
      ...(result.warning !== undefined ? { warning: result.warning } : {}),
    };
  }

  async getCachedAccessToken(
    providerName?: string,
    oauthRef?: OAuthRef,
  ): Promise<string | undefined> {
    return this.toolkit.getCachedAccessToken(
      providerName,
      this.runtimeOAuthRef(providerName, oauthRef),
    );
  }

  async resolveIdentity(
    providerName: string = KIMI_CODE_PROVIDER_NAME,
    waitForResolution = false,
  ): Promise<KimiTokenIdentity | null> {
    if (providerName !== KIMI_CODE_PROVIDER_NAME) return null;
    const auth = this.resolveRuntimeManagedAuth(providerName);
    const cached = await this.toolkit
      .getCachedIdentity(providerName, auth.oauthRef)
      .catch(() => null);
    if (cached === null || isCompleteIdentity(cached)) return cached;
    const resolving = this.toolkit
      .ensureIdentity(providerName, {
        oauthRef: auth.oauthRef,
        ...(auth.baseUrl !== undefined ? { baseUrl: auth.baseUrl } : {}),
      })
      .catch(() => null);
    if (waitForResolution) return (await resolving) ?? cached;
    void resolving.then((resolved) => {
      if (resolved !== null) this.options.telemetry?.setIdentity?.(resolved);
    });
    return cached;
  }

  private async syncTelemetryIdentity(
    providerName: string,
    waitForResolution = false,
  ): Promise<void> {
    if (providerName !== KIMI_CODE_PROVIDER_NAME) return;
    this.options.telemetry?.setIdentity?.(
      await this.resolveIdentity(providerName, waitForResolution),
    );
  }

  readonly resolveOAuthTokenProvider = (
    providerName: string,
    oauthRef?: OAuthRef,
  ): BearerTokenProvider => {
    const provider = this.toolkit.tokenProvider(
      providerName,
      this.runtimeOAuthRef(providerName, oauthRef),
    );
    return {
      getAccessToken: async (options) => {
        try {
          return await provider.getAccessToken(options);
        } catch (error) {
          throw mapOAuthTokenError(error, providerName) ?? error;
        }
      },
      ...(provider.isNonRecoverableErrorCode !== undefined
        ? { isNonRecoverableErrorCode: (code: string) => provider.isNonRecoverableErrorCode?.(code) === true }
        : {}),
    };
  };

  private notifyConfigUpdated(): void {
    const onConfigUpdated = this.options.onConfigUpdated;
    if (onConfigUpdated !== undefined) onConfigUpdated(readConfigFile(this.options.configPath));
  }

  private resolveManagedAuth(providerName?: string): {
    readonly oauthRef?: OAuthRef | undefined;
    readonly baseUrl?: string | undefined;
  } {
    const name = providerName ?? KIMI_CODE_PROVIDER_NAME;
    const config = loadRuntimeConfigSafe(this.options.configPath).config;
    const provider = config.providers[name];
    return {
      oauthRef: provider?.oauth,
      baseUrl: provider?.baseUrl,
    };
  }

  private resolveRuntimeManagedAuth(providerName?: string): {
    readonly oauthRef: OAuthRef;
    readonly baseUrl?: string | undefined;
  } {
    const auth = this.resolveManagedAuth(providerName);
    return resolveKimiCodeRuntimeAuth({
      configuredBaseUrl: auth.baseUrl,
      configuredOAuthRef: auth.oauthRef,
    });
  }

  private runtimeOAuthRef(
    providerName: string | undefined,
    oauthRef?: OAuthRef,
  ): OAuthRef | undefined {
    if ((providerName ?? KIMI_CODE_PROVIDER_NAME) !== KIMI_CODE_PROVIDER_NAME) return oauthRef;
    const auth = this.resolveManagedAuth(providerName);
    return resolveKimiCodeRuntimeAuth({
      configuredBaseUrl: auth.baseUrl,
      configuredOAuthRef: oauthRef ?? auth.oauthRef,
    }).oauthRef;
  }
}
