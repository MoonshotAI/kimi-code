import type { ServicesAccessor } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager, type ISessionManager as SessionManager } from '#/app/sessionManager/sessionManager';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes, isError2 } from '#/errors';
import { ISessionLockService, type SessionLockLease } from '#/persistence/interface/sessionLock';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import type { ResumeSessionOptions } from '#/project/sessionLifecycle/sessionLifecycle';
import { IProjectInstanceManager, type ProjectInstanceLease } from '#/project/projectInstance/projectInstanceManager';

import { unlessProjectGone } from './sessionProject';

export async function programForSession(
  accessor: ServicesAccessor,
  sessionId: string,
): Promise<ProjectInstanceLease | undefined> {
  const live = accessor.get(ISessionManager).get(sessionId)?.accessor.get(ISessionContext);
  const session = live ?? (await accessor.get(ISessionIndex).get(sessionId));
  if (session === undefined) return undefined;
  return unlessProjectGone(accessor.get(IProjectInstanceManager).acquire({
    workspaceId: 'workspaceId' in session ? session.workspaceId : session.projectId,
    reviveFrom: session.cwd,
  }));
}

export async function reloadProgramForSession(accessor: ServicesAccessor, sessionId: string): Promise<void> {
  const live = accessor.get(ISessionManager).get(sessionId);
  const summary = live === undefined ? await accessor.get(ISessionIndex).get(sessionId) : undefined;
  const session = live?.accessor.get(ISessionContext) ?? summary;
  if (session === undefined) return;
  const binding = live?.accessor.get(ISessionWorkdir) ?? { environmentId: summary?.environmentId, cwd: summary?.environmentCwd };
  await accessor.get(IProjectInstanceManager).get('workspaceId' in session ? session.workspaceId : session.projectId)?.program.reload(binding, session.cwd);
}

export async function resumeSessionById(
  accessor: ServicesAccessor,
  sessionId: string,
  opts?: ResumeSessionOptions,
): Promise<ISessionScopeHandle | undefined> {
  try {
    return await accessor.get(ISessionManager).resume(sessionId, opts);
  } catch (error) {
    accessor
      .get(ITelemetryService)
      .withContext({ session_id: sessionId })
      .track2('session_load_failed', {
        reason: isError2(error) ? error.code : error instanceof Error ? error.name : 'unknown',
      });
    throw error;
  }
}

export function getLiveSessionById(
  accessor: ServicesAccessor,
  sessionId: string,
): ISessionScopeHandle | undefined {
  return accessor.get(ISessionManager).get(sessionId);
}

export async function closeSessionById(
  accessor: ServicesAccessor,
  sessionId: string,
): Promise<void> {
  await accessor.get(ISessionManager).close(sessionId);
}

function leaseUnlessOccupied(locks: ISessionLockService, sessionId: string): SessionLockLease | undefined {
  try {
    return locks.lease(sessionId);
  } catch (error) {
    if (isError2(error) && error.code === ErrorCodes.SESSION_OCCUPIED) return undefined;
    throw error;
  }
}

export async function reopenSessionById(
  accessor: ServicesAccessor,
  sessionId: string,
  options?: { readonly claimLock?: boolean },
): Promise<ISessionScopeHandle | undefined> {
  const locks = accessor.get(ISessionLockService);
  const lease = options?.claimLock === true
    ? leaseUnlessOccupied(locks, sessionId)
    : locks.held(sessionId)
      ? locks.lease(sessionId)
      : undefined;
  try {
    await accessor.get(ISessionManager).close(sessionId, { keepLeftovers: true });
    const session = await resumeSessionById(accessor, sessionId);
    if (lease !== undefined && session !== undefined) locks.hold(sessionId);
    return session;
  } finally {
    lease?.release();
  }
}

export interface StaleReloadOptions {
  readonly retry?: boolean;
  readonly onReloaded?: (session: ISessionScopeHandle) => Promise<void>;
}

export async function reloadOnStale<T>(
  accessor: ServicesAccessor,
  sessionId: string,
  run: () => Promise<T>,
  options?: StaleReloadOptions,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isError2(error) || error.code !== ErrorCodes.SESSION_STALE) throw error;
    const session = await reopenSessionById(accessor, sessionId, { claimLock: options?.retry !== false });
    if (session === undefined) throw error;
    await options?.onReloaded?.(session);
    if (options?.retry === false) throw error;
  }
  return run();
}

type SessionLifecycleEvents = Required<
  Pick<SessionManager, 'onDidCloseSession' | 'onDidArchiveSession'>
>;

export function followSessionLifecycles(
  accessor: ServicesAccessor,
  follow: (service: SessionLifecycleEvents) => IDisposable,
): IDisposable {
  const manager = accessor.get(ISessionManager);
  if (manager.onDidCloseSession === undefined || manager.onDidArchiveSession === undefined) {
    return { dispose: () => {} };
  }
  return follow(manager as SessionLifecycleEvents);
}
