import { ISessionContext, resumeSessionById, type Scope } from '@moonshot-ai/agent-core-v2';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { detailsSchema, sessionIdParamSchema } from '../protocol/common';
import { ErrorCode } from '../protocol/error-codes';
import {
  appendGoalQueueItemRequestSchema,
  goalQueueItemParamSchema,
  goalQueueItemTailParamSchema,
  goalQueueResponseSchema,
  moveGoalQueueItemRequestSchema,
  restoreGoalQueueItemRequestSchema,
  updateGoalQueueItemRequestSchema,
  type GoalQueueResponse,
} from '../protocol/rest-goalQueue';
import {
  appendGoalQueueItem,
  moveGoalQueueItem,
  readGoalQueue,
  removeGoalQueueItem,
  restoreGoalQueueItem,
  updateGoalQueueItem,
  type GoalQueueSnapshot,
} from '../services/goalQueue/goalQueueStore';
import { sendMappedError } from './sessionErrors';
import { parseActionSuffix } from './action-suffix';

interface GoalQueueRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown },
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
  patch(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  delete(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

const GOAL_QUEUE_ERRORS = {
  [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
  [ErrorCode.SESSION_NOT_FOUND]: {},
  [ErrorCode.GOAL_NOT_FOUND]: {},
  [ErrorCode.GOAL_OBJECTIVE_EMPTY]: {},
  [ErrorCode.GOAL_OBJECTIVE_TOO_LONG]: {},
} as const;

function toResponse(snapshot: GoalQueueSnapshot): GoalQueueResponse {
  return {
    goals: snapshot.goals.map((goal) => ({
      id: goal.id,
      objective: goal.objective,
      created_at: goal.createdAt,
      updated_at: goal.updatedAt,
    })),
  };
}

async function resolveSessionDir(core: Scope, sessionId: string): Promise<string | undefined> {
  const handle = await resumeSessionById(core.accessor, sessionId);
  if (handle === undefined) return undefined;
  const sessionDir = handle.accessor.get(ISessionContext).sessionDir;
  return sessionDir.trim().length === 0 ? undefined : sessionDir;
}

export function registerGoalQueueRoutes(app: GoalQueueRouteHost, core: Scope): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/goal-queue',
      params: sessionIdParamSchema,
      success: { data: goalQueueResponseSchema },
      errors: GOAL_QUEUE_ERRORS,
      description: 'List the goals queued after the current session goal',
      tags: ['sessions'],
      operationId: 'listGoalQueue',
    },
    async (req, reply) => {
      try {
        const { session_id } = req.params;
        const sessionDir = await resolveSessionDir(core, session_id);
        if (sessionDir === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
          );
          return;
        }
        reply.send(okEnvelope(toResponse(await readGoalQueue(sessionDir)), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<GoalQueueRouteHost['get']>[2],
  );

  const appendRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/goal-queue',
      params: sessionIdParamSchema,
      body: appendGoalQueueItemRequestSchema,
      success: { data: goalQueueResponseSchema },
      errors: GOAL_QUEUE_ERRORS,
      description: 'Append a goal to the end of the session goal queue',
      tags: ['sessions'],
      operationId: 'appendGoalQueueItem',
    },
    async (req, reply) => {
      try {
        const { session_id } = req.params;
        const sessionDir = await resolveSessionDir(core, session_id);
        if (sessionDir === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
          );
          return;
        }
        const snapshot = await appendGoalQueueItem(sessionDir, {
          objective: req.body.objective,
        });
        reply.send(okEnvelope(toResponse(snapshot), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    appendRoute.path,
    appendRoute.options,
    appendRoute.handler as Parameters<GoalQueueRouteHost['post']>[2],
  );

  const updateRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/sessions/{session_id}/goal-queue/{goal_id}',
      params: goalQueueItemParamSchema,
      body: updateGoalQueueItemRequestSchema,
      success: { data: goalQueueResponseSchema },
      errors: GOAL_QUEUE_ERRORS,
      description: 'Edit the objective of a queued goal in place',
      tags: ['sessions'],
      operationId: 'updateGoalQueueItem',
    },
    async (req, reply) => {
      try {
        const { session_id, goal_id } = req.params;
        const sessionDir = await resolveSessionDir(core, session_id);
        if (sessionDir === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
          );
          return;
        }
        const snapshot = await updateGoalQueueItem(sessionDir, {
          goalId: goal_id,
          objective: req.body.objective,
        });
        reply.send(okEnvelope(toResponse(snapshot), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.patch(
    updateRoute.path,
    updateRoute.options,
    updateRoute.handler as Parameters<GoalQueueRouteHost['patch']>[2],
  );

  const deleteRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/sessions/{session_id}/goal-queue/{goal_id}',
      params: goalQueueItemParamSchema,
      success: { data: goalQueueResponseSchema },
      errors: GOAL_QUEUE_ERRORS,
      description: 'Remove a queued goal',
      tags: ['sessions'],
      operationId: 'deleteGoalQueueItem',
    },
    async (req, reply) => {
      try {
        const { session_id, goal_id } = req.params;
        const sessionDir = await resolveSessionDir(core, session_id);
        if (sessionDir === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
          );
          return;
        }
        const snapshot = await removeGoalQueueItem(sessionDir, { goalId: goal_id });
        reply.send(okEnvelope(toResponse(snapshot), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.delete(
    deleteRoute.path,
    deleteRoute.options,
    deleteRoute.handler as Parameters<GoalQueueRouteHost['delete']>[2],
  );

  const moveRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/goal-queue/{tail}',
      params: goalQueueItemTailParamSchema,
      body: moveGoalQueueItemRequestSchema,
      success: { data: goalQueueResponseSchema },
      errors: GOAL_QUEUE_ERRORS,
      description: 'Move a queued goal one position up or down',
      tags: ['sessions'],
      operationId: 'moveGoalQueueItem',
    },
    async (req, reply) => {
      const { session_id, tail } = req.params;
      const parsed = parseActionSuffix({
        tail,
        allowedActions: ['move'],
        resourceLabel: 'goal',
      });
      if (parsed.kind !== 'action') {
        const message =
          parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`;
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, message, req.id));
        return;
      }
      try {
        const sessionDir = await resolveSessionDir(core, session_id);
        if (sessionDir === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
          );
          return;
        }
        const snapshot = await moveGoalQueueItem(sessionDir, {
          goalId: parsed.id,
          direction: req.body.direction,
        });
        reply.send(okEnvelope(toResponse(snapshot), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    moveRoute.path,
    moveRoute.options,
    moveRoute.handler as Parameters<GoalQueueRouteHost['post']>[2],
  );

  const restoreRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/goal-queue::restore',
      params: sessionIdParamSchema,
      body: restoreGoalQueueItemRequestSchema,
      success: { data: goalQueueResponseSchema },
      errors: GOAL_QUEUE_ERRORS,
      description: 'Put a dequeued goal back at the head of the session goal queue',
      tags: ['sessions'],
      operationId: 'restoreGoalQueueItem',
    },
    async (req, reply) => {
      try {
        const { session_id } = req.params;
        const sessionDir = await resolveSessionDir(core, session_id);
        if (sessionDir === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
          );
          return;
        }
        const snapshot = await restoreGoalQueueItem(sessionDir, {
          id: req.body.id,
          objective: req.body.objective,
          createdAt: req.body.created_at,
          updatedAt: req.body.updated_at,
        });
        reply.send(okEnvelope(toResponse(snapshot), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    restoreRoute.path,
    restoreRoute.options,
    restoreRoute.handler as Parameters<GoalQueueRouteHost['post']>[2],
  );
}
