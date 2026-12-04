import {
  loadRuntimeConfigSafe,
  readConfigFile,
  readConfigFileForUpdate,
  writeConfigFile,
  type KimiConfig,
  type OAuthRef,
} from '#/config/index';
import {
  applyManagedKimiCodeConfig,
  applyManagedKimiCodeLogoutConfig,
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  kimiRegionLoginHosts,
  resolveKimiCodeLoginAuth,
  resolveKimiCodeRuntimeAuth,
  type AuthManagedUsageResult,
  type AuthManagedUserInfoResult,
  type AuthStatus,
  type BearerTokenProvider,
  type KimiHostIdentity,
  type KimiOAuthLoginOptions,
  type KimiRegion,
  type ManagedAccountProfile,
  type ManagedKimiConfigAdapter,
  type ManagedAccountProfileResult,
  type ManagedKimiConfigShape,
  type ManagedWorkspacesResult,
  type OAuthRefreshOutcome,
  type WorkspaceTarget,
} from '@moonshot-ai/kimi-code-oauth';

import { mapOAuthTokenError } from '#/oauth-error';

export type KimiAuthLoginOptions = Omit<KimiOAuthLoginOptions, 'provisionConfig'> & {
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
}

type SDKManagedConfig = KimiConfig & ManagedKimiConfigShape;

export class KimiAuthFacade {
  private readonly toolkit: KimiOAuthToolkit<ManagedKimiConfigShape>;

  constructor(private readonly options: KimiAuthFacadeOptions) {
    const store: KimiAuthConfigStore = options.configStore ?? {
      read: () => readConfigFileForUpdate(options.configPath) as SDKManagedConfig,
      write: async (config) => {
        await writeConfigFile(options.configPath, config as SDKManagedConfig);
      },
    };
    this.toolkit = new KimiOAuthToolkit<ManagedKimiConfigShape>({
      homeDir: options.homeDir,
      identity: options.identity,
      onRefresh: options.onRefresh,
      configAdapter: {
        configPath: options.configPath,
        read: () => store.read(),
        write: (config) => store.write(config),
        apply: applyManagedKimiCodeConfig,
        remove: applyManagedKimiCodeLogoutConfig,
      },
    });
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
    const result = await this.toolkit.login(providerName, {
      ...loginOptions,
      baseUrl: loginAuth.baseUrl,
      oauthHost: loginAuth.oauthHost,
      oauthRef: loginOptions.oauthRef ?? loginAuth.oauthRef,
      provisionConfig: true,
      onTokenGranted: () => {
        this.options.onIdentityChanged?.({
          providerName,
          kind: 'logged_out',
        });
      },
    });
    if (result.provision === undefined) {
      throw new Error('Kimi auth login did not provision model config.');
    }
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

  async logout(providerName?: string): Promise<KimiAuthLogoutResult> {
    const result = await this.toolkit.logout(
      providerName,
      this.resolveRuntimeManagedAuth(providerName).oauthRef,
    );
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
    const auth = this.resolveRuntimeManagedAuth(providerName);
    const result = await this.toolkit.switchWorkspace(target, providerName, {
      oauthRef: auth.oauthRef,
      ...(auth.baseUrl !== undefined ? { baseUrl: auth.baseUrl } : {}),
      ...(auth.oauthRef.oauthHost !== undefined ? { oauthHost: auth.oauthRef.oauthHost } : {}),
      provisionConfig: true,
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
