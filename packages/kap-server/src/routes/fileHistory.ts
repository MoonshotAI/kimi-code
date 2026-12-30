import {
  getOrRestoreAgent,
  IAgentFileHistoryService,
  resumeSessionById,
  type ISessionScopeHandle,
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
import { ensureMainAgent, MAIN_AGENT_ID } from '../transport/mainAgent';

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

async function historyOf(
  session: ISessionScopeHandle,
  agentId: string = MAIN_AGENT_ID,
): Promise<IAgentFileHistoryService | undefined> {
  const agent = agentId === MAIN_AGENT_ID
    ? await ensureMainAgent(session)
    : await getOrRestoreAgent(session, agentId);
  return agent?.accessor.get(IAgentFileHistoryService);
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
      description: "List one turn's file changes from the turn-level file history. agent_id, the id of a Project thread, selects the turns of that thread; without it they are those of the main agent.",
      tags: ['sessions'],
    },
    async (req, reply) => {
      const { session_id } = req.params;
      const session = await resumeSessionById(core.accessor, session_id);
      if (session === undefined) {
        reply.send(
          errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
        );
        return;
      }
      const history = await historyOf(session, req.query.agent_id);
      if (history === undefined) {
        reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `agent ${req.query.agent_id} does not exist`, req.id));
        return;
      }
      reply.send(
        okEnvelope(
          {
            changes: await history.changes(req.query.turn_number),
            recorded: await history.turnRecorded(req.query.turn_number),
          },
          req.id,
        ),
      );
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
      description: "A file's content as captured at a turn's file-history checkpoint, of the agent agent_id names or else of the main agent",
      tags: ['sessions'],
    },
    async (req, reply) => {
      const { session_id } = req.params;
      const session = await resumeSessionById(core.accessor, session_id);
      if (session === undefined) {
        reply.send(
          errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
        );
        return;
      }
      const history = await historyOf(session, req.query.agent_id);
      if (history === undefined) {
        reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `agent ${req.query.agent_id} does not exist`, req.id));
        return;
      }
      const content = await history.contentAt(req.query.turn_number, req.query.path, req.query.phase);
      reply.send(okEnvelope({ content: content ?? null }, req.id));
    },
  );
  app.get(
    contentRoute.path,
    contentRoute.options,
    contentRoute.handler as Parameters<GetRouteHost['get']>[2],
  );
}
