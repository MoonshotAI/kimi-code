import { computed, inject, provide, type ComputedRef, type InjectionKey } from 'vue';
import { useSessionProject } from './useSessionProject';

const LimitContinuesKey: InjectionKey<ComputedRef<boolean>> = Symbol('limitContinues');

export function provideLimitContinues(sessionId: () => string): ComputedRef<boolean> {
  const project = useSessionProject(sessionId);
  const continues = computed(() => project.value?.continueAfterLimitReset === true);
  provide(LimitContinuesKey, continues);
  return continues;
}

export function useLimitContinues(): ComputedRef<boolean> | undefined {
  return inject(LimitContinuesKey, undefined);
}
