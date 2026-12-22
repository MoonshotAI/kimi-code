import { beforeEach, describe, expect, it } from 'vitest';
import type { AppApprovalRequest, AppQuestionRequest } from '../../../src/renderer/core/api';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';

function approval(sessionId: string, approvalId: string): AppApprovalRequest {
  return {
    approvalId,
    sessionId,
    toolCallId: `tc-${approvalId}`,
    toolName: 'Bash',
    action: 'run',
    display: {},
  };
}

function question(sessionId: string, questionId: string): AppQuestionRequest {
  return {
    questionId,
    sessionId,
    questions: [],
  };
}

beforeEach(() => {
  const store = approvalsStore();
  for (const sid of Object.keys(store.approvalsBySession)) store.$resetSession(sid);
  for (const sid of Object.keys(store.questionsBySession)) store.$resetSession(sid);
  store.pendingApprovalActions = {};
  store.pendingQuestionActions = {};
});

describe('approvalsStore $resetSession', () => {
  it('clears approvals, questions, answered marks and pending actions for only the target session', () => {
    const store = approvalsStore();
    store.setSessionApprovals('s1', [approval('s1', 'a1')]);
    store.setSessionApprovals('s2', [approval('s2', 'a2')]);
    store.setSessionQuestions('s1', [question('s1', 'q1')]);
    store.setSessionQuestions('s2', [question('s2', 'q2')]);
    store.markApprovalAnswered('s1', 'a1');
    store.markApprovalAnswered('s2', 'a2');
    store.beginApprovalAction('s1', 'a1');
    store.beginApprovalAction('s2', 'a2');
    store.beginQuestionAction('s1', 'q1', 'answer');
    store.beginQuestionAction('s2', 'q2', 'dismiss');

    store.$resetSession('s1');

    expect(store.approvalsBySession['s1']).toBeUndefined();
    expect(store.questionsBySession['s1']).toBeUndefined();
    expect(store.isApprovalAnswered('s1', 'a1')).toBe(false);
    expect(store.pendingApprovalActions).toEqual({ a2: true });
    expect(store.pendingQuestionActions).toEqual({ q2: 'dismiss' });

    expect(store.approvalsBySession['s2']).toHaveLength(1);
    expect(store.questionsBySession['s2']).toHaveLength(1);
    expect(store.isApprovalAnswered('s2', 'a2')).toBe(true);
  });

  it('clears pending flags by owning session when two sessions share interaction ids', () => {
    const store = approvalsStore();
    store.setSessionApprovals('s1', [approval('s1', 'a1')]);
    store.setSessionApprovals('s2', [approval('s2', 'a1')]);
    store.setSessionQuestions('s1', [question('s1', 'q1')]);
    store.setSessionQuestions('s2', [question('s2', 'q1')]);
    store.beginApprovalAction('s1', 'a1');
    store.beginQuestionAction('s1', 'q1', 'answer');

    store.$resetSession('s2');

    expect(store.pendingApprovalActions).toEqual({ a1: true });
    expect(store.pendingQuestionActions).toEqual({ q1: 'answer' });
    expect(store.approvalsBySession['s1']).toHaveLength(1);
    expect(store.questionsBySession['s1']).toHaveLength(1);
  });

  it('clears an in-flight pending flag even after the interaction left the session list', () => {
    const store = approvalsStore();
    store.setSessionApprovals('s1', [approval('s1', 'a1')]);
    store.beginApprovalAction('s1', 'a1');
    store.setSessionApprovals('s1', []);

    store.$resetSession('s1');

    expect(store.pendingApprovalActions).toEqual({});
  });
});
