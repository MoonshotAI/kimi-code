import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { traceClientEvent, traceKeyEvent } from '../lib/trace';
import { getEventConn } from '../stores/connection';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';

function clearActiveUnread(): void {
  const active = sessionsStore().activeSessionId;
  if (
    active &&
    sessionViewsStore().unreadBySession[active] &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible'
  ) {
    sessionViewsStore().clearAutomaticUnread(active);
  }
}

function onUnreadStorageChange(event: StorageEvent): void {
  if (event.key === STORAGE_KEYS.unread || event.key === STORAGE_KEYS.manualUnread) {
    sessionViewsStore().reloadUnread();
    clearActiveUnread();
  }
}

function recoverStaleConnection(): void {
  const conn = getEventConn();
  if (conn !== null && conn.health().stale) {
    traceKeyEvent('ws:stale-reconnect', {
      sessionId: sessionsStore().activeSessionId,
      status: 'stale',
    });
    traceClientEvent('ws: stale socket on focus, reconnecting', {
      activeSessionId: sessionsStore().activeSessionId,
    });
    conn.reconnect();
  }
}

function onDocumentVisibilityChange(): void {
  if (document.visibilityState !== 'visible') return;
  clearActiveUnread();
  recoverStaleConnection();
}

export function usePageEvents() {
  function listenToPageEvents(): () => void {
    const hasWindow = typeof window !== 'undefined';
    const hasDocument = typeof document !== 'undefined';
    if (hasWindow) {
      window.addEventListener('storage', onUnreadStorageChange);
      window.addEventListener('focus', recoverStaleConnection);
      window.addEventListener('online', recoverStaleConnection);
    }
    if (hasDocument) document.addEventListener('visibilitychange', onDocumentVisibilityChange);
    return () => {
      if (hasWindow) {
        window.removeEventListener('storage', onUnreadStorageChange);
        window.removeEventListener('focus', recoverStaleConnection);
        window.removeEventListener('online', recoverStaleConnection);
      }
      if (hasDocument) document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
    };
  }

  return { listenToPageEvents };
}
