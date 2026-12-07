import { computed } from 'vue';
import type { WorkspaceView } from '@moonshot-ai/app-core/client/types';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { panelRoots, type PanelRoots } from '@moonshot-ai/app-core/lib';
import { hostsStore } from '../stores/hosts';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';

function createWorkspaceViews() {
  const store = workspacesStore();

  function firstAvailableWorkspaceId(excludedIds?: ReadonlySet<string>): string | null {
    return store.workspacesView.find((w) => !excludedIds?.has(w.id) && !hostsStore().unavailable(w.hostId))?.id ?? null;
  }

  const activeWorkspaceId = computed<string | null>(() => {
    const id = store.storedActiveWorkspaceId;
    if (id && store.visibleWorkspaceIds.has(id)) return id;
    return firstAvailableWorkspaceId();
  });

  const visibleWorkspace = computed<WorkspaceView | null>(() => {
    const id = activeWorkspaceId.value;
    return id ? store.workspaceById.get(id) ?? null : null;
  });

  const isLocalWorkspace = computed<boolean>(() => visibleWorkspace.value?.hostId === undefined);

  const activePanelRoots = computed<PanelRoots>(() => {
    const sessionId = sessionsStore().activeSessionId;
    const session = sessionId === undefined ? undefined : sessionsStore().sessions.find((s) => s.id === sessionId);
    return session === undefined ? panelRoots(undefined, visibleWorkspace.value ?? undefined) : store.sessionPanelRoots(session);
  });

  const activePanelRoot = computed<string>(() => activePanelRoots.value.root);

  function defaultCreateHostId(): string | undefined {
    const currentHostId = visibleWorkspace.value?.hostId;
    const usable = hostsStore().hosts.filter((host) => !hostsStore().blocked(host.id));
    if (currentHostId !== undefined && usable.some((host) => host.id === currentHostId)) return currentHostId;
    if (store.workspacesView.length === 0 && usable.length === 1 && usable[0]?.status === 'ready') {
      return usable[0].id;
    }
    return undefined;
  }

  function removeWorkspaceMessage(id: string, tr: Translator): string {
    const workspace = store.mergedWorkspaces.find((w) => w.id === id);
    const name = store.workspaceById.get(id)?.name ?? id;
    const hostId = workspace?.hostId;
    if (hostId !== undefined) {
      const device = hostsStore().hostLabel(hostId, tr);
      return tr(
        hostsStore().unavailable(hostId)
          ? 'workspace.removeWorkspaceConfirmHostOffline'
          : 'workspace.removeWorkspaceConfirmHost',
        { name, device },
      );
    }
    return tr(workspace?.kind === 'managed' ? 'workspace.removeWorkspaceConfirmProject' : 'workspace.removeWorkspaceConfirmDir', { name });
  }

  return {
    activeWorkspaceId,
    firstAvailableWorkspaceId,
    visibleWorkspace,
    isLocalWorkspace,
    activePanelRoots,
    activePanelRoot,
    defaultCreateHostId,
    removeWorkspaceMessage,
  };
}

let sharedViews: ReturnType<typeof createWorkspaceViews> | undefined;

export function useWorkspaceViews() {
  sharedViews ??= createWorkspaceViews();
  return sharedViews;
}
