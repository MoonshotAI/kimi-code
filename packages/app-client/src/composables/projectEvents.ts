import type { AppEvent } from '@moonshot-ai/app-core/api';
import { projectsStore } from '../stores/projects';
import { projectWorktreesStore } from '../stores/projectWorktrees';

export function handleProjectPushEvent(event: AppEvent): boolean {
  if (event.type === 'projectUpdated') {
    projectsStore().applyProjectUpdated(event.projectId, event.areas);
    projectWorktreesStore().applyProjectUpdated(event);
    return true;
  }
  if (event.type === 'sessionThreadsUpdated') {
    if (event.threads !== undefined) {
      projectsStore().setSessionThreads(event.sessionId, event.threads);
    }
    void projectsStore().loadSessionThreads(event.sessionId, { background: true });
    return true;
  }
  return false;
}

export function refreshProjectsAfterReconnect(): void {
  projectsStore().refreshLoaded();
  projectWorktreesStore().refreshLoaded();
}
