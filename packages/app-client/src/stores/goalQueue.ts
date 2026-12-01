import { ref } from 'vue';
import { defineStore } from 'pinia';
import type {
  AppGoal,
  AppGoalQueueMoveDirection,
  AppUpcomingGoal,
} from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '../client/deps';
import { clientPinia } from './pinia';
import { getGoalHooks, goalErrorMessage, goalStore } from './goal';
import { permissionsStore } from './permissions';
import { promptStore } from './prompt';
import { sessionsStore } from './sessions';

export const useGoalQueueStore = defineStore('kimi.goalQueue', () => {
  const queueBySession = ref<Record<string, AppUpcomingGoal[]>>({});
  const loadedBySession = ref<Record<string, boolean>>({});
  const completionBySession = ref<Record<string, boolean>>({});
  const promotionRequestedBySession = ref<Record<string, boolean>>({});
  const promotingBySession = ref<Record<string, boolean>>({});

  function reportFailure(operation: string, sessionId: string, err: unknown): void {
    getGoalHooks()?.pushOperationFailure(operation, err, {
      sessionId,
      message: goalErrorMessage(err),
    });
  }

  function setQueue(sessionId: string, goals: readonly AppUpcomingGoal[]): void {
    queueBySession.value = { ...queueBySession.value, [sessionId]: [...goals] };
    loadedBySession.value = { ...loadedBySession.value, [sessionId]: true };
  }

  async function load(sessionId: string): Promise<void> {
    try {
      setQueue(sessionId, await getKimiWebApi().getSessionGoalQueue(sessionId));
    } catch (error) {
      reportFailure('loadGoalQueue', sessionId, error);
    }
  }

  async function append(sessionId: string, objective: string): Promise<boolean> {
    try {
      setQueue(sessionId, await getKimiWebApi().appendSessionGoalQueueItem(sessionId, objective));
      return true;
    } catch (error) {
      reportFailure('appendGoalQueue', sessionId, error);
      return false;
    }
  }

  async function update(sessionId: string, goalId: string, objective: string): Promise<boolean> {
    try {
      setQueue(
        sessionId,
        await getKimiWebApi().updateSessionGoalQueueItem(sessionId, goalId, objective),
      );
      return true;
    } catch (error) {
      reportFailure('updateGoalQueue', sessionId, error);
      return false;
    }
  }

  async function remove(sessionId: string, goalId: string): Promise<boolean> {
    try {
      setQueue(sessionId, await getKimiWebApi().removeSessionGoalQueueItem(sessionId, goalId));
      return true;
    } catch (error) {
      reportFailure('removeGoalQueue', sessionId, error);
      return false;
    }
  }

  async function move(
    sessionId: string,
    goalId: string,
    direction: AppGoalQueueMoveDirection,
  ): Promise<boolean> {
    try {
      setQueue(
        sessionId,
        await getKimiWebApi().moveSessionGoalQueueItem(sessionId, goalId, direction),
      );
      return true;
    } catch (error) {
      reportFailure('moveGoalQueue', sessionId, error);
      return false;
    }
  }

  async function restore(sessionId: string, goal: AppUpcomingGoal): Promise<boolean> {
    try {
      setQueue(sessionId, await getKimiWebApi().restoreSessionGoalQueueItem(sessionId, goal));
      return true;
    } catch (error) {
      reportFailure('restoreGoalQueue', sessionId, error);
      return false;
    }
  }

  function isReadyForPromotion(sessionId: string): boolean {
    if (sessionsStore().activeSessionId !== sessionId) return false;
    if (goalStore().goalBySession[sessionId] !== undefined) return false;
    if (promptStore().inFlightBySession[sessionId] === true) return false;
    if (sessionsStore().sessions.find((s) => s.id === sessionId)?.mainTurnActive === true) {
      return false;
    }
    return (promptStore().queuedBySession[sessionId]?.length ?? 0) === 0;
  }

  function requestPromotion(sessionId: string): void {
    promotionRequestedBySession.value = {
      ...promotionRequestedBySession.value,
      [sessionId]: true,
    };
  }

  function clearPromotionRequest(sessionId: string): void {
    const next = { ...promotionRequestedBySession.value };
    delete next[sessionId];
    promotionRequestedBySession.value = next;
  }

  function noteGoalFrame(sessionId: string, goal: AppGoal | null): void {
    if (goal !== null && goal.status === 'complete') {
      completionBySession.value = { ...completionBySession.value, [sessionId]: true };
      return;
    }
    if (goal !== null) return;
    if (completionBySession.value[sessionId] !== true) return;
    completionBySession.value = { ...completionBySession.value, [sessionId]: false };
    requestPromotion(sessionId);
    void promoteIfRequested(sessionId);
  }

  async function promoteIfRequested(sessionId: string): Promise<void> {
    if (promotionRequestedBySession.value[sessionId] !== true) return;
    if (!isReadyForPromotion(sessionId)) return;
    clearPromotionRequest(sessionId);
    await promote(sessionId);
  }

  async function promote(sessionId: string): Promise<void> {
    if (promotingBySession.value[sessionId] === true) return;
    const next = queueBySession.value[sessionId]?.[0];
    if (next === undefined) return;
    const hooks = getGoalHooks();
    if (hooks === null) return;
    if (!isReadyForPromotion(sessionId)) return;
    promotingBySession.value = { ...promotingBySession.value, [sessionId]: true };
    try {
      const mode = permissionsStore().forSession(sessionId);
      if (mode === undefined || mode === 'manual') {
        const confirmed = await (hooks.confirmGoalStart?.(next.objective) ?? false);
        if (!confirmed) return;
      }
      if (!isReadyForPromotion(sessionId)) return;
      if (!(await goalStore().createGoalObjective(sessionId, next.objective))) return;
      if (!isReadyForPromotion(sessionId)) {
        goalStore().controlGoal('cancel');
        return;
      }
      if (!(await remove(sessionId, next.id))) {
        goalStore().controlGoal('cancel');
        return;
      }
      if (!isReadyForPromotion(sessionId)) {
        await restore(sessionId, next);
        goalStore().controlGoal('cancel');
        return;
      }
      await hooks.sendPrompt({ text: next.objective, attachments: [], skills: [] });
    } finally {
      promotingBySession.value = { ...promotingBySession.value, [sessionId]: false };
    }
  }

  async function queueNext(sessionId: string, objective: string): Promise<void> {
    if (!(await append(sessionId, objective))) return;
    if (goalStore().goalBySession[sessionId] !== undefined) return;
    requestPromotion(sessionId);
    await promoteIfRequested(sessionId);
  }

  function forgetSession(sessionId: string): void {
    const queue = { ...queueBySession.value };
    const loaded = { ...loadedBySession.value };
    const completion = { ...completionBySession.value };
    const promoting = { ...promotingBySession.value };
    const requested = { ...promotionRequestedBySession.value };
    delete queue[sessionId];
    delete loaded[sessionId];
    delete completion[sessionId];
    delete promoting[sessionId];
    delete requested[sessionId];
    queueBySession.value = queue;
    loadedBySession.value = loaded;
    completionBySession.value = completion;
    promotingBySession.value = promoting;
    promotionRequestedBySession.value = requested;
  }

  function reset(): void {
    queueBySession.value = {};
    loadedBySession.value = {};
    completionBySession.value = {};
    promotingBySession.value = {};
    promotionRequestedBySession.value = {};
  }

  return {
    queueBySession,
    loadedBySession,
    completionBySession,
    promotingBySession,
    promotionRequestedBySession,
    load,
    append,
    update,
    remove,
    move,
    restore,
    noteGoalFrame,
    promote,
    promoteIfRequested,
    queueNext,
    isReadyForPromotion,
    forgetSession,
    reset,
  };
});

export function goalQueueStore() {
  return useGoalQueueStore(clientPinia);
}
