import { ref, toRaw } from 'vue';
import { defineStore } from 'pinia';
import type { AppApprovalRequest, AppQuestionRequest } from '@moonshot-ai/app-core/api';
import { applyRecordDiff } from '@moonshot-ai/app-core/client';
import { clientPinia } from './pinia';

export const useApprovalsStore = defineStore('kimi.approvals', () => {
  const approvalsBySession = ref<Record<string, AppApprovalRequest[]>>({});
  const questionsBySession = ref<Record<string, AppQuestionRequest[]>>({});
  const pendingApprovalActions = ref<Record<string, true>>({});
  const answeredApprovalsBySession = ref<Record<string, Record<string, true>>>({});
  const pendingQuestionActions = ref<Record<string, 'answer' | 'dismiss'>>({});
  const actionGenerationBySession = new Map<string, number>();

  function actionGeneration(sessionId: string): number {
    return actionGenerationBySession.get(sessionId) ?? 0;
  }

  function applyApprovalsDiff(next: Record<string, AppApprovalRequest[]>): void {
    applyRecordDiff(approvalsBySession.value, next);
  }

  function applyQuestionsDiff(next: Record<string, AppQuestionRequest[]>): void {
    applyRecordDiff(questionsBySession.value, next);
  }

  function sameEntries<T extends object>(current: readonly T[] | undefined, next: readonly T[]): boolean {
    if (current === undefined) return false;
    const raw = toRaw(current);
    if (raw.length !== next.length) return false;
    for (let i = 0; i < raw.length; i += 1) {
      if (toRaw(raw[i]!) !== toRaw(next[i]!)) return false;
    }
    return true;
  }

  function setSessionApprovals(sid: string, list: AppApprovalRequest[]): void {
    if (sameEntries(approvalsBySession.value[sid], list)) return;
    approvalsBySession.value[sid] = list;
  }

  function setSessionQuestions(sid: string, list: AppQuestionRequest[]): void {
    if (sameEntries(questionsBySession.value[sid], list)) return;
    questionsBySession.value[sid] = list;
  }

  function removePendingApproval(sid: string, approvalId: string): void {
    const list = approvalsBySession.value[sid] ?? [];
    approvalsBySession.value[sid] = list.filter((a) => a.approvalId !== approvalId);
  }

  function removePendingQuestion(sid: string, questionId: string): void {
    const list = questionsBySession.value[sid] ?? [];
    questionsBySession.value[sid] = list.filter((q) => q.questionId !== questionId);
  }

  function clearSessionApprovals(sid: string): void {
    delete approvalsBySession.value[sid];
    delete answeredApprovalsBySession.value[sid];
  }

  function markApprovalAnswered(sid: string, approvalId: string): void {
    (answeredApprovalsBySession.value[sid] ??= {})[approvalId] = true;
  }

  function clearApprovalAnswered(sid: string, approvalId: string): void {
    delete answeredApprovalsBySession.value[sid]?.[approvalId];
  }

  function isApprovalAnswered(sid: string, approvalId: string): boolean {
    return answeredApprovalsBySession.value[sid]?.[approvalId] === true;
  }

  function clearSessionQuestions(sid: string): void {
    delete questionsBySession.value[sid];
  }

  function $resetSession(sessionId: string): void {
    actionGenerationBySession.set(sessionId, actionGeneration(sessionId) + 1);
    const approvalIds = new Set((approvalsBySession.value[sessionId] ?? []).map((a) => a.approvalId));
    const questionIds = new Set((questionsBySession.value[sessionId] ?? []).map((q) => q.questionId));
    for (const id of Object.keys(pendingApprovalActions.value)) {
      if (approvalIds.has(id)) delete pendingApprovalActions.value[id];
    }
    for (const id of Object.keys(pendingQuestionActions.value)) {
      if (questionIds.has(id)) delete pendingQuestionActions.value[id];
    }
    clearSessionApprovals(sessionId);
    clearSessionQuestions(sessionId);
  }

  return {
    approvalsBySession,
    questionsBySession,
    pendingApprovalActions,
    pendingQuestionActions,
    applyApprovalsDiff,
    applyQuestionsDiff,
    setSessionApprovals,
    setSessionQuestions,
    removePendingApproval,
    removePendingQuestion,
    clearSessionApprovals,
    clearSessionQuestions,
    markApprovalAnswered,
    clearApprovalAnswered,
    isApprovalAnswered,
    actionGeneration,
    $resetSession,
  };
});

export function approvalsStore() {
  return useApprovalsStore(clientPinia);
}
