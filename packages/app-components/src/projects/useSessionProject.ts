import { computed, type ComputedRef } from 'vue';
import type { AppProjectSummary } from '@moonshot-ai/app-core/api';
import { projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';

export function useSessionProject(sessionId: () => string | null | undefined): ComputedRef<AppProjectSummary | undefined> {
  return computed(() => {
    const projectId = sessionsStore().sessions.find((session) => session.id === sessionId())?.projectId;
    if (projectId === undefined) return undefined;
    const store = projectsStore();
    return store.detailById[projectId] ?? store.projects.find((item) => item.id === projectId);
  });
}

export function useCoordinatedProject(sessionId: () => string | null | undefined): ComputedRef<AppProjectSummary | undefined> {
  return computed(() => {
    const id = sessionId();
    return id ? projectsStore().projects.find((project) => project.coordinatorSessionId === id) : undefined;
  });
}
