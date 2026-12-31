import {
  listTurnFileChanges,
  readTurnFileContent,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { replyWithOperation } from '../lib/kapOperation';
import { defineRoute, type GetRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  fileHistoryChangesQuerySchema,
  fileHistoryChangesResponseSchema,
  fileHistoryContentQuerySchema,
  fileHistoryContentResponseSchema,
} from '../protocol/rest-file-history';

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

export function registerFileHistoryRoutes(app: GetRouteHost, core: Scope): void {
  const context: KapOperationContext = { core };
  const changesRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/file-history/changes',
      params: sessionIdParamSchema,
      querystring: fileHistoryChangesQuerySchema,
      success: { data: fileHistoryChangesResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: "List one turn's file changes from the turn-level file history",
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listTurnFileChanges(context, req.params, req.query));
    },
  );
  app.get(
    changesRoute.path,
    changesRoute.options,
    changesRoute.handler as Parameters<GetRouteHost['get']>[2],
  );

  const contentRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/file-history/content',
      params: sessionIdParamSchema,
      querystring: fileHistoryContentQuerySchema,
      success: { data: fileHistoryContentResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: "A file's content as captured at a turn's file-history checkpoint",
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => readTurnFileContent(context, req.params, req.query));
    },
  );
  app.get(
    contentRoute.path,
    contentRoute.options,
    contentRoute.handler as Parameters<GetRouteHost['get']>[2],
  );
}
