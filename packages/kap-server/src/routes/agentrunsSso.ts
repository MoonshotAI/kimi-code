import { join } from 'node:path';
import { type FlagDefinitionInput, registerFlagDefinition } from '@moonshot-ai/agent-core-v2/app/flag/flagRegistry';
import {
  AgentRunsSsoManager,
  agentRunsUserInfoSchema,
  FileTokenStorage,
  type AgentRunsSsoFlowSnapshot,
  type AgentRunsUserInfo,
} from '@moonshot-ai/kimi-code-oauth';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';

export const AGENTRUNS_SSO_FLAG_ID = 'agentruns_sso';

const agentRunsSsoFlag: FlagDefinitionInput = {
  id: AGENTRUNS_SSO_FLAG_ID,
  title: 'AgentRuns SSO',
  description: 'Sign in to an enterprise account independently of Kimi.',
  env: 'KIMI_CODE_EXPERIMENTAL_AGENTRUNS_SSO',
  stages: { desktop: 'experimental', web: 'experimental' },
  effectTiming: 'immediate',
};

registerFlagDefinition(agentRunsSsoFlag);

interface RouteHost {
  get(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (
      req: { id: string; query?: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body?: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
  delete(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (
      req: { id: string },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
}

const flowSnapshotWireSchema = z.object({
  flow_id: z.string(),
  status: z.enum(['pending', 'authenticated', 'denied', 'expired', 'cancelled', 'error']),
  verification_uri: z.string(),
  verification_uri_complete: z.string(),
  user_code: z.string(),
  expires_in: z.number(),
  interval: z.number(),
  expires_at: z.string(),
  resolved_at: z.string().optional(),
  error_message: z.string().optional(),
});

const cancelWireSchema = z.object({
  cancelled: z.boolean(),
  status: z.enum(['pending', 'authenticated', 'denied', 'expired', 'cancelled', 'error']),
});

const userInfoWireSchema = z.object({
  sub: agentRunsUserInfoSchema.shape.sub,
  preferred_username: agentRunsUserInfoSchema.shape.preferredUsername,
  username: agentRunsUserInfoSchema.shape.username,
  name: agentRunsUserInfoSchema.shape.name,
  display_name: agentRunsUserInfoSchema.shape.displayName,
  email: agentRunsUserInfoSchema.shape.email,
  is_platform_admin: agentRunsUserInfoSchema.shape.isPlatformAdmin,
  tenant_id: agentRunsUserInfoSchema.shape.tenantId,
  tenant_code: agentRunsUserInfoSchema.shape.tenantCode,
  tenant_name: agentRunsUserInfoSchema.shape.tenantName,
  roles: agentRunsUserInfoSchema.shape.roles,
});

function toUserInfoWire(info: AgentRunsUserInfo): z.infer<typeof userInfoWireSchema> {
  return {
    sub: info.sub,
    preferred_username: info.preferredUsername,
    username: info.username,
    name: info.name,
    display_name: info.displayName,
    ...(info.email !== undefined ? { email: info.email } : {}),
    is_platform_admin: info.isPlatformAdmin,
    tenant_id: info.tenantId,
    tenant_code: info.tenantCode,
    tenant_name: info.tenantName,
    roles: info.roles,
  };
}

const statusWireSchema = z.object({
  signed_in: z.boolean(),
  oauth_host: z.string(),
  client_id: z.string(),
  user_info: userInfoWireSchema.nullable(),
});

const userInfoResultWireSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ok'), user_info: userInfoWireSchema }),
  z.object({ kind: z.literal('unauthenticated'), reason: z.string().optional() }),
  z.object({ kind: z.literal('error'), message: z.string() }),
]);

const logoutWireSchema = z.object({
  logged_out: z.literal(true),
});

function toFlowWire(snapshot: AgentRunsSsoFlowSnapshot) {
  return {
    flow_id: snapshot.flowId,
    status: snapshot.status,
    verification_uri: snapshot.verificationUri,
    verification_uri_complete: snapshot.verificationUriComplete,
    user_code: snapshot.userCode,
    expires_in: snapshot.expiresIn,
    interval: snapshot.interval,
    expires_at: snapshot.expiresAt,
    ...(snapshot.resolvedAt !== undefined ? { resolved_at: snapshot.resolvedAt } : {}),
    ...(snapshot.errorMessage !== undefined ? { error_message: snapshot.errorMessage } : {}),
  };
}

export interface AgentRunsSsoRouteOptions {
  readonly manager?: AgentRunsSsoManager;
  readonly enabled: () => boolean;
}

export function registerAgentRunsSsoRoutes(
  app: RouteHost,
  homeDir: string,
  options: AgentRunsSsoRouteOptions,
): AgentRunsSsoManager {
  const manager =
    options.manager ??
    new AgentRunsSsoManager({
      storage: new FileTokenStorage(join(homeDir, 'oauth')),
    });

  function requireEnabled(handler: Parameters<RouteHost['post']>[2]): Parameters<RouteHost['post']>[2] {
    return async (req, reply) => {
      if (!options.enabled()) {
        manager.cancelLogin();
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'AgentRuns SSO is disabled; enable experimental.agentruns_sso for this host profile', req.id));
        return;
      }
      await handler(req, reply);
    };
  }

  const loginStart = defineRoute(
    {
      method: 'POST',
      path: '/sso/agentruns/login',
      success: { data: flowSnapshotWireSchema },
      description: 'Start an independent AgentRuns SSO device-code flow',
      tags: ['auth'],
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {} },
    },
    async (req, reply) => {
      const snapshot = await manager.startLogin();
      reply.send(okEnvelope(toFlowWire(snapshot), req.id));
    },
  );
  app.post(loginStart.path, loginStart.options, requireEnabled(loginStart.handler as Parameters<RouteHost['post']>[2]));

  const loginPoll = defineRoute(
    {
      method: 'GET',
      path: '/sso/agentruns/login',
      success: { data: z.union([flowSnapshotWireSchema, z.null()]) },
      description: 'Poll the current AgentRuns SSO device-code flow',
      tags: ['auth'],
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {} },
    },
    (req, reply) => {
      const snapshot = manager.getFlow();
      reply.send(okEnvelope(snapshot ? toFlowWire(snapshot) : null, req.id));
    },
  );
  app.get(loginPoll.path, loginPoll.options, requireEnabled(loginPoll.handler as Parameters<RouteHost['get']>[2]));

  const loginCancel = defineRoute(
    {
      method: 'DELETE',
      path: '/sso/agentruns/login',
      success: { data: cancelWireSchema },
      description: 'Cancel the current AgentRuns SSO device-code flow',
      tags: ['auth'],
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {} },
    },
    (req, reply) => {
      const result = manager.cancelLogin();
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.delete(loginCancel.path, loginCancel.options, requireEnabled(loginCancel.handler as Parameters<RouteHost['delete']>[2]));

  const statusRoute = defineRoute(
    {
      method: 'GET',
      path: '/sso/agentruns/status',
      success: { data: statusWireSchema },
      description: 'Get current AgentRuns SSO sign-in status',
      tags: ['auth'],
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {} },
    },
    async (req, reply) => {
      const st = await manager.getStatus();
      reply.send(
        okEnvelope(
          {
            signed_in: st.signedIn,
            oauth_host: st.oauthHost,
            client_id: st.clientId,
            user_info: st.userInfo ? toUserInfoWire(st.userInfo) : null,
          },
          req.id,
        ),
      );
    },
  );
  app.get(statusRoute.path, statusRoute.options, requireEnabled(statusRoute.handler as Parameters<RouteHost['get']>[2]));

  const userInfoRoute = defineRoute(
    {
      method: 'GET',
      path: '/sso/agentruns/userinfo',
      success: { data: userInfoResultWireSchema },
      description: 'Fetch latest AgentRuns SSO user and tenant profile',
      tags: ['auth'],
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {} },
    },
    async (req, reply) => {
      const result = await manager.getUserInfo();
      reply.send(okEnvelope(result.kind === 'ok' ? { kind: 'ok', user_info: toUserInfoWire(result.userInfo) } : result, req.id));
    },
  );
  app.get(userInfoRoute.path, userInfoRoute.options, requireEnabled(userInfoRoute.handler as Parameters<RouteHost['get']>[2]));

  const logoutRoute = defineRoute(
    {
      method: 'POST',
      path: '/sso/agentruns/logout',
      success: { data: logoutWireSchema },
      description: 'Sign out of AgentRuns SSO independently of Kimi OAuth',
      tags: ['auth'],
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {} },
    },
    async (req, reply) => {
      await manager.logout();
      reply.send(okEnvelope({ logged_out: true as const }, req.id));
    },
  );
  app.post(logoutRoute.path, logoutRoute.options, requireEnabled(logoutRoute.handler as Parameters<RouteHost['post']>[2]));

  return manager;
}
