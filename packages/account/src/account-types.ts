import type { LoginOptions } from './oauth-manager';
import type { ManagedEndpointFetchOptions } from './request';
import type { FetchManagedUsageError, ManagedQuota } from './usage';
import type { ManagedUserInfoResult } from './user-info';
import type { ManagedAccountProfile, WorkspaceTarget } from './workspaces';

export interface BearerTokenProvider {
  getAccessToken(options?: { readonly force?: boolean | undefined }): Promise<string>;
  readonly isNonRecoverableErrorCode?: (code: string) => boolean;
}

export interface AuthProviderStatus {
  readonly providerName: string;
  readonly hasToken: boolean;
}

export interface AuthStatus {
  readonly providers: readonly AuthProviderStatus[];
}

export interface KimiOAuthLoginOptions extends LoginOptions {
  readonly baseUrl?: string | undefined;
  readonly oauthRef?: KimiOAuthTokenRef | undefined;
  readonly oauthHost?: string | undefined;
  readonly onTokenGranted?: () => void;
}

export interface KimiOAuthTokenRef {
  readonly key?: string | undefined;
  readonly oauthHost?: string | undefined;
}

export interface KimiOAuthLoginResult {
  readonly providerName: string;
  readonly ok: true;
}

interface AccountGrant {
  readonly providerName: string;
  readonly accessToken: string;
  readonly oauthKey: string;
  readonly oauthHost: string;
  requestInit(): Pick<ManagedEndpointFetchOptions, 'fetchImpl' | 'headers'>;
}

export interface WorkspaceGrant extends AccountGrant {
  isCurrent(): Promise<boolean>;
}

export interface LoginGrant extends AccountGrant {
  readonly hadToken: boolean;
  readonly usedDeviceLogin: boolean;
  refresh(): Promise<string>;
  authorizeDevice(): Promise<string>;
}

export interface KimiOAuthLogoutResult {
  readonly providerName: string;
  readonly ok: true;
}

export type AuthManagedUsageResult =
  | {
      readonly kind: 'ok';
      readonly quota: ManagedQuota;
    }
  | FetchManagedUsageError;

export type AuthManagedUserInfoResult = ManagedUserInfoResult;

export interface KimiOAuthQuotaResetCardsOptions {
  readonly oauthRef?: KimiOAuthTokenRef | undefined;
  readonly baseUrl?: string | undefined;
  readonly language?: string | undefined;
}

export interface KimiOAuthQuotaResetCardsListOptions extends KimiOAuthQuotaResetCardsOptions {
  readonly pageSize?: number | undefined;
  readonly pageToken?: string | undefined;
}

export interface KimiAccountRequestOptions {
  readonly oauthRef?: KimiOAuthTokenRef | undefined;
  readonly baseUrl?: string | undefined;
  readonly oauthHost?: string | undefined;
}

export interface KimiOAuthWorkspaceSwitchResult {
  readonly providerName: string;
  readonly ok: true;
  readonly target: WorkspaceTarget;
  readonly profile?: ManagedAccountProfile;
  readonly warning?: string;
}
