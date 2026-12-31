import {
  getContextItem,
  getContextSummary,
  listContextOutline,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { replyWithOperation } from '../lib/kapOperation';
import { defineRoute, type GetRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  contextItemDetailSchema,
  contextItemsResponseSchema,
  contextSummarySchema,
} from '../protocol/rest-context';
import { sendMappedError, sessionConflictErrors } from './sessionErrors';

export { splitSystemPromptParts } from '@moonshot-ai/agent-core-v2';

const sessionParamsSchema = z.object({
  session_id: z.string().min(1),
});

const itemParamsSchema = z.object({
  session_id: z.string().min(1),
  item_id: z.string().min(1),
});

const summaryQuerySchema = z.object({
  agent_id: z.string().min(1).regex(/^[^/\\]+$/).optional(),
});

const itemsQuerySchema = z.object({
  agent_id: z.string().min(1).regex(/^[^/\\]+$/).optional(),
  role: z.union([z.string(), z.array(z.string())]).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

export function registerContextRoutes(app: GetRouteHost, core: Scope): void {
  const context: KapOperationContext = { core };
  const summaryRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/context/summary',
      params: sessionParamsSchema,
      querystring: summaryQuerySchema,
      success: { data: contextSummarySchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        ...sessionConflictErrors,
      },
      description: 'Get lightweight context composition summary for a session agent',
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => getContextSummary(context, req.params, req.query),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.get(
    summaryRoute.path,
    summaryRoute.options,
    summaryRoute.handler as Parameters<GetRouteHost['get']>[2],
  );

  const itemsRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/context/items',
      params: sessionParamsSchema,
      querystring: itemsQuerySchema,
      success: { data: contextItemsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        ...sessionConflictErrors,
      },
      description: 'List context block outlines and composition summary for a session agent',
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => listContextOutline(context, req.params, req.query),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.get(
    itemsRoute.path,
    itemsRoute.options,
    itemsRoute.handler as Parameters<GetRouteHost['get']>[2],
  );

  const itemDetailRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/context/items/{item_id}',
      params: itemParamsSchema,
      querystring: summaryQuerySchema,
      success: { data: contextItemDetailSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.MESSAGE_NOT_FOUND]: {},
        ...sessionConflictErrors,
      },
      description: 'Get full parsed and raw content for a single context item',
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => getContextItem(context, req.params, req.query),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.get(
    itemDetailRoute.path,
    itemDetailRoute.options,
    itemDetailRoute.handler as Parameters<GetRouteHost['get']>[2],
  );
}
