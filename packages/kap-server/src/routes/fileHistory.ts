import {
  IAgentFileHistoryService,
  resumeSessionById,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute, type GetRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  fileHistoryChangesQuerySchema,
  fileHistoryChangesResponseSchema,
  fileHistoryContentQuerySchema,
  fileHistoryContentResponseSchema,
} from '../protocol/rest-file-history';
import { ensureMainAgentCreatedHandle } from '../transport/mainAgent';

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

async function withSessionFileHistory<T>(
  core: Scope,
  sessionId: string,
  requestId: string,
  reply: { send: (payload: unknown) => unknown },
  read: (history: IAgentFileHistoryService) => Promise<T>,
): Promise<void> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${sessionId} does not exist`, requestId));
    return;
  }
  const agent = await ensureMainAgentCreatedHandle(session);
  const data = await read(agent.accessor.get(IAgentFileHistoryService));
  reply.send(okEnvelope(data, requestId));
}

export function registerFileHistoryRoutes(app: GetRouteHost, core: Scope): void {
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
      await withSessionFileHistory(core, req.params.session_id, req.id, reply, async (history) => ({
        changes: await history.changes(req.query.turn_number),
        recorded: await history.turnRecorded(req.query.turn_number),
      }));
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
      await withSessionFileHistory(core, req.params.session_id, req.id, reply, async (history) => ({
        content: (await history.contentAt(req.query.turn_number, req.query.path, req.query.phase)) ?? null,
      }));
    },
  );
  app.get(
    contentRoute.path,
    contentRoute.options,
    contentRoute.handler as Parameters<GetRouteHost['get']>[2],
  );
}
