import type { Component, InjectionKey } from 'vue';
import type { ApprovalDecision, AppQuestionRequest } from '@moonshot-ai/app-core/api';
import type { ApprovalBlock, UIQuestion } from '@moonshot-ai/app-core/client/types';

export type ThreadInteraction =
  | { kind: 'question'; question: UIQuestion }
  | { kind: 'approval'; approvalId: string; block: ApprovalBlock };

export interface WaitingThreadQuestion {
  threadId: string;
  title: string;
  interaction: ThreadInteraction;
}

export interface ThreadApprovalResponse {
  decision: ApprovalDecision;
  scope?: 'session';
  feedback?: string;
  selectedLabel?: string;
}

export const ThreadApprovalCardKey: InjectionKey<Component> = Symbol('threadApprovalCard');

export function toUiQuestion(request: AppQuestionRequest): UIQuestion {
  return {
    questionId: request.questionId,
    sessionId: request.sessionId,
    agentId: request.agentId,
    toolCallId: request.toolCallId,
    questions: request.questions.map((item) => ({ ...item, options: item.options.map((option) => ({ ...option })) })),
  };
}
