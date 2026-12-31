import { createUserMessage } from '@moonshot-ai/core/llm/message';

import { isError2 } from '#/_base/errors/errors';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle, ISessionScopeHandle, Scope } from '#/_base/di/scope';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ClientKind } from '#/app/clientKind/clientKind';
import { IConfigService } from '#/app/config/config';
import { IEventService } from '#/app/event/event';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import {
  followSessionLifecycles,
  getLiveSessionById,
  programForSession,
  reloadOnStale,
  reloadProgramForSession,
  reopenSessionById,
  resumeSessionById,
} from '#/app/sessionManager/sessionLookup';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ISessionTakeoverService } from '#/app/sessionTakeover/sessionTakeover';
import { Error2, ErrorCodes } from '#/errors';
import { IAuthSummaryService } from '#/features/auth/auth';
import { ISessionBtwService } from '#/features/btw/btw';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { ISessionPromptPredictionService } from '#/features/promptPrediction/promptPrediction';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { ISessionExportService } from '#/features/sessionExport/sessionExport';
import { ISessionTitleService } from '#/features/sessionTitle/sessionTitle';
import { setSessionArchived } from '#/project/sessionLifecycle/coldSessionArchive';
import { SessionCreated } from '#/project/sessionLifecycle/sessionLifecycleEvents';
import { patchSessionMetadata } from '#/project/sessionLifecycle/sessionMetadataPatch';
import { ISessionAdditionalDirs } from '#/session/additionalDirs/additionalDirs';
import { sessionWarnings } from '#/session/additionalDirs/sessionWarnings';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { SessionMetaUpdated } from '#/session/sessionMetadata/sessionMetaEvents';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { sessionWorkDir } from '#/session/workspaceContext/workspaceRoots';
import { IWireService } from '#/wire/wire';

import { asKapOperation, toKapError } from '../errors/engineErrors';
import { KapError } from '../errors/kapError';
import type { ConversationService } from '../events/conversationService';
import { listPendingInteractions } from '../events/interactionWire';
import { ensureMainAgent, MAIN_AGENT_ID } from '../mainAgent';
import { ErrorCode } from '../protocol/error-codes';
import type { PendingInteraction } from '../protocol/interaction';
import {
  cancelPromptPredictionResponseSchema,
  DEFAULT_SESSION_WAIT_TIMEOUT_MS,
  predictPromptResponseSchema,
  takeoverSessionResponseSchema,
  undoUnavailableDataSchema,
  type ArchiveSessionResponse,
  type CancelPromptPredictionRequest,
  type CancelPromptPredictionResponse,
  type CompactSessionRequest,
  type CompactSessionResponse,
  type DeleteSessionResponse,
  type ExportSessionRequest,
  type ForkSessionRequest,
  type PredictPromptRequest,
  type PredictPromptResponse,
  type SessionContinueResponse,
  type SessionWarningsResponse,
  type StartBtwSessionResponse,
  type TakeoverSessionRequest,
  type TakeoverSessionResponse,
  type UndoSessionRequest,
  type UndoSessionResponse,
  type UndoUnavailableData,
  type UpdateSessionProfileRequest,
  type UpdateSessionProfileResponse,
  type WaitSessionRequest,
  type WaitSessionResponse,
} from '../protocol/rest-session';
import type { SessionRatingRequest, SessionRatingResult } from '../protocol/rest-session-rating';
import type { DeleteSessionRequest } from '../protocol/rest-worktree';
import type { Session } from '../protocol/session';
import { readAgentState } from '../sessions/agentState';
import { toWireTakeoverResponse } from '../sessions/sessionLockWire';
import { customSessionMetadata, RESERVED_SESSION_METADATA_KEYS } from '../sessions/sessionMetadata';
import { watchSessionStopPoint, type SessionStopPoint } from '../sessions/sessionStopPoint';
import {
  resolveSessionFacts,
  sessionCwd,
  toLiveWireSession,
  toWireSession,
  type SessionWireFields,
} from '../sessions/sessionWire';
import { workspaceRootOf } from '../sessions/workspaceVisibility';
import {
  sessionWorktreeWire,
  storedSessionWorktree,
  withoutHeldPrompt,
  withStoredSessionWorktree,
} from '../worktrees/sessionWorktreeState';
import { stateInvalid } from '../worktrees/worktreeError';
import type { KapOperationContext } from './context';
import { applySessionAgentConfig } from './sessionAgentConfig';

interface SessionParams {
  readonly session_id: string;
}

export interface SessionForkOptions {
  readonly clientKind?: ClientKind;
}

/** Lets a caller that serves a connection stop a long operation when the peer goes away. */
export interface SessionCallOptions {
  /** True once the caller no longer wants the result; the operation then resolves to `undefined`. */
  readonly abandoned?: () => boolean;
  /** Called with a function that ends a pending wait as abandoned; returns how to unregister it. */
  readonly onAbandon?: (abandon: () => void) => IDisposable;
}

export interface SessionTakeoverCallOptions {
  readonly signal?: AbortSignal;
}

export interface GenerateSessionTitleRequest {
  readonly force?: boolean;
  readonly source?: 'user_prompts' | 'first_turn' | 'digest';
}

export interface SessionExportTarget {
  /** Where the zip archive is written. */
  readonly outputPath: string;
  /** Version of the host application, recorded in the archive. */
  readonly hostVersion: string;
  readonly signal?: AbortSignal;
}

/** The product's rating module, as far as rating a session needs it. */
export interface SessionRatingPort {
  whenReady(sessionId: string): Promise<void>;
  evaluate(sessionId: string): { readonly appearanceId: string; readonly survey: 'session' | 'long_context' } | undefined;
  report(
    sessionId: string,
    report:
      | { readonly type: 'shown' | 'abandon'; readonly appearanceId: string }
      | {
          readonly type: 'respond';
          readonly appearanceId: string;
          readonly response: 'bad' | 'fine' | 'good' | 'dismissed';
        },
  ): void;
}

interface AgentParams extends SessionParams {
  readonly agent_id: string;
}

const CONTINUE_INTERRUPTED_REMINDER =
  'No new user message was sent. Continue the interrupted work from where it stopped; do not repeat steps that already completed.';

export function forkSession(
  { core, worktrees }: KapOperationContext,
  { session_id: id }: SessionParams,
  body: ForkSessionRequest,
  options: SessionForkOptions = {},
): Promise<Session> {
  return asKapOperation(async () => {
    const lease = await programForSession(core.accessor, id);
    if (lease === undefined) {
      throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${id} does not exist`);
    }
    try {
      if ((await worktrees?.read(id))?.setup.status === 'running') {
        throw stateInvalid('wait for worktree setup to finish before forking this session');
      }
      const forked = await core.accessor.get(ISessionManager).fork({
        sourceSessionId: id,
        title: body.title,
        metadata: body.metadata,
        turnIndex: body.turn_index,
        clientKind: options.clientKind,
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
        undefined,
        sessionWorktreeWire(meta.custom),
      );
      core.accessor
        .get(IEventService)
        .publish(new SessionCreated({ payload: { agentId: 'main', sessionId: session.id, session } }));
      return session;
    } finally {
      lease.dispose();
    }
  });
}

export function compactSession(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
  body: CompactSessionRequest,
): Promise<CompactSessionResponse> {
  return asKapOperation(async () => {
    const ack = await reloadOnStale(core.accessor, id, async () => {
      const agent = await resolveMainAgent(core, id);
      return agent.accessor.get(IAgentFullCompactionService).submitManual({
        ...(body.prompt_id === undefined ? {} : { promptId: body.prompt_id }),
        instruction: normalizeOptional(body.instruction),
      });
    });
    return { accepted_as: ack.acceptedAs, prompt_id: ack.promptId };
  });
}

/** Fails with SESSION_UNDO_UNAVAILABLE whose `details` is the protocol's `UndoUnavailableData`, or null. */
export async function undoSession(
  context: KapOperationContext,
  { session_id: id }: SessionParams,
  body: UndoSessionRequest,
): Promise<UndoSessionResponse> {
  const conversations = requireConversations(context);
  try {
    const removed = await reloadOnStale(
      context.core.accessor,
      id,
      async () => (await conversations.feed(id, body.agent_id ?? MAIN_AGENT_ID)).undo(body.turn_id),
      { retry: false },
    );
    return { removed_turn_ids: [...removed] };
  } catch (error) {
    if (isError2(error) && error.code === ErrorCodes.SESSION_UNDO_UNAVAILABLE) {
      throw new KapError(ErrorCode.SESSION_UNDO_UNAVAILABLE, error.message, undoUnavailableData(error.details));
    }
    throw toKapError(error);
  }
}

export function continueSession(
  context: KapOperationContext,
  { session_id: id }: SessionParams,
): Promise<SessionContinueResponse> {
  const { core } = context;
  const conversations = requireConversations(context);
  return asKapOperation(() =>
    reloadOnStale(core.accessor, id, async () => {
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
        createUserMessage(wrapSystemReminder(CONTINUE_INTERRUPTED_REMINDER), {
          origin: {
            kind: 'injection',
            variant: 'turn_continue',
            ...(finalState.ownerPromptId === undefined ? {} : { ownerPromptId: finalState.ownerPromptId }),
          } as PromptOrigin,
        }),
      ]);
      return { continued: true as const };
    }),
  );
}

export function startBtwSession(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
): Promise<StartBtwSessionResponse> {
  return asKapOperation(async () => {
    const session = await resumeSessionById(core.accessor, id);
    if (session === undefined) {
      throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${id} does not exist`);
    }
    const agent = await ensureMainAgent(session);
    const sessionModel = agent.accessor.get(IAgentLoopService).getModel();
    await core.accessor.get(IAuthSummaryService).ensureReady(sessionModel || undefined);
    const agentId = await session.accessor.get(ISessionBtwService).start();
    return { agent_id: agentId };
  });
}

/** Resolves to `undefined` when the caller abandoned the request before or while predicting. */
export function predictPrompt(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
  body: PredictPromptRequest,
  options: SessionCallOptions = {},
): Promise<PredictPromptResponse | undefined> {
  return asKapOperation(async () => {
    const service = loadedPromptPredictionService(core, id);
    if (service === undefined) return predictPromptResponseSchema.parse({ prediction: null });
    const abandoned = options.abandoned ?? (() => false);
    if (abandoned()) return undefined;
    const prediction = await service.predict({
      predictionId: body.prediction_id,
      ...(body.expected_turn_id === undefined ? {} : { expectedTurnId: body.expected_turn_id }),
    });
    return abandoned() ? undefined : predictPromptResponseSchema.parse({ prediction });
  });
}

export function cancelPromptPrediction(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
  body: CancelPromptPredictionRequest,
): Promise<CancelPromptPredictionResponse> {
  return asKapOperation(() => {
    const service = loadedPromptPredictionService(core, id);
    const cancelled = service?.cancel(body.prediction_id, body.reason) ?? false;
    return cancelPromptPredictionResponseSchema.parse({ cancelled });
  });
}

export function archiveSession(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
): Promise<ArchiveSessionResponse> {
  return asKapOperation(async () => {
    const summary = await core.accessor.get(ISessionManager).status(id);
    if (summary === undefined) {
      throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${id} does not exist`);
    }
    await setSessionArchived(core.accessor, id, true);
    return { archived: true };
  });
}

export function takeoverSession(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
  body: TakeoverSessionRequest,
  options: SessionTakeoverCallOptions = {},
): Promise<TakeoverSessionResponse> {
  return asKapOperation(async () => {
    const summary = await core.accessor.get(ISessionManager).status(id);
    if (summary === undefined) {
      throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${id} does not exist`);
    }
    const takeover = core.accessor.get(ISessionTakeoverService);
    const result = await takeover.takeover(id, {
      mode: body.mode,
      ...(body.request_id === undefined ? {} : { requestId: body.request_id }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return takeoverSessionResponseSchema.parse(toWireTakeoverResponse(result, takeover.sessionAccess(id).holder));
  });
}

export function deleteSession(
  { core, worktrees }: KapOperationContext,
  { session_id: id }: SessionParams,
  body: DeleteSessionRequest,
): Promise<DeleteSessionResponse> {
  return asKapOperation(async () => {
    await worktrees?.stopSetup(id);
    const directory =
      body.remove_worktree === true ? (await core.accessor.get(ISessionIndex).get(id))?.cwd : undefined;
    await core.accessor.get(ISessionManager).delete(id);
    const worktree =
      directory === undefined
        ? undefined
        : await worktrees?.inventory.removeAfterSessionDeletion(directory, body.delete_branch === true);
    return { deleted: true, worktree };
  });
}

export function reloadSession(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
): Promise<Session> {
  return asKapOperation(async () => {
    const live = getLiveSessionById(core.accessor, id);
    const indexEntry = live === undefined ? await core.accessor.get(ISessionIndex).get(id) : undefined;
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
      await reloadProgramForSession(core.accessor, id);
    } catch (error) {
      await reloadGuard?.restoreAfterFailure();
      throw error;
    }
    const handle = await reopenSessionById(core.accessor, id);
    if (handle === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${id} does not exist`);
    }
    const main = handle.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    if (main !== undefined) {
      await main.accessor.get(IAgentChangeNotifierService).notifyAllChanges();
      main.accessor.get(IAgentLoopService).flushReminders();
    }
    return toLiveWireSession(core, handle, sessionWorktreeWire);
  });
}

/**
 * Waits until the session reaches a stop point, the timeout passes, or the caller abandons the wait.
 * Resolves to `undefined` only when abandoned.
 */
export function waitForSession(
  context: KapOperationContext,
  { session_id: id }: SessionParams,
  body: WaitSessionRequest,
  options: SessionCallOptions = {},
): Promise<WaitSessionResponse | undefined> {
  const { core } = context;
  return asKapOperation(async () => {
    const timeoutMs = body.timeout_ms ?? DEFAULT_SESSION_WAIT_TIMEOUT_MS;
    let onStopPoint: () => void = () => {};
    const watchedSession = getLiveSessionById(core.accessor, id);
    const stopPoint =
      watchedSession === undefined ? undefined : watchSessionStopPoint(watchedSession, id, () => onStopPoint());
    try {
      const initial = await readWaitSnapshot(context, id, stopPoint);
      if (initial.settled) {
        await persistSessionWrites(initial.live);
        return {
          session: initial.session,
          pending_interactions: initial.pendingInteractions,
          timed_out: false,
        };
      }
      if (timeoutMs === 0 || initial.live === undefined) {
        return {
          session: initial.session,
          pending_interactions: initial.pendingInteractions,
          timed_out: initial.live !== undefined,
        };
      }

      const outcome = await new Promise<'settled' | 'timeout' | 'aborted'>((resolve) => {
        let done = false;
        const disposables: IDisposable[] = [];
        const finish = (result: 'settled' | 'timeout' | 'aborted'): void => {
          if (done) return;
          done = true;
          onStopPoint = () => {};
          for (const d of disposables.splice(0)) d.dispose();
          resolve(result);
        };

        const abandonment = options.onAbandon?.(() => finish('aborted'));
        if (abandonment !== undefined) disposables.push(abandonment);
        if (options.abandoned?.() === true) {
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

        if (stopPoint?.reached() ?? true) finish('settled');
      });

      if (outcome === 'aborted') return undefined;

      const after = await readWaitSnapshot(context, id, stopPoint);
      const settled = outcome === 'settled' || after.settled;
      if (settled) await persistSessionWrites(after.live);
      return {
        session: after.session,
        pending_interactions: after.pendingInteractions,
        timed_out: !settled,
      };
    } finally {
      stopPoint?.dispose();
    }
  });
}

export function updateSessionProfile(
  { core }: KapOperationContext,
  { session_id }: SessionParams,
  body: UpdateSessionProfileRequest,
): Promise<UpdateSessionProfileResponse> {
  return asKapOperation(async () => {
    const { agent_config, ...profileBody } = body;
    const fields = await writeSessionProfile(core, session_id, profileBody);
    if (agent_config !== undefined) {
      await applySessionAgentConfig(core, session_id, agent_config);
    }
    const session = toWireSession(
      fields,
      fields.root,
      resolveSessionFacts(core, fields.id),
      undefined,
      sessionWorktreeWire(fields.custom),
    );
    const main =
      agent_config !== undefined
        ? await resolveMainAgent(core, session_id)
        : await resolveExistingMainAgent(core, session_id);
    const agent = readAgentState(main, session.activity === 'turn');
    if (
      (typeof body.title === 'string' && body.title.trim().length > 0) ||
      (body.metadata !== undefined && Object.keys(body.metadata).length > 0)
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
    return { session, agent } as UpdateSessionProfileResponse;
  });
}

async function writeSessionProfile(
  core: Scope,
  sessionId: string,
  body: Pick<UpdateSessionProfileRequest, 'title' | 'metadata'>,
): Promise<SessionWireFields & { readonly root: string }> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  const metadata = session.accessor.get(ISessionMetadata);

  if (typeof body.title === 'string') {
    await metadata.setTitle(body.title);
  }

  if (body.metadata !== undefined && Object.keys(body.metadata).length > 0) {
    const stored = (await metadata.read()).custom;
    await metadata.update({
      custom: { ...customSessionMetadata(body.metadata), ...reservedSessionMetadata(stored) },
    });
  }

  const meta = await metadata.read();
  const ctx = session.accessor.get(ISessionContext);
  return {
    id: meta.id,
    projectId: ctx.workspaceId,
    workspaceRoot: await workspaceRootOf(core, ctx.workspaceId),
    environmentId: meta.environmentId,
    environmentCwd: meta.environmentCwd,
    root: metadata.effectiveCwd,
    title: meta.title,
    lastPrompt: meta.lastPrompt,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    archived: meta.archived,
    archivedAt: meta.archivedAt,
    custom: meta.custom,
  };
}

/** Fails with SESSION_TITLE_UNAVAILABLE when no title could be produced. */
export function generateSessionTitle(
  { core }: KapOperationContext,
  { session_id }: SessionParams,
  body: GenerateSessionTitleRequest,
): Promise<{ title: string }> {
  return asKapOperation(async () => {
    const handle = await resumeSessionById(core.accessor, session_id);
    if (handle === undefined) {
      throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} not found`);
    }
    const title = await handle.accessor
      .get(ISessionTitleService)
      .generateTitle({ force: body.force === true, source: body.source });
    if (title === undefined) {
      throw new KapError(
        ErrorCode.SESSION_TITLE_UNAVAILABLE,
        'session title generation is unavailable (no managed OAuth login, no prompt yet, or the backend request failed)',
      );
    }
    return { title };
  });
}

export async function listSessionWarnings(
  { core }: KapOperationContext,
  { session_id }: SessionParams,
): Promise<SessionWarningsResponse> {
  const session = await resumeSessionById(core.accessor, session_id);
  if (session === undefined) {
    throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
  }
  return asKapOperation(async () => {
    const agent = await ensureMainAgent(session);
    const loop = agent.accessor.get(IAgentLoopService);
    const warnings = sessionWarnings({
      agentsMd: loop.getAgentsMdWarning(),
      missingDirs: session.accessor.get(ISessionAdditionalDirs).missingWarning,
      managedFallbacks: loop.getManagedFallbackWarnings(),
    });
    return { warnings };
  });
}

/** Writes the session and its diagnostic logs as a zip archive to `target.outputPath`. */
export async function exportSession(
  { core }: KapOperationContext,
  { session_id }: SessionParams,
  body: ExportSessionRequest,
  target: SessionExportTarget,
): Promise<void> {
  try {
    await core.accessor.get(ISessionExportService).export(
      {
        sessionId: session_id,
        outputPath: target.outputPath,
        includeGlobalLog: true,
        includeDesktopLog: body.desktop === true,
        version: target.hostVersion,
        desktopVersion: body.desktop === true ? target.hostVersion : undefined,
      },
      {
        webLog: body.web_log,
        signal: target.signal,
      },
    );
  } catch (error) {
    if (isError2(error) && error.code === ErrorCodes.SESSION_NOT_FOUND) {
      throw new KapError(ErrorCode.SESSION_NOT_FOUND, error.message);
    }
    throw error;
  }
}

/**
 * `evaluate` answers whether a rating may be shown for the given turn; the other requests record
 * what happened to a shown rating and resolve to null.
 */
export async function rateSession(
  context: KapOperationContext,
  { session_id }: SessionParams,
  request: SessionRatingRequest,
  rating: SessionRatingPort,
): Promise<SessionRatingResult | null> {
  if (request.op === 'evaluate') {
    const turns = await requireConversations(context).mainTurns(session_id);
    const latest = turns?.findLast((turn) => turn.kind === 'agent');
    const completed = latest?.turn_id === request.turn_id && latest.status === 'ended';
    if (completed) await rating.whenReady(session_id);
    const offer = completed ? rating.evaluate(session_id) : undefined;
    return {
      appearance: offer === undefined ? null : { id: offer.appearanceId, survey: offer.survey },
    };
  }
  rating.report(
    session_id,
    request.op === 'respond'
      ? { type: 'respond', appearanceId: request.appearance_id, response: request.response }
      : { type: request.op, appearanceId: request.appearance_id },
  );
  return null;
}

/** Closes a side-channel (btw) agent. */
export function closeSessionAgent(
  { core }: KapOperationContext,
  { session_id, agent_id }: AgentParams,
): Promise<{ closed: true }> {
  return asKapOperation(async () => {
    await reloadOnStale(core.accessor, session_id, async () => {
      const session = await resumeSessionById(core.accessor, session_id);
      if (session === undefined) {
        throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
      }
      await session.accessor.get(ISessionBtwService).close(agent_id);
    });
    return { closed: true as const };
  });
}

async function readWaitSnapshot(
  { core }: KapOperationContext,
  id: string,
  stopPoint: SessionStopPoint | undefined,
): Promise<{
  session: Session;
  pendingInteractions: PendingInteraction[];
  settled: boolean;
  live: ISessionScopeHandle | undefined;
}> {
  const live = getLiveSessionById(core.accessor, id);
  let baseSession: Session;
  if (live !== undefined) {
    baseSession = await toLiveWireSession(core, live, sessionWorktreeWire);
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
      undefined,
      sessionWorktreeWire(summary.custom),
    );
  }
  const pendingInteractions = listPendingInteractions(id);
  const session: Session = {
    ...baseSession,
    pending_interaction: pendingInteractions.some((item) => item.kind === 'approval')
      ? 'approval'
      : (pendingInteractions[0]?.kind ?? 'none'),
  };
  const settled = stopPoint?.reached(pendingInteractions) ?? true;
  return { session, pendingInteractions, settled, live };
}

async function persistSessionWrites(live: ISessionScopeHandle | undefined): Promise<void> {
  if (live === undefined) return;
  const agents = live.accessor.get(IAgentLifecycleService);
  for (const agent of agents.list()) {
    await agents.handleOf(agent.agentId)?.accessor.get(IWireService).flush();
  }
  await drainSessionMetadataWrites();
}

function loadedPromptPredictionService(core: Scope, id: string): ISessionPromptPredictionService | undefined {
  const session = getLiveSessionById(core.accessor, id);
  return session?.accessor.get(ISessionPromptPredictionService);
}

async function resolveMainAgent(core: Scope, sessionId: string): Promise<IAgentScopeHandle> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  return ensureMainAgent(session);
}

async function resolveExistingMainAgent(core: Scope, sessionId: string): Promise<IAgentScopeHandle | undefined> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  return getOrRestoreAgent(session, MAIN_AGENT_ID);
}

function requireConversations(context: KapOperationContext): ConversationService {
  if (context.conversations === undefined) {
    throw new Error('this operation needs the conversation service in its context');
  }
  return context.conversations;
}

function reservedSessionMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([key]) => RESERVED_SESSION_METADATA_KEYS.has(key)),
  );
}

function undoUnavailableData(details: Readonly<Record<string, unknown>> | undefined): UndoUnavailableData | null {
  if (details === undefined) return null;
  return undoUnavailableDataSchema.parse({
    reason: details['reason'],
    requested_count: details['requestedCount'],
    undoable_count: details['undoableCount'],
    requestedCount: details['requestedCount'],
    undoableCount: details['undoableCount'],
  });
}

function normalizeOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
