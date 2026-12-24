import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { recoverConnection } from '../client/connectionRecovery';
import { PROJECT_NEWS_STORAGE_KEY, projectNewsStore } from '../stores/projectNews';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { SIDEBAR_ORDER_STORAGE_KEY, sidebarOrderStore } from '../stores/sidebarOrder';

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

function onStorageChange(event: StorageEvent): void {
  if (event.key === STORAGE_KEYS.unread || event.key === STORAGE_KEYS.manualUnread) {
    sessionViewsStore().reloadUnread();
    clearActiveUnread();
  } else if (event.key === PROJECT_NEWS_STORAGE_KEY) projectNewsStore().reloadSeen();
  else if (event.key === SIDEBAR_ORDER_STORAGE_KEY) sidebarOrderStore().reloadOrder();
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
      window.addEventListener('storage', onStorageChange);
      window.addEventListener('focus', recoverConnection);
      window.addEventListener('online', recoverConnection);
      window.addEventListener('pageshow', recoverConnection);
    }
    if (hasDocument) document.addEventListener('visibilitychange', onDocumentVisibilityChange);
    return () => {
      if (hasWindow) {
        window.removeEventListener('storage', onStorageChange);
        window.removeEventListener('focus', recoverConnection);
        window.removeEventListener('online', recoverConnection);
        window.removeEventListener('pageshow', recoverConnection);
      }
      if (hasDocument) document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
    };
  }

  return { listenToPageEvents };
}
