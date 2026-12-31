import { getCapability, listCapabilities, runCapabilityAction, type Scope } from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope } from '../envelope';
import { replyWithOperation } from '../lib/kapOperation';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  capabilityIdParamSchema,
  capabilityInstallOptionsSchema,
  capabilityStatusSchema,
  listCapabilitiesResponseSchema,
} from '../protocol/rest-capability';

type CapabilitiesRouteHost = GetRouteHost & PostRouteHost;

const capabilityTailParamsSchema = z.object({
  tail: z.string().min(1),
});

export function registerCapabilitiesRoutes(app: CapabilitiesRouteHost, core: Scope): void {
  const context = { core };

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/capabilities',
      success: { data: listCapabilitiesResponseSchema },
      errors: {},
      description: 'List built-in capabilities with layered readiness status',
      tags: ['capabilities'],
      operationId: 'listCapabilities',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listCapabilities(context));
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<CapabilitiesRouteHost['get']>[2],
  );

  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/capabilities/{capability_id}',
      params: capabilityIdParamSchema,
      success: { data: capabilityStatusSchema },
      errors: {
        [ErrorCode.CAPABILITY_NOT_FOUND]: {},
      },
      description: 'Get one capability readiness status',
      tags: ['capabilities'],
      operationId: 'getCapability',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => getCapability(context, req.params), unexpected(req, reply));
    },
  );
  app.get(
    getRoute.path,
    getRoute.options,
    getRoute.handler as Parameters<CapabilitiesRouteHost['get']>[2],
  );

  const installRoute = defineRoute(
    {
      method: 'POST',
      path: '/capabilities/{tail}',
      params: capabilityTailParamsSchema,
      body: capabilityInstallOptionsSchema.optional(),
      success: { data: capabilityStatusSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.CAPABILITY_NOT_FOUND]: {},
        [ErrorCode.CAPABILITY_UNSUPPORTED]: {},
        [ErrorCode.CAPABILITY_INSTALL_IN_PROGRESS]: {},
      },
      description: 'Run a capability action (:install or :request-permissions)',
      tags: ['capabilities'],
      operationId: 'runCapabilityAction',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => runCapabilityAction(context, req.params, req.body), unexpected(req, reply));
    },
  );
  app.post(
    installRoute.path,
    installRoute.options,
    installRoute.handler as Parameters<CapabilitiesRouteHost['post']>[2],
  );
}

function unexpected(req: { id: string }, reply: { send(payload: unknown): unknown }): (error: unknown) => void {
  return (error) => {
    reply.send(errEnvelope(ErrorCode.INTERNAL_ERROR, error instanceof Error ? error.message : String(error), req.id));
  };
}
