import { oauthWorkspaceTargetSchema } from '@moonshot-ai/agent-core-v2/features/auth/oauthProtocol';
import { z } from 'zod';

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
