import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { recoverConnection } from '../client/connectionRecovery';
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

function onDocumentVisibilityChange(): void {
  if (document.visibilityState !== 'visible') return;
  clearActiveUnread();
  recoverConnection();
}

export function usePageEvents() {
  function listenToPageEvents(): () => void {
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

  return { listenToPageEvents };
}
