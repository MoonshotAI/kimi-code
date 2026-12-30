import { reactive, watch } from 'vue';
import { getClientApi } from '../client/api';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceViews } from './useWorkspaceViews';

const ORDINARY_PROBE_PAGE_SIZE = 50;
const ordinaryMoreByFolder = reactive(new Map<string, { cursor: string; more: boolean }>());

export function folderShowsMore(workspaceId: string, holdsTowerChats: boolean): boolean {
  const { sessionsHasMoreByWorkspace, sessionsCursorByWorkspace } = workspacesStore();
  if (sessionsHasMoreByWorkspace[workspaceId] !== true) return false;
  const cursor = sessionsCursorByWorkspace[workspaceId];
  if (!holdsTowerChats || cursor === undefined) return true;
  const known = ordinaryMoreByFolder.get(workspaceId);
  return known?.cursor === cursor && known.more;
}

async function probeOrdinaryMore(workspaceId: string, cursor: string): Promise<void> {
  let more = true;
  try {
    const page = await getClientApi().listSessions(
      { workspaceId, pageSize: ORDINARY_PROBE_PAGE_SIZE, beforeId: cursor, hasPrompt: true, excludeProjectChats: true },
      { background: true },
    );
    const loaded = new Set(sessionsStore().sessions.map((s) => s.id));
    more = page.hasMore || page.items.some((s) => !loaded.has(s.id));
  } catch {
    more = true;
  }
  ordinaryMoreByFolder.set(workspaceId, { cursor, more });
}

export function useTowerOnlyFolders() {
  const { towerOnlyWorkspaceIds, towerChatWorkspaceIds } = useWorkspaceViews();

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

  function observeFolderShowMore(): () => void {
    return watch(
      () => {
        const { sessionsHasMoreByWorkspace, sessionsCursorByWorkspace } = workspacesStore();
        return [...towerChatWorkspaceIds.value]
          .filter((id) => sessionsHasMoreByWorkspace[id] === true && sessionsCursorByWorkspace[id] !== undefined)
          .map((id) => `${id}\0${sessionsCursorByWorkspace[id]}`);
      },
      (folders, before) => {
        for (const folder of folders) {
          const [id, cursor] = folder.split('\0') as [string, string];
          if (before?.includes(folder) !== true) void probeOrdinaryMore(id, cursor);
        }
      },
      { immediate: true },
    );
  }

  return { observeTowerOnlyFolders, observeFolderShowMore };
}
