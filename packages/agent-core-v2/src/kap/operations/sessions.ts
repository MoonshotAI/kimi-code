import type { IAgentScopeHandle, Scope } from '#/_base/di/scope';
import { sameDir } from '#/_base/utils/workdir-slug';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { ClientKind } from '#/app/clientKind/clientKind';
import { IEventService } from '#/app/event/event';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { collectDetachedTaskRefs } from '#/features/task/agent/detachedTasks';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import {
  legacySessionMetaScopeOf,
  projectPersistenceScope,
  sessionScopeOf,
} from '#/project/sessionLifecycle/internal/addressing';
import { SessionCreated } from '#/project/sessionLifecycle/sessionLifecycleEvents';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';

import { asKapOperation } from '../errors/engineErrors';
import { KapError } from '../errors/kapError';
import { ensureMainAgent, MAIN_AGENT_ID } from '../mainAgent';
import { ErrorCode } from '../protocol/error-codes';
import type { CancelSessionRequest, SessionCancelResponse } from '../protocol/rest-session';
import type { Session, SessionCreate } from '../protocol/session';
import { customSessionMetadata } from '../sessions/sessionMetadata';
import { readWireSession, sessionAccessWire, toLiveWireSession } from '../sessions/sessionWire';
import { sessionWorktreeFacts } from '../worktrees/sessionWorktreeFacts';
import type { PlannedWorktreeSetup } from '../worktrees/sessionWorktreeService';
import { sessionWorktreeWire, withStoredSessionWorktree } from '../worktrees/sessionWorktreeState';
import type { KapOperationContext } from './context';
import { applyAgentConfigToSession, creationMainAgentBinding } from './sessionAgentConfig';

export interface SessionCreateOptions {
  readonly clientKind?: ClientKind;
}

export interface SessionCreateTarget {
  readonly workDir: string;
  readonly workspaceId: string | undefined;
}

interface SessionParams {
  readonly session_id: string;
}

interface ValidationDetail {
  readonly path: string;
  readonly message: string;
}

interface RequestedWorkspaceRoot {
  readonly path: string;
  readonly value: string;
}

export async function createSession(
  context: KapOperationContext,
  body: SessionCreate,
  options: SessionCreateOptions = {},
): Promise<Session> {
  return createSessionAt(context, await resolveSessionCreateTarget(context, body), body, options);
}

export async function resolveSessionCreateTarget(
  { core }: KapOperationContext,
  body: SessionCreate,
): Promise<SessionCreateTarget> {
  const requestedRoots = requestedWorkspaceRoots(body);
  const requestedRoot = requestedRoots.at(-1);
  const conflictingRoot = requestedRoots.find(
    (root) => requestedRoot !== undefined && !sameDir(root.value, requestedRoot.value),
  );
  if (requestedRoot !== undefined && conflictingRoot !== undefined) {
    throw validationFailed([
      {
        path: conflictingRoot.path,
        message: `${conflictingRoot.path} (${conflictingRoot.value}) must equal ${requestedRoot.path} (${requestedRoot.value})`,
      },
    ]);
  }
  const rootPath = requestedRoots[0]?.path ?? 'workspace_root';
  const workspaceId = body.workspace_id;

  const registry = core.accessor.get(IProjectService);
  let workDir: string;
  if (workspaceId !== undefined) {
    const workspace = await registry.get(workspaceId);
    if (workspace === undefined) {
      throw new KapError(ErrorCode.WORKSPACE_NOT_FOUND, `workspace ${workspaceId} does not exist`);
    }
    if (
      requestedRoot !== undefined &&
      !sameDir(requestedRoot.value, workspace.root) &&
      !(await isDirectory(core, requestedRoot.value))
    ) {
      throw validationFailed([
        { path: rootPath, message: `${rootPath} (${requestedRoot.value}) is not an existing directory` },
      ]);
    }
    if (requestedRoot !== undefined && !(await registry.acceptsWorkDir(workspace, requestedRoot.value))) {
      throw validationFailed([
        {
          path: rootPath,
          message: `${rootPath} (${requestedRoot.value}) must equal workspace root (${workspace.root}), or be inside it or its counterpart in another checkout of the same git repository`,
        },
      ]);
    }
    workDir = requestedRoot?.value ?? workspace.root;
  } else if (requestedRoot !== undefined) {
    workDir = requestedRoot.value;
  } else {
    throw validationFailed([{ path: rootPath, message: 'either workspace_id or workspace_root is required' }]);
  }
  return { workDir, workspaceId };
}

export function createSessionAt(
  { core, worktrees }: KapOperationContext,
  { workDir, workspaceId }: SessionCreateTarget,
  body: SessionCreate,
  options: SessionCreateOptions = {},
): Promise<Session> {
  return asKapOperation(async () => {
    const registry = core.accessor.get(IProjectService);
    const touched = workspaceId === undefined ? undefined : await registry.touch(workspaceId);
    const callerKind = options.clientKind;
    const clientKind = body.hidden === true ? 'acp' : callerKind;
    let planned: PlannedWorktreeSetup | undefined;
    if (body.worktree !== undefined) {
      if (worktrees === undefined) {
        throw new KapError(ErrorCode.WORKTREE_UNSUPPORTED, 'worktrees are not available here');
      }
      planned = await worktrees.planCreate(
        touched ?? (await registry.resolveImplicit(workDir, callerKind)),
        body.worktree,
      );
    }
    const clientCustom = customSessionMetadata(body.metadata);
    const custom =
      planned === undefined ? clientCustom : withStoredSessionWorktree(clientCustom, planned.stored);
    const agentConfig = body.agent_config ?? {};
    const mainAgentBinding = await creationMainAgentBinding(core, agentConfig);
    const {
      profile: _profile,
      model: _model,
      thinking: _thinking,
      tools,
      ...settings
    } = agentConfig;
    const appliesSettings = Object.keys(settings).some((key) => key !== 'tower_base');
    const handle = await core.accessor.get(ISessionManager).create({
      workspaceId: planned?.workspaceId ?? workspaceId,
      workDir,
      environmentId: LOCAL_ENVIRONMENT_ID,
      mainAgentBinding,
      clientKind,
      prepare: async (session) => {
        if (Object.keys(custom).length > 0) {
          await session.accessor.get(ISessionMetadata).update({ custom });
        }
        if (appliesSettings) await applyAgentConfigToSession(session, settings);
        if (tools === 'none') {
          const agent = await ensureMainAgent(session);
          agent.accessor.get(IAgentLoopService).update({ activeToolNames: [] });
        }
      },
    });
    if (typeof body.title === 'string') {
      await handle.accessor.get(ISessionMetadata).update(
        { title: body.title, titleKind: 'custom' },
        { touchUpdatedAt: false },
      );
    }
    const session = await toLiveWireSession(core, handle, sessionWorktreeWire);
    core.accessor.get(IEventService).publish(
      new SessionCreated({ payload: { agentId: 'main', sessionId: session.id, session } }),
    );
    if (planned !== undefined) worktrees?.start(session.id, planned);
    return session;
  });
}

export async function hasSession({ core }: KapOperationContext, { session_id }: SessionParams): Promise<boolean> {
  return (await core.accessor.get(ISessionIndex).get(session_id)) !== undefined;
}

export async function getSession(
  { core, worktrees }: KapOperationContext,
  { session_id }: SessionParams,
): Promise<Session> {
  const summary = await core.accessor.get(ISessionIndex).get(session_id);
  if (summary === undefined) {
    throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
  }
  const session = await readWireSession(core, session_id, sessionWorktreeFacts(worktrees));
  if (session === undefined) {
    throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} has no recoverable cwd`);
  }
  return { ...session, session_access: session.session_access ?? sessionAccessWire(core, session_id) };
}

export function restoreSession(
  { core }: KapOperationContext,
  { session_id }: SessionParams,
): Promise<Session> {
  return asKapOperation(async () => {
    const restored = await core.accessor.get(ISessionManager).restore(session_id);
    if (restored === undefined) {
      throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
    }
    return toLiveWireSession(core, restored, sessionWorktreeWire);
  });
}

export function cancelSession(
  { core }: KapOperationContext,
  { session_id: id }: SessionParams,
  body: CancelSessionRequest,
): Promise<SessionCancelResponse> {
  return asKapOperation(async () => {
    const targetAgentId = body.agent_id ?? MAIN_AGENT_ID;
    let live = getLiveSessionById(core.accessor, id);
    if (live === undefined) {
      await core
        .accessor.get(ISessionManager)
        .whenResumeSettled(id)
        .catch(() => undefined);
      live = getLiveSessionById(core.accessor, id);
    }
    if (live === undefined) {
      const summary = await core.accessor.get(ISessionIndex).get(id);
      if (summary === undefined) {
        throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${id} does not exist`);
      }
      if (targetAgentId !== MAIN_AGENT_ID) {
        const docs = core.accessor.get(IAtomicDocumentStore);
        const metaScope = sessionScopeOf(
          projectPersistenceScope(
            core.accessor.get(IBootstrapService).scope('sessions'),
            summary.projectId,
          ),
          id,
        );
        const raw =
          (await docs.get<SessionMeta>(metaScope, 'state.json')) ??
          (await docs.get<SessionMeta>(legacySessionMetaScopeOf(metaScope), 'state.json'));
        if (raw?.agents?.[targetAgentId] === undefined) {
          throw agentNotFound(targetAgentId);
        }
      }
      return { cancelled: false };
    }

    const lifecycle = live.accessor.get(IAgentLifecycleService);
    let agent = lifecycle.handleOf(targetAgentId);
    if (agent === undefined) {
      await lifecycle.whenCreateSettled?.(targetAgentId);
      agent = lifecycle.handleOf(targetAgentId);
    }
    if (targetAgentId !== MAIN_AGENT_ID && agent === undefined) {
      const persisted = (await live.accessor.get(ISessionMetadata).read()).agents?.[targetAgentId];
      if (persisted === undefined) {
        throw agentNotFound(targetAgentId);
      }
      return { cancelled: false };
    }

    let cancelled = agent !== undefined ? agent.accessor.get(IAgentLoopService).cancel() : false;
    if (body.include_background === true) {
      const handles: IAgentScopeHandle[] = [];
      if (body.agent_id !== undefined) {
        if (agent !== undefined) handles.push(agent);
      } else {
        await lifecycle.whenCreateSettled?.();
        for (const entry of lifecycle.list()) {
          const handle = lifecycle.handleOf(entry.agentId);
          if (handle !== undefined) handles.push(handle);
        }
      }
      for (const ref of collectDetachedTaskRefs(handles)) {
        await ref.service.stopByUser(ref.task.taskId);
        cancelled = true;
      }
    }
    return { cancelled };
  });
}

function agentNotFound(agentId: string): KapError {
  return new KapError(ErrorCode.SESSION_NOT_FOUND, `agent ${agentId} does not exist`);
}

function validationFailed(details: ValidationDetail[]): KapError {
  const first = details[0];
  const message =
    first === undefined
      ? 'validation failed'
      : first.path === ''
        ? first.message
        : `${first.path}: ${first.message}`;
  return new KapError(ErrorCode.VALIDATION_FAILED, message, details);
}

function requestedWorkspaceRoots(body: SessionCreate): RequestedWorkspaceRoot[] {
  const metadataCwd = body.metadata?.cwd;
  return [
    { path: 'cwd', value: body.cwd },
    { path: 'metadata.cwd', value: typeof metadataCwd === 'string' ? metadataCwd : undefined },
    { path: 'workspace_root', value: body.workspace_root },
  ].filter((root): root is RequestedWorkspaceRoot => root.value !== undefined);
}

async function isDirectory(core: Scope, path: string): Promise<boolean> {
  try {
    return (await core.accessor.get(IHostFileSystem).stat(path)).isDirectory;
  } catch {
    return false;
  }
}
