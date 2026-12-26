import type { AppEvent } from '../../core/api';
import { projectActions } from './projectActions';
import { projectWorktreeActions } from './projectWorktreeActions';

export function handleProjectPushEvent(event: AppEvent): boolean {
  if (event.type === 'projectUpdated') {
    projectActions().applyProjectUpdated(event.projectId, event.areas);
    projectWorktreeActions().applyProjectUpdated(event);
    return true;
  }
  if (event.type === 'sessionThreadsUpdated') {
    if (event.threads !== undefined) {
      projectActions().setSessionThreads(event.sessionId, event.threads);
    }
    void projectActions().loadSessionThreads(event.sessionId, { background: true });
    return true;
  }
  return false;
}

export function refreshProjectsAfterReconnect(): void {
  projectActions().refreshLoaded();
  projectWorktreeActions().refreshLoaded();
}
