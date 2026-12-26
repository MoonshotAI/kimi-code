import type { ServicesAccessor } from '#/_base/di/instantiation';
import { isProjectChat, isVisibleToClient, listedVisibility, type VisibilityClientKind } from '#/app/clientKind/clientKind';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { mapBatchOrdered } from './internal/batch';
import { withColdSessionMeta } from './internal/coldSessionMeta';

type SessionImportItemResult =
  | { ok: true; visibility: readonly VisibilityClientKind[] | undefined }
  | { ok: false; reason: 'not_found' | 'error'; message: string };

export type SessionImportBatchItemOutcome = SessionImportItemResult & { id: string };

function notFound(sessionId: string): SessionImportItemResult {
  return { ok: false, reason: 'not_found', message: `session ${sessionId} does not exist` };
}

async function importSession(
  accessor: ServicesAccessor,
  sessionId: string,
  target: VisibilityClientKind,
): Promise<SessionImportItemResult> {
  const manager = accessor.get(ISessionManager);
  await manager.whenResumeSettled(sessionId).catch(() => undefined);
  return manager.withLifecycleSerialization(sessionId, async () => {
    const summary = await accessor.get(ISessionIndex).get(sessionId);
    if (summary === undefined) return notFound(sessionId);
    if (isProjectChat(summary) || isVisibleToClient(summary.visibility, target)) {
      return { ok: true as const, visibility: listedVisibility(summary) };
    }

    await accessor.get(IProjectService).addVisibleClients(summary.projectId, [target]);

    const live = getLiveSessionById(accessor, sessionId);
    if (live !== undefined) {
      const metadata = live.accessor.get(ISessionMetadata);
      const widened = await metadata.addVisibleClients([target]);
      return { ok: true as const, visibility: widened ?? (await metadata.read()).visibility };
    }

    const updated = await withColdSessionMeta(accessor, sessionId, async ({ persisted, write }) => {
      if (persisted.visibility === undefined || persisted.visibility.includes(target)) {
        return { visibility: persisted.visibility };
      }
      const visibility = [...persisted.visibility, target];
      await write({ ...persisted, visibility });
      return { visibility };
    });
    if (updated === undefined) return notFound(sessionId);
    return { ok: true as const, visibility: updated.visibility };
  });
}

export async function importSessionsBatch(
  accessor: ServicesAccessor,
  ids: readonly string[],
  target: VisibilityClientKind,
): Promise<SessionImportBatchItemOutcome[]> {
  return mapBatchOrdered(ids, async (id): Promise<SessionImportBatchItemOutcome> => {
    try {
      const outcome = await importSession(accessor, id, target);
      return { id, ...outcome };
    } catch (error) {
      return {
        id,
        ok: false,
        reason: 'error',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });
}
