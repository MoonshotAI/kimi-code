import { computed } from 'vue';
import type { AppWorkspace } from '../../core/api';
import { createRowMemo } from '../../core/client';
import type { WorkspaceView } from '../../core/client/types';
import { useHostProfile } from '../../core/composables';
import type { Translator } from '../../core/contracts';
import {
  buildWorkspaceRecencyKeys,
  filterListedSessions,
  isVisibleToClient,
  mergeWorkspaces,
  nativePath,
  panelRoots,
  sortByWorkspaceOrder,
  sortWorkspacesByRecent,
  workspaceRootKey,
  type PanelRoots,
} from '../../core/lib';
import { hostsStore } from '../stores/hosts';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';

function shortenHome(path: string, home: string | null): string {
  const display = nativePath(path);
  if (!home) {
    const m = path.match(/^\/(?:Users|home)\/[^/]+(\/.*)?$/);
    return m ? `~${m[1] ?? ''}` : display;
  }
  const homeKey = workspaceRootKey(home);
  const pathKey = workspaceRootKey(path);
  if (pathKey === homeKey) return '~';
  if (!pathKey.startsWith(`${homeKey}/`)) return display;
  return `~${display.slice(home.replace(/[\\/]+$/, '').length)}`;
}

function createWorkspaceViews() {
  const store = workspacesStore();

  const mergedWorkspaces = computed<AppWorkspace[]>(() =>
    mergeWorkspaces({
      workspaces: store.workspaces,
      sessions: filterListedSessions(sessionsStore().sessions, useHostProfile().visibilityKind.value),
      hiddenWorkspaceIds: store.hiddenWorkspaceIds,
      sessionsHasMoreByWorkspace: store.sessionsHasMoreByWorkspace,
    }),
  );

  const workspaceRecencyKeys = computed<ReadonlyMap<string, number>>(() =>
    buildWorkspaceRecencyKeys(mergedWorkspaces.value, store.workspaceRecencyFloor),
  );

  const workspaceViewRows = createRowMemo<WorkspaceView>((view) => view.id);

  const workspacesView = computed<WorkspaceView[]>(() => {
    const kind = useHostProfile().visibilityKind.value;
    const views = mergedWorkspaces.value
      .filter((w) => isVisibleToClient(w.visibility, kind))
      .map((w) => ({
        id: w.id,
        name: w.name,
        root: w.root,
        hostId: w.hostId,
        shortPath: w.hostId === undefined ? shortenHome(w.root, store.fsHome) : nativePath(w.root),
        additionalDirs: w.additionalDirs,
        sessionCount: w.sessionCount,
      }));
    if (store.workspaceSortMode === 'recent') {
      return workspaceViewRows(sortWorkspacesByRecent(views, workspaceRecencyKeys.value));
    }
    return workspaceViewRows(sortByWorkspaceOrder(views, store.workspaceOrder));
  });

  const towerOnlyWorkspaceIds = computed<ReadonlySet<string>>(() => {
    const tower = new Set<string>();
    const ordinary = new Set<string>();
    for (const s of filterListedSessions(sessionsStore().sessions, useHostProfile().visibilityKind.value)) {
      if (!s.parentSessionId) (s.projectId ? tower : ordinary).add(store.workspaceIdForSession(s));
    }
    if (tower.size === 0) return tower;
    return new Set(
      mergedWorkspaces.value
        .filter((w) => w.kind === 'implicit' && tower.has(w.id) && !ordinary.has(w.id))
        .map((w) => w.id),
    );
  });

  const towerChatWorkspaceIds = computed<ReadonlySet<string>>(() => new Set(
    filterListedSessions(sessionsStore().sessions, useHostProfile().visibilityKind.value)
      .filter((s) => !s.parentSessionId && s.projectId)
      .map((s) => store.workspaceIdForSession(s)),
  ));

  const workspaceById = computed<ReadonlyMap<string, WorkspaceView>>(
    () => new Map(workspacesView.value.map((w) => [w.id, w])),
  );

  const visibleWorkspaceIds = computed<ReadonlySet<string>>(
    () => new Set(workspacesView.value.filter((w) => !hostsStore().unavailable(w.hostId)).map((w) => w.id)),
  );

  function firstAvailableWorkspaceId(excludedIds?: ReadonlySet<string>): string | null {
    return workspacesView.value.find((w) => !excludedIds?.has(w.id) && !hostsStore().unavailable(w.hostId))?.id ?? null;
  }

  const activeWorkspaceId = computed<string | null>(() => {
    const id = store.storedActiveWorkspaceId;
    if (id && visibleWorkspaceIds.value.has(id)) return id;
    return firstAvailableWorkspaceId();
  });

  const visibleWorkspace = computed<WorkspaceView | null>(() => {
    const id = activeWorkspaceId.value;
    return id ? workspaceById.value.get(id) ?? null : null;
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
    if (workspacesView.value.length === 0 && usable.length === 1 && usable[0]?.status === 'ready') {
      return usable[0].id;
    }
    return undefined;
  }

  function removeWorkspaceMessage(id: string, tr: Translator): string {
    const workspace = mergedWorkspaces.value.find((w) => w.id === id);
    const name = workspaceById.value.get(id)?.name ?? id;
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
    mergedWorkspaces,
    workspaceRecencyKeys,
    workspacesView,
    workspaceById,
    towerOnlyWorkspaceIds,
    towerChatWorkspaceIds,
    visibleWorkspaceIds,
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
