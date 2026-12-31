import {
  cancelOAuthLogin,
  getManagedUsage,
  getManagedUserInfo,
  getOAuthLoginFlow,
  getOAuthRegion,
  getQuotaResetCardEligibility,
  listManagedWorkspaces,
  listQuotaResetCards,
  logoutOAuth,
  startOAuthLogin,
  switchManagedWorkspace,
  useQuotaResetCard,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import {
  managedUsageResultSchema,
  managedUserInfoResultSchema,
} from '@moonshot-ai/agent-core-v2/features/auth/oauthProtocol';
import {
  isBusinessMembershipRevokedCode,
  KIMI_CODE_PROVIDER_NAME,
} from '@moonshot-ai/kimi-code-account';
import {
  inspectRemoteControlLock,
  type RemoteControlDeviceClient,
  type RemoteControlManager,
} from '@moonshot-ai/remote-control';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { requestLog } from '../lib/requestLog';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  oauthFlowSnapshotSchema,
  oauthFlowStartSchema,
  oauthLoginCancelResponseSchema,
  oauthLoginQuerySchema,
  oauthLoginStartRequestSchema,
  oauthLogoutRequestSchema,
  oauthLogoutResponseSchema,
  oauthManagedWorkspacesResultSchema,
  oauthQuotaResetCardActionQuerySchema,
  oauthQuotaResetCardEligibilityResultSchema,
  oauthQuotaResetCardParamsSchema,
  oauthQuotaResetCardsQuerySchema,
  oauthQuotaResetCardsResultSchema,
  oauthQuotaResetCardUseRequestSchema,
  oauthQuotaResetCardUseResultSchema,
  oauthRegionResultSchema,
  oauthWorkspaceSwitchRequestSchema,
  oauthWorkspaceSwitchResponseSchema,
} from '../protocol/rest-oauth';
import {
  acquireRemoteControlStartGate,
  REMOTE_CONTROL_LOGOUT_GATE_ORIGIN,
  waitForLockRelease,
} from './remoteControl';

interface RouteHost {
  get(
    path: string,
    options: { preHandler?: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; query: unknown; params: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler?: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
  delete(
    path: string,
    options: { preHandler?: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; query: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
}

const oauthFlowSnapshotOrNullSchema = z.union([
  oauthFlowSnapshotSchema,
  z.null(),
]);

const LOGOUT_TUNNEL_TEARDOWN_DELAY_MS = 250;

export function registerOAuthRoutes(
  app: RouteHost,
  core: Scope,
  remoteControl: RemoteControlManager,
  remoteControlDevices: Pick<RemoteControlDeviceClient, 'clear' | 'deactivateDevice'>,
  homeDir: string,
): void {
  const context: KapOperationContext = { core };
  const loginStartRoute = defineRoute(
    {
      method: 'POST',
      path: '/oauth/login',
      body: oauthLoginStartRequestSchema,
      success: { data: oauthFlowStartSchema },
      description: 'Start an OAuth device-code flow',
      tags: ['auth'],
    },
    async (req, reply) => {
      const result = await startOAuthLogin(context, req.body);
      requestLog(req)?.info({ provider: req.body.provider, action: 'login' }, 'oauth login started');
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.post(
    loginStartRoute.path,
    loginStartRoute.options,
    loginStartRoute.handler as Parameters<RouteHost['post']>[2],
  );

  const loginPollRoute = defineRoute(
    {
      method: 'GET',
      path: '/oauth/login',
      querystring: oauthLoginQuerySchema,
      success: { data: oauthFlowSnapshotOrNullSchema },
      description: 'Poll the current OAuth device-code flow',
      tags: ['auth'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(getOAuthLoginFlow(context, req.query), req.id));
    },
  );
  app.get(
    loginPollRoute.path,
    loginPollRoute.options,
    loginPollRoute.handler as Parameters<RouteHost['get']>[2],
  );

  const loginCancelRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/oauth/login',
      querystring: oauthLoginQuerySchema,
      success: { data: oauthLoginCancelResponseSchema },
      description: 'Cancel the current OAuth device-code flow',
      tags: ['auth'],
    },
    async (req, reply) => {
      const result = await cancelOAuthLogin(context, req.query);
      requestLog(req)?.info(
        { provider: req.query.provider, action: 'cancel_login' },
        'oauth login cancelled',
      );
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.delete(
    loginCancelRoute.path,
    loginCancelRoute.options,
    loginCancelRoute.handler as Parameters<RouteHost['delete']>[2],
  );

  let kimiLogoutQueue: Promise<void> = Promise.resolve();
  const enqueueKimiAuthMutation = <T>(work: () => Promise<T>): Promise<T> => {
    const run = kimiLogoutQueue.then(work, work);
    kimiLogoutQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const logoutRoute = defineRoute(
    {
      method: 'POST',
      path: '/oauth/logout',
      body: oauthLogoutRequestSchema,
      success: { data: oauthLogoutResponseSchema },
      errors: { [ErrorCode.INTERNAL_ERROR]: {} },
      description: 'Logout the managed OAuth provider',
      tags: ['auth'],
    },    async (req, reply) => {
      const provider = req.body.provider ?? KIMI_CODE_PROVIDER_NAME;
      if (provider !== KIMI_CODE_PROVIDER_NAME) {
        const result = await logoutOAuth(context, req.body);
        requestLog(req)?.info({ provider: req.body.provider, action: 'logout' }, 'oauth logout');
        reply.send(okEnvelope(result, req.id));
        return;
      }
      await enqueueKimiAuthMutation(async () => {
        try {
          const status = remoteControl.status();
          if (status.state === 'on') {
            remoteControlDevices.clear();
            const result = await logoutOAuth(context, req.body);
            remoteControlDevices.clear();
            requestLog(req)?.info({ provider, action: 'logout' }, 'oauth logout');
            reply.send(okEnvelope(result, req.id));
            void (async () => {
              await new Promise((resolve) => {
                setTimeout(resolve, LOGOUT_TUNNEL_TEARDOWN_DELAY_MS);
              });
              for (let attempt = 0; ; attempt += 1) {
                try {
                  await remoteControl.disable();
                  return;
                } catch (error) {
                  if (attempt >= 2) {
                    requestLog(req)?.error(
                      { err: error },
                      'remote-control teardown after logout failed',
                    );
                    return;
                  }
                  requestLog(req)?.warn(
                    { err: error },
                    'remote-control teardown after logout failed; retrying',
                  );
                  await new Promise((resolve) => {
                    setTimeout(resolve, 1000 * (attempt + 1));
                  });
                }
              }
            })();
            return;
          }
          if (status.state !== 'off') {
            await remoteControl.disable();
          } else {
            const holder = await inspectRemoteControlLock(homeDir);
            if (holder !== undefined) {
              if (holder.localOrigin !== REMOTE_CONTROL_LOGOUT_GATE_ORIGIN) {
                await remoteControlDevices.deactivateDevice(holder.deviceId);
              }
              await waitForLockRelease(homeDir);
            }
          }
          const gate = await acquireRemoteControlStartGate(homeDir, remoteControlDevices);
          const releaseGate = async (): Promise<void> => {
            for (let attempt = 0; ; attempt += 1) {
              try {
                await gate.release();
                return;
              } catch (error) {
                if (attempt >= 2) {
                  requestLog(req)?.error(
                    { err: error },
                    'remote-control start gate release failed',
                  );
                  return;
                }
                await new Promise((resolve) => {
                  setTimeout(resolve, 200);
                });
              }
            }
          };
          try {
            remoteControlDevices.clear();
            const result = await logoutOAuth(context, req.body);
            remoteControlDevices.clear();
            await releaseGate();
            requestLog(req)?.info({ provider, action: 'logout' }, 'oauth logout');
            reply.send(okEnvelope(result, req.id));
          } catch (error) {
            await releaseGate();
            throw error;
          }
        } catch (error) {
          requestLog(req)?.error({ err: error }, 'remote-control cleanup around logout failed');
          reply.send(
            errEnvelope(
              ErrorCode.INTERNAL_ERROR,
              error instanceof Error ? error.message : String(error),
              req.id,
            ),
          );
        }
      });
    },
  );
  app.post(
    logoutRoute.path,
    logoutRoute.options,
    logoutRoute.handler as Parameters<RouteHost['post']>[2],
  );

  const usageRoute = defineRoute(
    {
      method: 'GET',
      path: '/oauth/usage',
      querystring: oauthLoginQuerySchema,
      success: { data: managedUsageResultSchema },
      description: 'Get the managed account usage summary',
      tags: ['auth'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await getManagedUsage(context, req.query), req.id));
    },
  );
  app.get(
    usageRoute.path,
    usageRoute.options,
    usageRoute.handler as Parameters<RouteHost['get']>[2],
  );

  const userInfoRoute = defineRoute(
    {
      method: 'GET',
      path: '/oauth/userinfo',
      querystring: oauthLoginQuerySchema,
      success: { data: managedUserInfoResultSchema },
      description: 'Get the managed account profile',
      tags: ['auth'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await getManagedUserInfo(context, req.query), req.id));
    },
  );
  app.get(
    userInfoRoute.path,
    userInfoRoute.options,
    userInfoRoute.handler as Parameters<RouteHost['get']>[2],
  );

  const workspacesRoute = defineRoute(
    {
      method: 'GET',
      path: '/oauth/workspaces',
      querystring: oauthLoginQuerySchema,
      success: { data: oauthManagedWorkspacesResultSchema },
      description: 'List managed personal and business workspaces for the signed-in account',
      tags: ['auth'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await listManagedWorkspaces(context, req.query), req.id));
    },
  );
  app.get(
    workspacesRoute.path,
    workspacesRoute.options,
    workspacesRoute.handler as Parameters<RouteHost['get']>[2],
  );

  const switchWorkspaceRoute = defineRoute(
    {
      method: 'POST',
      path: '/oauth/workspaces/switch',
      body: oauthWorkspaceSwitchRequestSchema,
      success: { data: oauthWorkspaceSwitchResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Switch the active managed workspace without restarting OAuth login',
      tags: ['auth'],
    },
    async (req, reply) => {
      const provider = req.body.provider ?? KIMI_CODE_PROVIDER_NAME;
      const runSwitch = () => switchManagedWorkspace(context, req.body);
      const result =
        provider === KIMI_CODE_PROVIDER_NAME
          ? await enqueueKimiAuthMutation(async () => {
              const switched = await runSwitch();
              if (
                switched.kind === 'ok' ||
                isBusinessMembershipRevokedCode(switched.error_code)
              ) {
                remoteControlDevices.clear();
              }
              return switched;
            })
          : await runSwitch();
      requestLog(req)?.info(
        {
          provider,
          targetKind: req.body.target.kind,
          ok: result.kind === 'ok',
        },
        'oauth switch workspace',
      );
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.post(
    switchWorkspaceRoute.path,
    switchWorkspaceRoute.options,
    switchWorkspaceRoute.handler as Parameters<RouteHost['post']>[2],
  );

  const regionRoute = defineRoute(
    {
      method: 'GET',
      path: '/oauth/region',
      success: { data: oauthRegionResultSchema },
      description: 'Resolve the client region (mainland-cn/global)',
      tags: ['auth'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await getOAuthRegion(context), req.id));
    },
  );
  app.get(
    regionRoute.path,
    regionRoute.options,
    regionRoute.handler as Parameters<RouteHost['get']>[2],
  );

  const quotaResetCardsRoute = defineRoute(
    {
      method: 'GET',
      path: '/oauth/quota-reset-cards',
      querystring: oauthQuotaResetCardsQuerySchema,
      success: { data: oauthQuotaResetCardsResultSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'List available and recent 90-day historical quota reset cards',
      tags: ['auth'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await listQuotaResetCards(context, req.query), req.id));
    },
  );
  app.get(
    quotaResetCardsRoute.path,
    quotaResetCardsRoute.options,
    quotaResetCardsRoute.handler as Parameters<RouteHost['get']>[2],
  );

  const quotaResetCardEligibilityRoute = defineRoute(
    {
      method: 'GET',
      path: '/oauth/quota-reset-cards/{card_id}/eligibility',
      params: oauthQuotaResetCardParamsSchema,
      querystring: oauthQuotaResetCardActionQuerySchema,
      success: { data: oauthQuotaResetCardEligibilityResultSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Check eligibility before using a quota reset card',
      tags: ['auth'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await getQuotaResetCardEligibility(context, req.params, req.query), req.id));
    },
  );
  app.get(
    quotaResetCardEligibilityRoute.path,
    quotaResetCardEligibilityRoute.options,
    quotaResetCardEligibilityRoute.handler as Parameters<RouteHost['get']>[2],
  );

  const quotaResetCardUseRoute = defineRoute(
    {
      method: 'POST',
      path: '/oauth/quota-reset-cards/{card_id}/use',
      params: oauthQuotaResetCardParamsSchema,
      body: oauthQuotaResetCardUseRequestSchema,
      success: { data: oauthQuotaResetCardUseResultSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Redeem a quota reset card',
      tags: ['auth'],
    },
    async (req, reply) => {
      const result = await useQuotaResetCard(context, req.params, req.body);
      requestLog(req)?.info(
        {
          cardId: req.params.card_id,
          ok: result.kind === 'ok',
        },
        'oauth use quota reset card',
      );
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.post(
    quotaResetCardUseRoute.path,
    quotaResetCardUseRoute.options,
    quotaResetCardUseRoute.handler as Parameters<RouteHost['post']>[2],
  );
}
