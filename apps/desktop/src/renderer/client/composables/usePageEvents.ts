import { STORAGE_KEYS } from '../../core/lib';
import { recoverConnection } from '../client/connectionRecovery';
import { sessionViewsStore } from '../stores/sessionViews';
import { PROJECT_NEWS_STORAGE_KEY, projectNewsStore } from '../stores/projectNews';
import { SIDEBAR_ORDER_STORAGE_KEY, sidebarOrderStore } from '../stores/sidebarOrder';
import { sessionsStore } from '../stores/sessions';
import { isUserWatching } from './useUserWatching';

function clearActiveUnread(): void {
  const active = sessionsStore().activeSessionId;
  if (!active || !sessionViewsStore().unreadBySession[active]) return;
  if (!isUserWatching(active)) return;
  sessionViewsStore().clearAutomaticUnread(active);
}

function onUnreadStorageChange(event: StorageEvent): void {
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

function onWindowFocus(): void {
  clearActiveUnread();
  recoverConnection();
}

export function usePageEvents() {
  function listenToPageEvents(): () => void {
    const hasWindow = typeof window !== 'undefined';
    const hasDocument = typeof document !== 'undefined';
    if (hasWindow) {
      window.addEventListener('storage', onUnreadStorageChange);
      window.addEventListener('focus', onWindowFocus);
      window.addEventListener('online', recoverConnection);
      window.addEventListener('pageshow', recoverConnection);
    }
    if (hasDocument) document.addEventListener('visibilitychange', onDocumentVisibilityChange);
    return () => {
      if (hasWindow) {
        window.removeEventListener('storage', onUnreadStorageChange);
        window.removeEventListener('focus', onWindowFocus);
        window.removeEventListener('online', recoverConnection);
        window.removeEventListener('pageshow', recoverConnection);
      }
      if (hasDocument) document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
    };
  }

  return { listenToPageEvents };
}
