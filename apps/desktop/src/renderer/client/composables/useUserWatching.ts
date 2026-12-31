import { sessionsStore } from '../stores/sessions';

export function isUserWatching(sessionId: string): boolean {
  return (
    sessionId === sessionsStore().activeSessionId &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus()
  );
}
