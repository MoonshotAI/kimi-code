import {
  ErrorCodes,
  Error2,
  IAgentOperationService,
  OperationLogError,
  resumeSessionById,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { detailsSchema, sessionIdParamSchema } from '../protocol/common';
import { ErrorCode } from '../protocol/error-codes';
import {
  listOperationsQuerySchema,
  listOperationsResponseSchema,
  operationActionResponseSchema,
  restoreOperationRequestSchema,
} from '../protocol/rest-session';
import { ensureMainAgent } from '../transport/mainAgent';
import { sendMappedError } from './sessionErrors';

interface OperationsRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown; query: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

export function registerOperationsRoutes(app: OperationsRouteHost, core: Scope): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/operations',
      params: sessionIdParamSchema,
      querystring: listOperationsQuerySchema,
      success: { data: listOperationsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.OPERATION_UNAVAILABLE]: {},
      },
      description: 'List repository operation log entries for the session',
      tags: ['sessions'],
      operationId: 'listSessionOperations',
    },
    async (req, reply) => {
      try {
        const opService = await resolveOperationService(core, req.params.session_id);
        const operations = await opService.listOperations(req.query.limit);
        reply.send(
          okEnvelope(
            {
              operations: operations.map((op) => Object.assign({}, op, { parents: [...op.parents] })),
            },
            req.id,
          ),
        );
      } catch (error) {
        sendOperationError(reply, req, error);
      }
    },
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<OperationsRouteHost['get']>[2]);

  const undoRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/operations::undo',
      params: sessionIdParamSchema,
      success: { data: operationActionResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.OPERATION_UNAVAILABLE]: {},
      },
      description: 'Undo the latest workspace operation',
      tags: ['sessions'],
      operationId: 'undoSessionOperation',
    },
    async (req, reply) => {
      try {
        const opService = await resolveOperationService(core, req.params.session_id);
        const operation = await opService.undoOperation();
        reply.send(
          okEnvelope({ operation: { ...operation, parents: [...operation.parents] } }, req.id),
        );
      } catch (error) {
        sendOperationError(reply, req, error);
      }
    },
  );
  app.post(undoRoute.path, undoRoute.options, undoRoute.handler as Parameters<OperationsRouteHost['post']>[2]);

  const redoRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/operations::redo',
      params: sessionIdParamSchema,
      success: { data: operationActionResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.OPERATION_UNAVAILABLE]: {},
      },
      description: 'Redo a previously undone workspace operation',
      tags: ['sessions'],
      operationId: 'redoSessionOperation',
    },
    async (req, reply) => {
      try {
        const opService = await resolveOperationService(core, req.params.session_id);
        const operation = await opService.redoOperation();
        reply.send(
          okEnvelope({ operation: { ...operation, parents: [...operation.parents] } }, req.id),
        );
      } catch (error) {
        sendOperationError(reply, req, error);
      }
    },
  );
  app.post(redoRoute.path, redoRoute.options, redoRoute.handler as Parameters<OperationsRouteHost['post']>[2]);

  const restoreRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/operations::restore',
      params: sessionIdParamSchema,
      body: restoreOperationRequestSchema,
      success: { data: operationActionResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.OPERATION_UNAVAILABLE]: {},
      },
      description: 'Restore workspace state to a specific operation ID',
      tags: ['sessions'],
      operationId: 'restoreSessionOperation',
    },
    async (req, reply) => {
      try {
        const opService = await resolveOperationService(core, req.params.session_id);
        const operation = await opService.restoreOperation(req.body.target_id);
        reply.send(
          okEnvelope({ operation: { ...operation, parents: [...operation.parents] } }, req.id),
        );
      } catch (error) {
        sendOperationError(reply, req, error);
      }
    },
  );
  app.post(
    restoreRoute.path,
    restoreRoute.options,
    restoreRoute.handler as Parameters<OperationsRouteHost['post']>[2],
  );
}

async function resolveOperationService(core: Scope, sessionId: string) {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  const agent = await ensureMainAgent(session);
  return agent.accessor.get(IAgentOperationService);
}

function sendOperationError(
  reply: { send(payload: unknown): unknown },
  req: { id: string },
  error: unknown,
): void {
  if (error instanceof OperationLogError) {
    reply.send(errEnvelope(ErrorCode.OPERATION_UNAVAILABLE, error.message, req.id));
    return;
  }
  sendMappedError(reply, req, error);
}
