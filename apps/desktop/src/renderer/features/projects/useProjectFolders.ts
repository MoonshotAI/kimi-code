import { computed } from 'vue';
import { useWorkspaceViews } from '../../client/composables';

export function useLocalProjectFolders() {
  const { workspacesView } = useWorkspaceViews();
  return computed(() => workspacesView.value.filter((ws) => !ws.hostId));
}
