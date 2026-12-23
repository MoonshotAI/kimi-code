import { createSessionRoute } from '../client/sessionRoute';
import { createSessionSelection } from '../client/sessionSelection';
import { sessionsStore } from '../stores/sessions';
import { useConversations } from './useConversations';
import { useMainAgentState } from './useMainAgentState';
import { useMainConversation } from './useMainConversation';
import { useModelProvider } from './useModelProvider';
import { useSessionMutations } from './useSessionMutations';
import type { WorkspaceNavigation } from './useWorkspaceNavigation';

const MAIN_AGENT_ID = 'main';

function createSharedSessionSelection() {
  const { appendSession } = sessionsStore();
  const { mainConversations } = useConversations();
  const { hasLoadedMessages, whenMainConversationLoaded } = useMainConversation();
  const { markSessionStatusSettled } = useMainAgentState();
  const { setActiveSessionId } = useSessionMutations();
  return createSessionSelection({
    modelProvider: useModelProvider(),
    hasLoadedMessages,
    whenMainConversationLoaded,
    prefetchMainConversation: (sessionId) => {
      mainConversations.prefetch(sessionId, MAIN_AGENT_ID);
    },
    markSessionStatusSettled,
    appendSession,
    setActiveSessionId,
    writeSessionUrl: (sessionId, mode) => useSessionRoute().writeSessionUrl(sessionId, mode),
  });
}

function createSharedSessionRoute() {
  const { selectSession, fetchSessionIntoList, beginNavigation, isCurrentNavigation } = useSessionSelection();
  const { setActiveSessionId } = useSessionMutations();
  return createSessionRoute({
    selectSession,
    fetchSessionIntoList,
    setActiveSessionId,
    beginNavigation,
    isCurrentNavigation,
  });
}

let sharedSelection: ReturnType<typeof createSharedSessionSelection> | undefined;
let sharedRoute: ReturnType<typeof createSharedSessionRoute> | undefined;

export function useSessionSelection() {
  sharedSelection ??= createSharedSessionSelection();
  return sharedSelection;
}

export function useSessionRoute() {
  sharedRoute ??= createSharedSessionRoute();
  return sharedRoute;
}

const sessionNavigation: WorkspaceNavigation = {
  selectSession: (sessionId, opts) => {
    const { selectSession } = useSessionSelection();
    return selectSession(sessionId, opts);
  },
  openDraft: (entry) => {
    const { openDraft } = useSessionRoute();
    openDraft(entry);
  },
  leaveToDraft: () => {
    const { leaveToDraft } = useSessionRoute();
    leaveToDraft();
  },
};

export function useSessionNavigation(): WorkspaceNavigation {
  return sessionNavigation;
}
