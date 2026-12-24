import { AccountIdentity } from './account-identity';
import type {
  AuthManagedUsageResult,
  AuthManagedUserInfoResult,
  AuthStatus,
  BearerTokenProvider,
  KimiOAuthLoginOptions,
  KimiOAuthLoginResult,
  KimiOAuthLogoutResult,
  KimiOAuthQuotaResetCardsListOptions,
  KimiOAuthQuotaResetCardsOptions,
  KimiOAuthTokenRef,
  KimiAccountRequestOptions,
  KimiOAuthWorkspaceSwitchResult,
  LoginGrant,
  WorkspaceGrant,
} from './account-types';
import { isBusinessMembershipRevokedCode } from './business-membership';
import { AccountCredentials, type KimiAccountOptions } from './credentials';
import { OAuthUnauthorizedError } from './errors';
import { KIMI_CODE_PROVIDER_NAME } from './oauth-config';
import {
  fetchManagedQuotaResetCardEligibility,
  fetchManagedQuotaResetCards,
  fetchManagedQuotaResetCardUse,
  kimiCodeQuotaResetCardEligibilityUrl,
  kimiCodeQuotaResetCardsUrl,
  kimiCodeQuotaResetCardUseUrl,
  type ManagedQuotaResetCardEligibilityResult,
  type ManagedQuotaResetCardsResult,
  type ManagedQuotaResetCardUseResult,
} from './quota-reset-cards';
import type { KimiTokenIdentity } from './types';
import { fetchManagedUsage, kimiCodeUsageUrl } from './usage';
import { fetchManagedUserInfo, kimiCodeUserInfoUrl } from './user-info';
import { switchWorkspace } from './workspace-switch';
import {
  fetchManagedAccountProfile,
  fetchManagedWorkspaces,
  kimiCodeWorkspacesUrl,
  type ManagedAccountProfileResult,
  type ManagedWorkspacesResult,
  type WorkspaceTarget,
} from './workspaces';

export class KimiAccount {
  private readonly credentials: AccountCredentials;
  private readonly identity: AccountIdentity;

  constructor(options: KimiAccountOptions) {
    this.credentials = new AccountCredentials(options);
    this.identity = new AccountIdentity(this.credentials);
  }

  async status(
    providerName?: string,
    oauthRef?: KimiOAuthTokenRef,
  ): Promise<AuthStatus> {
    const name = providerName ?? KIMI_CODE_PROVIDER_NAME;
    return {
      providers: [
        {
          providerName: name,
          hasToken: await this.credentials.resolve(name, { oauthRef }).manager.hasToken(),
        },
      ],
    };
  }

  async login(
    providerName?: string,
    options: KimiOAuthLoginOptions = {},
  ): Promise<KimiOAuthLoginResult> {
    return this.withLoginGrant(providerName, options, ({ providerName }) => ({ providerName, ok: true }));
  }

  async withLoginGrant<T>(
    providerName: string | undefined,
    options: KimiOAuthLoginOptions,
    use: (grant: LoginGrant) => T | Promise<T>,
  ): Promise<T> {
    const { name, manager, oauthKey, oauthHost } = this.credentials.resolve(providerName, options);
    const hadToken = await manager.hasToken();
    let usedDeviceLogin = false;
    const loginWithDevice = async (): Promise<string> => {
      usedDeviceLogin = true;
      return (
        await manager.login({
          signal: options.signal,
          onDeviceCode: options.onDeviceCode,
        })
      ).accessToken;
    };
    let accessToken: string;
    if (hadToken) {
      try {
        accessToken = await manager.ensureFresh();
      } catch (error) {
        if (!(error instanceof OAuthUnauthorizedError)) throw error;
        accessToken = await loginWithDevice();
      }
    } else {
      accessToken = await loginWithDevice();
    }
    options.onTokenGranted?.();

    return use({
      providerName: name,
      accessToken,
      oauthKey,
      oauthHost,
      hadToken,
      usedDeviceLogin,
      refresh: () => manager.ensureFresh({ force: true }),
      authorizeDevice: loginWithDevice,
      requestInit: () => this.credentials.requestInit(),
    });
  }

  async logout(
    providerName?: string,
    oauthRef?: KimiOAuthTokenRef,
  ): Promise<KimiOAuthLogoutResult> {
    return this.withLogout(providerName, oauthRef);
  }

  withLogout(
    providerName: string | undefined,
    oauthRef: KimiOAuthTokenRef | undefined,
    afterRemoval?: (name: string) => Promise<void>,
  ): Promise<KimiOAuthLogoutResult> {
    return this.credentials.mutate(providerName, { oauthRef }, async ({ manager, name }) => {
      await manager.logout();
      if (afterRemoval) await afterRemoval(name);
      return { providerName: name, ok: true };
    });
  }

  async ensureFresh(
    providerName?: string,
    options: {
      readonly force?: boolean | undefined;
      readonly oauthRef?: KimiOAuthTokenRef | undefined;
    } = {},
  ): Promise<string> {
    return this.credentials.resolve(providerName, options).manager.ensureFresh(options);
  }

  async getCachedAccessToken(
    providerName?: string,
    oauthRef?: KimiOAuthTokenRef,
  ): Promise<string | undefined> {
    return this.credentials.resolve(providerName, { oauthRef }).manager.getCachedAccessToken();
  }

  getCachedIdentity(
    providerName?: string,
    oauthRef?: KimiOAuthTokenRef,
  ): Promise<KimiTokenIdentity | null> {
    return this.identity.getCachedIdentity(providerName, oauthRef);
  }

  ensureIdentity(
    providerName?: string,
    options: KimiAccountRequestOptions = {},
  ): Promise<KimiTokenIdentity | null> {
    return this.identity.ensureIdentity(providerName, options);
  }

  tokenProvider(
    providerName?: string,
    oauthRef?: KimiOAuthTokenRef,
  ): BearerTokenProvider {
    const manager = this.credentials.resolve(providerName, { oauthRef }).manager;
    return {
      getAccessToken: (options) => manager.ensureFresh(options),
      isNonRecoverableErrorCode: isBusinessMembershipRevokedCode,
    };
  }

  async switchWorkspace(
    target: WorkspaceTarget,
    providerName?: string,
    options: KimiAccountRequestOptions = {},
  ): Promise<KimiOAuthWorkspaceSwitchResult> {
    return this.withWorkspaceGrant(target, providerName, options);
  }

  withWorkspaceGrant<T>(
    target: WorkspaceTarget,
    providerName: string | undefined,
    options: KimiAccountRequestOptions,
    use?: (grant: WorkspaceGrant) => Promise<{ value?: T; warning?: string }>,
  ): Promise<KimiOAuthWorkspaceSwitchResult & { value?: T }> {
    return this.credentials.mutate(providerName, options, (credential) =>
      switchWorkspace(this.credentials, credential, target, options, use),
    );
  }

  async listWorkspaces(
    providerName?: string,
    options: KimiAccountRequestOptions = {},
  ): Promise<ManagedWorkspacesResult> {
    return this.credentials.request(providerName, options, (accessToken) =>
      fetchManagedWorkspaces(
        kimiCodeWorkspacesUrl(options.baseUrl),
        accessToken,
        this.credentials.requestInit(),
      ),
    );
  }

  async getAccountProfile(
    providerName?: string,
    options: KimiAccountRequestOptions = {},
  ): Promise<ManagedAccountProfileResult> {
    return this.credentials.request(providerName, options, (accessToken) =>
      fetchManagedAccountProfile({
        userInfoUrl: kimiCodeUserInfoUrl(options.baseUrl),
        workspacesUrl: kimiCodeWorkspacesUrl(options.baseUrl),
        accessToken,
        ...this.credentials.requestInit(),
      }),
    );
  }

  async getManagedUsage(
    providerName?: string,
    options: KimiAccountRequestOptions = {},
  ): Promise<AuthManagedUsageResult> {
    return this.credentials.request(providerName, options, (accessToken) =>
      fetchManagedUsage(kimiCodeUsageUrl(options.baseUrl), accessToken, this.credentials.requestInit()),
    );
  }

  async getManagedUserInfo(
    providerName?: string,
    options: KimiAccountRequestOptions = {},
  ): Promise<AuthManagedUserInfoResult> {
    return this.credentials.request(providerName, options, (accessToken) =>
      fetchManagedUserInfo(kimiCodeUserInfoUrl(options.baseUrl), accessToken, this.credentials.requestInit()),
    );
  }

  async listQuotaResetCards(
    providerName?: string,
    options: KimiOAuthQuotaResetCardsListOptions = {},
  ): Promise<ManagedQuotaResetCardsResult> {
    return this.credentials.request(providerName, options, (accessToken) =>
      fetchManagedQuotaResetCards(
        kimiCodeQuotaResetCardsUrl(options.baseUrl, options),
        accessToken,
        this.credentials.requestInit(options.language),
      ),
    );
  }

  async getQuotaResetCardEligibility(
    cardId: string,
    providerName?: string,
    options: KimiOAuthQuotaResetCardsOptions = {},
  ): Promise<ManagedQuotaResetCardEligibilityResult> {
    return this.credentials.request(providerName, options, (accessToken) =>
      fetchManagedQuotaResetCardEligibility(
        kimiCodeQuotaResetCardEligibilityUrl(cardId, options.baseUrl),
        accessToken,
        this.credentials.requestInit(options.language),
      ),
    );
  }

  async useQuotaResetCard(
    cardId: string,
    providerName?: string,
    options: KimiOAuthQuotaResetCardsOptions = {},
  ): Promise<ManagedQuotaResetCardUseResult> {
    return this.credentials.request(providerName, options, (accessToken) =>
      fetchManagedQuotaResetCardUse(
        kimiCodeQuotaResetCardUseUrl(cardId, options.baseUrl),
        accessToken,
        this.credentials.requestInit(options.language),
      ),
    );
  }
}
