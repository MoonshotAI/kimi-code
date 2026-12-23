import { notifySessionDeleted, notifySessionDestroyed } from '../client/sessionLifecycle';
import { persistComposerDraftSnapshot } from '../lib/composerDraftLifecycle';
import { configureWorkspaceHooks } from '../lib/workspaceHooks';
import { setAuthHooks } from '../stores/auth';
import { setConfigHooks } from '../stores/config';
import { setHostsHooks } from '../stores/hosts';
import { sessionListStore, setSessionListHooks } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { setUiPreferencesHooks } from '../stores/uiPreferences';
import { warningsStore } from '../stores/warnings';
import { useModelProvider } from './useModelProvider';
import { useSessionAdmin } from './useSessionAdmin';
import { useSessionCleanup } from './useSessionCleanup';
import { useSessionProfile } from './useSessionProfile';
import { useSessionNavigation, useSessionRoute } from './useSessionSelection';
import { useWarningActions } from './useWarningActions';
import { useWorkspaceBoot } from './useWorkspaceBoot';
import { useWorkspaceLifecycle } from './useWorkspaceLifecycle';
import { useWorkspaceSkillsRefresh } from './useWorkspaceSkillsRefresh';

function installStoreHooks(): () => void {
  const { persistSessionProfile } = useSessionProfile();
  const { pushOperationFailure } = useWarningActions();
  const { load } = useWorkspaceBoot();
  const { removeHostWorkspaces, handleUnavailableHosts } = useWorkspaceLifecycle(useSessionNavigation());
  const { forgetWorkspaceSkillRoots } = useWorkspaceSkillsRefresh();
  const { invalidateSkillsForWorkspace, invalidateSkillsForSession } = useModelProvider();
  const { forgetSession } = useSessionCleanup();
  const { leaveSession } = useSessionRoute();
  const { dropSession } = useSessionAdmin();
  const resetWorkspaceHooks = configureWorkspaceHooks(persistSessionProfile);
  setConfigHooks({
    pushOperationFailure,
    pushConfigWarnings: warningsStore().pushConfigWarnings,
  });
  setUiPreferencesHooks({ pushOperationFailure });
  setAuthHooks({ reload: () => load(), pushOperationFailure });
  setHostsHooks({
    onHostsChanged: ({ removed, becameDisabled }) => {
      if (removed.length > 0) {
        const removedWorkspaces = removeHostWorkspaces(removed);
        for (const workspaceId of removedWorkspaces) {
          forgetWorkspaceSkillRoots(workspaceId);
          invalidateSkillsForWorkspace(workspaceId);
        }
        const removedSessions = sessionListStore().removeHostSessions(removed, removedWorkspaces);
        for (const sessionId of removedSessions) {
          invalidateSkillsForSession(sessionId);
          forgetSession(sessionId);
        }
      }
      if (becameDisabled.length > 0) {
        handleUnavailableHosts(becameDisabled);
      }
    },
  });
  setSessionListHooks({
    pushOperationFailure,
    onSessionsArchivedLocally: async (ids) => {
      const idSet = new Set(ids);
      for (const id of ids) forgetSession(id);
      const activeSessionId = sessionsStore().activeSessionId;
      if (activeSessionId !== undefined && idSet.has(activeSessionId)) {
        await leaveSession();
      }
    },
    onSessionDeletedLocally: async (id) => {
      persistComposerDraftSnapshot(id, '');
      forgetSession(id);
      dropSession(id);
      notifySessionDestroyed(id);
      notifySessionDeleted(id);
      if (sessionsStore().activeSessionId === id) await leaveSession();
    },
    notify: warningsStore().pushWarning,
  });
  return () => {
    resetWorkspaceHooks();
    setConfigHooks(null);
    setUiPreferencesHooks(null);
    setAuthHooks(null);
    setHostsHooks(null);
    setSessionListHooks(null);
  };
}

export function useStoreHooks() {
  return { installStoreHooks };
}
