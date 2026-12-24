import {
  cancelSession,
  createSessionAt,
  getSession,
  hasSession,
  resolveSessionCreateTarget,
  restoreSession,
  type SessionCreateTarget,
  ErrorCodes,
  IAgentChangeNotifierService,
  ISessionAdditionalDirs,
  IAgentLoopService,
  IAgentFullCompactionService,
  IAgentLifecycleService,
  IAgentPluginService,
  IAuthSummaryService,
  IConfigService,
  IPluginService,
  ISessionBtwService,
  ISessionIndex,
  ISessionPromptPredictionService,
  ISessionTitleService,
  IEventService,
  SessionCreated,
  ISessionManager,
  patchSessionMetadata,
  IWireService,
  drainSessionMetadataWrites,
  followSessionLifecycles,
  getLiveSessionById,
  getOrRestoreAgent,
  programForSession,
  reloadOnStale,
  reopenSessionById,
  reloadProgramForSession,
  resumeSessionById,
  setSessionArchived,
  toDisposable,
  Error2,
  type IAgentScopeHandle,
  type IDisposable,
  type ISessionScopeHandle,
  type Scope,
  sessionWarnings,
} from '@moonshot-ai/agent-core-v2';
import type { ServerResponse } from 'node:http';
import { ISessionTakeoverService } from '@moonshot-ai/agent-core-v2/app/sessionTakeover/sessionTakeover';
import { ISessionRunGate } from '@moonshot-ai/agent-core-v2/session/sessionActivity/sessionRunGate';
import { historyEntryFromContext } from '@moonshot-ai/agent-core-v2/agent/loop/history';
import { wrapSystemReminder } from '@moonshot-ai/agent-core-v2/features/reminder/systemReminder';
import { SessionMetaUpdated } from '@moonshot-ai/agent-core-v2/session/sessionMetadata/sessionMetaEvents';
import { sessionWorkDir } from '@moonshot-ai/agent-core-v2/session/workspaceContext/workspaceRoots';
import {
  readWireSession as readSessionWire,
  resolveSessionFacts,
  sessionCwd,
  toLiveWireSession as projectLiveWireSession,
  toWireSession as projectWireSession,
  type SessionFacts,
  type SessionWireFields,
} from '@moonshot-ai/agent-core-v2/kap/sessions/sessionWire';
import { ErrorCode } from '../protocol/error-codes';
import { listPendingInteractions } from '../services/conversation/interactionWire';
import { watchSessionStopPoint } from '../services/sessionWait/sessionStopPoint';
import type { PendingInteraction } from '../protocol/interaction';
import type { ConversationService } from '../services/conversation/conversationService';
import { deleteSessionRequestSchema } from '../protocol/rest-worktree';
import { findOnHosts, hostGet, HostSourceError, type HostSources } from '../services/hosts/hostFanout';
import { workspaceRootOf } from '../services/workspaceVisibility';
import {
  archiveSessionResponseSchema,
  cancelPromptPredictionRequestSchema,
  cancelPromptPredictionResponseSchema,
  cancelSessionRequestSchema,
  compactSessionRequestSchema,
  compactSessionResponseSchema,
  createSessionRequestSchema,
  DEFAULT_SESSION_WAIT_TIMEOUT_MS,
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
import { toWireTakeoverResponse } from '../transport/sessionLockWire';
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
import { readAgentState } from '../transport/ws/v1/agentState';
import { ensureMainAgent, MAIN_AGENT_ID } from '../transport/mainAgent';
import { type ActionTable, dispatchAction } from './action-dispatch';
import { kapOperationContext, sessionWorktreeFacts } from './operationContext';
import { sendEnvironmentError } from '../lib/environmentError';
import {
  sendMappedError as sendSessionMappedError,
  sessionConflictErrors,
} from './sessionErrors';
import {
  agentConfigErrors,
  applySessionAgentConfig,
} from './sessionAgentConfig';
import { updateSessionProfile } from './sessionProfile';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';
import { stateInvalid } from '../services/worktrees/worktreeError';
import {
  sessionWorktreeWire,
  storedSessionWorktree,
  withStoredSessionWorktree,
  withoutHeldPrompt,
} from '../services/worktrees/sessionWorktreeState';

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
  const context = kapOperationContext(core, worktrees);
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
      try {
        const { session_id } = req.params;
        const { agent_config, ...profileBody } = req.body;
        const fields = await updateSessionProfile(core, session_id, profileBody);
        if (agent_config !== undefined) {
          await applySessionAgentConfig(core, session_id, agent_config);
        }
        const session = toWireSession(fields, fields.root, resolveSessionFacts(core, fields.id));
        const main =
          agent_config !== undefined
            ? await resolveMainAgent(core, session_id)
            : await resolveExistingMainAgent(core, session_id);
        const agent = readAgentState(main, session.activity === 'turn');
        if (
          (typeof req.body.title === 'string' && req.body.title.trim().length > 0) ||
          (req.body.metadata !== undefined && Object.keys(req.body.metadata).length > 0)
        ) {
          core.accessor.get(IEventService).publish(
            new SessionMetaUpdated({
              payload: {
                agentId: 'main',
                sessionId: session_id,
                title: session.title,
                patch: { title: session.title, isCustomTitle: Boolean(session.title) },
              },
            }),
          );
        }
        reply.send(okEnvelope({ session, agent }, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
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
      try {
        const { session_id } = req.params;
        const handle = await resumeSessionById(core.accessor, session_id);
        if (handle === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} not found`, req.id),
          );
          return;
        }
        const title = await handle.accessor
          .get(ISessionTitleService)
          .generateTitle({ force: req.body.force === true, source: req.body.source });
        if (title === undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.SESSION_TITLE_UNAVAILABLE,
              'session title generation is unavailable (no managed OAuth login, no prompt yet, or the backend request failed)',
              req.id,
            ),
          );
          return;
        }
        reply.send(okEnvelope({ title }, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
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
          extra: { core, conversations, worktrees, req, reply },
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
      const { session_id } = req.params;
      const session = await resumeSessionById(core.accessor, session_id);
      if (session === undefined) {
        reply.send(
          errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
        );
        return;
      }
      try {
        const agent = await ensureMainAgent(session);
        const loop = agent.accessor.get(IAgentLoopService);
        const warnings = sessionWarnings({
          agentsMd: loop.getAgentsMdWarning(),
          missingDirs: session.accessor.get(ISessionAdditionalDirs).missingWarning,
          managedFallbacks: loop.getManagedFallbackWarnings(),
        });
        reply.send(okEnvelope({ warnings }, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.get(
    sessionWarningsRoute.path,
    sessionWarningsRoute.options,
    sessionWarningsRoute.handler as Parameters<SessionRouteHost['get']>[2],
  );
}

interface SessionActionExtra {
  readonly core: Scope;
  readonly conversations: ConversationService;
  readonly worktrees: SessionWorktreeService;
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

async function readWaitSnapshot(
  core: Scope,
  id: string,
): Promise<{
  session: Session;
  pendingInteractions: PendingInteraction[];
  live: ISessionScopeHandle | undefined;
}> {
  const live = getLiveSessionById(core.accessor, id);
  const pendingInteractions = listPendingInteractions(id);
  let baseSession: Session;
  if (live !== undefined) {
    baseSession = await toLiveWireSession(core, live);
  } else {
    const summary = await core.accessor.get(ISessionIndex).get(id);
    if (summary === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
    }
    const cwd = await sessionCwd(core, summary);
    if (cwd === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} has no recoverable cwd`);
    }
    baseSession = toWireSession(
      { ...summary, workspaceRoot: await workspaceRootOf(core, summary.projectId) },
      cwd,
      resolveSessionFacts(core, id),
    );
  }
  const session =
    pendingInteractions.length > 0 && baseSession.pending_interaction === 'none'
      ? { ...baseSession, pending_interaction: pendingInteractions[0]!.kind }
      : baseSession;
  return { session, pendingInteractions, live };
}

async function persistSessionWrites(live: ISessionScopeHandle | undefined): Promise<void> {
  if (live === undefined) return;
  const agents = live.accessor.get(IAgentLifecycleService);
  for (const agent of agents.list()) {
    await agents.handleOf(agent.agentId)?.accessor.get(IWireService).flush();
  }
  await drainSessionMetadataWrites();
}

async function waitSessionAction(
  ctx: SessionActionCtx<z.infer<typeof waitSessionRequestSchema>>,
): Promise<void> {
  const { core, req, reply, id, body } = ctx;
  const timeoutMs = body.timeout_ms ?? DEFAULT_SESSION_WAIT_TIMEOUT_MS;
  let onStopPoint: () => void = () => {};
  const watchedSession = getLiveSessionById(core.accessor, id);
  const stopPoint = watchedSession === undefined
    ? undefined
    : watchSessionStopPoint(watchedSession, id, () => onStopPoint());
  const atStopPoint = (pendingInteractions: readonly PendingInteraction[]): boolean =>
    stopPoint === undefined || stopPoint.reached() || pendingInteractions.length > 0;
  try {
    const initial = await readWaitSnapshot(core, id);
    if (atStopPoint(initial.pendingInteractions)) {
      await persistSessionWrites(initial.live);
      reply.send(
        okEnvelope(
          {
            session: initial.session,
            pending_interactions: initial.pendingInteractions,
            timed_out: false,
          },
          req.id,
        ),
      );
      return;
    }
    if (timeoutMs === 0 || initial.live === undefined) {
      reply.send(
        okEnvelope(
          {
            session: initial.session,
            pending_interactions: initial.pendingInteractions,
            timed_out: initial.live !== undefined,
          },
          req.id,
        ),
      );
      return;
    }

    const raw = reply.raw;
    const outcome = await new Promise<'settled' | 'timeout' | 'aborted'>((resolve) => {
      let done = false;
      const disposables: IDisposable[] = [];
      const onClose = (): void => {
        if (raw?.writableFinished === true) return;
        finish('aborted');
      };
      const finish = (result: 'settled' | 'timeout' | 'aborted'): void => {
        if (done) return;
        done = true;
        onStopPoint = () => {};
        raw?.off('close', onClose);
        for (const d of disposables.splice(0)) d.dispose();
        resolve(result);
      };

      raw?.once('close', onClose);
      if (raw?.destroyed === true && !raw.writableFinished) {
        finish('aborted');
        return;
      }

      onStopPoint = () => finish('settled');
      disposables.push(
        followSessionLifecycles(core.accessor, (service) => {
          const closeSub = service.onDidCloseSession((event) => {
            if (event.sessionId === id) finish('settled');
          });
          const archiveSub = service.onDidArchiveSession((event) => {
            if (event.sessionId === id) finish('settled');
          });
          return {
            dispose: () => {
              closeSub.dispose();
              archiveSub.dispose();
            },
          };
        }),
      );
      const deleteSub = core.accessor.get(ISessionManager).onWillDeleteSession?.((event) => {
        if (event.sessionId === id) finish('settled');
      });
      if (deleteSub !== undefined) disposables.push(deleteSub);

      const timer = setTimeout(() => finish('timeout'), timeoutMs);
      disposables.push(toDisposable(() => clearTimeout(timer)));

      if (atStopPoint(listPendingInteractions(id))) finish('settled');
    });

    if (outcome === 'aborted') {
      return;
    }

    const after = await readWaitSnapshot(core, id);
    const settled = outcome === 'settled' || atStopPoint(after.pendingInteractions);
    if (settled) await persistSessionWrites(after.live);
    reply.send(
      okEnvelope(
        {
          session: after.session,
          pending_interactions: after.pendingInteractions,
          timed_out: !settled,
        },
        req.id,
      ),
    );
  } finally {
    stopPoint?.dispose();
  }
}

async function forkSessionAction(
  ctx: SessionActionCtx<z.infer<typeof forkSessionRequestSchema>>,
): Promise<void> {
  const { core, req, reply, id, body, worktrees } = ctx;
  const lease = await programForSession(core.accessor, id);
  if (lease === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
  }
  try {
    if ((await worktrees.read(id))?.setup.status === 'running') {
      throw stateInvalid('wait for worktree setup to finish before forking this session');
    }
    const forked = await core.accessor.get(ISessionManager).fork({
      sourceSessionId: id,
      title: body.title,
      metadata: body.metadata,
      turnIndex: body.turn_index,
      clientKind: requestClientKind(core, req),
    });
    const inherited = storedSessionWorktree(forked.custom);
    const meta =
      inherited?.held_prompt === undefined
        ? forked
        : ((await patchSessionMetadata(core.accessor, forked.id, (current) => ({
            custom: withStoredSessionWorktree(current.custom, withoutHeldPrompt(inherited)),
          }))) ?? forked);
    const workspaceId = lease.instance.program.workspaceId;
    const session = toWireSession(
      { ...meta, projectId: workspaceId, workspaceRoot: await workspaceRootOf(core, workspaceId) },
      sessionWorkDir(meta, lease.instance.root),
      resolveSessionFacts(core, meta.id),
    );
    core.accessor
      .get(IEventService)
      .publish(new SessionCreated({ payload: { agentId: 'main', sessionId: session.id, session } }));
    requestLog(req)?.info(
      { session_id: id, action: 'fork', new_session_id: session.id },
      'session action completed',
    );
    reply.send(okEnvelope(session, req.id));
  } finally {
    lease.dispose();
  }
}

async function compactSessionAction(
  ctx: SessionActionCtx<z.infer<typeof compactSessionRequestSchema>>,
): Promise<void> {
  const { core, req, reply, id, body } = ctx;
  const ack = await reloadOnStale(core.accessor, id, async () => {
    const agent = await resolveMainAgent(core, id);
    return agent.accessor
      .get(IAgentFullCompactionService)
      .submitManual({
        ...(body.prompt_id === undefined ? {} : { promptId: body.prompt_id }),
        instruction: normalizeOptional(body.instruction),
      });
  });
  requestLog(req)?.info({ session_id: id, action: 'compact', accepted_as: ack.acceptedAs }, 'session action completed');
  reply.send(okEnvelope({ accepted_as: ack.acceptedAs, prompt_id: ack.promptId }, req.id));
}

async function undoSessionAction(
  ctx: SessionActionCtx<z.infer<typeof undoSessionRequestSchema>>,
): Promise<void> {
  const { core, conversations, req, reply, id, body } = ctx;
  const removed = await reloadOnStale(
    core.accessor,
    id,
    async () => (await conversations.feed(id, body.agent_id ?? MAIN_AGENT_ID)).undo(body.turn_id),
    { retry: false },
  );
  requestLog(req)?.info({ session_id: id, action: 'undo' }, 'session action completed');
  reply.send(okEnvelope({ removed_turn_ids: removed }, req.id));
}

async function cancelSessionAction(
  ctx: SessionActionCtx<z.infer<typeof cancelSessionRequestSchema>>,
): Promise<void> {
  const { core, worktrees, req, reply, id, body } = ctx;
  const data = await cancelSession(kapOperationContext(core, worktrees), { session_id: id }, body);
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

const CONTINUE_INTERRUPTED_REMINDER =
  'No new user message was sent. Continue the interrupted work from where it stopped; do not repeat steps that already completed.';

async function continueSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { core, conversations, req, reply, id } = ctx;
  await reloadOnStale(core.accessor, id, async () => {
    const session = await resumeSessionById(core.accessor, id);
    if (session === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
    }
    const agent = await ensureMainAgent(session);
    const loop = agent.accessor.get(IAgentLoopService);
    await loop.ready();

    const assertIdle = (): void => {
      const snap = loop.snapshot();
      const compaction = agent.accessor.get(IAgentFullCompactionService);
      const compacting = compaction.compacting !== null || compaction.pendingManual !== null;
      if (snap.state === 'running' || snap.paused || snap.hasPendingRequests || compacting) {
        throw new Error2(ErrorCodes.SESSION_BUSY, `session ${id} is currently busy`);
      }
    };

    assertIdle();
    session.accessor.get(ISessionRunGate).begin();
    const feed = await conversations.feed(id, MAIN_AGENT_ID);

    const resolveContinuableState = (): {
      continuable: boolean;
      ownerPromptId?: string;
    } => {
      if (feed.hasTrailingRejectedPrompt()) {
        return { continuable: false };
      }
      const turns = feed.turns();
      const latestTurn = turns.findLast((turn) => turn.kind === 'agent');
      if (latestTurn === undefined) {
        return { continuable: false };
      }
      let ownerPromptId = feed.latestPromptId();
      if (ownerPromptId === undefined) {
        const firstItem = latestTurn.items[0];
        if (firstItem?.type === 'notification') {
          ownerPromptId = firstItem.item_id;
        }
      }
      if (ownerPromptId === undefined) {
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          for (let j = turns[i]!.items.length - 1; j >= 0; j -= 1) {
            const item = turns[i]!.items[j]!;
            if (item.type === 'user_message' && item.prompt_ids.length > 0) {
              ownerPromptId = item.prompt_ids.at(-1);
              break;
            }
          }
          if (ownerPromptId !== undefined) break;
        }
      }
      return {
        continuable:
          latestTurn.status === 'ended' &&
          (latestTurn.outcome === 'interrupted' ||
            (latestTurn.outcome === 'failed' && latestTurn.end_reason !== 'blocked')),
        ownerPromptId,
      };
    };

    if (!resolveContinuableState().continuable) {
      throw new Error2(
        ErrorCodes.TURN_NOT_CONTINUABLE,
        `session ${id} has no interrupted or failed turn to continue`,
      );
    }

    const sessionModel = loop.getModel();
    await core.accessor.get(IAuthSummaryService).ensureReady(sessionModel || undefined);

    assertIdle();
    session.accessor.get(ISessionRunGate).begin();
    const finalState = resolveContinuableState();
    if (!finalState.continuable) {
      throw new Error2(
        ErrorCodes.TURN_NOT_CONTINUABLE,
        `session ${id} has no interrupted or failed turn to continue`,
      );
    }

    loop.continueTurn([
      historyEntryFromContext({
        role: 'user',
        content: [{ type: 'text', text: wrapSystemReminder(CONTINUE_INTERRUPTED_REMINDER) }],
        origin: {
          kind: 'injection',
          variant: 'turn_continue',
          ownerPromptId: finalState.ownerPromptId,
        },
      }),
    ]);
    requestLog(req)?.info({ session_id: id, action: 'continue' }, 'session action completed');
    reply.send(okEnvelope({ continued: true }, req.id));
  });
}

async function btwSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { core, req, reply, id } = ctx;
  const session = await resumeSessionById(core.accessor, id);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
  }
  const agent = await ensureMainAgent(session);
  const sessionModel = agent.accessor.get(IAgentLoopService).getModel();
  await core.accessor.get(IAuthSummaryService).ensureReady(sessionModel || undefined);
  const agentId = await session.accessor.get(ISessionBtwService).start();
  reply.send(okEnvelope({ agent_id: agentId }, req.id));
}

function loadedPromptPredictionService(core: Scope, id: string): ISessionPromptPredictionService | undefined {
  const session = getLiveSessionById(core.accessor, id);
  return session?.accessor.get(ISessionPromptPredictionService);
}

async function predictPromptAction(
  ctx: SessionActionCtx<z.infer<typeof predictPromptRequestSchema>>,
): Promise<void> {
  const { core, req, reply, id, body } = ctx;
  const service = loadedPromptPredictionService(core, id);
  if (service === undefined) {
    reply.send(okEnvelope(predictPromptResponseSchema.parse({ prediction: null }), req.id));
    return;
  }
  const disconnected = (): boolean => req.raw?.aborted === true || reply.raw?.destroyed === true;
  const onAborted = (): void => {
    service.cancel(body.prediction_id, 'disconnect');
  };
  req.raw?.once('aborted', onAborted);
  reply.raw?.once('close', onAborted);
  try {
    if (disconnected()) return;
    const prediction = await service.predict({
      predictionId: body.prediction_id,
      expectedTurnId: body.expected_turn_id,
    });
    if (!disconnected()) {
      reply.send(okEnvelope(predictPromptResponseSchema.parse({ prediction }), req.id));
    }
  } finally {
    req.raw?.off('aborted', onAborted);
    reply.raw?.off('close', onAborted);
  }
}

async function cancelPromptPredictionAction(
  ctx: SessionActionCtx<z.infer<typeof cancelPromptPredictionRequestSchema>>,
): Promise<void> {
  const { core, req, reply, id, body } = ctx;
  const service = loadedPromptPredictionService(core, id);
  const cancelled = service?.cancel(body.prediction_id, body.reason) ?? false;
  reply.send(okEnvelope(cancelPromptPredictionResponseSchema.parse({ cancelled }), req.id));
}

async function restoreSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { core, worktrees, req, reply, id } = ctx;
  const session = await restoreSession(kapOperationContext(core, worktrees), { session_id: id });
  requestLog(req)?.info({ session_id: id, action: 'restore' }, 'session action completed');
  reply.send(okEnvelope(session, req.id));
}

async function archiveSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { core, req, reply, id } = ctx;
  const summary = await core.accessor.get(ISessionManager).status(id);
  if (summary === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
  }
  await setSessionArchived(core.accessor, id, true);
  requestLog(req)?.info({ session_id: id, action: 'archive' }, 'session action completed');
  reply.send(okEnvelope({ archived: true }, req.id));
}

async function takeoverSessionAction(
  ctx: SessionActionCtx<z.infer<typeof takeoverSessionRequestSchema>>,
): Promise<void> {
  const { core, req, reply, id, body } = ctx;
  const summary = await core.accessor.get(ISessionManager).status(id);
  if (summary === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
  }
  const abort = new AbortController();
  const onAborted = () => abort.abort();
  req.raw?.once('aborted', onAborted);
  try {
    const result = await core.accessor.get(ISessionTakeoverService).takeover(id, {
      mode: body.mode,
      ...(body.request_id === undefined ? {} : { requestId: body.request_id }),
      signal: abort.signal,
    });
    const access = core.accessor.get(ISessionTakeoverService).sessionAccess(id);
    requestLog(req)?.info({ session_id: id, action: 'takeover', status: result.status }, 'session action completed');
    reply.send(
      okEnvelope(
        takeoverSessionResponseSchema.parse(toWireTakeoverResponse(result, access.holder)),
        req.id,
      ),
    );
  } finally {
    req.raw?.off('aborted', onAborted);
  }
}

async function deleteSessionAction(
  ctx: SessionActionCtx<z.infer<typeof deleteSessionRequestSchema>>,
): Promise<void> {
  const { core, worktrees, req, reply, id, body } = ctx;
  await worktrees.stopSetup(id);
  const directory =
    body.remove_worktree === true
      ? (await core.accessor.get(ISessionIndex).get(id))?.cwd
      : undefined;
  await core.accessor.get(ISessionManager).delete(id);
  const worktree =
    directory === undefined
      ? undefined
      : await worktrees.inventory.removeAfterSessionDeletion(directory, body.delete_branch === true);
  requestLog(req)?.info(
    { session_id: id, action: 'delete', worktree: worktree?.outcome },
    'session action completed',
  );
  reply.send(okEnvelope({ deleted: true, worktree }, req.id));
}

async function reloadSessionAction(ctx: SessionActionCtx): Promise<void> {
  const { core, req, reply, id } = ctx;
  const live = getLiveSessionById(core.accessor, id);
  const indexEntry =
    live === undefined ? await core.accessor.get(ISessionIndex).get(id) : undefined;
  if (live !== undefined) {
    const agentLifecycle = live.accessor.get(IAgentLifecycleService);
    for (const agent of agentLifecycle.list()) {
      const agentHandle = agentLifecycle.handleOf(agent.agentId);
      if (agentHandle === undefined) continue;
      const snapshot = agentHandle.accessor.get(IAgentLoopService).snapshot();
      if (snapshot.state === 'running' || snapshot.queue.length > 0 || snapshot.hasPendingRequests) {
        throw new Error2(
          ErrorCodes.SESSION_BUSY,
          `Session "${id}" cannot be reloaded while a turn or queued prompt is pending`,
          { details: { sessionId: id } },
        );
      }
      const compaction = agentHandle.accessor.get(IAgentFullCompactionService);
      if (compaction.compacting !== null || compaction.pendingManual !== null) {
        throw new Error2(
          ErrorCodes.SESSION_BUSY,
          `Session "${id}" cannot be reloaded while compaction is scheduled or running`,
          { details: { sessionId: id } },
        );
      }
    }
  } else if (indexEntry === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
  }
  const reloadGuard = live
    ?.accessor.get(IAgentLifecycleService)
    .handleOf(MAIN_AGENT_ID)
    ?.accessor.get(IAgentChangeNotifierService)
    .prepareForReload();
  try {
    await core.accessor.get(IConfigService).reload();
    await core.accessor.get(IPluginService).reloadPlugins();
    await refreshWorkspaceCatalogs(core, id);
  } catch (error) {
    await reloadGuard?.restoreAfterFailure();
    throw error;
  }
  const handle = await reopenSessionById(core.accessor, id);
  if (handle === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
  }
  const main = handle.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
  await main?.accessor.get(IAgentPluginService).refreshSessionStart();
  if (main !== undefined) {
    await main
      .accessor.get(IAgentChangeNotifierService)
      .notifyAllChanges();
    main.accessor.get(IAgentLoopService).flushReminders();
  }
  const session = await toLiveWireSession(core, handle);
  requestLog(req)?.info({ session_id: id, action: 'reload' }, 'session action completed');
  reply.send(okEnvelope(session, req.id));
}

async function refreshWorkspaceCatalogs(core: Scope, sessionId: string): Promise<void> {
  await reloadProgramForSession(core.accessor, sessionId);
  const sessions = core.accessor.get(ISessionManager).list();
  await Promise.all(
    sessions.map(async (session) => {
      if (session.id === sessionId) return;
      const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
      if (main === undefined) return;
      await main.accessor.get(IAgentPluginService).refreshSessionStart();
    }),
  );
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

function toLiveWireSession(core: Scope, session: ISessionScopeHandle): Promise<Session> {
  return projectLiveWireSession(core, session, sessionWorktreeWire);
}

async function resolveMainAgent(core: Scope, sessionId: string): Promise<IAgentScopeHandle> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  return ensureMainAgent(session);
}

async function resolveExistingMainAgent(
  core: Scope,
  sessionId: string,
): Promise<IAgentScopeHandle | undefined> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  return getOrRestoreAgent(session, MAIN_AGENT_ID);
}

function normalizeOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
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
