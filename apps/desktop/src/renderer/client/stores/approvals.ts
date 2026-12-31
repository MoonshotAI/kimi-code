import { ref, toRaw } from 'vue';
import { defineStore } from 'pinia';
import type { AppApprovalRequest, AppQuestionRequest } from '../../core/api';
import { applyRecordDiff } from '../../core/client';
import { clearQuestionDraft } from '../lib/questionDraftState';
import { clientPinia } from './pinia';

export const useApprovalsStore = defineStore('kimi.approvals', () => {
  const approvalsBySession = ref<Record<string, AppApprovalRequest[]>>({});
  const questionsBySession = ref<Record<string, AppQuestionRequest[]>>({});
  const pendingApprovalActions = ref<Record<string, true>>({});
  const answeredApprovalsBySession = ref<Record<string, Record<string, true>>>({});
  const pendingQuestionActions = ref<Record<string, 'answer' | 'dismiss'>>({});
  const actionGenerationBySession = new Map<string, number>();
  const pendingApprovalSessionById = new Map<string, string>();
  const pendingQuestionSessionById = new Map<string, string>();

  function actionGeneration(sessionId: string): number {
    return actionGenerationBySession.get(sessionId) ?? 0;
  }

  function beginApprovalAction(sessionId: string, approvalId: string): boolean {
    if (pendingApprovalActions.value[approvalId]) return false;
    pendingApprovalActions.value[approvalId] = true;
    pendingApprovalSessionById.set(approvalId, sessionId);
    return true;
  }

  function endApprovalAction(approvalId: string): void {
    delete pendingApprovalActions.value[approvalId];
    pendingApprovalSessionById.delete(approvalId);
  }

  function beginQuestionAction(sessionId: string, questionId: string, action: 'answer' | 'dismiss'): boolean {
    if (pendingQuestionActions.value[questionId]) return false;
    pendingQuestionActions.value[questionId] = action;
    pendingQuestionSessionById.set(questionId, sessionId);
    return true;
  }

  function endQuestionAction(questionId: string): void {
    delete pendingQuestionActions.value[questionId];
    pendingQuestionSessionById.delete(questionId);
  }

  function applyApprovalsDiff(next: Record<string, AppApprovalRequest[]>): void {
    applyRecordDiff(approvalsBySession.value, next);
  }

  function releaseQuestionDraft(questionId: string): void {
    for (const list of Object.values(questionsBySession.value)) {
      if (list.some((q) => q.questionId === questionId)) return;
    }
    clearQuestionDraft(questionId);
  }

  function applyQuestionsDiff(next: Record<string, AppQuestionRequest[]>): void {
    const previousIds = new Set<string>();
    for (const list of Object.values(questionsBySession.value)) {
      for (const q of list) previousIds.add(q.questionId);
    }
    applyRecordDiff(questionsBySession.value, next);
    for (const questionId of previousIds) {
      releaseQuestionDraft(questionId);
    }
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
    const previous = questionsBySession.value[sid] ?? [];
    questionsBySession.value[sid] = list;
    for (const q of previous) {
      if (!list.some((item) => item.questionId === q.questionId)) {
        releaseQuestionDraft(q.questionId);
      }
    }
  }

  function removePendingApproval(sid: string, approvalId: string): void {
    const list = approvalsBySession.value[sid] ?? [];
    approvalsBySession.value[sid] = list.filter((a) => a.approvalId !== approvalId);
  }

  function removePendingQuestion(sid: string, questionId: string): void {
    const list = questionsBySession.value[sid] ?? [];
    questionsBySession.value[sid] = list.filter((q) => q.questionId !== questionId);
    releaseQuestionDraft(questionId);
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
    const previous = questionsBySession.value[sid] ?? [];
    delete questionsBySession.value[sid];
    for (const q of previous) {
      releaseQuestionDraft(q.questionId);
    }
  }

  function $resetSession(sessionId: string): void {
    actionGenerationBySession.set(sessionId, actionGeneration(sessionId) + 1);
    for (const [approvalId, owner] of pendingApprovalSessionById) {
      if (owner === sessionId) endApprovalAction(approvalId);
    }
    for (const [questionId, owner] of pendingQuestionSessionById) {
      if (owner === sessionId) endQuestionAction(questionId);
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
    beginApprovalAction,
    endApprovalAction,
    beginQuestionAction,
    endQuestionAction,
    $resetSession,
  };
});

export function approvalsStore() {
  return useApprovalsStore(clientPinia);
}
