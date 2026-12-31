import type { AppSession } from '../../core/api';
import { getClientApi } from '../client/api';
import { consumeDraftPromotionOnSessionChange } from '../client/draftPromotion';
import { sessionReadScope } from '../client/observationScope';
import { permissionsStore } from '../stores/permissions';
import { promptStore } from '../stores/prompt';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { settleDraftInputHistory } from './useInputHistory';
import { useWorkspaceViews } from './useWorkspaceViews';

const sessionRowRefreshBySession = new Map<string, Promise<void>>();

function mergeSessionRowDurable(sessionId: string, row: Partial<AppSession>, before: AppSession | undefined): void {
  sessionsStore().updateSession(sessionId, (s) => ({
    ...s,
    title: s.title === before?.title ? (row.title ?? s.title) : s.title,
    updatedAt:
      row.updatedAt !== undefined && row.updatedAt > s.updatedAt ? row.updatedAt : s.updatedAt,
    lastPrompt: s.lastPrompt === before?.lastPrompt ? (row.lastPrompt ?? s.lastPrompt) : s.lastPrompt,
    messageCount: row.messageCount ?? s.messageCount,
  }));
  if (row.archived !== undefined) {
    void sessionListStore().checkArchivedAgainstUpdate(sessionId, row.archived, row.workspaceId);
  }
}

export function useSessionMutations() {
  const { activeWorkspaceId } = useWorkspaceViews();

  function setActiveSessionId(id: string | undefined): void {
    sessionReadScope.activate(id);
    consumeDraftPromotionOnSessionChange(id);
    settleDraftInputHistory(id, {
      workspaceId: activeWorkspaceId.value ?? undefined,
      starting: promptStore().isStartingFirstPrompt,
    });
    if (id === undefined) permissionsStore().enterDraft();
    sessionsStore().setActiveSessionId(id);
  }

  function scheduleSessionRowRefresh(sessionId: string): void {
    if (sessionRowRefreshBySession.has(sessionId)) return;
    const task = (async () => {
      try {
        const before = sessionsStore().sessions.find((s) => s.id === sessionId);
        const row: Partial<AppSession> | undefined = await getClientApi().getSession(sessionId);
        if (row !== undefined) mergeSessionRowDurable(sessionId, row, before);
      } catch {} finally {
        sessionRowRefreshBySession.delete(sessionId);
      }
    })();
    sessionRowRefreshBySession.set(sessionId, task);
  }

  return { setActiveSessionId, scheduleSessionRowRefresh };
}
