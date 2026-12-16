import type { AppSession } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { consumeDraftPromotionOnSessionChange } from '../client/draftPromotion';
import { sessionReadScope } from '../client/observationScope';
import { permissionsStore } from '../stores/permissions';
import { sessionsStore } from '../stores/sessions';

const sessionRowRefreshBySession = new Map<string, Promise<void>>();

function mergeSessionRowDurable(sessionId: string, row: Partial<AppSession>, before: AppSession | undefined): void {
  sessionsStore().updateSession(sessionId, (s) => ({
    ...s,
    title: s.title === before?.title ? (row.title ?? s.title) : s.title,
    archived: row.archived ?? s.archived,
    archivedAt: row.archivedAt ?? s.archivedAt,
    updatedAt:
      row.updatedAt !== undefined && row.updatedAt > s.updatedAt ? row.updatedAt : s.updatedAt,
    lastPrompt: s.lastPrompt === before?.lastPrompt ? (row.lastPrompt ?? s.lastPrompt) : s.lastPrompt,
    messageCount: row.messageCount ?? s.messageCount,
  }));
}

export function useSessionMutations() {
  function setActiveSessionId(id: string | undefined): void {
    sessionReadScope.activate(id);
    consumeDraftPromotionOnSessionChange(id);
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
