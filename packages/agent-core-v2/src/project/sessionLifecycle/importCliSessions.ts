import type { ServicesAccessor } from '#/_base/di/instantiation';
import { isVisibleToClient, type VisibilityClientKind } from '#/app/clientKind/clientKind';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex, PARENT_SESSION_ID_KEY } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { mapBatchOrdered } from './internal/batch';
import { withColdSessionMeta } from './internal/coldSessionMeta';

type SessionImportItemResult =
  | { ok: true; visibility: readonly VisibilityClientKind[] | undefined }
  | { ok: false; reason: 'not_found' | 'not_importable' | 'error'; message: string };

export type SessionImportBatchItemOutcome = SessionImportItemResult & { id: string };

async function importCliSession(
  accessor: ServicesAccessor,
  sessionId: string,
): Promise<SessionImportItemResult> {
  const manager = accessor.get(ISessionManager);
  await manager.whenResumeSettled(sessionId).catch(() => undefined);
  return manager.withLifecycleSerialization(sessionId, async () => {
    const summary = await accessor.get(ISessionIndex).get(sessionId);
    if (summary === undefined) {
      return { ok: false as const, reason: 'not_found' as const, message: `session ${sessionId} does not exist` };
    }
    if (summary.clientKind !== 'cli' || summary.custom?.[PARENT_SESSION_ID_KEY] !== undefined) {
      return {
        ok: false as const,
        reason: 'not_importable' as const,
        message: `session ${sessionId} is not an importable CLI session`,
      };
    }
    if (isVisibleToClient(summary.visibility, 'desktop')) {
      return { ok: true as const, visibility: summary.visibility };
    }

    await accessor.get(IProjectService).addVisibleClients(summary.workspaceId, ['desktop']);

    const live = getLiveSessionById(accessor, sessionId);
    if (live !== undefined) {
      const metadata = live.accessor.get(ISessionMetadata);
      const widened = await metadata.addVisibleClients(['desktop']);
      return { ok: true as const, visibility: widened ?? (await metadata.read()).visibility };
    }

    const visibility = await withColdSessionMeta(accessor, sessionId, async ({ persisted, write }) => {
      if (persisted.visibility === undefined || persisted.visibility.includes('desktop')) {
        return persisted.visibility;
      }
      const next = [...persisted.visibility, 'desktop'] as const;
      await write({ ...persisted, visibility: next });
      return next;
    });
    if (visibility === undefined) {
      return { ok: false as const, reason: 'not_found' as const, message: `session ${sessionId} does not exist` };
    }
    return { ok: true as const, visibility };
  });
}

export async function importCliSessionsBatch(
  accessor: ServicesAccessor,
  ids: readonly string[],
): Promise<SessionImportBatchItemOutcome[]> {
  return mapBatchOrdered(ids, async (id): Promise<SessionImportBatchItemOutcome> => {
    try {
      const outcome = await importCliSession(accessor, id);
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
