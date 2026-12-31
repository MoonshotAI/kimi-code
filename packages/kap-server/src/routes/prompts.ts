import {
  abortPrompt,
  abortQueuedPrompt,
  ISessionManager,
  listPrompts,
  moveQueuedPrompt,
  steerPromptContent,
  steerPrompts,
  submitLegacyPrompt,
  submitPrompt,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { forgetPromptAttempts } from '@moonshot-ai/agent-core-v2/kap/prompts/promptAttempts';
import { ErrorCode } from '../protocol/error-codes';
import {
  legacyPromptSubmissionSchema,
  promptAbortResponseSchema,
  promptIdSchema,
  promptItemSchema,
  promptListResponseSchema,
  promptSteerRequestSchema,
  promptSteerResultSchema,
  promptSubmissionSchema,
  promptSubmitResultSchema,
  queueMoveRequestSchema,
  steerSubmissionSchema,
  type QueueMoveRequest,
} from '../protocol/rest-prompt';
import type { ConversationService } from '../services/conversation/conversationService';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import {
  sendMappedError as sendSessionMappedError,
  sessionConflictErrors,
} from './sessionErrors';
import { replyWithOperation } from '../lib/kapOperation';
import { callerClientKind } from '../lib/requestClientKind';
import { requestLog } from '../lib/requestLog';
import { defineRoute, type GetRouteHost, type PostRouteHost, type PutRouteHost } from '../middleware/defineRoute';
import { type ActionTable, resolveActionTarget, runAction } from './action-dispatch';
import { sendEnvironmentError } from '../lib/environmentError';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';
import { kapOperationContext } from './operationContext';

export { beginPromptAttempt, type PromptAttempt } from '@moonshot-ai/agent-core-v2/kap/prompts/promptAttempts';
export { projectPromptSnapshot } from '@moonshot-ai/agent-core-v2/kap/prompts/promptProjection';
export { waitForLegacyPromptStatus, watchPromptSettlements } from '@moonshot-ai/agent-core-v2/kap/prompts/promptTracking';

type PromptRouteHost = GetRouteHost & PostRouteHost & PutRouteHost;

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

const promptParamsSchema = z.object({
  session_id: z.string().min(1),
  prompt_id: promptIdSchema,
});

const validationDetailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

export const PROMPT_BODY_MAX_BYTES = 8 * 1024 * 1024;

interface DisconnectableReply {
  send(payload: unknown): unknown;
  raw?: { on(event: 'close', listener: () => void): unknown; removeListener(event: 'close', listener: () => void): unknown };
}

async function untilDisconnected<T>(reply: DisconnectableReply, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const onClose = (): void => { controller.abort(); };
  reply.raw?.on('close', onClose);
  try {
    return await run(controller.signal);
  } finally {
    reply.raw?.removeListener('close', onClose);
  }
}

export function registerPromptsRoutes(
  app: PromptRouteHost,
  core: Scope,
  _conversations?: ConversationService,
  worktrees?: SessionWorktreeService,
): void {
  const context = kapOperationContext(core, worktrees);
  core.accessor.get(ISessionManager).onWillDeleteSession?.((event) => {
    forgetPromptAttempts(event.sessionId);
  });
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/prompts',
      params: sessionIdParamSchema,
      success: { data: promptListResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'List the active prompt and queued prompts for a session',
      tags: ['prompts'],
      operationId: 'listPrompts',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listPrompts(context, req.params), (error) => sendMappedError(reply, req, error));
    },
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<PromptRouteHost['get']>[2]);

  const promptSubmissionErrors = {
    [ErrorCode.VALIDATION_FAILED]: { detailsSchema: validationDetailsSchema },
    [ErrorCode.SKILL_NOT_FOUND]: {},
    [ErrorCode.SKILL_NOT_ACTIVATABLE]: {},
    [ErrorCode.SESSION_NOT_FOUND]: {},
    [ErrorCode.FILE_NOT_FOUND]: {},
    [ErrorCode.PROMPT_ID_CONFLICT]: {},
    [ErrorCode.AUTH_MODEL_NOT_RESOLVED]: {},
    [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
    [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
    [ErrorCode.REQUEST_BODY_TOO_LARGE]: {},
    ...sessionConflictErrors,
  };
  const submitRoute = defineRoute(
    {
      method: 'PUT',
      path: '/sessions/{session_id}/prompts/{prompt_id}',
      body: promptSubmissionSchema,
      params: promptParamsSchema,
      success: { data: promptSubmitResultSchema },
      errors: { ...promptSubmissionErrors, [ErrorCode.WORKTREE_STATE_INVALID]: {} },
      description: 'Submit a prompt to a session with a caller-chosen prompt_id',
      tags: ['prompts'],
      operationId: 'putPrompt',
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => submitPrompt(context, req.params, req.body, { clientKind: callerClientKind(core, req.headers) }),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.put(submitRoute.path, { ...submitRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES }, submitRoute.handler as Parameters<PromptRouteHost['put']>[2]);

  const legacySubmitRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/prompts',
      body: legacyPromptSubmissionSchema,
      params: sessionIdParamSchema,
      success: { data: promptItemSchema },
      errors: { ...promptSubmissionErrors, [ErrorCode.WORKTREE_STATE_INVALID]: {} },
      deprecated: true,
      description: 'Submit a prompt to a session (deprecated: use PUT /sessions/{session_id}/prompts/{prompt_id} instead)',
      tags: ['prompts'],
      operationId: 'submitPrompt',
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => untilDisconnected(reply, (signal) =>
          submitLegacyPrompt(context, req.params, req.body, { clientKind: callerClientKind(core, req.headers), signal })),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.post(legacySubmitRoute.path, { ...legacySubmitRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES }, legacySubmitRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const directSteerRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/steer',
      body: steerSubmissionSchema,
      params: sessionIdParamSchema,
      success: { data: promptItemSchema },
      errors: promptSubmissionErrors,
      description: 'Steer a message into the active turn',
      tags: ['prompts'],
      operationId: 'steerPromptContent',
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => untilDisconnected(reply, (signal) =>
          steerPromptContent(context, req.params, req.body, { clientKind: callerClientKind(core, req.headers), signal })),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.post(directSteerRoute.path, { ...directSteerRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES }, directSteerRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const steerManyRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/prompts::steer',
      body: promptSteerRequestSchema,
      params: sessionIdParamSchema,
      success: { data: promptSteerResultSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.PROMPT_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Steer queued prompts into the active turn',
      tags: ['prompts'],
      operationId: 'steerPrompts',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => steerPrompts(context, req.params, req.body), (error) => sendMappedError(reply, req, error));
    },
  );
  app.post(steerManyRoute.path, steerManyRoute.options, steerManyRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const actionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/prompts/{tail}',
      success: { data: promptAbortResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.PROMPT_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Abort a prompt by prompt_id',
      tags: ['prompts'],
      operationId: 'promptAction',
    },
    async (req, reply) => {
      const { session_id, tail } = req.params as { session_id: string; tail: string };
      try {
        const target = resolveActionTarget({
          tail,
          actions: promptActions,
          resourceLabel: 'prompt',
        });
        if ('message' in target) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, target.message, req.id));
          return;
        }
        await runAction({
          action: target.action,
          id: target.id,
          actions: promptActions,
          extra: { context, session_id, req, reply },
        });
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(actionRoute.path, actionRoute.options, actionRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const queueActionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/agents/{agent_id}/queue/{tail}',
      params: z.object({
        session_id: z.string().min(1),
        agent_id: z.string().min(1),
        tail: z.string().min(1),
      }),
      body: queueMoveRequestSchema.default({}),
      success: { data: promptAbortResponseSchema.partial() },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.PROMPT_NOT_FOUND]: {},
        ...sessionConflictErrors,
      },
      description: 'Move or abort a queued prompt by prompt_id',
      tags: ['prompts'],
      operationId: 'queueAction',
    },
    async (req, reply) => {
      const { session_id, agent_id, tail } = req.params;
      try {
        const target = resolveActionTarget({ tail, actions: queueActions, resourceLabel: 'queued prompt' });
        if ('message' in target) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, target.message, req.id));
          return;
        }
        await runAction({
          action: target.action,
          id: target.id,
          actions: queueActions,
          extra: { context, session_id, agent_id, req, reply },
          body: req.body,
        });
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(queueActionRoute.path, queueActionRoute.options, queueActionRoute.handler as Parameters<PromptRouteHost['post']>[2]);
}

type PromptActionExtra = {
  readonly context: KapOperationContext;
  readonly session_id: string;
  readonly req: { readonly id: string };
  readonly reply: { readonly send: (payload: unknown) => unknown };
};

type QueueActionExtra = PromptActionExtra & { readonly agent_id: string };

type PromptActionCtx = PromptActionExtra & { readonly id: string; readonly body: unknown };

type QueueActionCtx = QueueActionExtra & { readonly id: string; readonly body: unknown };

const promptActions: ActionTable<'abort', PromptActionExtra> = {
  abort: { handle: abortPromptAction },
};

const queueActions: ActionTable<'move' | 'abort', QueueActionExtra> = {
  move: { body: queueMoveRequestSchema, handle: moveQueuedAction },
  abort: { handle: abortQueuedAction },
};

async function moveQueuedAction(ctx: QueueActionCtx): Promise<void> {
  const { context, session_id, agent_id, req, reply, id, body } = ctx;
  const data = await moveQueuedPrompt(
    context,
    { session_id, agent_id, prompt_id: id },
    body as QueueMoveRequest,
  );
  reply.send(okEnvelope(data, req.id));
}

async function abortQueuedAction(ctx: QueueActionCtx): Promise<void> {
  const { context, session_id, agent_id, req, reply, id } = ctx;
  const data = await abortQueuedPrompt(context, { session_id, agent_id, prompt_id: id });
  requestLog(req)?.info({ session_id, agent_id, prompt_id: id }, 'queued prompt aborted');
  reply.send(okEnvelope(data, req.id));
}

async function abortPromptAction(ctx: PromptActionCtx): Promise<void> {
  const { context, session_id, req, reply, id } = ctx;
  const data = await abortPrompt(context, { session_id, prompt_id: id });
  requestLog(req)?.info({ session_id, prompt_id: id }, 'prompt aborted');
  reply.send(okEnvelope(data, req.id));
}

function sendMappedError(
  reply: { send(payload: unknown): unknown },
  req: { id: string },
  error: unknown,
): void {
  if (sendEnvironmentError(reply, req.id, error)) return;
  sendSessionMappedError(reply, req, error);
}
