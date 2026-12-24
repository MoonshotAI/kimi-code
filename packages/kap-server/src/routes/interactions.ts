import {
  listSessionInteractions,
  respondToInteraction,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { replyWithOperation } from '../lib/kapOperation';
import { requestLog } from '../lib/requestLog';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  interactionRespondParamsSchema,
  interactionRespondRequestSchema,
  interactionRespondResultSchema,
  listInteractionsParamsSchema,
  listInteractionsResponseSchema,
} from '../protocol/interaction';

type InteractionRouteHost = GetRouteHost & PostRouteHost;

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

export function registerInteractionsRoutes(app: InteractionRouteHost, core: Scope): void {
  const context: KapOperationContext = { core };
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/interactions',
      params: listInteractionsParamsSchema,
      success: { data: listInteractionsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
      },
      description: 'List pending approval and question interactions for a session',
      tags: ['interactions'],
      operationId: 'listSessionInteractions',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listSessionInteractions(context, req.params));
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<InteractionRouteHost['get']>[2],
  );

  const respondRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/interactions/{interaction_id}',
      params: interactionRespondParamsSchema,
      body: interactionRespondRequestSchema,
      success: { data: interactionRespondResultSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.INTERACTION_NOT_FOUND]: {},
        [ErrorCode.INTERACTION_ENDED]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Respond to a pending approval or question',
      tags: ['interactions'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, async () => {
        const result = await respondToInteraction(context, req.params, req.body);
        requestLog(req)?.info(
          {
            session_id: req.params.session_id,
            interaction_id: req.params.interaction_id,
            kind: req.body.kind,
            outcome: result.outcome,
          },
          'interaction responded',
        );
        return result;
      });
    },
  );
  app.post(
    respondRoute.path,
    respondRoute.options,
    respondRoute.handler as Parameters<InteractionRouteHost['post']>[2],
  );
}
