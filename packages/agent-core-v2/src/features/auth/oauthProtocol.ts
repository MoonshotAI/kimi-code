import type { KimiRegion } from '#/features/serviceRegion/profile';

export type OAuthFlowStatus =
  | 'pending'
  | 'authenticated'
  | 'denied'
  | 'expired'
  | 'cancelled';

export interface OAuthFlowStartPending {
  flow_id: string;
  provider: string;
  status: 'pending';
  verification_uri: string;
  verification_uri_complete: string;
  user_code: string;
  expires_in: number;
  interval: number;
  expires_at: string;
}

export interface OAuthFlowStartAuthenticated {
  flow_id: string;
  provider: string;
  status: 'authenticated';
}

export type OAuthFlowStart = OAuthFlowStartPending | OAuthFlowStartAuthenticated;

export interface OAuthFlowSnapshot {
  flow_id: string;
  provider: string;
  status: OAuthFlowStatus;
  verification_uri: string;
  verification_uri_complete: string;
  user_code: string;
  expires_in: number;
  expires_at: string;
  interval: number;
  resolved_at?: string;
  error_message?: string;
}

export interface OAuthLoginCancelResponse {
  cancelled: boolean;
  status: OAuthFlowStatus;
}

export interface OAuthLogoutResponse {
  logged_out: true;
  provider: string;
}

export interface OAuthRegionResult {
  region: KimiRegion;
}

export interface OAuthProviderRefreshChange {
  provider_id: string;
  provider_name: string;
  added: number;
  removed: number;
}

export interface OAuthProviderRefreshFailure {
  provider: string;
  reason: string;
}

export interface RefreshOAuthProviderModelsResponse {
  changed: OAuthProviderRefreshChange[];
  unchanged: string[];
  failed: OAuthProviderRefreshFailure[];
}

export type OAuthWorkspaceTarget =
  | { kind: 'personal' }
  | { kind: 'business'; business_id: string };

export type OAuthManagedWorkspace =
  | {
      kind: 'personal';
      key: string;
      name: string;
      current: boolean;
      disabled: boolean;
      switchable: boolean;
      roles: string[];
    }
  | {
      kind: 'business';
      key: string;
      business_id: string;
      name: string;
      status: string;
      current: boolean;
      disabled: boolean;
      switchable: boolean;
      nickname?: string;
      roles: string[];
    };

export interface OAuthManagedWorkspacesError {
  kind: 'error';
  message: string;
  status?: number;
  error_code?: string;
}

export type OAuthManagedWorkspacesResult =
  | { kind: 'ok'; workspaces: OAuthManagedWorkspace[] }
  | OAuthManagedWorkspacesError;

export type OAuthWorkspaceSwitchResponse =
  | {
      kind: 'ok';
      provider: string;
      target: OAuthWorkspaceTarget;
      warning?: string;
    }
  | OAuthManagedWorkspacesError;

export type OAuthQuotaResetCardStatus = 'available' | 'used' | 'expired';

export interface OAuthQuotaResetCard {
  id: string;
  card_name: string;
  status: OAuthQuotaResetCardStatus;
  expired_at: string;
  used_at?: string;
}

export type OAuthQuotaResetIneligibleReason =
  | 'none'
  | 'not_paid_member'
  | 'no_quota_used'
  | 'card_expired'
  | 'card_used'
  | 'processing'
  | 'unspecified';

export interface OAuthQuotaResetCardsError {
  kind: 'error';
  message: string;
  status?: number;
  error_code?: string;
}

export type OAuthQuotaResetCardsResult =
  | {
      kind: 'ok';
      available_cards: OAuthQuotaResetCard[];
      history_cards: OAuthQuotaResetCard[];
      next_page_token?: string;
    }
  | OAuthQuotaResetCardsError;

export type OAuthQuotaResetCardEligibilityResult =
  | {
      kind: 'ok';
      usable: boolean;
      reason: OAuthQuotaResetIneligibleReason;
      is_legacy_plan: boolean;
      reset_code_5h: boolean;
      reset_code_7d: boolean;
    }
  | OAuthQuotaResetCardsError;

export type OAuthQuotaResetCardUseResult =
  | {
      kind: 'ok';
      card: OAuthQuotaResetCard;
      quota_refreshed: boolean;
    }
  | OAuthQuotaResetCardsError;

export {
  managedUsageResultSchema,
  type ManagedUsageResult,
  managedUserInfoResultSchema,
  type ManagedUserInfoResult,
} from '@moonshot-ai/kimi-code-account';
