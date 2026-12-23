import { z } from 'zod';

import { isoDateTimeSchema } from './primitives';

export const kimiRegionSchema = z.enum(['mainland-cn', 'global']);
export type KimiRegion = z.infer<typeof kimiRegionSchema>;

export const oauthFlowStatusEnum = z.enum([
  'pending',
  'authenticated',
  'denied',
  'expired',
  'cancelled',
]);
export type OAuthFlowStatus = z.infer<typeof oauthFlowStatusEnum>;

export const oauthFlowStartPendingSchema = z.object({
  flow_id: z.string().min(1),
  provider: z.string().min(1),
  status: z.literal('pending'),
  verification_uri: z.url(),
  verification_uri_complete: z.url(),
  user_code: z.string().min(1),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive(),
  expires_at: isoDateTimeSchema,
});
export type OAuthFlowStartPending = z.infer<typeof oauthFlowStartPendingSchema>;

export const oauthFlowStartAuthenticatedSchema = z.object({
  flow_id: z.string().min(1),
  provider: z.string().min(1),
  status: z.literal('authenticated'),
});
export type OAuthFlowStartAuthenticated = z.infer<typeof oauthFlowStartAuthenticatedSchema>;

export const oauthFlowStartSchema = z.discriminatedUnion('status', [
  oauthFlowStartPendingSchema,
  oauthFlowStartAuthenticatedSchema,
]);
export type OAuthFlowStart = z.infer<typeof oauthFlowStartSchema>;

export const oauthFlowSnapshotSchema = z.object({
  flow_id: z.string().min(1),
  provider: z.string().min(1),
  status: oauthFlowStatusEnum,
  verification_uri: z.url(),
  verification_uri_complete: z.url(),
  user_code: z.string().min(1),
  expires_in: z.number().int().positive(),
  expires_at: isoDateTimeSchema,
  interval: z.number().int().positive(),
  resolved_at: isoDateTimeSchema.optional(),
  error_message: z.string().optional(),
});
export type OAuthFlowSnapshot = z.infer<typeof oauthFlowSnapshotSchema>;

export const oauthLoginCancelResponseSchema = z.object({
  cancelled: z.boolean(),
  status: oauthFlowStatusEnum,
});
export type OAuthLoginCancelResponse = z.infer<typeof oauthLoginCancelResponseSchema>;

export const oauthLogoutResponseSchema = z.object({
  logged_out: z.literal(true),
  provider: z.string().min(1),
});
export type OAuthLogoutResponse = z.infer<typeof oauthLogoutResponseSchema>;

export const oauthRegionResultSchema = z.object({
  region: kimiRegionSchema,
});
export type OAuthRegionResult = z.infer<typeof oauthRegionResultSchema>;

const providerRefreshChangeSchema = z.object({
  provider_id: z.string().min(1),
  provider_name: z.string().min(1),
  added: z.number().int().min(0),
  removed: z.number().int().min(0),
});

const providerRefreshFailureSchema = z.object({
  provider: z.string().min(1),
  reason: z.string().min(1),
});

export const refreshOAuthProviderModelsResponseSchema = z.object({
  changed: z.array(providerRefreshChangeSchema),
  unchanged: z.array(z.string().min(1)),
  failed: z.array(providerRefreshFailureSchema),
});
export type RefreshOAuthProviderModelsResponse = z.infer<
  typeof refreshOAuthProviderModelsResponseSchema
>;

export const oauthWorkspaceTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('personal'),
  }),
  z.object({
    kind: z.literal('business'),
    business_id: z.string().trim().min(1),
  }),
]);
export type OAuthWorkspaceTarget = z.infer<typeof oauthWorkspaceTargetSchema>;

export const oauthManagedWorkspaceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('personal'),
    key: z.string().min(1),
    name: z.string().min(1),
    current: z.boolean(),
    disabled: z.boolean(),
    switchable: z.boolean(),
    roles: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('business'),
    key: z.string().min(1),
    business_id: z.string().min(1),
    name: z.string(),
    status: z.string().min(1),
    current: z.boolean(),
    disabled: z.boolean(),
    switchable: z.boolean(),
    nickname: z.string().optional(),
    roles: z.array(z.string()),
  }),
]);
export type OAuthManagedWorkspace = z.infer<typeof oauthManagedWorkspaceSchema>;

const oauthManagedWorkspacesErrorSchema = z.object({
  kind: z.literal('error'),
  message: z.string(),
  status: z.number().int().optional(),
  error_code: z.string().optional(),
});

export const oauthManagedWorkspacesResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    workspaces: z.array(oauthManagedWorkspaceSchema),
  }),
  oauthManagedWorkspacesErrorSchema,
]);
export type OAuthManagedWorkspacesResult = z.infer<typeof oauthManagedWorkspacesResultSchema>;

export const oauthWorkspaceSwitchResponseSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    provider: z.string().min(1),
    target: oauthWorkspaceTargetSchema,
    warning: z.string().optional(),
  }),
  oauthManagedWorkspacesErrorSchema,
]);
export type OAuthWorkspaceSwitchResponse = z.infer<typeof oauthWorkspaceSwitchResponseSchema>;

export const oauthLoginStartRequestSchema = z.object({
  provider: z.string().min(1).optional(),
  region: z.enum(['mainland-cn', 'global']).optional(),
});
export type OAuthLoginStartRequest = z.infer<typeof oauthLoginStartRequestSchema>;

export const oauthLoginQuerySchema = z.object({
  provider: z.string().min(1).optional(),
});
export type OAuthLoginQuery = z.infer<typeof oauthLoginQuerySchema>;

export const oauthLogoutRequestSchema = z.object({
  provider: z.string().min(1).optional(),
  reason: z.enum(['revoked']).optional(),
});
export type OAuthLogoutRequest = z.infer<typeof oauthLogoutRequestSchema>;

export const oauthWorkspaceSwitchRequestSchema = z.object({
  provider: z.string().min(1).optional(),
  target: oauthWorkspaceTargetSchema,
});
export type OAuthWorkspaceSwitchRequest = z.infer<typeof oauthWorkspaceSwitchRequestSchema>;

export const oauthQuotaResetCardStatusSchema = z.enum(['available', 'used', 'expired']);
export type OAuthQuotaResetCardStatus = z.infer<typeof oauthQuotaResetCardStatusSchema>;

export const oauthQuotaResetCardSchema = z.object({
  id: z.string().min(1),
  card_name: z.string().min(1),
  status: oauthQuotaResetCardStatusSchema,
  expired_at: z.string().min(1),
  used_at: z.string().min(1).optional(),
});
export type OAuthQuotaResetCard = z.infer<typeof oauthQuotaResetCardSchema>;

export const oauthQuotaResetIneligibleReasonSchema = z.enum([
  'none',
  'not_paid_member',
  'no_quota_used',
  'card_expired',
  'card_used',
  'processing',
  'unspecified',
]);
export type OAuthQuotaResetIneligibleReason = z.infer<
  typeof oauthQuotaResetIneligibleReasonSchema
>;

const oauthQuotaResetCardsErrorSchema = z.object({
  kind: z.literal('error'),
  message: z.string(),
  status: z.number().int().optional(),
  error_code: z.string().optional(),
});

export const oauthQuotaResetCardsResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    available_cards: z.array(oauthQuotaResetCardSchema),
    history_cards: z.array(oauthQuotaResetCardSchema),
    next_page_token: z.string().min(1).optional(),
  }),
  oauthQuotaResetCardsErrorSchema,
]);
export type OAuthQuotaResetCardsResult = z.infer<typeof oauthQuotaResetCardsResultSchema>;

export const oauthQuotaResetCardEligibilityResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    usable: z.boolean(),
    reason: oauthQuotaResetIneligibleReasonSchema,
    is_legacy_plan: z.boolean(),
    reset_code_5h: z.boolean(),
    reset_code_7d: z.boolean(),
  }),
  oauthQuotaResetCardsErrorSchema,
]);
export type OAuthQuotaResetCardEligibilityResult = z.infer<
  typeof oauthQuotaResetCardEligibilityResultSchema
>;

export const oauthQuotaResetCardUseResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    card: oauthQuotaResetCardSchema,
    quota_refreshed: z.boolean(),
  }),
  oauthQuotaResetCardsErrorSchema,
]);
export type OAuthQuotaResetCardUseResult = z.infer<typeof oauthQuotaResetCardUseResultSchema>;

export const oauthQuotaResetCardsQuerySchema = z.object({
  provider: z.string().min(1).optional(),
  language: z.string().min(1).optional(),
  page_size: z.coerce.number().int().min(0).max(100).optional(),
  page_token: z.string().min(1).optional(),
});
export type OAuthQuotaResetCardsQuery = z.infer<typeof oauthQuotaResetCardsQuerySchema>;

export const oauthQuotaResetCardParamsSchema = z.object({
  card_id: z.string().trim().min(1),
});
export type OAuthQuotaResetCardParams = z.infer<typeof oauthQuotaResetCardParamsSchema>;

export const oauthQuotaResetCardActionQuerySchema = z.object({
  provider: z.string().min(1).optional(),
  language: z.string().min(1).optional(),
});
export type OAuthQuotaResetCardActionQuery = z.infer<typeof oauthQuotaResetCardActionQuerySchema>;

export const oauthQuotaResetCardUseRequestSchema = z.object({
  provider: z.string().min(1).optional(),
  language: z.string().min(1).optional(),
});
export type OAuthQuotaResetCardUseRequest = z.infer<typeof oauthQuotaResetCardUseRequestSchema>;
