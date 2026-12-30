import type { ServicesAccessor } from '#/_base/di/instantiation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { storedVisibility } from '#/app/clientKind/clientKind';
import { IProjectService } from '#/app/project/project';
import { logSessionVisibility } from '#/app/project/sessionVisibility';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import {
  ISessionMetadata,
  type SessionMeta,
  type SessionMetaPatch,
} from '#/session/sessionMetadata/sessionMetadata';
import { normalizeSessionDirs } from '#/session/workspaceContext/workspaceRoots';

import { projectPersistenceScope, sessionDirOf } from './internal/addressing';
import { withColdSessionMeta } from './internal/coldSessionMeta';

export type SessionMetadataPatcher = (meta: SessionMeta) => SessionMetaPatch | undefined;

export async function patchSessionMetadata(
  accessor: ServicesAccessor,
  sessionId: string,
  patcher: SessionMetadataPatcher,
): Promise<SessionMeta | undefined> {
  const manager = accessor.get(ISessionManager);
  await manager.whenResumeSettled(sessionId).catch(() => undefined);
  return manager.withLifecycleSerialization(sessionId, async () => {
    const live = getLiveSessionById(accessor, sessionId);
    if (live === undefined) return patchColdSessionMetadata(accessor, sessionId, patcher);
    const metadata = live.accessor.get(ISessionMetadata);
    const patch = patcher(await metadata.read());
    if (patch !== undefined) await metadata.update(patch, { touchUpdatedAt: false });
    return metadata.read();
  });
}

async function patchColdSessionMetadata(
  accessor: ServicesAccessor,
  sessionId: string,
  patcher: SessionMetadataPatcher,
): Promise<SessionMeta | undefined> {
  return withColdSessionMeta(accessor, sessionId, async ({ summary, persisted, write }) => {
    const patch = patcher(persisted);
    if (patch === undefined) return persisted;
    const patched: SessionMeta = { ...persisted, ...patch };
    const nextMeta = normalizeSessionDirs({ ...patched, visibility: storedVisibility(patched, persisted) });
    await write(nextMeta);
    if (persisted.kimiProjectId !== undefined && nextMeta.kimiProjectId === undefined) {
      const projects = accessor.get(IProjectService);
      await projects.addVisibleClients(summary.projectId, nextMeta.visibility);
      await logSessionVisibility(projects, accessor.get(IAppendLogStore), summary.projectId, {
        sessionId,
        sessionDir: sessionDirOf(
          accessor.get(IBootstrapService).homeDir,
          projectPersistenceScope(accessor.get(IBootstrapService).scope('sessions'), summary.projectId),
          sessionId,
        ),
        workDir: nextMeta.cwd ?? summary.cwd ?? '',
        clientKind: nextMeta.clientKind,
        visibility: nextMeta.visibility,
      });
    }
    return nextMeta;
  });
}
