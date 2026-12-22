import { getClientApi } from '../client/api';
import { createSideChat } from '../client/useSideChat';
import { approvalsStore } from '../stores/approvals';
import { useConversations } from './useConversations';
import { useChatGate, useModelProvider } from './useModelProvider';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import { useWarningActions } from './useWarningActions';

function createSharedSideChat() {
  const { auxiliaryConversations } = useConversations();
  const { pushOperationFailure } = useWarningActions();
  const { nextOptimisticMsgId } = useOptimisticPrompts();
  const { mapSendAuthFailure, ensureSideChatReady } = useChatGate();
  return createSideChat({
    api: getClientApi,
    conversations: auxiliaryConversations,
    pushOperationFailure,
    nextOptimisticMsgId,
    resolveThinkingForPrompt: (sessionId, modelId) =>
      useModelProvider().resolveThinkingForPrompt(sessionId, modelId),
    mapSendAuthFailure,
    ensureSideChatReady,
    onSideChatClosed: (sessionId, agentId) => {
      const approvals = approvalsStore();
      for (const approval of approvalsStore().approvalsBySession[sessionId] ?? []) {
        if (approval.agentId === agentId) approvals.removePendingApproval(sessionId, approval.approvalId);
      }
      for (const question of approvalsStore().questionsBySession[sessionId] ?? []) {
        if (question.agentId === agentId) approvals.removePendingQuestion(sessionId, question.questionId);
      }
    },
  });
}

let sharedSideChat: ReturnType<typeof createSharedSideChat> | undefined;

export function useSideChat() {
  sharedSideChat ??= createSharedSideChat();
  return sharedSideChat;
}
