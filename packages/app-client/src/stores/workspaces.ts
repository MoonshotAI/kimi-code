import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { v4 as uuidv4 } from 'uuid';
import type { AppSession, AppWorkspace } from '@moonshot-ai/app-core/api';
import { shallowEqualArray } from '@moonshot-ai/app-core/api';
import type { WorkspaceView } from '@moonshot-ai/app-core/client/types';
import { createRowMemo, errorInfo } from '@moonshot-ai/app-core/client';
import { useHostProfile } from '@moonshot-ai/app-core/composables';
import {
  buildWorkspaceRecencyKeys,
  currentActivityKeys,
  filterListedSessions,
  followUiPreferences,
  isVisibleToClient,
  loadActiveWorkspace,
  loadHiddenWorkspaceIds,
  loadPinnedWorkspaces,
  loadWorkspaceNameOverridesById,
  loadWorkspaceOrder,
  loadWorkspaceRecencyFloor,
  loadWorkspaceSort,
  mergeWorkspaces,
  migrateWorkspaceLocalOverrides,
  nativePath,
  panelRoots,
  pruneRecencyFloor,
  reconcileRecencyFloor,
  reconcileWorkspaceOrder,
  safeRemove,
  saveActiveWorkspace,
  saveHiddenWorkspaceIds,
  savePinnedWorkspaces,
  saveWorkspaceNameOverridesById,
  saveWorkspaceOrder,
  saveWorkspaceRecencyFloor,
  saveWorkspaceSort,
  sessionWorkingDirectory,
  sortByWorkspaceOrder,
  sortWorkspacesByRecent,
  STORAGE_KEYS,
  UI_PREFERENCE_KEYS,
  workspaceRootKey,
  type PanelRoots,
  type WorkspaceSortMode,
} from '@moonshot-ai/app-core/lib';
import { sessionsStore } from './sessions';
import { hostsStore } from './hosts';
import { clientPinia } from './pinia';

export const SESSIONS_INITIAL_PAGE_SIZE = 5;

export interface WorkspaceTrustError {
  operation: 'read' | 'write';
  message: string;
  originalError: unknown;
  code?: number;
  requestId?: string;
  status?: number;
  cause?: unknown;
}

export type WorkspaceTrustResult =
  | { status: 'success'; trusted: boolean }
  | { status: 'error'; error: WorkspaceTrustError }
  | { status: 'aborted' };

export interface WorkspaceTrustRequest {
  signal?: AbortSignal;
  promise: Promise<WorkspaceTrustResult>;
}

export type WorkspaceLifecycleEvent =
  | { type: 'workspaceCreated'; workspace: AppWorkspace }
  | { type: 'workspaceUpdated'; workspace: AppWorkspace }
  | { type: 'workspaceDeleted'; workspaceId: string; root: string };

export interface SessionGroupsMapping {
  loaded: AppSession[];
  hasMore: Record<string, boolean>;
  cursors: Record<string, string | undefined>;
  counts: Record<string, number>;
  liveIds: string[];
}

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

function applyWorkspaceNameOverrides(workspaces: AppWorkspace[]): AppWorkspace[] {
  const overrides = loadWorkspaceNameOverridesById();
  if (Object.keys(overrides).length === 0) return workspaces;
  return workspaces.map((w) => {
    const override = overrides[w.id];
    return override !== undefined ? { ...w, name: override } : w;
  });
}

export const useWorkspacesStore = defineStore('kimi.workspaces', () => {
  const workspaces = ref<AppWorkspace[]>([]);
  const storedActiveWorkspaceId = ref<string | null>(loadActiveWorkspace());
  const fsHome = ref<string | null>(null);
  const recentRoots = ref<string[]>([]);
  const hiddenWorkspaceIds = ref<string[]>(loadHiddenWorkspaceIds());
  const workspaceOrder = ref<string[]>(loadWorkspaceOrder());
  const pinnedWorkspaceIds = ref<string[]>(loadPinnedWorkspaces());
  const workspaceSortMode = ref<WorkspaceSortMode>(loadWorkspaceSort());
  const workspaceRecencyFloor = ref<Record<string, number>>(loadWorkspaceRecencyFloor());
  followUiPreferences([UI_PREFERENCE_KEYS.sidebarHiddenWorkspaceIds], () => {
    hiddenWorkspaceIds.value = loadHiddenWorkspaceIds();
  });
  followUiPreferences([UI_PREFERENCE_KEYS.sidebarWorkspaceOrder], () => {
    workspaceOrder.value = loadWorkspaceOrder();
  });
  followUiPreferences([UI_PREFERENCE_KEYS.sidebarPinnedWorkspaces], () => {
    pinnedWorkspaceIds.value = loadPinnedWorkspaces();
  });
  followUiPreferences([UI_PREFERENCE_KEYS.sidebarWorkspaceSort], () => {
    workspaceSortMode.value = loadWorkspaceSort();
  });
  followUiPreferences([UI_PREFERENCE_KEYS.sidebarWorkspaceRecencyFloor], () => {
    workspaceRecencyFloor.value = loadWorkspaceRecencyFloor();
  });
  const sessionsHasMoreByWorkspace = ref<Record<string, boolean>>({});
  const sessionsLoadingMoreByWorkspace = ref<Record<string, boolean>>({});
  const sessionsCursorByWorkspace = ref<Record<string, string | undefined>>({});
  const sessionsInitialCountByWorkspace = ref<Record<string, number>>({});
  const trustByWorkspaceId = ref<Record<string, boolean>>({});
  const trustErrorByWorkspaceId = ref<Record<string, WorkspaceTrustError>>({});
  const trustLoadingByWorkspaceId = ref<Record<string, boolean>>({});
  const trustInflight = new Map<string, WorkspaceTrustRequest>();
  const trustErrorNotificationSignatures = new Map<string, Set<string>>();
  let createAttempt: { fingerprint: string; idempotencyKey: string } | undefined;
  let addWorkspaceCancelled = false;

  function trustErrorSignature(error: WorkspaceTrustError): string {
    const cause = errorInfo(error.cause);
    return [error.operation, error.code, error.status, error.message, cause.name, cause.message].join('\0');
  }

  function setTrustError(workspaceId: string, error: WorkspaceTrustError | undefined): void {
    if (error !== undefined) {
      trustErrorByWorkspaceId.value = { ...trustErrorByWorkspaceId.value, [workspaceId]: error };
      return;
    }
    trustErrorNotificationSignatures.delete(workspaceId);
    if (!Object.prototype.hasOwnProperty.call(trustErrorByWorkspaceId.value, workspaceId)) return;
    const next = { ...trustErrorByWorkspaceId.value };
    delete next[workspaceId];
    trustErrorByWorkspaceId.value = next;
  }

  function hasTrustErrorNotified(workspaceId: string, error: WorkspaceTrustError): boolean {
    return trustErrorNotificationSignatures.get(workspaceId)?.has(trustErrorSignature(error)) === true;
  }

  function markTrustErrorNotified(workspaceId: string, error: WorkspaceTrustError): void {
    const signature = trustErrorSignature(error);
    const notified = trustErrorNotificationSignatures.get(workspaceId);
    if (notified === undefined) {
      trustErrorNotificationSignatures.set(workspaceId, new Set([signature]));
    } else {
      notified.add(signature);
    }
  }

  function setTrustLoading(workspaceId: string, loading: boolean): void {
    trustLoadingByWorkspaceId.value = { ...trustLoadingByWorkspaceId.value, [workspaceId]: loading };
  }

  function recordWorkspaceTrust(workspaceId: string, trusted: boolean): void {
    trustByWorkspaceId.value = { ...trustByWorkspaceId.value, [workspaceId]: trusted };
    setTrustError(workspaceId, undefined);
  }

  function trustRequest(workspaceId: string): WorkspaceTrustRequest | undefined {
    return trustInflight.get(workspaceId);
  }

  function beginTrustRequest(workspaceId: string, request: WorkspaceTrustRequest): void {
    trustInflight.set(workspaceId, request);
    setTrustLoading(workspaceId, true);
  }

  function settleTrustRequest(workspaceId: string, request: WorkspaceTrustRequest): void {
    if (trustInflight.get(workspaceId) !== request) return;
    trustInflight.delete(workspaceId);
    setTrustLoading(workspaceId, false);
  }

  function dropTrustRequest(workspaceId: string): void {
    trustInflight.delete(workspaceId);
    setTrustLoading(workspaceId, false);
  }

  const workspaceIdByRoot = computed(() => {
    const map = new Map<string, string>();
    for (const w of workspaces.value) {
      const key = workspaceRootKey(w.root);
      if (!map.has(key)) map.set(key, w.id);
    }
    return map;
  });

  function workspaceIdForSession(s: { workspaceId?: string; cwd: string }): string {
    return s.workspaceId ?? workspaceIdByRoot.value.get(workspaceRootKey(s.cwd)) ?? s.cwd;
  }

  function sessionBelongsToWorkspace(
    session: { workspaceId?: string; cwd?: string },
    workspaceId: string,
  ): boolean {
    return (
      session.workspaceId === workspaceId ||
      (session.workspaceId === undefined &&
        session.cwd !== undefined &&
        workspaceIdForSession({ cwd: session.cwd }) === workspaceId)
    );
  }

  const mergedWorkspaces = computed<AppWorkspace[]>(() =>
    mergeWorkspaces({
      workspaces: workspaces.value,
      sessions: filterListedSessions(sessionsStore().sessions, useHostProfile().visibilityKind.value),
      hiddenWorkspaceIds: hiddenWorkspaceIds.value,
      sessionsHasMoreByWorkspace: sessionsHasMoreByWorkspace.value,
    }),
  );

  const workspaceRecencyKeys = computed<ReadonlyMap<string, number>>(() =>
    buildWorkspaceRecencyKeys(mergedWorkspaces.value, workspaceRecencyFloor.value),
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
        shortPath: w.hostId === undefined ? shortenHome(w.root, fsHome.value) : nativePath(w.root),
        additionalDirs: w.additionalDirs,
        sessionCount: w.sessionCount,
      }));
    if (workspaceSortMode.value === 'recent') {
      return workspaceViewRows(sortWorkspacesByRecent(views, workspaceRecencyKeys.value));
    }
    return workspaceViewRows(sortByWorkspaceOrder(views, workspaceOrder.value));
  });

  const workspaceById = computed<ReadonlyMap<string, WorkspaceView>>(
    () => new Map(workspacesView.value.map((w) => [w.id, w])),
  );

  const visibleWorkspaceIds = computed<ReadonlySet<string>>(
    () => new Set(workspacesView.value.filter((w) => !hostsStore().unavailable(w.hostId)).map((w) => w.id)),
  );

  const activeWorkspaceId = computed<string | null>(() => {
    const id = storedActiveWorkspaceId.value;
    if (id && visibleWorkspaceIds.value.has(id)) return id;
    return workspacesView.value.find((w) => !hostsStore().unavailable(w.hostId))?.id ?? null;
  });

  const visibleWorkspace = computed<WorkspaceView | null>(() => {
    const id = activeWorkspaceId.value;
    return id ? workspaceById.value.get(id) ?? null : null;
  });

  const isLocalWorkspace = computed<boolean>(() => visibleWorkspace.value?.hostId === undefined);

  function sessionPanelRoots(session: AppSession): PanelRoots {
    const id = workspaceIdForSession(session);
    return panelRoots({ cwd: sessionWorkingDirectory(session) }, workspaces.value.find((w) => w.id === id));
  }

  const activePanelRoots = computed<PanelRoots>(() => {
    const sessionId = sessionsStore().activeSessionId;
    const session = sessionId === undefined ? undefined : sessionsStore().sessions.find((s) => s.id === sessionId);
    return session === undefined ? panelRoots(undefined, visibleWorkspace.value ?? undefined) : sessionPanelRoots(session);
  });

  const activePanelRoot = computed<string>(() => activePanelRoots.value.root);

  function clearWorkspaceTrustState(workspaceIds: readonly string[], clearCached = false): void {
    let trustChanged = false;
    const nextTrust = clearCached ? { ...trustByWorkspaceId.value } : undefined;
    for (const id of workspaceIds) {
      trustInflight.delete(id);
      setTrustError(id, undefined);
      if (trustLoadingByWorkspaceId.value[id] === true) setTrustLoading(id, false);
      if (nextTrust !== undefined && Object.prototype.hasOwnProperty.call(nextTrust, id)) {
        delete nextTrust[id];
        trustChanged = true;
      }
    }
    if (nextTrust !== undefined && trustChanged) trustByWorkspaceId.value = nextTrust;
  }

  function clearWorkspacePaginationState(workspaceIds: readonly string[]): void {
    const stale = new Set(workspaceIds);
    const omit = <T>(record: Record<string, T>): Record<string, T> | undefined => {
      let changed = false;
      const next = { ...record };
      for (const id of stale) {
        if (!Object.prototype.hasOwnProperty.call(next, id)) continue;
        delete next[id];
        changed = true;
      }
      return changed ? next : undefined;
    };
    const nextHasMore = omit(sessionsHasMoreByWorkspace.value);
    if (nextHasMore !== undefined) sessionsHasMoreByWorkspace.value = nextHasMore;
    const nextLoadingMore = omit(sessionsLoadingMoreByWorkspace.value);
    if (nextLoadingMore !== undefined) sessionsLoadingMoreByWorkspace.value = nextLoadingMore;
    const nextCursors = omit(sessionsCursorByWorkspace.value);
    if (nextCursors !== undefined) sessionsCursorByWorkspace.value = nextCursors;
    const nextCounts = omit(sessionsInitialCountByWorkspace.value);
    if (nextCounts !== undefined) sessionsInitialCountByWorkspace.value = nextCounts;
  }

  function removeHostWorkspaceEntries(hostIds: ReadonlySet<string>, workspaceIds: readonly string[]): void {
    workspaces.value = workspaces.value.filter((w) => w.hostId === undefined || !hostIds.has(w.hostId));
    clearWorkspaceTrustState(workspaceIds, true);
    clearWorkspacePaginationState(workspaceIds);
  }

  watch(
    () => sessionsStore().sessions,
    (sessions) => {
      const current = currentActivityKeys(sessions, workspaceIdForSession);
      const { next, changed } = reconcileRecencyFloor(workspaceRecencyFloor.value, current);
      if (!changed) return;
      workspaceRecencyFloor.value = next;
      saveWorkspaceRecencyFloor(next);
    },
  );

  const requestedWorkspaceIds = new Set<string>();

  function claimUnseenWorkspaceIds(sessions: readonly Pick<AppSession, 'workspaceId'>[]): string[] {
    const seen = new Set([...workspaces.value.map((w) => w.id), ...requestedWorkspaceIds]);
    const unseen = sessions.flatMap(({ workspaceId: id }) => (id === undefined || seen.has(id) ? [] : [id]));
    for (const id of unseen) requestedWorkspaceIds.add(id);
    return unseen;
  }

  function releaseUnseenWorkspaceIds(ids: readonly string[]): void {
    for (const id of ids) requestedWorkspaceIds.delete(id);
  }

  function mergeListedWorkspaces(list: AppWorkspace[], requestedAt: number): void {
    for (const { id } of list) requestedWorkspaceIds.delete(id);
    showRelistedWorkspaces(list, requestedAt);
    const known = new Set([...workspaces.value.map((w) => w.id), ...hiddenWorkspaceIds.value]);
    const added = list.filter((w) => !known.has(w.id));
    if (added.length > 0) workspaces.value = [...applyWorkspaceNameOverrides(added), ...workspaces.value];
  }

  function selectWorkspace(id: string): void {
    storedActiveWorkspaceId.value = id;
    saveActiveWorkspace(id);
  }

  function setWorkspaceSortMode(mode: WorkspaceSortMode): void {
    if (workspaceSortMode.value === mode) return;
    workspaceSortMode.value = mode;
    saveWorkspaceSort(mode);
  }

  function reorderWorkspaces(ids: string[]): void {
    workspaceOrder.value = ids;
    saveWorkspaceOrder(ids);
  }

  function setPinnedWorkspaceIds(ids: string[]): void {
    if (shallowEqualArray(pinnedWorkspaceIds.value, ids)) return;
    pinnedWorkspaceIds.value = ids;
    savePinnedWorkspaces(ids);
  }

  function reconcileOrder(currentIds: string[]): void {
    const next = reconcileWorkspaceOrder(currentIds, workspaceOrder.value, workspaceRecencyKeys.value);
    if (next !== null) {
      workspaceOrder.value = next;
      saveWorkspaceOrder(next);
    }
    const { next: prunedFloor, changed: floorChanged } = pruneRecencyFloor(
      workspaceRecencyFloor.value,
      new Set(currentIds),
    );
    if (floorChanged) {
      workspaceRecencyFloor.value = prunedFloor;
      saveWorkspaceRecencyFloor(prunedFloor);
    }
  }

  function applyWorkspaceList(list: AppWorkspace[], requestedAt: number): void {
    showRelistedWorkspaces(list, requestedAt);
    const migrated = migrateWorkspaceLocalOverrides(list);
    if (migrated !== null) hiddenWorkspaceIds.value = migrated.hiddenWorkspaceIds;
    workspaces.value = applyWorkspaceNameOverrides(list);
  }

  function clearWorkspaces(): void {
    workspaces.value = [];
  }

  function setFsHome(home: string | null, roots: string[]): void {
    fsHome.value = home;
    recentRoots.value = roots;
  }

  function nameOverridesById(): Record<string, string> {
    return loadWorkspaceNameOverridesById();
  }

  function forgetWorkspaceNameOverride(id: string): void {
    const overrides = loadWorkspaceNameOverridesById();
    if (!(id in overrides)) return;
    delete overrides[id];
    saveWorkspaceNameOverridesById(overrides);
  }

  function upsertWorkspacePreserveOrder(workspace: AppWorkspace): void {
    const override = loadWorkspaceNameOverridesById()[workspace.id];
    const ws = override !== undefined ? { ...workspace, name: override } : workspace;
    if (hiddenWorkspaceIds.value.includes(ws.id)) {
      hiddenWorkspaceIds.value = hiddenWorkspaceIds.value.filter((id) => id !== ws.id);
      saveHiddenWorkspaceIds(hiddenWorkspaceIds.value);
    }
    const index = workspaces.value.findIndex((w) => w.id === ws.id);
    if (index === -1) {
      workspaces.value = [ws, ...workspaces.value];
      return;
    }
    const next = [...workspaces.value];
    next[index] = ws;
    workspaces.value = next;
  }

  function hideWorkspace(id: string): void {
    setPinnedWorkspaceIds(pinnedWorkspaceIds.value.filter((existing) => existing !== id));
    requestedWorkspaceIds.delete(id);
    if (id && !hiddenWorkspaceIds.value.includes(id)) {
      hiddenWorkspaceIds.value = [...hiddenWorkspaceIds.value, id];
      saveHiddenWorkspaceIds(hiddenWorkspaceIds.value);
    }
  }

  const removalSettledAt = new Map<string, number>();
  let removalClock = 0;

  function removalCheckpoint(): number {
    return removalClock;
  }

  function holdRemoval(id: string): void {
    removalSettledAt.set(id, Number.POSITIVE_INFINITY);
  }

  function settleRemoval(id: string): void {
    removalClock += 1;
    removalSettledAt.set(id, removalClock);
  }

  function showRelistedWorkspaces(list: readonly AppWorkspace[], requestedAt: number): void {
    const relisted = new Set(
      list
        .filter((w) => w.kind === 'implicit' && (removalSettledAt.get(w.id) ?? 0) <= requestedAt)
        .map((w) => w.id),
    );
    const hidden = hiddenWorkspaceIds.value.filter((id) => !relisted.has(id));
    if (hidden.length === hiddenWorkspaceIds.value.length) return;
    hiddenWorkspaceIds.value = hidden;
    saveHiddenWorkspaceIds(hidden);
  }

  function removeWorkspaceEntries(id: string, _root?: string): void {
    setPinnedWorkspaceIds(pinnedWorkspaceIds.value.filter((existing) => existing !== id));
    workspaces.value = workspaces.value.filter((w) => w.id !== id);
    trustInflight.delete(id);
    if (Object.prototype.hasOwnProperty.call(trustByWorkspaceId.value, id)) {
      const next = { ...trustByWorkspaceId.value };
      delete next[id];
      trustByWorkspaceId.value = next;
    }
    setTrustError(id, undefined);
    setTrustLoading(id, false);
  }

  function migrateActiveWorkspaceAfterRemoval(excludedIds?: ReadonlySet<string>): void {
    const nextWorkspace =
      workspacesView.value.find(
        (w) => !excludedIds?.has(w.id) && !hostsStore().unavailable(w.hostId),
      )?.id ?? null;
    storedActiveWorkspaceId.value = nextWorkspace;
    if (nextWorkspace) saveActiveWorkspace(nextWorkspace);
    else safeRemove(STORAGE_KEYS.activeWorkspace);
  }

  function applyWorkspaceRename(id: string, name: string): void {
    workspaces.value = workspaces.value.map((w) => (w.id === id ? { ...w, name } : w));
  }

  function overrideWorkspaceName(id: string, name: string): void {
    saveWorkspaceNameOverridesById({ ...loadWorkspaceNameOverridesById(), [id]: name });
    applyWorkspaceRename(id, name);
  }

  function commitSessionGroupPagination(
    mapped: SessionGroupsMapping,
    prior?: SessionGroupsMapping,
  ): void {
    if (prior === undefined) {
      sessionsHasMoreByWorkspace.value = mapped.hasMore;
      sessionsCursorByWorkspace.value = mapped.cursors;
      sessionsInitialCountByWorkspace.value = mapped.counts;
      return;
    }
    const hasMore = { ...sessionsHasMoreByWorkspace.value };
    const cursors = { ...sessionsCursorByWorkspace.value };
    const counts = { ...sessionsInitialCountByWorkspace.value };
    for (const workspace of workspaces.value) {
      if (sessionsCursorByWorkspace.value[workspace.id] !== prior.cursors[workspace.id]) {
        continue;
      }
      hasMore[workspace.id] = mapped.hasMore[workspace.id] ?? false;
      cursors[workspace.id] = mapped.cursors[workspace.id];
      counts[workspace.id] = mapped.counts[workspace.id] ?? SESSIONS_INITIAL_PAGE_SIZE;
    }
    sessionsHasMoreByWorkspace.value = hasMore;
    sessionsCursorByWorkspace.value = cursors;
    sessionsInitialCountByWorkspace.value = counts;
  }

  function resetSessionGroupPagination(): void {
    sessionsHasMoreByWorkspace.value = {};
    sessionsCursorByWorkspace.value = {};
    sessionsInitialCountByWorkspace.value = {};
  }

  function clearSessionsHasMore(): void {
    const cleared: Record<string, boolean> = {};
    for (const w of workspaces.value) cleared[w.id] = false;
    sessionsHasMoreByWorkspace.value = cleared;
  }

  function setSessionHasMore(workspaceId: string, hasMore: boolean): void {
    sessionsHasMoreByWorkspace.value[workspaceId] = hasMore;
  }

  function setSessionLoadingMore(workspaceId: string, loading: boolean): void {
    sessionsLoadingMoreByWorkspace.value[workspaceId] = loading;
  }

  function setSessionCursor(workspaceId: string, cursor: string | undefined): void {
    sessionsCursorByWorkspace.value[workspaceId] = cursor;
  }

  function defaultCreateHostId(): string | undefined {
    const currentHostId = visibleWorkspace.value?.hostId;
    const usable = hostsStore().hosts.filter((host) => !hostsStore().blocked(host.id));
    if (currentHostId !== undefined && usable.some((host) => host.id === currentHostId)) return currentHostId;
    if (workspacesView.value.length === 0 && usable.length === 1 && usable[0]?.status === 'ready') {
      return usable[0].id;
    }
    return undefined;
  }

  function removeWorkspaceMessage(id: string, tr: (key: string, params?: Record<string, unknown>) => string): string {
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

  function takeAddWorkspaceCancelled(): boolean {
    const cancelled = addWorkspaceCancelled;
    addWorkspaceCancelled = false;
    return cancelled;
  }

  function setAddWorkspaceCancelled(cancelled: boolean): void {
    addWorkspaceCancelled = cancelled;
  }

  function createAttemptKey(fingerprint: string): string {
    if (createAttempt?.fingerprint !== fingerprint) createAttempt = { fingerprint, idempotencyKey: uuidv4() };
    return createAttempt.idempotencyKey;
  }

  function resetCreateWorkspaceAttempt(): void {
    createAttempt = undefined;
  }

  return {
    workspaces,
    storedActiveWorkspaceId,
    fsHome,
    recentRoots,
    hiddenWorkspaceIds,
    workspaceOrder,
    pinnedWorkspaceIds,
    workspaceSortMode,
    workspaceRecencyFloor,
    sessionsHasMoreByWorkspace,
    sessionsLoadingMoreByWorkspace,
    sessionsCursorByWorkspace,
    sessionsInitialCountByWorkspace,
    workspaceIdByRoot,
    workspaceIdForSession,
    sessionBelongsToWorkspace,
    mergedWorkspaces,
    workspaceRecencyKeys,
    workspacesView,
    workspaceById,
    visibleWorkspaceIds,
    activeWorkspaceId,
    visibleWorkspace,
    isLocalWorkspace,
    sessionPanelRoots,
    activePanelRoots,
    activePanelRoot,
    selectWorkspace,
    setWorkspaceSortMode,
    reorderWorkspaces,
    setPinnedWorkspaceIds,
    reconcileOrder,
    claimUnseenWorkspaceIds,
    releaseUnseenWorkspaceIds,
    mergeListedWorkspaces,
    applyWorkspaceList,
    clearWorkspaces,
    setFsHome,
    nameOverridesById,
    forgetWorkspaceNameOverride,
    removalCheckpoint,
    holdRemoval,
    settleRemoval,
    upsertWorkspacePreserveOrder,
    hideWorkspace,
    removeWorkspaceEntries,
    clearWorkspaceTrustState,
    removeHostWorkspaceEntries,
    migrateActiveWorkspaceAfterRemoval,
    applyWorkspaceRename,
    overrideWorkspaceName,
    commitSessionGroupPagination,
    resetSessionGroupPagination,
    clearSessionsHasMore,
    setSessionHasMore,
    setSessionLoadingMore,
    setSessionCursor,
    defaultCreateHostId,
    removeWorkspaceMessage,
    takeAddWorkspaceCancelled,
    setAddWorkspaceCancelled,
    createAttemptKey,
    resetCreateWorkspaceAttempt,
    trustByWorkspaceId,
    trustErrorByWorkspaceId,
    trustLoadingByWorkspaceId,
    recordWorkspaceTrust,
    setTrustError,
    hasTrustErrorNotified,
    markTrustErrorNotified,
    trustRequest,
    beginTrustRequest,
    settleTrustRequest,
    dropTrustRequest,
  };
});

export function workspacesStore() {
  return useWorkspacesStore(clientPinia);
}
