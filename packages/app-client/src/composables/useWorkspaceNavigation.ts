import type { AppWorkspace } from '@moonshot-ai/app-core/api';
import { sortWorkspacesByRecent, workspaceRootKey, type SessionUrlMode } from '@moonshot-ai/app-core/lib';
import { filesStore } from '../stores/files';
import { hostsStore } from '../stores/hosts';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceViews } from './useWorkspaceViews';

export interface WorkspaceNavigation {
  selectSession: (sessionId: string, opts?: { skipTrack?: boolean }) => Promise<void>;
  writeSessionUrl: (sessionId: string | undefined, mode: SessionUrlMode) => void;
  setMainView: (view: 'chat' | 'sessionAdmin') => void;
  setSessionLoading: (loading: boolean) => void;
  setActiveSessionId: (id: string | undefined) => void;
}

export function useWorkspaceNavigation(navigation: WorkspaceNavigation) {
  const store = workspacesStore();
  const { activeWorkspaceId, mergedWorkspaces, workspacesView, workspaceRecencyKeys } = useWorkspaceViews();

  function leaveActiveSession(): void {
    navigation.setActiveSessionId(undefined);
    navigation.setSessionLoading(false);
    filesStore().clearFileDiff();
    navigation.writeSessionUrl(undefined, 'replace');
  }

  function openWorkspace(id: string): void {
    navigation.setMainView('chat');
    store.selectWorkspace(id);
    const sessionsInWs = sessionsStore().sessions.filter((s) => store.workspaceIdForSession(s) === id);
    if (sessionsInWs.length > 0) {
      const mostRecent = sessionsInWs[0];
      if (mostRecent && mostRecent.id !== sessionsStore().activeSessionId) {
        void navigation.selectSession(mostRecent.id, { skipTrack: true });
      }
    } else {
      navigation.setActiveSessionId(undefined);
      navigation.writeSessionUrl(undefined, 'push');
    }
  }

  function clearActiveSession(): void {
    navigation.setActiveSessionId(undefined);
    navigation.setSessionLoading(false);
    navigation.setMainView('chat');
    navigation.writeSessionUrl(undefined, 'push');
  }

  function openWorkspaceDraft(workspaceId: string, opts?: { entry?: 'newChat' | 'workspace' }): boolean {
    if (hostsStore().blocked(mergedWorkspaces.value.find((workspace) => workspace.id === workspaceId)?.hostId)) return false;
    if (opts?.entry !== undefined) promptStore().setDraftEntry(opts.entry);
    store.selectWorkspace(workspaceId);
    clearActiveSession();
    filesStore().clearFileDiff();
    return true;
  }

  function openNewSessionDraft(): boolean {
    const wsId = activeWorkspaceId.value;
    if (wsId && openWorkspaceDraft(wsId, { entry: 'newChat' })) return true;
    const fallback = workspacesView.value.find((workspace) => !hostsStore().blocked(workspace.hostId));
    if (fallback) return openWorkspaceDraft(fallback.id, { entry: 'newChat' });
    if (wsId) return false;
    clearActiveSession();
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
    leaveActiveSession,
    openWorkspace,
    clearActiveSession,
    openWorkspaceDraft,
    openNewSessionDraft,
    openMostRecentWorkspaceByRoot,
  };
}
