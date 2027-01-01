import { findPromptTurn } from '../../core/conversation';
import { createPromptPipeline } from '../client/usePromptPipeline';
import { modelSwitchConfirmStore } from '../stores/modelSwitchConfirm';
import { sessionsStore } from '../stores/sessions';
import { useMainConversation } from './useMainConversation';
import { useChatGate, useModelProvider } from './useModelProvider';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import { useSessionActivity } from './useSessionActivity';
import { useSendDrafts } from './useSendDrafts';
import { useSessionProfile } from './useSessionProfile';
import { useSessionRoute, useSessionSelection } from './useSessionSelection';
import { useSideChat } from './useSideChat';

function createSharedPromptPipeline() {
  const { upsertSessionSorted } = sessionsStore();
  const { mainTurnsOf, mainTurnRunning, isMainCompactingOrStarting, mainWaitForWaiting } = useMainConversation();
  const { nextOptimisticMsgId, unechoedOptimisticMessages, mainPromptIdToAbort } = useOptimisticPrompts();
  const { activity } = useSessionActivity();
  const { persistSessionProfile, whenSessionProfileSettled } = useSessionProfile();
  const { mapSendAuthFailure } = useChatGate();
  const { selectSession } = useSessionSelection();
  const { watchDraftEntry } = useSessionRoute();
  return createPromptPipeline({
    sideChat: useSideChat(),
    modelProvider: useModelProvider(),
    activity,
    nextOptimisticMsgId,
    persistSessionProfile,
    whenSessionProfileSettled,
    mapSendAuthFailure,
    isMainTurnRunning: mainTurnRunning,
    hasUnechoedPrompt: (sessionId) => unechoedOptimisticMessages(sessionId).length > 0,
    transcriptHasPrompt: (sessionId, promptId) => findPromptTurn(mainTurnsOf(sessionId), promptId) !== undefined,
    isCompacting: isMainCompactingOrStarting,
    isQueueHeld: (sessionId) => modelSwitchConfirmStore().holdsPromptQueue(sessionId),
    isMainWaitForWaiting: mainWaitForWaiting,
    promptIdToAbort: mainPromptIdToAbort,
    lastAgentTurnId: (sessionId) => mainTurnsOf(sessionId).findLast((turn) => turn.kind === 'agent')?.turn_id,
    selectSession,
    upsertSessionSorted,
    watchDraftEntry,
    clearRestoredDraftAfterResume: (sessionId, snapshot) => {
      if (sessionsStore().activeSessionId === sessionId) useSendDrafts().clearAfterDispatch(snapshot);
    },
  });
}

let sharedPipeline: ReturnType<typeof createSharedPromptPipeline> | undefined;

export function usePromptPipeline() {
  sharedPipeline ??= createSharedPromptPipeline();
  return sharedPipeline;
}
