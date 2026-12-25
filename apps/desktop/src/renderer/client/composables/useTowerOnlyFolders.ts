import { watch } from 'vue';
import { sessionListStore } from '../stores/sessionList';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceViews } from './useWorkspaceViews';

export function useTowerOnlyFolders() {
  const { towerOnlyWorkspaceIds } = useWorkspaceViews();

  function observeTowerOnlyFolders(): () => void {
    return watch(
      () => {
        const { sessionsHasMoreByWorkspace, sessionsCursorByWorkspace } = workspacesStore();
        return [...towerOnlyWorkspaceIds.value]
          .filter((id) => sessionsHasMoreByWorkspace[id] === true)
          .map((id) => `${id}\0${sessionsCursorByWorkspace[id] ?? ''}`);
      },
      (pages, before) => {
        for (const page of pages) {
          if (before?.includes(page) !== true) void sessionListStore().loadMoreSessions(page.split('\0')[0]!);
        }
      },
      { immediate: true },
    );
  }

  return { observeTowerOnlyFolders };
}
