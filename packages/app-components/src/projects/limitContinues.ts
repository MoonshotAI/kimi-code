import { computed, inject, provide, type ComputedRef, type InjectionKey } from 'vue';
import { projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';

const LimitContinuesKey: InjectionKey<ComputedRef<boolean>> = Symbol('limitContinues');

export function provideLimitContinues(sessionId: () => string): ComputedRef<boolean> {
  const continues = computed(() => {
    const projectId = sessionsStore().sessions.find((session) => session.id === sessionId())?.projectId;
    if (projectId === undefined) return false;
    const store = projectsStore();
    const project = store.detailById[projectId] ?? store.projects.find((item) => item.id === projectId);
    return project?.continueAfterLimitReset === true;
  });
  provide(LimitContinuesKey, continues);
  return continues;
}

export function useLimitContinues(): ComputedRef<boolean> | undefined {
  return inject(LimitContinuesKey, undefined);
}
