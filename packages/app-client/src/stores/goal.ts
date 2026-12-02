import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppGoal } from '@moonshot-ai/app-core/api';
import { applyRecordDiff } from '@moonshot-ai/app-core/client';
import { clientPinia } from './pinia';

export const useGoalStore = defineStore('kimi.goal', () => {
  const goalBySession = ref<Record<string, AppGoal>>({});
  const goalVersionBySession = ref<Record<string, number>>({});

  function hasLoadedGoal(sessionId: string): boolean {
    return goalBySession.value[sessionId] !== undefined;
  }

  function applyGoalFrame(sessionId: string, goal: AppGoal | null): void {
    goalVersionBySession.value[sessionId] = (goalVersionBySession.value[sessionId] ?? 0) + 1;
    if (goal === null || goal.status === 'complete') delete goalBySession.value[sessionId];
    else goalBySession.value[sessionId] = goal;
  }

  function applyGoalDiff(
    nextGoal: Record<string, AppGoal>,
    nextVersion: Record<string, number>,
  ): void {
    applyRecordDiff(goalBySession.value, nextGoal);
    applyRecordDiff(goalVersionBySession.value, nextVersion);
  }

  function $resetSession(sessionId: string): void {
    delete goalBySession.value[sessionId];
    delete goalVersionBySession.value[sessionId];
  }

  function resetGoals(): void {
    goalBySession.value = {};
    goalVersionBySession.value = {};
  }

  return {
    goalBySession,
    goalVersionBySession,
    hasLoadedGoal,
    applyGoalFrame,
    applyGoalDiff,
    $resetSession,
    resetGoals,
  };
});

export function goalStore() {
  return useGoalStore(clientPinia);
}
