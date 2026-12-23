import { watch } from 'vue';
import { logWarn } from '@moonshot-ai/app-core/lib';
import { sessionReadScope } from '../client/observationScope';
import { filesStore } from '../stores/files';
import { hostsStore } from '../stores/hosts';
import { modelsStore } from '../stores/models';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceFiles } from './useWorkspaceFiles';
import { useWorkspaceSkillsRefresh } from './useWorkspaceSkillsRefresh';
import { useWorkspaceTrustState } from './useWorkspaceTrustState';
import { useWorkspaceViews } from './useWorkspaceViews';

function loadHostSessions(hostId: string): void {
  for (const workspace of workspacesStore().workspaces) {
    if (workspace.hostId === hostId) void sessionListStore().loadFirstWorkspacePage(workspace.id);
  }
}

export function useHostWorkspaceRefresh() {
  const { activeWorkspaceId, visibleWorkspace } = useWorkspaceViews();
  const { activeWorkspaceTrust, observeWorkspace } = useWorkspaceTrustState();
  const { hasFailedSkillsRefresh, refreshSkillsForRoots } = useWorkspaceSkillsRefresh();
  const { loadGitStatus, refreshFileTree } = useWorkspaceFiles();

  function loadActiveHostModels(hostId: string): void {
    if (hostId !== visibleWorkspace.value?.hostId) return;
    void modelsStore().loadHostCatalog(hostId).catch((err: unknown) => {
      logWarn('[kimi-code] loading models from SSH host failed', hostId, err);
    });
  }

  function observeActiveHostModels(): () => void {
    return watch(
      () => visibleWorkspace.value?.hostId,
      (hostId) => {
        modelsStore().setActiveHost(hostId);
        if (hostId !== undefined && hostsStore().hostFor(hostId)?.status === 'ready') loadActiveHostModels(hostId);
      },
      { immediate: true },
    );
  }

  function refreshActiveHostWorkspace(hostId: string): void {
    const workspace = workspacesStore().workspaces.find(
      (candidate) => candidate.id === activeWorkspaceId.value && candidate.hostId === hostId,
    );
    if (workspace === undefined) return;
    if (activeWorkspaceTrust.value === undefined) observeWorkspace(workspace.id);
    if (hasFailedSkillsRefresh(workspace)) refreshSkillsForRoots(workspace);
    const sid = sessionsStore().activeSessionId;
    if (sid !== undefined) {
      void loadGitStatus(sid, sessionReadScope.options(sid));
      if (filesStore().fileTreeBySession[sid] !== undefined) void refreshFileTree(sid);
      return;
    }
    const treeKey = `workspace:${workspace.root}`;
    if (filesStore().fileTreeBySession[treeKey] !== undefined) {
      void refreshFileTree(treeKey, { workspaceId: workspace.id, root: workspace.root });
    }
  }

  return { loadHostSessions, loadActiveHostModels, observeActiveHostModels, refreshActiveHostWorkspace };
}
