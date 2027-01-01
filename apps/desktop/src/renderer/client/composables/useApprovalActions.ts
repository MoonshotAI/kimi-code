import type { ApprovalDecision, ApprovalResponse, QuestionResponse } from '../../core/api';
import { isDaemonApiError } from '../../core/api';
import { getClientApi } from '../client/api';
import { notifySessionConflict } from '../client/sessionOccupancy';
import { approvalsStore } from '../stores/approvals';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionsStore } from '../stores/sessions';
import { useWarningActions } from './useWarningActions';

const ALREADY_RESOLVED_CODE = 40902;

function isAlreadyResolvedError(err: unknown): boolean {
  return isDaemonApiError(err) && err.code === ALREADY_RESOLVED_CODE;
}

export function useApprovalActions() {
  const approvals = approvalsStore();
  const { pushOperationFailure } = useWarningActions();

  async function respondApproval(
    approvalId: string,
    response: { decision: ApprovalDecision; scope?: 'session'; feedback?: string; selectedLabel?: string },
  ): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return;
    if (!approvals.beginApprovalAction(sid, approvalId)) return;
    const generation = approvals.actionGeneration(sid);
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
        if (notifySessionConflict(err, sid)) return;
        pushOperationFailure('respondApproval', err, { sessionId: sid });
      }
    } finally {
      if (approvals.actionGeneration(sid) === generation) {
        approvals.endApprovalAction(approvalId);
      }
    }
  }

  async function respondQuestion(
    questionId: string,
    response: QuestionResponse,
  ): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return;
    if (!approvals.beginQuestionAction(sid, questionId, 'answer')) return;
    const generation = approvals.actionGeneration(sid);
    try {
      await getClientApi().respondQuestion(sid, questionId, response);
      approvals.removePendingQuestion(sid, questionId);
    } catch (err) {
      if (isAlreadyResolvedError(err)) {
        approvals.removePendingQuestion(sid, questionId);
      } else {
        if (notifySessionConflict(err, sid)) return;
        pushOperationFailure('respondQuestion', err, { sessionId: sid });
      }
    } finally {
      if (approvals.actionGeneration(sid) === generation) {
        approvals.endQuestionAction(questionId);
      }
    }
  }

  async function dismissQuestion(questionId: string): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return;
    if (!approvals.beginQuestionAction(sid, questionId, 'dismiss')) return;
    const generation = approvals.actionGeneration(sid);
    try {
      await getClientApi().dismissQuestion(sid, questionId);
      approvals.removePendingQuestion(sid, questionId);
    } catch (err) {
      if (isAlreadyResolvedError(err)) {
        approvals.removePendingQuestion(sid, questionId);
      } else {
        if (notifySessionConflict(err, sid)) return;
        pushOperationFailure('dismissQuestion', err, { sessionId: sid });
      }
    } finally {
      if (approvals.actionGeneration(sid) === generation) {
        approvals.endQuestionAction(questionId);
      }
    }
  }

  return {
    respondApproval,
    respondQuestion,
    dismissQuestion,
  };
}
