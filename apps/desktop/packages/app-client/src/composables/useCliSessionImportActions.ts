import type { AppImportableSession, BatchSessionResponse } from '@moonshot-ai/app-core/api';

import { cliSessionImportStore } from '../stores/cliSessionImport';
import { sessionListStore } from '../stores/sessionList';

export function useCliSessionImportActions() {
  const store = cliSessionImportStore();

  async function importSessions(sessions: readonly AppImportableSession[]): Promise<BatchSessionResponse> {
    const result = await store.importSessions(sessions.map((session) => session.id));
    const succeededIds = new Set(result.results.filter((item) => item.ok).map((item) => item.id));
    const workspaceIds = new Set(
      sessions.filter((session) => succeededIds.has(session.id)).map((session) => session.workspaceId),
    );
    await Promise.all([...workspaceIds].map((id) => sessionListStore().loadFirstWorkspacePage(id)));
    return result;
  }

  return { importSessions };
}
