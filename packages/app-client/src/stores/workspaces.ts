
import { getClientApi } from '../client/api';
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
  followUiPreferences,
  isVisibleToClient,
  loadActiveWorkspace,
  loadHiddenWorkspaceIds,
  loadPinnedWorkspaces,
  loadSidebarDeviceScope,
  loadWorkspaceNameOverridesById,
  loadWorkspaceOrder,
  loadWorkspaceRecencyFloor,
  loadWorkspaceSort,
  logWarn,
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
  saveSidebarDeviceScope,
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
import { track } from '../contracts';
import { sessionsStore } from './sessions';
import { devicesStore } from './devices';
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

export interface WorkspacesHooks {
  selectSession: (sessionId: string, opts?: { skipTrack?: boolean }) => Promise<void>;
  openDraft: (entry?: 'newChat' | 'workspace') => void;
  leaveToDraft: () => void;
}

let workspacesHooks: WorkspacesHooks | null = null;

export function setWorkspacesHooks(next: WorkspacesHooks | null): void {
  workspacesHooks = next;
}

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

  const listedSessions = computed(() => {
    const devices = devicesStore();
    const kind = useHostProfile().visibilityKind.value;
    return sessionsStore().sessions.filter((session) =>
      isVisibleToClient(session.visibility, kind) &&
      (session.deviceId === undefined || !devices.loaded || devices.deviceFor(session.deviceId) !== undefined),
    );
  });

  const mergedWorkspaces = computed<AppWorkspace[]>(() =>
    mergeWorkspaces({
      workspaces: workspaces.value,
      sessions: listedSessions.value,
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
        deviceId: w.deviceId,
        shortPath: w.deviceId === undefined ? shortenHome(w.root, fsHome.value) : nativePath(w.root),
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
    () => new Set(workspacesView.value.filter((w) => !devicesStore().unavailable(w.deviceId)).map((w) => w.id)),
  );

  const activeWorkspaceId = computed<string | null>(() => {
    const id = storedActiveWorkspaceId.value;
    if (id && visibleWorkspaceIds.value.has(id)) return id;
    return workspacesView.value.find((w) => !devicesStore().unavailable(w.deviceId))?.id ?? null;
  });

  const visibleWorkspace = computed<WorkspaceView | null>(() => {
    const id = activeWorkspaceId.value;
    return id ? workspaceById.value.get(id) ?? null : null;
  });

  const isLocalWorkspace = computed<boolean>(() => visibleWorkspace.value?.deviceId === undefined);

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

  function inspectDeviceSelection(
    deviceSet: ReadonlySet<string>,
    affectedWorkspaceIds: ReadonlySet<string>,
  ): { sessionAffected: boolean; workspaceAffected: boolean } {
    const activeSid = sessionsStore().activeSessionId;
    const activeSession = activeSid ? sessionsStore().sessions.find((s) => s.id === activeSid) : undefined;
    const sessionWsId =
      activeSession?.workspaceId ??
      (activeSession?.cwd !== undefined ? workspaceIdForSession(activeSession) : undefined);
    const sessionDeviceId =
      activeSession?.deviceId ??
      (sessionWsId ? mergedWorkspaces.value.find((w) => w.id === sessionWsId)?.deviceId : undefined);
    const storedId = storedActiveWorkspaceId.value;
    const storedDeviceId = storedId ? workspaceById.value.get(storedId)?.deviceId : undefined;
    return {
      sessionAffected:
        (sessionDeviceId !== undefined && deviceSet.has(sessionDeviceId)) ||
        (sessionWsId !== undefined && affectedWorkspaceIds.has(sessionWsId)),
      workspaceAffected:
        (storedDeviceId !== undefined && deviceSet.has(storedDeviceId)) ||
        (storedId !== null && affectedWorkspaceIds.has(storedId)),
    };
  }

  function applyDeviceSelectionExit(
    selection: { sessionAffected: boolean; workspaceAffected: boolean },
    excludedWorkspaceIds?: ReadonlySet<string>,
  ): void {
    if (selection.workspaceAffected) migrateActiveWorkspaceAfterRemoval(excludedWorkspaceIds);
    if (selection.sessionAffected || selection.workspaceAffected) workspacesHooks?.leaveToDraft();
  }

  function devicesAffecting(deviceIds: readonly string[]) {
    const deviceSet = new Set(deviceIds);
    const affected = mergedWorkspaces.value
      .filter((w) => w.deviceId !== undefined && deviceSet.has(w.deviceId))
      .map((w) => w.id);
    const affectedSet = new Set(affected);
    return { deviceSet, affected, affectedSet, selection: inspectDeviceSelection(deviceSet, affectedSet) };
  }

  function handleUnavailableDevices(deviceIds: readonly string[]): void {
    if (deviceIds.length === 0) return;
    const { affected, affectedSet, selection } = devicesAffecting(deviceIds);
    clearWorkspaceTrustState(affected);
    applyDeviceSelectionExit(selection, affectedSet);
  }

  function removeDeviceWorkspaces(deviceIds: readonly string[]): string[] {
    if (deviceIds.length === 0) return [];
    const { deviceSet, affected, affectedSet, selection } = devicesAffecting(deviceIds);
    workspaces.value = workspaces.value.filter((w) => w.deviceId === undefined || !deviceSet.has(w.deviceId));
    clearWorkspaceTrustState(affected, true);
    clearWorkspacePaginationState(affected);
    applyDeviceSelectionExit(selection, affectedSet);
    return affected;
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

  const storedDeviceScope = ref<string | undefined>(loadSidebarDeviceScope());

  const deviceScope = computed<string | undefined>(() => {
    const id = storedDeviceScope.value;
    if (id === undefined) return undefined;
    const device = devicesStore().byId[id];
    return device !== undefined && device.enabled !== false ? id : undefined;
  });

  function isInDeviceScope(workspaceId: string | undefined, fallbackDeviceId?: string): boolean {
    const workspace = workspaceId === undefined ? undefined : workspaceById.value.get(workspaceId);
    return (workspace === undefined ? fallbackDeviceId : workspace.deviceId) === deviceScope.value;
  }

  function setDeviceScope(deviceId: string | undefined): void {
    storedDeviceScope.value = deviceId;
    saveSidebarDeviceScope(deviceId);
    if (sessionsStore().activeSessionId !== undefined || visibleWorkspace.value?.deviceId === deviceId) return;
    const next = workspacesView.value.find((workspace) => workspace.deviceId === deviceId);
    if (next !== undefined) selectWorkspace(next.id);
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
        (w) => !excludedIds?.has(w.id) && !devicesStore().unavailable(w.deviceId),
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

  function openWorkspace(id: string): void {
    selectWorkspace(id);
    const mostRecent = sessionsStore().sessions.find((s) => workspaceIdForSession(s) === id);
    if (mostRecent === undefined) workspacesHooks?.openDraft();
    else void workspacesHooks?.selectSession(mostRecent.id, { skipTrack: true });
  }

  function applyWorkspaceEvent(event: WorkspaceLifecycleEvent): void {
    if (event.type === 'workspaceCreated' || event.type === 'workspaceUpdated') {
      upsertWorkspacePreserveOrder(event.workspace);
      return;
    }
    const root =
      workspaces.value.find((w) => w.id === event.workspaceId)?.root ?? event.root;
    hideWorkspace(event.workspaceId);
    settleRemoval(event.workspaceId);
    removeWorkspaceEntries(event.workspaceId);
    const removingActiveWorkspace =
      storedActiveWorkspaceId.value === event.workspaceId || storedActiveWorkspaceId.value === root;
    if (removingActiveWorkspace) {
      migrateActiveWorkspaceAfterRemoval();
      workspacesHooks?.leaveToDraft();
    }
  }

  function openWorkspaceDraft(
    workspaceId: string,
    opts?: { entry?: 'newChat' | 'workspace' },
  ): boolean {
    if (devicesStore().blocked(mergedWorkspaces.value.find((workspace) => workspace.id === workspaceId)?.deviceId)) return false;
    selectWorkspace(workspaceId);
    workspacesHooks?.openDraft(opts?.entry);
    return true;
  }

  function openNewSessionDraft(): boolean {
    const wsId = activeWorkspaceId.value;
    if (wsId && openWorkspaceDraft(wsId, { entry: 'newChat' })) return true;
    const fallback = workspacesView.value.find((workspace) => !devicesStore().blocked(workspace.deviceId));
    if (fallback) return openWorkspaceDraft(fallback.id, { entry: 'newChat' });
    if (wsId) return false;
    workspacesHooks?.openDraft();
    return true;
  }

  function defaultCreateDeviceId(): string | undefined {
    const currentDeviceId = deviceScope.value;
    const usable = devicesStore().devices.filter((device) => !devicesStore().blocked(device.id));
    if (currentDeviceId !== undefined && usable.some((device) => device.id === currentDeviceId)) return currentDeviceId;
    if (workspacesView.value.length === 0 && usable.length === 1 && usable[0]?.status === 'ready') {
      return usable[0].id;
    }
    return undefined;
  }

  function removeWorkspaceMessage(id: string, tr: (key: string, params?: Record<string, unknown>) => string): string {
    const workspace = mergedWorkspaces.value.find((w) => w.id === id);
    const name = workspaceById.value.get(id)?.name ?? id;
    const deviceId = workspace?.deviceId;
    if (deviceId !== undefined) {
      const device = devicesStore().deviceLabel(deviceId, tr);
      return tr(
        devicesStore().unavailable(deviceId)
          ? 'workspace.removeWorkspaceConfirmDeviceOffline'
          : 'workspace.removeWorkspaceConfirmDevice',
        { name, device },
      );
    }
    return tr(workspace?.kind === 'managed' ? 'workspace.removeWorkspaceConfirmProject' : 'workspace.removeWorkspaceConfirmDir', { name });
  }

  function openMostRecentWorkspaceByRoot(root: string, newChat = false): AppWorkspace | undefined {
    const rootKey = workspaceRootKey(root);
    const candidates = mergedWorkspaces.value.filter(
      (workspace) => workspace.deviceId === undefined && workspaceRootKey(workspace.root) === rootKey,
    );
    const existing = sortWorkspacesByRecent(candidates, workspaceRecencyKeys.value)[0];
    if (existing === undefined) return undefined;
    if (newChat) openWorkspaceDraft(existing.id, { entry: 'newChat' });
    else openWorkspace(existing.id);
    return existing;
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

  async function deleteWorkspace(id: string): Promise<void> {
    const workspace =
      workspaces.value.find((w) => w.id === id) ??
      mergedWorkspaces.value.find((w) => w.id === id);
    const root = workspace?.root ?? id;
    const kind = workspace?.kind === 'managed' ? 'wm' : 'wd';
    const activeSession = sessionsStore().activeSessionId
      ? sessionsStore().sessions.find((s) => s.id === sessionsStore().activeSessionId)
      : undefined;
    const removingActiveWorkspace =
      storedActiveWorkspaceId.value === id || storedActiveWorkspaceId.value === root;
    const activeSessionInRemovedWorkspace = Boolean(
      activeSession && sessionBelongsToWorkspace(activeSession, id),
    );
    hideWorkspace(id);
    removalSettledAt.set(id, Number.POSITIVE_INFINITY);
    let removed = false;
    try {
      await getClientApi().deleteWorkspace(id);
      removed = true;
      settleRemoval(id);
    } catch (err) {
      logWarn('[kimi-code] deleteWorkspace registry cleanup failed for', id, err);
    }
    removeWorkspaceEntries(id);
    if (removed) {
      track('workspace_removed', {
        workspace_count: workspacesView.value.length,
        kind,
      });
    }
    if (removingActiveWorkspace || activeSessionInRemovedWorkspace) {
      migrateActiveWorkspaceAfterRemoval();
      workspacesHooks?.leaveToDraft();
    }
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
    deviceScope,
    isInDeviceScope,
    setDeviceScope,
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
    upsertWorkspacePreserveOrder,
    hideWorkspace,
    removeWorkspaceEntries,
    handleUnavailableDevices,
    removeDeviceWorkspaces,
    migrateActiveWorkspaceAfterRemoval,
    applyWorkspaceRename,
    overrideWorkspaceName,
    commitSessionGroupPagination,
    resetSessionGroupPagination,
    clearSessionsHasMore,
    setSessionHasMore,
    setSessionLoadingMore,
    setSessionCursor,
    openWorkspace,
    applyWorkspaceEvent,
    openWorkspaceDraft,
    openNewSessionDraft,
    defaultCreateDeviceId,
    removeWorkspaceMessage,
    openMostRecentWorkspaceByRoot,
    takeAddWorkspaceCancelled,
    setAddWorkspaceCancelled,
    createAttemptKey,
    resetCreateWorkspaceAttempt,
    deleteWorkspace,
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
