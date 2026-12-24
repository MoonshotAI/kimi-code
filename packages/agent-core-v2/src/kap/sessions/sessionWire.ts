import type { ISessionScopeHandle, Scope } from '#/_base/di/scope';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { ISessionTakeoverService } from '#/app/sessionTakeover/sessionTakeover';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { sessionWorkDir } from '#/session/workspaceContext/workspaceRoots';

import type { Session, SessionGit, SessionPendingInteraction } from '../protocol/session';
import type { SessionWorktree } from '../protocol/worktree';
import { toWireLockHolder } from './sessionLockWire';
import { SESSION_WORKTREE_METADATA_KEY } from './sessionMetadata';
import { workspaceRootOf } from './workspaceVisibility';

export type SessionWorktreeWire = (custom: Record<string, unknown> | undefined) => SessionWorktree | undefined;

export interface SessionWorktreeFacts {
  readonly wire: SessionWorktreeWire;
  refreshFacts(
    sessions: readonly { readonly id: string; readonly custom?: Record<string, unknown> }[],
  ): Promise<void>;
}

export interface SessionWireFields extends Omit<SessionSummary, 'cwd'> {
  readonly workspaceRoot?: string;
}

export async function sessionCwd(core: Scope, summary: SessionSummary): Promise<string | undefined> {
  const workspace = await core.accessor.get(IProjectService).get(summary.projectId);
  return sessionWorkDir(summary, workspace?.root);
}

export function toWireSession(
  fields: SessionWireFields,
  cwd: string,
  facts: SessionFacts,
  git?: SessionGit,
  worktree?: SessionWorktree,
): Session {
  const lastTurnReason =
    facts.lastTurnReason ?? (facts.live === false ? fields.lastTurnReason : undefined);
  const lastTurnOutcome =
    lastTurnReason === 'cancelled' ? 'interrupted' : lastTurnReason;
  const activity = facts.mainTurnActive ? 'turn' : facts.busy ? 'background' : 'idle';
  return {
    id: fields.id,
    workspace_id: fields.projectId,
    workspace_root: fields.workspaceRoot,
    cwd,
    title: fields.title ?? '',
    created_at: new Date(fields.createdAt).toISOString(),
    updated_at: new Date(fields.updatedAt).toISOString(),
    archived_at:
      fields.archivedAt === undefined ? undefined : new Date(fields.archivedAt).toISOString(),
    activity,
    pending_interaction: facts.pendingInteraction,
    last_turn_outcome: lastTurnOutcome,
    archived: fields.archived,
    last_prompt: fields.lastPrompt,
    metadata: buildWireMetadata(fields.custom),
    git,
    worktree,
    client_kind: fields.clientKind,
    visibility: fields.visibility === undefined ? undefined : [...fields.visibility],
  };
}

export async function readWireSession(
  core: Scope,
  sessionId: string,
  worktrees?: SessionWorktreeFacts,
): Promise<Session | undefined> {
  const summary = await core.accessor.get(ISessionIndex).get(sessionId);
  if (summary === undefined) return undefined;
  const cwd = await sessionCwd(core, summary);
  if (cwd === undefined) return undefined;
  await worktrees?.refreshFacts([summary]);
  const workspaceRoot = await workspaceRootOf(core, summary.projectId);
  return toWireSession(
    { ...summary, workspaceRoot },
    cwd,
    resolveSessionFacts(core, sessionId),
    undefined,
    worktrees?.wire(summary.custom),
  );
}

export async function toLiveWireSession(
  core: Scope,
  session: ISessionScopeHandle,
  worktree?: SessionWorktreeWire,
): Promise<Session> {
  const metadata = session.accessor.get(ISessionMetadata);
  const meta = await metadata.read();
  const { workspaceId } = session.accessor.get(ISessionContext);
  const workspaceRoot = await workspaceRootOf(core, workspaceId);
  return {
    ...toWireSession(
      { ...meta, projectId: workspaceId, workspaceRoot },
      metadata.effectiveCwd,
      resolveSessionFacts(core, meta.id),
      undefined,
      worktree?.(meta.custom),
    ),
    session_access: sessionAccessWire(core, meta.id),
  };
}

export function sessionAccessWire(core: Scope, sessionId: string) {
  const access = core.accessor.get(ISessionTakeoverService).sessionAccess(sessionId);
  const holder = toWireLockHolder(access.holder);
  return {
    writable: access.writable,
    ...(holder === undefined ? {} : { holder }),
  };
}

export interface SessionFacts {
  readonly busy: boolean;
  readonly mainTurnActive: boolean;
  readonly pendingInteraction: SessionPendingInteraction;
  readonly lastTurnReason?: 'completed' | 'cancelled' | 'failed';
  readonly live?: boolean;
}

export const CLOSED_SESSION_FACTS: SessionFacts = {
  busy: false,
  mainTurnActive: false,
  pendingInteraction: 'none',
  live: false,
};

export function resolveSessionFacts(core: Scope, sessionId: string): SessionFacts {
  const handle = getLiveSessionById(core.accessor, sessionId);
  if (handle === undefined) return CLOSED_SESSION_FACTS;
  return {
    ...handle.accessor.get(ISessionActivityView).state(),
    live: true,
  };
}

function buildWireMetadata(
  custom: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (custom === undefined) return undefined;
  const {
    goal: _goal,
    [SESSION_WORKTREE_METADATA_KEY]: _worktree,
    ...rest
  } = custom as { goal?: unknown; [key: string]: unknown };
  return Object.keys(rest).length === 0 ? undefined : rest;
}
