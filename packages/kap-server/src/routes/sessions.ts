import {
  archiveSession,
  cancelPromptPrediction,
  cancelSession,
  compactSession,
  continueSession,
  createSessionAt,
  deleteSession,
  forkSession,
  generateSessionTitle,
  getSession,
  hasSession,
  listSessionWarnings,
  predictPrompt,
  reloadSession,
  resolveSessionCreateTarget,
  restoreSession,
  startBtwSession,
  takeoverSession,
  undoSession,
  updateSessionProfile,
  waitForSession,
  type KapOperationContext,
  type Scope,
  type SessionCreateTarget,
  sessionWorktreeFacts,
} from '@moonshot-ai/agent-core-v2';
import type { ServerResponse } from 'node:http';
import {
  readWireSession as readSessionWire,
  toWireSession as projectWireSession,
  type SessionFacts,
  type SessionWireFields,
} from '@moonshot-ai/agent-core-v2/kap/sessions/sessionWire';
import { ErrorCode } from '../protocol/error-codes';
import type { ConversationService } from '../services/conversation/conversationService';
import { deleteSessionRequestSchema } from '../protocol/rest-worktree';
import { findOnHosts, hostGet, HostSourceError, type HostSources } from '../services/hosts/hostFanout';
import {
  archiveSessionResponseSchema,
  cancelPromptPredictionRequestSchema,
  cancelPromptPredictionResponseSchema,
  cancelSessionRequestSchema,
  compactSessionRequestSchema,
  compactSessionResponseSchema,
  createSessionRequestSchema,
  deleteSessionResponseSchema,
  forkSessionRequestSchema,
  MAX_SESSION_WAIT_TIMEOUT_MS,
  predictPromptRequestSchema,
  predictPromptResponseSchema,
  sessionCancelResponseSchema,
  sessionContinueResponseSchema,
  sessionWarningsResponseSchema,
  startBtwSessionResponseSchema,
  takeoverSessionBodySchema,
  takeoverSessionRequestSchema,
  takeoverSessionResponseSchema,
  undoSessionRequestSchema,
  undoSessionResponseSchema,
  updateSessionProfileRequestSchema,
  updateSessionProfileResponseSchema,
  waitSessionRequestSchema,
  waitSessionResponseSchema,
  type SessionAction,
} from '../protocol/rest-session';
import {
  sessionSchema,
  type Session,
  type SessionGit,
} from '../protocol/session';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { replyWithKapError, replyWithOperation } from '../lib/kapOperation';
import { requestLog } from '../lib/requestLog';
import { requestClientKind } from '../lib/requestClientKind';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { MAIN_AGENT_ID } from '../transport/mainAgent';
import { type ActionTable, dispatchAction } from './action-dispatch';
import { kapOperationContext } from './operationContext';
import { sendEnvironmentError } from '../lib/environmentError';
import {
  sendMappedError as sendSessionMappedError,
  sessionConflictErrors,
} from './sessionErrors';
import { agentConfigErrors } from './sessionAgentConfig';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';
import { sessionWorktreeWire } from '../services/worktrees/sessionWorktreeState';

type SessionRouteHost = GetRouteHost & PostRouteHost;

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

const sessionGetQuerySchema = z.object({ hosts: z.literal('include').optional() });

const hostSessionSchema = sessionSchema;

async function sessionOnHosts(hosts: HostSources, id: string) {
  return findOnHosts(hosts, async (session) => {
    try {
      return await hostGet<Session>(session, `/api/v1/sessions/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error instanceof HostSourceError && error.code === ErrorCode.SESSION_NOT_FOUND) return undefined;
      throw error;
    }
  });
}

const sessionActionTailParamSchema = z.object({
  tail: z.string().min(1),
});

const sessionActionRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({
    title: z.string().min(1).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    turn_index: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    instruction: z.string().optional(),
    prompt_id: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
    turn_id: z.string().min(1).optional(),
    agent_id: z.string().min(1).optional(),
    include_background: z.boolean().optional(),
    timeout_ms: z.number().int().min(0).max(MAX_SESSION_WAIT_TIMEOUT_MS).optional(),
    count: z.number().int().positive().optional(),
    page_size: z.number().int().min(1).max(100).optional(),
    prediction_id: z.string().min(1).optional(),
    expected_turn_id: z.number().int().nonnegative().optional(),
    reason: cancelPromptPredictionRequestSchema.shape.reason,
    remove_worktree: z.boolean().optional(),
    delete_branch: z.boolean().optional(),
    ...takeoverSessionBodySchema.shape,
  }),
);

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

export function registerSessionsRoutes(
  app: SessionRouteHost,
  core: Scope,
  conversations: ConversationService,
  worktrees: SessionWorktreeService,
  hosts?: HostSources,
): void {
  const context = kapOperationContext(core, worktrees, conversations);
  const createRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions',
      body: createSessionRequestSchema,
      success: { data: sessionSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.WORKTREE_UNSUPPORTED]: {},
        ...agentConfigErrors,
      },
      description:
        'Create a new session. With worktree, the session is returned at once at the workspace root with worktree.setup.status "running"; the setup continues in the background and each change is published as a session "updated" event',
      tags: ['sessions'],
    },
    async (req, reply) => {
      let target: SessionCreateTarget;
      try {
        target = await resolveSessionCreateTarget(context, req.body);
      } catch (error) {
        if (replyWithKapError(req, reply, error)) return;
        throw error;
      }
      await replyWithOperation(
        req,
        reply,
        () => createSessionAt(context, target, req.body, { clientKind: requestClientKind(core, req) }),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.post(
    createRoute.path,
    createRoute.options,
    createRoute.handler as Parameters<SessionRouteHost['post']>[2],
  );

  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}',
      params: sessionIdParamSchema,
      querystring: sessionGetQuerySchema,
      success: { data: hostSessionSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.HOST_UNAVAILABLE]: {},
      },
      description:
        'Get a session by ID. hosts=include also looks the session up on each SSH host and tags it with host_id; when it is not found and a host cannot answer, the result is HOST_UNAVAILABLE',
      tags: ['sessions'],
    },
    async (req, reply) => {
      const { session_id } = req.params;
      if (req.query.hosts === 'include' && hosts !== undefined && !(await hasSession(context, req.params))) {
        const lookup = await sessionOnHosts(hosts, session_id);
        if (lookup.found !== undefined) {
          reply.send(okEnvelope(lookup.found, req.id));
        } else if (lookup.unavailable.length > 0) {
          reply.send(
            errEnvelope(
              ErrorCode.HOST_UNAVAILABLE,
              `session ${session_id} may be on an unavailable host: ${lookup.unavailable.join(', ')}`,
              req.id,
            ),
          );
        } else {
          reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id));
        }
        return;
      }
      await replyWithOperation(req, reply, () => getSession(context, req.params));
    },
  );
  app.get(
    getRoute.path,
    getRoute.options,
    getRoute.handler as Parameters<SessionRouteHost['get']>[2],
  );

  const updateProfileRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/profile',
      params: sessionIdParamSchema,
      body: updateSessionProfileRequestSchema,
      success: { data: updateSessionProfileResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.TOWER_MODE_INVALID]: {},
        ...agentConfigErrors,
        ...sessionConflictErrors,
      },
      description: 'Update session profile (title, metadata, agent_config)',
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => updateSessionProfile(context, req.params, req.body),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.post(
    updateProfileRoute.path,
    updateProfileRoute.options,
    updateProfileRoute.handler as Parameters<SessionRouteHost['post']>[2],
  );

  const generateTitleRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/title/generate',
      params: sessionIdParamSchema,
      body: z.preprocess(
        (value) => (value === undefined ? {} : value),
        z.object({
          force: z.boolean().optional(),
          source: z.enum(['user_prompts', 'first_turn', 'digest']).optional(),
        }),
      ),
      success: { data: z.object({ title: z.string() }) },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.SESSION_TITLE_UNAVAILABLE]: {},
        ...sessionConflictErrors,
      },
      description: 'Generate the session title via the managed chat_title tool',
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () => generateSessionTitle(context, req.params, req.body),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.post(
    generateTitleRoute.path,
    generateTitleRoute.options,
    generateTitleRoute.handler as Parameters<SessionRouteHost['post']>[2],
  );

  const sessionActionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{tail}',
      params: sessionActionTailParamSchema,
      body: sessionActionRequestSchema,
      success: {
        data: z.union([
          sessionSchema,
          compactSessionResponseSchema,
          undoSessionResponseSchema,
          sessionCancelResponseSchema,
          sessionContinueResponseSchema,
          startBtwSessionResponseSchema,
          predictPromptResponseSchema,
          cancelPromptPredictionResponseSchema,
          archiveSessionResponseSchema,
          deleteSessionResponseSchema,
          takeoverSessionResponseSchema,
          waitSessionResponseSchema,
        ]),
      },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.AUTH_PROVISIONING_REQUIRED]: {},
        [ErrorCode.AUTH_TOKEN_MISSING]: {},
        [ErrorCode.AUTH_MODEL_NOT_RESOLVED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.SESSION_BUSY]: {},
        ...sessionConflictErrors,
        [ErrorCode.COMPACTION_UNABLE]: {},
        [ErrorCode.SESSION_UNDO_UNAVAILABLE]: {},
        [ErrorCode.TURN_NOT_FOUND]: {},
        [ErrorCode.TURN_NOT_CONTINUABLE]: {},
        [ErrorCode.WORKTREE_STATE_INVALID]: {},
      },
      description: 'Run a session action',
      tags: ['sessions'],
      operationId: 'runSessionAction',
    },
    async (req, reply) => {
      try {
        await dispatchAction({
          tail: req.params.tail,
          actions: sessionActions,
          resourceLabel: 'session',
          extra: { context, req, reply },
          body: req.body,
          onUnsupported: (message) => {
            reply.send(buildValidationEnvelope([{ path: 'session_id', message }], req.id));
          },
        });
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    sessionActionRoute.path,
    sessionActionRoute.options,
    sessionActionRoute.handler as Parameters<SessionRouteHost['post']>[2],
  );

  const sessionWarningsRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/warnings',
      params: sessionIdParamSchema,
      success: { data: sessionWarningsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Get session-level warnings (e.g. oversized AGENTS.md)',
      tags: ['sessions'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listSessionWarnings(context, req.params));
    },
  );
  app.get(
    sessionWarningsRoute.path,
    sessionWarningsRoute.options,
    sessionWarningsRoute.handler as Parameters<SessionRouteHost['get']>[2],
  );
}

interface SessionActionExtra {
  readonly context: KapOperationContext;
  readonly req: {
    readonly id: string;
    readonly headers: Record<string, unknown>;
    readonly raw?: {
      readonly aborted: boolean;
      once(event: 'aborted', listener: () => void): unknown;
      off(event: 'aborted', listener: () => void): unknown;
    };
  };
  readonly reply: {
    readonly raw?: ServerResponse;
    readonly send: (payload: unknown) => unknown;
  };
}

type SessionActionCtx<TBody = unknown> = SessionActionExtra & {
  readonly id: string;
  readonly body: TBody;
};

const sessionActions: ActionTable<SessionAction, SessionActionExtra> = {
  fork: { body: forkSessionRequestSchema, handle: forkSessionAction },
  compact: { body: compactSessionRequestSchema, handle: compactSessionAction },
  undo: { body: undoSessionRequestSchema, handle: undoSessionAction },
  cancel: { body: cancelSessionRequestSchema, handle: cancelSessionAction },
  wait: { body: waitSessionRequestSchema, handle: waitSessionAction },
  continue: { handle: continueSessionAction },
  btw: { handle: btwSessionAction },
  'predict-prompt': {
    body: predictPromptRequestSchema,
    handle: predictPromptAction,
  },
  'cancel-prompt-prediction': {
    body: cancelPromptPredictionRequestSchema,
    handle: cancelPromptPredictionAction,
  },
  restore: { handle: restoreSessionAction },
  archive: { handle: archiveSessionAction },
  delete: { body: deleteSessionRequestSchema, handle: deleteSessionAction },
  reload: { handle: reloadSessionAction },
  takeover: { body: takeoverSessionRequestSchema, handle: takeoverSessionAction },
};

async function waitSessionAction(
  ctx: SessionActionCtx<z.infer<typeof waitSessionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const raw = reply.raw;
  const data = await waitForSession(context, { session_id: id }, body, {
    abandoned: () => raw?.destroyed === true && !raw.writableFinished,
    onAbandon: (abandon) => {
      const onClose = (): void => {
        if (raw?.writableFinished === true) return;
        abandon();
      };
      raw?.once('close', onClose);
      return { dispose: () => raw?.off('close', onClose) };
    },
  });
  if (data !== undefined) reply.send(okEnvelope(data, req.id));
}

async function forkSessionAction(
  ctx: SessionActionCtx<z.infer<typeof forkSessionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const session = await forkSession(context, { session_id: id }, body, {
    clientKind: requestClientKind(context.core, req),
  });
  requestLog(req)?.info(
    { session_id: id, action: 'fork', new_session_id: session.id },
    'session action completed',
  );
  reply.send(okEnvelope(session, req.id));
}

async function compactSessionAction(
  ctx: SessionActionCtx<z.infer<typeof compactSessionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const data = await compactSession(context, { session_id: id }, body);
  requestLog(req)?.info({ session_id: id, action: 'compact', accepted_as: data.accepted_as }, 'session action completed');
  reply.send(okEnvelope(data, req.id));
}

async function undoSessionAction(
  ctx: SessionActionCtx<z.infer<typeof undoSessionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const data = await undoSession(context, { session_id: id }, body);
  requestLog(req)?.info({ session_id: id, action: 'undo' }, 'session action completed');
  reply.send(okEnvelope(data, req.id));
}

async function cancelSessionAction(
  ctx: SessionActionCtx<z.infer<typeof cancelSessionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const data = await cancelSession(context, { session_id: id }, body);
  requestLog(req)?.info(
    {
      session_id: id,
      action: 'cancel',
      agent_id: body.agent_id ?? MAIN_AGENT_ID,
      include_background: body.include_background === true,
      cancelled: data.cancelled,
    },
    'session action completed',
  );
  reply.send(okEnvelope(data, req.id));
}

async function continueSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { context, req, reply, id } = ctx;
  const data = await continueSession(context, { session_id: id });
  requestLog(req)?.info({ session_id: id, action: 'continue' }, 'session action completed');
  reply.send(okEnvelope(data, req.id));
}

async function btwSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { context, req, reply, id } = ctx;
  reply.send(okEnvelope(await startBtwSession(context, { session_id: id }), req.id));
}

async function predictPromptAction(
  ctx: SessionActionCtx<z.infer<typeof predictPromptRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const data = await predictPrompt(context, { session_id: id }, body, {
    abandoned: () => req.raw?.aborted === true || reply.raw?.destroyed === true,
  });
  if (data !== undefined) reply.send(okEnvelope(data, req.id));
}

async function cancelPromptPredictionAction(
  ctx: SessionActionCtx<z.infer<typeof cancelPromptPredictionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  reply.send(okEnvelope(await cancelPromptPrediction(context, { session_id: id }, body), req.id));
}

async function restoreSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { context, req, reply, id } = ctx;
  const session = await restoreSession(context, { session_id: id });
  requestLog(req)?.info({ session_id: id, action: 'restore' }, 'session action completed');
  reply.send(okEnvelope(session, req.id));
}

async function archiveSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { context, req, reply, id } = ctx;
  const data = await archiveSession(context, { session_id: id });
  requestLog(req)?.info({ session_id: id, action: 'archive' }, 'session action completed');
  reply.send(okEnvelope(data, req.id));
}

async function takeoverSessionAction(
  ctx: SessionActionCtx<z.infer<typeof takeoverSessionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const abort = new AbortController();
  const onAborted = () => abort.abort();
  req.raw?.once('aborted', onAborted);
  try {
    const data = await takeoverSession(context, { session_id: id }, body, { signal: abort.signal });
    requestLog(req)?.info({ session_id: id, action: 'takeover', status: data.status }, 'session action completed');
    reply.send(okEnvelope(data, req.id));
  } finally {
    req.raw?.off('aborted', onAborted);
  }
}

async function deleteSessionAction(
  ctx: SessionActionCtx<z.infer<typeof deleteSessionRequestSchema>>,
): Promise<void> {
  const { context, req, reply, id, body } = ctx;
  const data = await deleteSession(context, { session_id: id }, body);
  requestLog(req)?.info(
    { session_id: id, action: 'delete', worktree: data.worktree?.outcome },
    'session action completed',
  );
  reply.send(okEnvelope(data, req.id));
}

async function reloadSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { context, req, reply, id } = ctx;
  const session = await reloadSession(context, { session_id: id });
  requestLog(req)?.info({ session_id: id, action: 'reload' }, 'session action completed');
  reply.send(okEnvelope(session, req.id));
}

export function toWireSession(
  fields: SessionWireFields,
  cwd: string,
  facts: SessionFacts,
  git?: SessionGit,
): Session {
  return projectWireSession(fields, cwd, facts, git, sessionWorktreeWire(fields.custom));
}

export function readWireSession(
  core: Scope,
  worktrees: Pick<SessionWorktreeService, 'refreshFacts'>,
  sessionId: string,
): Promise<Session | undefined> {
  return readSessionWire(core, sessionId, sessionWorktreeFacts(worktrees));
}

function buildValidationEnvelope(
  details: { path: string; message: string }[],
  requestId: string,
): {
  code: number;
  msg: string;
  data: null;
  request_id: string;
  details: { path: string; message: string }[];
} {
  const first = details[0];
  const msg =
    first === undefined
      ? 'validation failed'
      : first.path === ''
        ? first.message
        : `${first.path}: ${first.message}`;
  return {
    code: ErrorCode.VALIDATION_FAILED,
    msg,
    data: null,
    request_id: requestId,
    details,
  };
}

function sendMappedError(
  reply: { send(payload: unknown): unknown },
  req: { id: string },
  error: unknown,
): void {
  if (sendEnvironmentError(reply, req.id, error)) return;
  sendSessionMappedError(reply, req, error);
}
export {
  CLOSED_SESSION_FACTS,
  resolveSessionFacts,
  type SessionFacts,
  type SessionWireFields,
} from '@moonshot-ai/agent-core-v2/kap/sessions/sessionWire';
