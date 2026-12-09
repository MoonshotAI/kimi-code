import {
  insertPinnedOrderKey,
  moveInOrder,
  pinSessionId,
  pinnedSessionKey,
  pinnedWorkspaceKey,
  reconcilePinnedOrder,
  splitPinnedOrder,
  unpinSessionId,
  type DropPosition,
  type PinnedInsertTarget,
} from '@moonshot-ai/app-core/lib';
import { pinnedOrderStore } from '../stores/pinnedOrder';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';

export function usePinnedOrdering() {
  const order = pinnedOrderStore();
  const sessions = sessionsStore();
  const workspaces = workspacesStore();

  function reconciledOrder(): string[] {
    return reconcilePinnedOrder(
      order.pinnedOrder,
      workspaces.pinnedWorkspaceIds,
      sessions.pinnedSessionIds,
    );
  }

  function commitOrder(nextOrder: string[]): void {
    order.commitOrder(nextOrder);
    const { workspaceIds, sessionIds } = splitPinnedOrder(nextOrder);
    workspaces.setPinnedWorkspaceIds(workspaceIds);
    sessions.setPinnedSessionIds(sessionIds);
  }

  function placeKey(key: string, target?: PinnedInsertTarget): void {
    commitOrder(insertPinnedOrderKey(reconciledOrder(), key, target));
  }

  function pinSession(id: string, target?: PinnedInsertTarget): void {
    if (!target && sessions.pinnedSessionIds.includes(id)) return;
    sessions.setPinnedSessionIds(pinSessionId(sessions.pinnedSessionIds, id));
    placeKey(pinnedSessionKey(id), target);
  }

  function unpinSession(id: string): void {
    const next = unpinSessionId(sessions.pinnedSessionIds, id);
    order.removeKeys([pinnedSessionKey(id)]);
    sessions.setPinnedSessionIds(next);
  }

  function unpinSessions(ids: string[]): void {
    const stale = new Set(ids);
    order.removeKeys(ids.map((id) => pinnedSessionKey(id)));
    sessions.setPinnedSessionIds(sessions.pinnedSessionIds.filter((id) => !stale.has(id)));
  }

  function togglePinSession(id: string): void {
    if (sessions.pinnedSessionIds.includes(id)) unpinSession(id);
    else pinSession(id);
  }

  function pinWorkspace(id: string, target?: PinnedInsertTarget): void {
    if (!target && workspaces.pinnedWorkspaceIds.includes(id)) return;
    if (!workspaces.pinnedWorkspaceIds.includes(id)) {
      workspaces.setPinnedWorkspaceIds([...workspaces.pinnedWorkspaceIds, id]);
    }
    placeKey(pinnedWorkspaceKey(id), target);
  }

  function unpinWorkspace(id: string): void {
    order.removeKeys([pinnedWorkspaceKey(id)]);
    if (!workspaces.pinnedWorkspaceIds.includes(id)) return;
    workspaces.setPinnedWorkspaceIds(workspaces.pinnedWorkspaceIds.filter((existing) => existing !== id));
  }

  function togglePinWorkspace(id: string): void {
    if (workspaces.pinnedWorkspaceIds.includes(id)) unpinWorkspace(id);
    else pinWorkspace(id);
  }

  function reorderPinned(fromKey: string, toKey: string, position: DropPosition): void {
    const base = reconciledOrder();
    const next = moveInOrder(base, fromKey, toKey, position);
    if (next === base) return;
    commitOrder(next);
  }

  return {
    pinSession,
    unpinSession,
    unpinSessions,
    togglePinSession,
    pinWorkspace,
    unpinWorkspace,
    togglePinWorkspace,
    reorderPinned,
  };
}
