import { join } from 'node:path';
import {
  AgentRunsSsoManager,
  agentRunsUserInfoSchema,
  FileTokenStorage,
  type AgentRunsSsoFlowSnapshot,
} from '@moonshot-ai/kimi-code-oauth';
import { z } from 'zod';

import { okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';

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

const statusWireSchema = z.object({
  signed_in: z.boolean(),
  oauth_host: z.string(),
  client_id: z.string(),
  user_info: agentRunsUserInfoSchema.nullable(),
});

const userInfoResultWireSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ok'), userInfo: agentRunsUserInfoSchema }),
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
}

export function registerAgentRunsSsoRoutes(
  app: RouteHost,
  homeDir: string,
  options: AgentRunsSsoRouteOptions = {},
): AgentRunsSsoManager {
  const manager =
    options.manager ??
    new AgentRunsSsoManager({
      storage: new FileTokenStorage(join(homeDir, 'oauth')),
    });

  const loginStart = defineRoute(
    {
      method: 'POST',
      path: '/sso/agentruns/login',
      success: { data: flowSnapshotWireSchema },
      errors: { [ErrorCode.INTERNAL_ERROR]: {} },
      description: 'Start an independent AgentRuns SSO device-code flow',
      tags: ['auth'],
    },
    async (req, reply) => {
      const snapshot = await manager.startLogin();
      reply.send(okEnvelope(toFlowWire(snapshot), req.id));
    },
  );
  app.post(loginStart.path, loginStart.options, loginStart.handler as Parameters<RouteHost['post']>[2]);

  const loginPoll = defineRoute(
    {
      method: 'GET',
      path: '/sso/agentruns/login',
      success: { data: z.union([flowSnapshotWireSchema, z.null()]) },
      description: 'Poll the current AgentRuns SSO device-code flow',
      tags: ['auth'],
    },
    (req, reply) => {
      const snapshot = manager.getFlow();
      reply.send(okEnvelope(snapshot ? toFlowWire(snapshot) : null, req.id));
    },
  );
  app.get(loginPoll.path, loginPoll.options, loginPoll.handler as Parameters<RouteHost['get']>[2]);

  const loginCancel = defineRoute(
    {
      method: 'DELETE',
      path: '/sso/agentruns/login',
      success: { data: cancelWireSchema },
      description: 'Cancel the current AgentRuns SSO device-code flow',
      tags: ['auth'],
    },
    (req, reply) => {
      const result = manager.cancelLogin();
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.delete(loginCancel.path, loginCancel.options, loginCancel.handler as Parameters<RouteHost['delete']>[2]);

  const statusRoute = defineRoute(
    {
      method: 'GET',
      path: '/sso/agentruns/status',
      success: { data: statusWireSchema },
      description: 'Get current AgentRuns SSO sign-in status',
      tags: ['auth'],
    },
    async (req, reply) => {
      const st = await manager.getStatus();
      reply.send(
        okEnvelope(
          {
            signed_in: st.signedIn,
            oauth_host: st.oauthHost,
            client_id: st.clientId,
            user_info: st.userInfo,
          },
          req.id,
        ),
      );
    },
  );
  app.get(statusRoute.path, statusRoute.options, statusRoute.handler as Parameters<RouteHost['get']>[2]);

  const userInfoRoute = defineRoute(
    {
      method: 'GET',
      path: '/sso/agentruns/userinfo',
      success: { data: userInfoResultWireSchema },
      description: 'Fetch latest AgentRuns SSO user and tenant profile',
      tags: ['auth'],
    },
    async (req, reply) => {
      const result = await manager.getUserInfo();
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.get(userInfoRoute.path, userInfoRoute.options, userInfoRoute.handler as Parameters<RouteHost['get']>[2]);

  const logoutRoute = defineRoute(
    {
      method: 'POST',
      path: '/sso/agentruns/logout',
      success: { data: logoutWireSchema },
      description: 'Sign out of AgentRuns SSO independently of Kimi OAuth',
      tags: ['auth'],
    },
    async (req, reply) => {
      await manager.logout();
      reply.send(okEnvelope({ logged_out: true as const }, req.id));
    },
  );
  app.post(logoutRoute.path, logoutRoute.options, logoutRoute.handler as Parameters<RouteHost['post']>[2]);

  return manager;
}
