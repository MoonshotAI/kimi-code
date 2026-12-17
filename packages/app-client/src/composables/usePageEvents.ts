import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { traceClientEvent, traceKeyEvent } from '../lib/trace';
import { getEventConn } from '../stores/connection';
import { sessionsStore } from '../stores/sessions';
import { sessionViewsStore } from '../stores/sessionViews';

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

function recoverConnection(): void {
  const conn = getEventConn();
  if (conn === null) return;
  const { open, stale } = conn.health();
  if (open && !stale) return;
  traceKeyEvent('ws:stale-reconnect', {
    sessionId: sessionsStore().activeSessionId,
    status: stale ? 'stale' : 'closed',
  });
  traceClientEvent('ws: page resumed without a live socket, reconnecting', {
    activeSessionId: sessionsStore().activeSessionId,
    stale,
  });
  conn.reconnect();
}

function onDocumentVisibilityChange(): void {
  if (document.visibilityState !== 'visible') return;
  clearActiveUnread();
  recoverConnection();
}

export function listenToPageEvents(): () => void {
  const hasWindow = typeof window !== 'undefined';
  const hasDocument = typeof document !== 'undefined';
  if (hasWindow) {
    window.addEventListener('storage', onUnreadStorageChange);
    window.addEventListener('focus', recoverConnection);
    window.addEventListener('online', recoverConnection);
    window.addEventListener('pageshow', recoverConnection);
  }
  if (hasDocument) document.addEventListener('visibilitychange', onDocumentVisibilityChange);
  return () => {
    if (hasWindow) {
      window.removeEventListener('storage', onUnreadStorageChange);
      window.removeEventListener('focus', recoverConnection);
      window.removeEventListener('online', recoverConnection);
      window.removeEventListener('pageshow', recoverConnection);
    }
    if (hasDocument) document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
  };
}
