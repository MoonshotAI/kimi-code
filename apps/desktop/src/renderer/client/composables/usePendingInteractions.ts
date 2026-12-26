import { computed } from 'vue';
import type { AppQuestionRequest } from '../../core/api';
import { buildApprovalBlock, subagentDisplayName } from '../../core/client';
import type { ApprovalBlock, UIQuestion } from '../../core/client/types';
import { approvalsStore } from '../stores/approvals';
import { sessionsStore } from '../stores/sessions';
import { tasksStore } from '../stores/tasks';
import { projectThreadTitleOf } from '../stores/projects';

function toUiQuestion(q: AppQuestionRequest): UIQuestion {
  return {
    questionId: q.questionId,
    sessionId: q.sessionId,
    agentId: q.agentId,
    toolCallId: q.toolCallId,
    questions: q.questions.map((qi) => ({
      id: qi.id,
      question: qi.question,
      header: qi.header,
      body: qi.body,
      options: qi.options.map((o) => ({
        id: o.id,
        label: o.label,
        description: o.description,
        ...(o.recommended ? { recommended: true } : {}),
      })),
      multiSelect: qi.multiSelect,
      allowOther: qi.allowOther,
      otherLabel: qi.otherLabel,
      otherDescription: qi.otherDescription,
      ...(qi.folderTrust === undefined ? {} : { folderTrust: { ...qi.folderTrust } }),
    })),
  };
}

function createPendingInteractions() {
  const questions = computed<UIQuestion[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    return (approvalsStore().questionsBySession[sid] ?? []).map(toUiQuestion);
  });

  const pendingApprovals = computed<
    { approvalId: string; block: ApprovalBlock; agentName?: string; toolCallId?: string }[]
  >(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    const tasks = tasksStore().tasksOf(sid, 'main');
    return (approvalsStore().approvalsBySession[sid] ?? []).map((a) => ({
      approvalId: a.approvalId,
      block: buildApprovalBlock(a),
      agentName: a.agentId !== undefined && a.agentId !== 'main' ? (projectThreadTitleOf(sid, a.agentId) ?? subagentDisplayName(tasks, a.agentId)) : undefined,
      toolCallId: a.toolCallId,
    }));
  });

  return { questions, pendingApprovals };
}

let sharedPendingInteractions: ReturnType<typeof createPendingInteractions> | undefined;

export function usePendingInteractions() {
  sharedPendingInteractions ??= createPendingInteractions();
  return sharedPendingInteractions;
}
