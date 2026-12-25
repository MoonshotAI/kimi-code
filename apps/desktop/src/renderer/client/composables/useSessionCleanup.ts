import { sessionReadScope } from '../client/observationScope';
import { composerAttachmentStore } from '../lib/composerAttachmentStore';
import { agentStatesStore } from '../stores/agentStates';
import { approvalsStore } from '../stores/approvals';
import { connectionStore } from '../stores/connection';
import { filesStore } from '../stores/files';
import { goalStore } from '../stores/goal';
import { modeStore } from '../stores/mode';
import { permissionsStore } from '../stores/permissions';
import { promptStore } from '../stores/prompt';
import { sessionInfoStore } from '../stores/sessionInfo';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { sessionViewsStore } from '../stores/sessionViews';
import { tasksStore } from '../stores/tasks';
import { warningsStore } from '../stores/warnings';
import { useConversations } from './useConversations';
import { useInteractionNotifications } from './useInteractionNotifications';
import { useMainTurnLifecycle } from './useMainTurnLifecycle';
import { usePinnedOrdering } from './usePinnedOrdering';
import { useSideChat } from './useSideChat';
import { projectActions } from './projectActions';

function forgetSession(sessionId: string): void {
  const { auxiliaryConversations, mainConversations, mainConversationProjector } = useConversations();
  const { clearSideChatForSession } = useSideChat();
  const { removeSession } = sessionsStore();
  const { forgetInteractionNotifications } = useInteractionNotifications();
  const { forgetMainTurnState } = useMainTurnLifecycle();
  const { unpinSession } = usePinnedOrdering();
  sessionReadScope.forget(sessionId);
  composerAttachmentStore.clear(sessionId);
  connectionStore().forgetSession(sessionId);
  auxiliaryConversations.forget(sessionId);
  mainConversations.forget(sessionId);
  mainConversationProjector.forget(sessionId);
  clearSideChatForSession(sessionId);
  removeSession(sessionId);
  sessionRuntimeStore().$resetSession(sessionId);
  approvalsStore().$resetSession(sessionId);
  tasksStore().$resetSession(sessionId);
  agentStatesStore().$resetSession(sessionId);
  goalStore().$resetSession(sessionId);
  filesStore().clearSessionGitStatus(sessionId);
  filesStore().clearSessionFileTree(sessionId);
  sessionInfoStore().$resetSession(sessionId);
  projectActions().$resetSession(sessionId);
  promptStore().clearOptimisticMessages(sessionId);
  forgetInteractionNotifications(sessionId);
  forgetMainTurnState(sessionId);
  promptStore().forgetLocalTurnState(sessionId);
  warningsStore().forgetSessionWarnings(sessionId);
  promptStore().clearQueued(sessionId);
  promptStore().clearQueue(sessionId);
  promptStore().setPendingCompaction(sessionId, undefined);
  promptStore().clearInFlight(sessionId);
  modeStore().forgetSession(sessionId);
  permissionsStore().clearSession(sessionId);
  unpinSession(sessionId);
  sessionViewsStore().clearUnread(sessionId);
}

export function useSessionCleanup() {
  return { forgetSession };
}
