import { projectsStore } from '../stores/projects';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionsStore } from '../stores/sessions';

export function isUserWatching(sessionId: string): boolean {
  return (
    sessionId === sessionsStore().activeSessionId &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus()
  );
}

export function isTowerMainSession(sessionId: string): boolean {
  return projectsStore().projects.some((project) => project.coordinatorSessionId === sessionId);
}

export function isTowerMainChatHidden(sessionId: string): boolean {
  return !sessionShellStore().mainChatOnScreen && isTowerMainSession(sessionId);
}

export function isUserReading(sessionId: string): boolean {
  return isUserWatching(sessionId) && !isTowerMainChatHidden(sessionId);
}
