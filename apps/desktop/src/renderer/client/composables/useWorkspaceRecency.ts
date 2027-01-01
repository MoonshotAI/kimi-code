import { watch } from 'vue';
import {
  pruneRecencyFloor,
  reconcileRecencyFloor,
  reconcileWorkspaceOrder,
  workspaceActivityKeys,
} from '../../core/lib';
import { hostsStore } from '../stores/hosts';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceViews } from './useWorkspaceViews';

export function useWorkspaceRecency() {
  const store = workspacesStore();
  const { mergedWorkspaces, workspaceRecencyKeys } = useWorkspaceViews();

  function reconcileOrder(currentIds: string[]): void {
    const next = reconcileWorkspaceOrder(currentIds, store.workspaceOrder, workspaceRecencyKeys.value);
    if (next !== null) store.reorderWorkspaces(next);
    const { next: prunedFloor, changed } = pruneRecencyFloor(store.workspaceRecencyFloor, new Set(currentIds));
    if (changed) store.setWorkspaceRecencyFloor(prunedFloor);
  }

  function observeWorkspaceRecency(): () => void {
    return watch(
      () => [sessionsStore().sessions, sessionsStore().pinnedSessionIds] as const,
      ([sessions, pinnedSessionIds]) => {
        const pinned = new Set(pinnedSessionIds);
        const activity = workspaceActivityKeys(sessions, pinned, store.workspaceIdForSession);
        const { next, changed } = reconcileRecencyFloor(store.workspaceRecencyFloor, activity, pinned);
        if (changed) store.setWorkspaceRecencyFloor(next);
      },
    );
  }

  function observeWorkspaceOrder(): () => void {
    return watch(
      () =>
        [
          mergedWorkspaces.value.map((w) => w.id).join('\0'),
          sessionShellStore().loading,
          hostsStore().loaded && hostsStore().hosts.every((host) => host.status === 'ready'),
        ] as const,
      ([idsKey, loading, everyHostListed]) => {
        if (loading || !everyHostListed) return;
        const current = idsKey ? idsKey.split('\0') : [];
        reconcileOrder(current);
      },
    );
  }

  return { reconcileOrder, observeWorkspaceRecency, observeWorkspaceOrder };
}
