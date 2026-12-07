import { newSessionEnvironmentStore, type NewSessionEnvironmentHost } from '../stores/newSessionEnvironment';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceViews } from './useWorkspaceViews';

export const clientNewSessionEnvironmentHost: NewSessionEnvironmentHost = {
  workspace: (workspaceId) => workspacesStore().mergedWorkspaces.find((workspace) => workspace.id === workspaceId),
  activeWorkspaceId: () => {
    const { activeWorkspaceId } = useWorkspaceViews();
    return activeWorkspaceId.value;
  },
};

export function useNewSessionEnvironment() {
  const store = newSessionEnvironmentStore();
  store.bindHost(clientNewSessionEnvironmentHost);
  return store;
}
