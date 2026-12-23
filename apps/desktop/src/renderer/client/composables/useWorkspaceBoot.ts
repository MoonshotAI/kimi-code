import { createWorkspaceBoot } from '../client/boot';
import { sessionReadScope } from '../client/observationScope';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { useKimiConnection } from './useKimiConnection';
import { useModelProvider } from './useModelProvider';
import { usePinnedOrdering } from './usePinnedOrdering';
import { useSessionRoute, useSessionSelection } from './useSessionSelection';
import { useWorkspaceTrustState } from './useWorkspaceTrustState';
import { useWorkspaceViews } from './useWorkspaceViews';

function createSharedWorkspaceBoot() {
  const { connectEventsIfNeeded } = useKimiConnection();
  const { bindSessionRoute, leaveToDraft } = useSessionRoute();
  const { unpinSessions } = usePinnedOrdering();
  const sessionSelection = useSessionSelection();
  const { refreshSessionSidecars } = sessionSelection;
  const { observeWorkspace } = useWorkspaceTrustState();
  const { activeWorkspaceId } = useWorkspaceViews();
  return createWorkspaceBoot({
    connectEventsIfNeeded,
    modelProvider: useModelProvider(),
    bindSessionRoute,
    leaveToDraft,
    unpinSessions,
    sessionSelection,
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
