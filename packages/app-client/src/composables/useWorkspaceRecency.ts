import { watch } from 'vue';
import {
  currentActivityKeys,
  pruneRecencyFloor,
  reconcileRecencyFloor,
  reconcileWorkspaceOrder,
} from '@moonshot-ai/app-core/lib';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceViews } from './useWorkspaceViews';

export function useWorkspaceRecency() {
  const store = workspacesStore();
  const { workspaceRecencyKeys } = useWorkspaceViews();

  function reconcileOrder(currentIds: string[]): void {
    const next = reconcileWorkspaceOrder(currentIds, store.workspaceOrder, workspaceRecencyKeys.value);
    if (next !== null) store.reorderWorkspaces(next);
    const { next: prunedFloor, changed } = pruneRecencyFloor(store.workspaceRecencyFloor, new Set(currentIds));
    if (changed) store.setWorkspaceRecencyFloor(prunedFloor);
  }

  function observeWorkspaceRecency(): () => void {
    return watch(
      () => sessionsStore().sessions,
      (sessions) => {
        const current = currentActivityKeys(sessions, store.workspaceIdForSession);
        const { next, changed } = reconcileRecencyFloor(store.workspaceRecencyFloor, current);
        if (changed) store.setWorkspaceRecencyFloor(next);
      },
    );
  }

  return { reconcileOrder, observeWorkspaceRecency };
}
