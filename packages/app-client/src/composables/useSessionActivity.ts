import { computed, watch } from 'vue';
import type { AppTurnError, AppTurnRetry } from '@moonshot-ai/app-core/api';
import { conversationTurnError, conversationTurnRetry } from '@moonshot-ai/app-core/client';
import type { ActivityState } from '@moonshot-ai/app-core/client/types';
import type { ConversationTurnHeader } from '@moonshot-ai/app-core/conversation';
import { closeSessionBusyWindow, openSessionBusyWindow } from '../lib/perfTracking';
import { approvalsStore } from '../stores/approvals';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { isProjectChatRequest } from './projectRequests';
import { useMainConversation } from './useMainConversation';
import { useOptimisticPrompts } from './useOptimisticPrompts';

function createSessionActivity() {
  const { mainTurnRunning, latestMainAgentTurnRunning, isMainCompactingOrStarting, activeMainConversation } =
    useMainConversation();
  const { unechoedOptimisticMessages } = useOptimisticPrompts();

  const inFlight = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return false;
    return promptStore().inFlightBySession[sid] ?? false;
  });

  const isStartingFirstPrompt = computed<boolean>(() => promptStore().isStartingFirstPrompt);

  const turnActive = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return false;
    return mainTurnRunning(sid);
  });

  const activeTurnError = computed<AppTurnError | undefined>(() => {
    const conversation = activeMainConversation();
    if (conversation === null) return undefined;
    return conversationTurnError(conversation.view.turns.at(-1));
  });

  const activeTurnRetry = computed<AppTurnRetry | undefined>(() => {
    const conversation = activeMainConversation();
    return conversation === null ? undefined : conversationTurnRetry(conversation.view.turns.at(-1));
  });

  const activeTurnEnd = computed<Pick<ConversationTurnHeader, 'outcome' | 'end_reason'> | undefined>(() => {
    const last = activeMainConversation()?.view.turns.at(-1);
    return last?.status === 'ended' ? last : undefined;
  });

  const promptPending = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    return sid !== undefined && unechoedOptimisticMessages(sid).length > 0;
  });

  const continuePending = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    return sid !== undefined && promptStore().isContinueTurnStarting(sid);
  });

  const working = computed<boolean>(() => {
    if (inFlight.value || turnActive.value || promptPending.value || continuePending.value) return true;
    const sid = sessionsStore().activeSessionId;
    return sid !== undefined && (latestMainAgentTurnRunning(sid) || isMainCompactingOrStarting(sid));
  });

  const activity = computed<ActivityState>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return 'idle';

    const inProject = sessionsStore().sessions.find((session) => session.id === sid)?.projectId !== undefined;
    const fromChat = (request: { agentId?: string }): boolean =>
      !inProject || isProjectChatRequest(request.agentId);

    const approvals = approvalsStore().approvalsBySession[sid] ?? [];
    if (approvals.some(fromChat)) return 'awaiting-approval';

    const questionList = approvalsStore().questionsBySession[sid] ?? [];
    if (questionList.some(fromChat)) return 'awaiting-question';

    if (working.value) return 'running';

    return 'idle';
  });

  function observeSessionBusyWindow(): () => void {
    return watch(
      [() => sessionsStore().activeSessionId, working],
      ([sid, isWorking]) => {
        if (sid !== undefined && isWorking) openSessionBusyWindow(sid);
        else closeSessionBusyWindow();
      },
    );
  }

  return {
    inFlight,
    isStartingFirstPrompt,
    turnActive,
    activeTurnError,
    activeTurnRetry,
    activeTurnEnd,
    working,
    activity,
    observeSessionBusyWindow,
  };
}

let sharedActivity: ReturnType<typeof createSessionActivity> | undefined;

export function useSessionActivity() {
  sharedActivity ??= createSessionActivity();
  return sharedActivity;
}
