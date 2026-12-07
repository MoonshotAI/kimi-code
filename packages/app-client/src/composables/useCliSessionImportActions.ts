import type { AppSession, BatchSessionResponse } from '@moonshot-ai/app-core/api';

import { getClientApi } from '../client/api';
import { cliSessionImportStore } from '../stores/cliSessionImport';
import { sessionsStore } from '../stores/sessions';
import { useWorkspaceLoader } from './useWorkspaceLoader';

export function useCliSessionImportActions() {
  const store = cliSessionImportStore();

  async function importSessions(ids: string[]): Promise<BatchSessionResponse> {
    const result = await store.importSessions(ids);
    const succeededIds = result.results.filter((item) => item.ok).map((item) => item.id);
    if (succeededIds.length === 0) return result;

    const fetched = await Promise.all(
      succeededIds.map((id) => getClientApi().getSession(id).catch(() => undefined)),
    );
    const imported = fetched.filter(
      (session): session is AppSession => session !== undefined && !session.archived,
    );
    for (const session of imported) sessionsStore().upsertSessionSorted(session);
    await useWorkspaceLoader().listUnseenWorkspaces(imported);
    return result;
  }

  return { importSessions };
}
