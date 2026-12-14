import { newSessionEnvironmentStore, type NewSessionEnvironmentHost } from '../stores/newSessionEnvironment';
import { useWorkspaceViews } from './useWorkspaceViews';

export const clientNewSessionEnvironmentHost: NewSessionEnvironmentHost = {
  workspace: (workspaceId) => {
    const { mergedWorkspaces } = useWorkspaceViews();
    return mergedWorkspaces.value.find((workspace) => workspace.id === workspaceId);
  },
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
