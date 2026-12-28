import type { AppWorkspace } from '../../core/api';
import { sortWorkspacesByRecent, workspaceRootKey } from '../../core/lib';
import { hostsStore } from '../stores/hosts';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useSessionNavigation } from './useSessionSelection';
import { useWorkspaceViews } from './useWorkspaceViews';

export interface WorkspaceNavigation {
  selectSession: (sessionId: string, opts?: { skipTrack?: boolean }) => Promise<void>;
  openDraft: (entry?: 'newChat' | 'workspace') => void;
  leaveToDraft: () => void;
}

export function createWorkspaceNavigation(navigation: WorkspaceNavigation) {
  const store = workspacesStore();
  const { activeWorkspaceId, mergedWorkspaces, workspacesView, workspaceRecencyKeys } = useWorkspaceViews();

  function openWorkspace(id: string): void {
    store.selectWorkspace(id);
    const mostRecent = sessionsStore().sessions.find((s) => store.workspaceIdForSession(s) === id);
    if (mostRecent === undefined) navigation.openDraft();
    else void navigation.selectSession(mostRecent.id, { skipTrack: true });
  }

  function openWorkspaceDraft(workspaceId: string, opts?: { entry?: 'newChat' | 'workspace' }): boolean {
    if (hostsStore().blocked(mergedWorkspaces.value.find((workspace) => workspace.id === workspaceId)?.hostId)) return false;
    store.selectWorkspace(workspaceId);
    navigation.openDraft(opts?.entry);
    return true;
  }

  function openNewSessionDraft(): boolean {
    const wsId = activeWorkspaceId.value;
    if (wsId && openWorkspaceDraft(wsId, { entry: 'newChat' })) return true;
    const fallback = workspacesView.value.find((workspace) => !hostsStore().blocked(workspace.hostId));
    if (fallback) return openWorkspaceDraft(fallback.id, { entry: 'newChat' });
    if (wsId) return false;
    navigation.openDraft();
    return true;
  }

  function openMostRecentWorkspaceByRoot(root: string, newChat = false): AppWorkspace | undefined {
    const rootKey = workspaceRootKey(root);
    const candidates = mergedWorkspaces.value.filter(
      (workspace) => workspace.hostId === undefined && workspaceRootKey(workspace.root) === rootKey,
    );
    const existing = sortWorkspacesByRecent(candidates, workspaceRecencyKeys.value)[0];
    if (existing === undefined) return undefined;
    if (newChat) openWorkspaceDraft(existing.id, { entry: 'newChat' });
    else openWorkspace(existing.id);
    return existing;
  }

  return {
    openWorkspace,
    openWorkspaceDraft,
    openNewSessionDraft,
    openMostRecentWorkspaceByRoot,
  };
}

let sharedNavigation: ReturnType<typeof createWorkspaceNavigation> | undefined;

export function useWorkspaceNavigation() {
  sharedNavigation ??= createWorkspaceNavigation(useSessionNavigation());
  return sharedNavigation;
}
