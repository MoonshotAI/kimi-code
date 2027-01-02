import type {
  OAuthFlowSnapshot as KapOAuthFlowSnapshot,
  OAuthFlowStart as KapOAuthFlowStart,
  OAuthLoginCancelResponse as KapOAuthLoginCancelResponse,
  OAuthLogoutResponse as KapOAuthLogoutResponse,
  RefreshOAuthProviderModelsResponse as KapRefreshOAuthProviderModelsResponse,
} from '@moonshot-ai/kap-server/contract';
import { z } from 'zod';

import { maybe, noResult } from '../helpers.js';
import type { ServiceContract } from '../types.js';
import { refreshProviderModelsResponseSchema } from './providerDiscovery.js';

export const oAuthFlowStatusSchema = z.enum([
  'pending',
  'authenticated',
  'denied',
  'expired',
  'cancelled',
]);

export const oAuthFlowStartSchema = z.discriminatedUnion('status', [
  z.object({
    flow_id: z.string(),
    provider: z.string(),
    status: z.literal('pending'),
    verification_uri: z.string(),
    verification_uri_complete: z.string(),
    user_code: z.string(),
    expires_in: z.number(),
    interval: z.number(),
    expires_at: z.string(),
  }),
  z.object({
    flow_id: z.string(),
    provider: z.string(),
    status: z.literal('authenticated'),
  }),
]) satisfies z.ZodType<KapOAuthFlowStart>;

export const oAuthFlowSnapshotSchema = z.object({
  flow_id: z.string(),
  provider: z.string(),
  status: oAuthFlowStatusSchema,
  verification_uri: z.string(),
  verification_uri_complete: z.string(),
  user_code: z.string(),
  expires_in: z.number(),
  expires_at: z.string(),
  interval: z.number(),
  resolved_at: z.string().optional(),
  error_message: z.string().optional(),
}) satisfies z.ZodType<KapOAuthFlowSnapshot>;

export const oAuthLoginCancelResponseSchema = z.object({
  cancelled: z.boolean(),
  status: oAuthFlowStatusSchema,
}) satisfies z.ZodType<KapOAuthLoginCancelResponse>;

export const oAuthLogoutResponseSchema = z.object({
  logged_out: z.literal(true),
  provider: z.string(),
}) satisfies z.ZodType<KapOAuthLogoutResponse>;

export const authStatusSchema = z.object({
  loggedIn: z.boolean(),
  provider: z.string().optional(),
});

export const refreshOAuthProviderModelsResponseSchema = refreshProviderModelsResponseSchema
  .omit({ retired_default: true }) satisfies z.ZodType<KapRefreshOAuthProviderModelsResponse>;

export const oAuthLoginOptionsSchema = z.object({
  region: z.enum(['mainland-cn', 'global']).optional(),
});

export const authContract = {
  startLogin: {
    input: z.tuple([z.string().optional(), oAuthLoginOptionsSchema.optional()]),
    output: oAuthFlowStartSchema,
  },
  getFlow: {
    input: z.tuple([z.string().optional()]),
    output: maybe(oAuthFlowSnapshotSchema),
  },
  cancelLogin: {
    input: z.tuple([z.string().optional()]),
    output: oAuthLoginCancelResponseSchema,
  },
  logout: { input: z.tuple([z.string().optional()]), output: oAuthLogoutResponseSchema },
  status: { input: z.tuple([z.string().optional()]), output: authStatusSchema },
  refreshOAuthProviderModels: {
    input: z.tuple([]),
    output: refreshOAuthProviderModelsResponseSchema,
  },
} satisfies ServiceContract;

export const authSummaryContract = {
  summarize: { input: z.tuple([]), output: z.array(authStatusSchema) },
  ensureReady: { input: z.tuple([z.string().optional()]), output: noResult },
} satisfies ServiceContract;
