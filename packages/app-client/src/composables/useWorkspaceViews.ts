import { computed } from 'vue';
import type { WorkspaceView } from '@moonshot-ai/app-core/client/types';
import { panelRoots, type PanelRoots } from '@moonshot-ai/app-core/lib';
import { hostsStore } from '../stores/hosts';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';

function createWorkspaceViews() {
  const store = workspacesStore();

  const visibleWorkspace = computed<WorkspaceView | null>(() => {
    const id = store.activeWorkspaceId;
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

  return {
    visibleWorkspace,
    isLocalWorkspace,
    activePanelRoots,
    activePanelRoot,
    defaultCreateHostId,
  };
}

let sharedViews: ReturnType<typeof createWorkspaceViews> | undefined;

export function useWorkspaceViews() {
  sharedViews ??= createWorkspaceViews();
  return sharedViews;
}
