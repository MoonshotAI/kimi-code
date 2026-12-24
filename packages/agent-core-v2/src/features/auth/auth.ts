import { apiKeyEnvMissingMessage } from '#/features/providerCatalog/config/provider-credential';
import type {
  AuthManagedUsageResult,
  AuthManagedUserInfoResult,
  BearerTokenProvider,
  KimiAccount,
  KimiTokenIdentity,
} from '@moonshot-ai/kimi-code-account';
import type { KimiRegion } from '#/features/serviceRegion/profile';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import { Error2 } from '#/_base/errors/errors';

import { CONFIG_INVALID_ERROR_CODE } from '#/features/providerCatalog/catalog/errors';
import type { OAuthRef } from '#/features/providerCatalog/catalog/provider/provider';

import { AuthErrors } from './errors';
import type {
  OAuthFlowSnapshot,
  OAuthFlowStart,
  OAuthLoginCancelResponse,
  OAuthLogoutResponse,
  OAuthManagedWorkspacesResult,
  OAuthQuotaResetCardEligibilityResult,
  OAuthQuotaResetCardsResult,
  OAuthQuotaResetCardUseResult,
  OAuthWorkspaceSwitchResponse,
  OAuthWorkspaceTarget,
  RefreshOAuthProviderModelsResponse,
} from './oauthProtocol';

export interface OAuthQuotaResetCardsOptions {
  readonly provider?: string;
  readonly language?: string;
}

export interface OAuthQuotaResetCardsListOptions extends OAuthQuotaResetCardsOptions {
  readonly pageSize?: number;
  readonly pageToken?: string;
}

export interface AuthStatus {
  readonly loggedIn: boolean;
  readonly provider?: string;
}

export interface OAuthLoginOptions {
  readonly region?: KimiRegion;
}

export type OAuthIdentityChange =
  | { readonly provider: string; readonly kind: 'authenticated' }
  | { readonly provider: string; readonly kind: 'logged_out' };

export interface IOAuthService {
  readonly _serviceBrand: undefined;
  readonly onDidChangeIdentity: Event<OAuthIdentityChange>;

  notifyIdentityChanged(change: OAuthIdentityChange): void;
  startLogin(provider?: string, options?: OAuthLoginOptions): Promise<OAuthFlowStart>;
  getFlow(provider?: string): OAuthFlowSnapshot | undefined;
  cancelLogin(provider?: string): Promise<OAuthLoginCancelResponse>;
  logout(
    provider?: string,
    options?: { readonly reason?: 'revoked' },
  ): Promise<OAuthLogoutResponse>;
  status(provider?: string): Promise<AuthStatus>;
  refreshOAuthProviderModels(): Promise<RefreshOAuthProviderModelsResponse>;
  getManagedUsage(provider?: string): Promise<AuthManagedUsageResult>;
  getManagedUserInfo(provider?: string): Promise<AuthManagedUserInfoResult>;
  listManagedWorkspaces(provider?: string): Promise<OAuthManagedWorkspacesResult>;
  switchManagedWorkspace(
    target: OAuthWorkspaceTarget,
    provider?: string,
  ): Promise<OAuthWorkspaceSwitchResponse>;
  listQuotaResetCards(
    options?: OAuthQuotaResetCardsListOptions,
  ): Promise<OAuthQuotaResetCardsResult>;
  getQuotaResetCardEligibility(
    cardId: string,
    options?: OAuthQuotaResetCardsOptions,
  ): Promise<OAuthQuotaResetCardEligibilityResult>;
  useQuotaResetCard(
    cardId: string,
    options?: OAuthQuotaResetCardsOptions,
  ): Promise<OAuthQuotaResetCardUseResult>;
  resolveTokenProvider(provider: string, oauthRef?: OAuthRef): BearerTokenProvider | undefined;
  getCachedAccessToken(provider: string, oauthRef?: OAuthRef): Promise<string | undefined>;
  resolveIdentity(provider?: string, waitForResolution?: boolean): Promise<KimiTokenIdentity | null>;
  getRegion(): KimiRegion;
  getRegionAsync(): Promise<KimiRegion>;
}

export const IOAuthService: ServiceIdentifier<IOAuthService> =
  createDecorator<IOAuthService>('oauthService');

export interface IKimiAccount extends Pick<KimiAccount,
  | 'login'
  | 'logout'
  | 'getCachedAccessToken'
  | 'getCachedIdentity'
  | 'ensureIdentity'
  | 'tokenProvider'
  | 'getManagedUsage'
  | 'getManagedUserInfo'
  | 'listWorkspaces'
  | 'getAccountProfile'
  | 'switchWorkspace'
  | 'listQuotaResetCards'
  | 'getQuotaResetCardEligibility'
  | 'useQuotaResetCard'
> {
  readonly _serviceBrand: undefined;
}

export const IKimiAccount: ServiceIdentifier<IKimiAccount> =
  createDecorator<IKimiAccount>('kimiAccount');

export interface IAuthSummaryService {
  readonly _serviceBrand: undefined;

  summarize(): Promise<readonly AuthStatus[]>;
  ensureReady(modelOverride?: string): Promise<void>;
}

export const IAuthSummaryService: ServiceIdentifier<IAuthSummaryService> =
  createDecorator<IAuthSummaryService>('authSummaryService');

export class AuthProvisioningRequiredError extends Error2 {
  constructor() {
    super(
      AuthErrors.codes.AUTH_PROVISIONING_REQUIRED,
      'no provider configured; complete onboarding via /login or the providers endpoint',
      { name: 'AuthProvisioningRequiredError' },
    );
  }
}

export class AuthTokenMissingError extends Error2 {
  readonly providerId: string;

  constructor(providerId: string) {
    super(
      AuthErrors.codes.AUTH_TOKEN_MISSING,
      `provider ${providerId} has no credential configured`,
      { details: { provider_id: providerId }, name: 'AuthTokenMissingError' },
    );
    this.providerId = providerId;
  }
}

export class AuthCredentialEnvMissingError extends Error2 {
  readonly providerId: string;

  constructor(providerId: string, envName: string) {
    super(
      CONFIG_INVALID_ERROR_CODE,
      apiKeyEnvMissingMessage(providerId, envName),
      { details: { provider_id: providerId }, name: 'AuthCredentialEnvMissingError' },
    );
    this.providerId = providerId;
  }
}

export class AuthModelNotResolvedError extends Error2 {
  readonly modelId: string | undefined;
  readonly providerId: string | undefined;

  constructor(modelId: string | undefined, providerId?: string) {
    const details: Record<string, unknown> = {};
    if (modelId !== undefined) details['model_id'] = modelId;
    if (providerId !== undefined) details['provider_id'] = providerId;
    super(
      AuthErrors.codes.AUTH_MODEL_NOT_RESOLVED,
      modelId === undefined
        ? 'no default model configured'
        : `model ${modelId} does not resolve to a configured provider`,
      {
        details: Object.keys(details).length === 0 ? undefined : details,
        name: 'AuthModelNotResolvedError',
      },
    );
    this.modelId = modelId;
    this.providerId = providerId;
  }
}
