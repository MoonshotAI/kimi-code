import { logWarn } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import { track } from '../contracts';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore, type WorkspaceLifecycleEvent } from '../stores/workspaces';
import { useWorkspaceNavigation, type WorkspaceNavigation } from './useWorkspaceNavigation';
import { useWorkspaceViews } from './useWorkspaceViews';

interface HostSelection {
  sessionAffected: boolean;
  workspaceAffected: boolean;
}

export function useWorkspaceLifecycle(navigation: WorkspaceNavigation) {
  const store = workspacesStore();
  const { leaveActiveSession } = useWorkspaceNavigation(navigation);
  const { firstAvailableWorkspaceId, mergedWorkspaces, workspaceById, workspacesView } = useWorkspaceViews();

  function migrateActiveWorkspaceAfterRemoval(excludedIds?: ReadonlySet<string>): void {
    store.setStoredActiveWorkspaceId(firstAvailableWorkspaceId(excludedIds));
  }

  function activeSession() {
    const activeSid = sessionsStore().activeSessionId;
    return activeSid ? sessionsStore().sessions.find((s) => s.id === activeSid) : undefined;
  }

  function isStoredActiveWorkspace(id: string, root: string): boolean {
    return store.storedActiveWorkspaceId === id || store.storedActiveWorkspaceId === root;
  }

  function hostWorkspaceIds(hostSet: ReadonlySet<string>): string[] {
    return mergedWorkspaces.value
      .filter((w) => w.hostId !== undefined && hostSet.has(w.hostId))
      .map((w) => w.id);
  }

  function inspectHostSelection(hostSet: ReadonlySet<string>, affectedWorkspaceIds: ReadonlySet<string>): HostSelection {
    const session = activeSession();
    const sessionWsId =
      session?.workspaceId ??
      (session?.cwd !== undefined ? store.workspaceIdForSession(session) : undefined);
    const sessionHostId =
      session?.hostId ??
      (sessionWsId ? mergedWorkspaces.value.find((w) => w.id === sessionWsId)?.hostId : undefined);
    const storedId = store.storedActiveWorkspaceId;
    const storedHostId = storedId ? workspaceById.value.get(storedId)?.hostId : undefined;
    return {
      sessionAffected:
        (sessionHostId !== undefined && hostSet.has(sessionHostId)) ||
        (sessionWsId !== undefined && affectedWorkspaceIds.has(sessionWsId)),
      workspaceAffected:
        (storedHostId !== undefined && hostSet.has(storedHostId)) ||
        (storedId !== null && affectedWorkspaceIds.has(storedId)),
    };
  }

  function applyHostSelectionExit(selection: HostSelection, excludedWorkspaceIds: ReadonlySet<string>): void {
    if (selection.workspaceAffected) migrateActiveWorkspaceAfterRemoval(excludedWorkspaceIds);
    if ((selection.sessionAffected || selection.workspaceAffected) && sessionsStore().activeSessionId !== undefined) {
      leaveActiveSession();
    }
  }

  function handleUnavailableHosts(hostIds: readonly string[]): void {
    if (hostIds.length === 0) return;
    const hostSet = new Set(hostIds);
    const affected = hostWorkspaceIds(hostSet);
    const affectedSet = new Set(affected);
    const selection = inspectHostSelection(hostSet, affectedSet);
    store.clearWorkspaceTrustState(affected);
    applyHostSelectionExit(selection, affectedSet);
  }

  function removeHostWorkspaces(hostIds: readonly string[]): string[] {
    if (hostIds.length === 0) return [];
    const hostSet = new Set(hostIds);
    const affected = hostWorkspaceIds(hostSet);
    const affectedSet = new Set(affected);
    const selection = inspectHostSelection(hostSet, affectedSet);
    store.removeHostWorkspaceEntries(hostSet, affected);
    applyHostSelectionExit(selection, affectedSet);
    return affected;
  }

  function applyWorkspaceEvent(event: WorkspaceLifecycleEvent): void {
    if (event.type === 'workspaceCreated' || event.type === 'workspaceUpdated') {
      store.upsertWorkspacePreserveOrder(event.workspace);
      return;
    }
    const root = store.workspaces.find((w) => w.id === event.workspaceId)?.root ?? event.root;
    store.hideWorkspace(event.workspaceId);
    store.settleRemoval(event.workspaceId);
    store.removeWorkspaceEntries(event.workspaceId);
    if (isStoredActiveWorkspace(event.workspaceId, root)) {
      migrateActiveWorkspaceAfterRemoval();
      leaveActiveSession();
    }
  }

  async function deleteWorkspace(id: string): Promise<void> {
    const workspace =
      store.workspaces.find((w) => w.id === id) ??
      mergedWorkspaces.value.find((w) => w.id === id);
    const root = workspace?.root ?? id;
    const kind = workspace?.kind === 'managed' ? 'wm' : 'wd';
    const session = activeSession();
    const removingActiveWorkspace = isStoredActiveWorkspace(id, root);
    const activeSessionInRemovedWorkspace = session !== undefined && store.sessionBelongsToWorkspace(session, id);
    store.hideWorkspace(id);
    store.holdRemoval(id);
    let removed = false;
    try {
      await getClientApi().deleteWorkspace(id);
      removed = true;
      store.settleRemoval(id);
    } catch (err) {
      logWarn('[kimi-code] deleteWorkspace registry cleanup failed for', id, err);
    }
    store.removeWorkspaceEntries(id);
    if (removed) {
      track('workspace_removed', {
        workspace_count: workspacesView.value.length,
        kind,
      });
    }
    if (removingActiveWorkspace || activeSessionInRemovedWorkspace) {
      migrateActiveWorkspaceAfterRemoval();
      leaveActiveSession();
    }
  }

  return {
    applyWorkspaceEvent,
    deleteWorkspace,
    removeHostWorkspaces,
    handleUnavailableHosts,
  };
}
