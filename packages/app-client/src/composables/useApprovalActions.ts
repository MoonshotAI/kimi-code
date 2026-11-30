import type { ApprovalDecision, ApprovalResponse, QuestionResponse } from '@moonshot-ai/app-core/api';
import { isDaemonApiError } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { approvalsStore } from '../stores/approvals';
import { sessionsStore } from '../stores/sessions';
import { warningsStore } from '../stores/warnings';

const ALREADY_RESOLVED_CODE = 40902;

function isAlreadyResolvedError(err: unknown): boolean {
  return isDaemonApiError(err) && err.code === ALREADY_RESOLVED_CODE;
}

export function useApprovalActions() {
  const approvals = approvalsStore();

  async function respondApproval(
    approvalId: string,
    response: { decision: ApprovalDecision; scope?: 'session'; feedback?: string; selectedLabel?: string },
  ): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    if (approvals.pendingApprovalActions[approvalId]) return;
    const generation = approvals.actionGeneration(sid);
    approvals.pendingApprovalActions[approvalId] = true;
    approvals.markApprovalAnswered(sid, approvalId);
    try {
      const fullResponse: ApprovalResponse = {
        decision: response.decision,
        scope: response.scope,
        feedback: response.feedback,
        selectedLabel: response.selectedLabel,
      };
      await getClientApi().respondApproval(sid, approvalId, fullResponse);
      approvals.removePendingApproval(sid, approvalId);
    } catch (err) {
      if (isAlreadyResolvedError(err)) {
        approvals.removePendingApproval(sid, approvalId);
      } else {
        if (approvals.actionGeneration(sid) === generation) {
          approvals.clearApprovalAnswered(sid, approvalId);
        }
        warningsStore().pushOperationFailure('respondApproval', err, { sessionId: sid });
      }
    } finally {
      if (approvals.actionGeneration(sid) === generation) {
        delete approvals.pendingApprovalActions[approvalId];
      }
    }
  }

  async function respondQuestion(
    questionId: string,
    response: QuestionResponse,
  ): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    if (approvals.pendingQuestionActions[questionId]) return;
    const generation = approvals.actionGeneration(sid);
    approvals.pendingQuestionActions[questionId] = 'answer';
    try {
      await getClientApi().respondQuestion(sid, questionId, response);
      approvals.removePendingQuestion(sid, questionId);
    } catch (err) {
      if (isAlreadyResolvedError(err)) {
        approvals.removePendingQuestion(sid, questionId);
      } else {
        warningsStore().pushOperationFailure('respondQuestion', err, { sessionId: sid });
      }
    } finally {
      if (approvals.actionGeneration(sid) === generation) {
        delete approvals.pendingQuestionActions[questionId];
      }
    }
  }

  async function dismissQuestion(questionId: string): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    if (approvals.pendingQuestionActions[questionId]) return;
    const generation = approvals.actionGeneration(sid);
    approvals.pendingQuestionActions[questionId] = 'dismiss';
    try {
      await getClientApi().dismissQuestion(sid, questionId);
      approvals.removePendingQuestion(sid, questionId);
    } catch (err) {
      if (isAlreadyResolvedError(err)) {
        approvals.removePendingQuestion(sid, questionId);
      } else {
        warningsStore().pushOperationFailure('dismissQuestion', err, { sessionId: sid });
      }
    } finally {
      if (approvals.actionGeneration(sid) === generation) {
        delete approvals.pendingQuestionActions[questionId];
      }
    }
  }

  return {
    respondApproval,
    respondQuestion,
    dismissQuestion,
  };
}
