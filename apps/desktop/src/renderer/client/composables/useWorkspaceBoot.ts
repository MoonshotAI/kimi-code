import { createWorkspaceBoot } from '../client/boot';
import { sessionReadScope, workspaceReadScope } from '../client/observationScope';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { useConversations } from './useConversations';
import { useKimiConnection } from './useKimiConnection';
import { useModelProvider } from './useModelProvider';
import { usePinnedOrdering } from './usePinnedOrdering';
import { useSessionRoute, useSessionSelection } from './useSessionSelection';
import { useWorkspaceTrustState } from './useWorkspaceTrustState';
import { useWorkspaceViews } from './useWorkspaceViews';

const MAIN_AGENT_ID = 'main';

function createSharedWorkspaceBoot() {
  const { connectEventsIfNeeded } = useKimiConnection();
  const { bindSessionRoute, leaveToDraft } = useSessionRoute();
  const { unpinSessions } = usePinnedOrdering();
  const sessionSelection = useSessionSelection();
  const { refreshSessionSidecars } = sessionSelection;
  const { ensureWorkspaceTrust, observeWorkspace } = useWorkspaceTrustState();
  const { activeWorkspaceId } = useWorkspaceViews();
  const { mainConversations } = useConversations();
  return createWorkspaceBoot({
    connectEventsIfNeeded,
    modelProvider: useModelProvider(),
    bindSessionRoute,
    leaveToDraft,
    unpinSessions,
    sessionSelection,
    prefetchConversation: (sessionId) => {
      mainConversations.prefetch(sessionId, MAIN_AGENT_ID);
    },
    settleWorkspaceTrust: async () => {
      const id = activeWorkspaceId.value;
      if (id !== null) await ensureWorkspaceTrust(id, workspaceReadScope.options(id));
    },
    resumeObservationReads: () => {
      const sid = sessionsStore().activeSessionId;
      if (sessionReadScope.activate(sid) && sid !== undefined) {
        refreshSessionSidecars(sid, {
          skipStatus: sessionRuntimeStore().sessionStatusSettledBySession[sid] === true,
        });
      }
      observeWorkspace(activeWorkspaceId.value);
    },
  });
}

let sharedBoot: ReturnType<typeof createSharedWorkspaceBoot> | undefined;

export function useWorkspaceBoot() {
  sharedBoot ??= createSharedWorkspaceBoot();
  return sharedBoot;
}
