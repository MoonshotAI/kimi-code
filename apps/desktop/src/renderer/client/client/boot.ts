import { getClientApi } from './api';
import { ref } from 'vue';
import type { ReadRequestOptions } from '../../core/api';
import {
  followUiPreferences,
  hasDesktopBridge,
  loadPinnedSessions,
  logError,
  logInfo,
  logWarn,
  mainViewFromLocation,
  readPluginPageFromLocation,
  readSessionIdFromLocation,
  UI_PREFERENCE_KEYS,
  type BootStage,
} from '../../core/lib';
import {
  activePluginPageKey,
  checkPluginPageAvailability,
  openPluginPageFromRoute,
} from '../plugins/pluginPageRouteBridge';
import { traceKeyEvent } from '../lib/trace';
import { isMobileDeviceFamily } from '../composables/useIsMobile';
import { authStore, type AuthCheckResult } from '../stores/auth';
import { configStore } from '../stores/config';
import { connectionStore } from '../stores/connection';
import { refreshSwitchConfigs } from '../composables/switchConfigs';
import { sessionListStore, type FiredSessionGroupPage } from '../stores/sessionList';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useFlatSessions } from '../composables/useFlatSessions';
import { useWarningActions } from '../composables/useWarningActions';
import { useWorkspaceLoader } from '../composables/useWorkspaceLoader';
import { useWorkspaceViews } from '../composables/useWorkspaceViews';
import type { UseModelProviderState } from './useModelProviderState';
import type { UseSessionSelection } from './sessionSelection';
import { routeLocation } from './sessionRoute';
import { resetObservationScopes } from './observationScope';
import { sessionShellStore } from '../stores/sessionShell';

const FIRST_LOAD_AUTH_RETRY_MS = 2000;
const CLOUD_PREFETCH_IDLE_TIMEOUT_MS = 2000;
const BOOT_STEP_PENDING_LOG_MS = 10_000;

function bootErrorDetails(error: unknown): Record<string, unknown> {
  const value = typeof error === 'object' && error !== null ? error as Record<string, unknown> : undefined;
  return {
    name: error instanceof Error ? error.name : typeof error,
    message: error instanceof Error ? error.message : String(error),
    method: typeof value?.method === 'string' ? value.method : undefined,
    path: typeof value?.path === 'string' ? value.path : undefined,
    code: typeof value?.code === 'number' ? value.code : undefined,
    requestId: typeof value?.requestId === 'string' ? value.requestId : undefined,
    phase: typeof value?.phase === 'string' ? value.phase : undefined,
    httpStatus: typeof value?.status === 'number' ? value.status : undefined,
    statusText: typeof value?.statusText === 'string' ? value.statusText : undefined,
    timeoutMs: typeof value?.timeoutMs === 'number' ? value.timeoutMs : undefined,
  };
}

async function traceBootStep<T>(
  options: { runId: number; stage: BootStage; step: string; signal: AbortSignal },
  request: (reportError: (error: unknown) => void) => Promise<T>,
): Promise<T> {
  const { runId, stage, step, signal } = options;
  const name = `[boot] ${stage}.${step}`;
  const startedAt = Date.now();
  let terminal = false;
  const pendingTimer = setTimeout(() => {
    if (!terminal) logWarn(`${name} pending`, { runId, elapsedMs: Date.now() - startedAt });
  }, BOOT_STEP_PENDING_LOG_MS);
  const reportError = (error: unknown): void => {
    if (terminal) return;
    terminal = true;
    clearTimeout(pendingTimer);
    logError(`${name} error`, { runId, durationMs: Date.now() - startedAt, ...bootErrorDetails(error) });
  };
  const onAbort = (): void => {
    if (!terminal) {
      terminal = true;
      logInfo(`${name} cancelled`, { runId, durationMs: Date.now() - startedAt });
    }
    clearTimeout(pendingTimer);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  logInfo(`${name} start`, { runId });
  try {
    const result = await request(reportError);
    if (!terminal) {
      if (signal.aborted) onAbort();
      else {
        terminal = true;
        logInfo(`${name} ok`, { runId, durationMs: Date.now() - startedAt });
      }
    }
    return result;
  } catch (error) {
    if (signal.aborted) onAbort();
    else reportError(error);
    throw error;
  } finally {
    terminal = true;
    clearTimeout(pendingTimer);
    signal.removeEventListener('abort', onAbort);
  }
}

function whenIdle(signal: AbortSignal, task: () => void): void {
  const run = () => {
    if (!signal.aborted) task();
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: CLOUD_PREFETCH_IDLE_TIMEOUT_MS });
  else setTimeout(run, 0);
}

export interface WorkspaceBootDeps {
  connectEventsIfNeeded?: () => void;
  modelProvider: UseModelProviderState;
  bindSessionRoute: () => Promise<void>;
  leaveToDraft: () => void;
  unpinSessions: (ids: string[]) => void;
  sessionSelection: UseSessionSelection;
  prefetchConversation?: (sessionId: string) => void;
  settleWorkspaceTrust?: () => Promise<void>;
  resumeObservationReads?: () => void;
}

const TRUST_BEFORE_LIST_MS = 50;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function onMobileDevice(): boolean {
  return isMobileDeviceFamily({
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
    maxTouchPoints: typeof navigator === 'undefined' ? 0 : (navigator.maxTouchPoints ?? 0),
    hasDesktopBridge: hasDesktopBridge(),
  });
}

function landingSessionId(): string | undefined {
  const { activeSessionId, sessions } = sessionsStore();
  if (activeSessionId !== undefined || typeof window === 'undefined') return undefined;
  const requested = readSessionIdFromLocation(routeLocation());
  if (requested === undefined && onMobileDevice()) return undefined;
  const id = requested ?? sessions[0]?.id;
  return id !== undefined && sessions.some((session) => session.id === id) && !sessionListStore().hasDeletedTombstone(id) ? id : undefined;
}

export function createWorkspaceBoot(deps: WorkspaceBootDeps) {
  const { pushOperationFailure } = useWarningActions();
  const { loadWorkspaces } = useWorkspaceLoader();
  const { fetchFlatSessionsFirstPage } = useFlatSessions();
  const { mergedWorkspaces } = useWorkspaceViews();
  const initialized = ref(false);
  const bootStage = ref<BootStage>('auth');
  const bootRetries = ref(0);

  let controller: AbortController | undefined;
  let loadGeneration = 0;
  const inFlightBackfillById = new Map<string, AbortSignal>();
  const stalePinnedIds = new Set<string>();
  let pendingStaleUnpins: { signal: AbortSignal; ids: string[] } | undefined;

  function queueStaleUnpin(id: string, signal: AbortSignal): void {
    if (signal.aborted) return;
    if (pendingStaleUnpins === undefined || pendingStaleUnpins.signal !== signal) {
      const batch = { signal, ids: [id] };
      pendingStaleUnpins = batch;
      queueMicrotask(() => {
        if (pendingStaleUnpins === batch) pendingStaleUnpins = undefined;
        if (!batch.signal.aborted && batch.ids.length > 0) deps.unpinSessions(batch.ids);
      });
      return;
    }
    if (!pendingStaleUnpins.ids.includes(id)) pendingStaleUnpins.ids.push(id);
  }

  function backfillPinnedSessions(options: ReadRequestOptions & { signal: AbortSignal }): void {
    if (options.signal.aborted) return;
    const loadedIds = new Set(sessionsStore().sessions.map((s) => s.id));
    const pinnedIds = loadPinnedSessions();
    const pinnedSet = new Set(pinnedIds);
    for (const id of stalePinnedIds) {
      if (!pinnedSet.has(id) || loadedIds.has(id)) stalePinnedIds.delete(id);
    }
    for (const id of pinnedIds) {
      if (loadedIds.has(id) || stalePinnedIds.has(id)) continue;
      const activeSignal = inFlightBackfillById.get(id);
      if (activeSignal !== undefined && !activeSignal.aborted) continue;
      inFlightBackfillById.set(id, options.signal);
      void deps.sessionSelection.backfillPinnedSession(id, options).then((outcome) => {
        if (options.signal.aborted) return;
        if (outcome === 'stale') {
          stalePinnedIds.add(id);
          queueStaleUnpin(id, options.signal);
        }
      }).catch(() => {}).finally(() => {
        if (inFlightBackfillById.get(id) === options.signal) inFlightBackfillById.delete(id);
      });
    }
  }

  followUiPreferences([UI_PREFERENCE_KEYS.sidebarPinnedSessions], () => {
    if (initialized.value && !sessionShellStore().loading) backfillPinnedSessions(sessionListStore().backgroundReadOptions());
  });

  function cancel(): void {
    controller?.abort();
    controller = undefined;
    inFlightBackfillById.clear();
    stalePinnedIds.clear();
    pendingStaleUnpins = undefined;
    sessionListStore().cancelBackgroundReads();
    resetObservationScopes();
    sessionShellStore().loading = false;
  }

  async function waitForFirstAuth(signal: AbortSignal, runId: number): Promise<AuthCheckResult> {
    let firstRetry = true;
    for (;;) {
      signal.throwIfAborted();
      const result = await traceBootStep({ runId, stage: 'auth', step: 'check', signal }, (reportError) => authStore().checkAuth(reportError));
      signal.throwIfAborted();
      if (result !== 'retry') return result;
      bootRetries.value += 1;
      if (firstRetry) {
        authStore().connectIssue = null;
        firstRetry = false;
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, FIRST_LOAD_AUTH_RETRY_MS);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  }

  async function load(): Promise<void> {
    cancel();
    const run = new AbortController();
    controller = run;
    const options = { signal: run.signal };
    const runId = ++loadGeneration;
    const trace = <T>(stage: BootStage, step: string, request: (reportError: (error: unknown) => void) => Promise<T>): Promise<T> =>
      traceBootStep({ runId, stage, step, signal: options.signal }, request);
    const startedAt = Date.now();
    let traceStatus = 'accepted';
    traceKeyEvent('app:load:start');
    sessionShellStore().loading = true;
    sessionListStore().clearPoolInserts();
    const firstLoad = !initialized.value;
    let authResolved = true;
    try {
      bootStage.value = 'auth';
      bootRetries.value = 0;
      if (firstLoad && (await waitForFirstAuth(run.signal, runId)) === 'server-auth-required') {
        authResolved = false;
        traceStatus = 'auth-required';
        return;
      }
      options.signal.throwIfAborted();
      bootRetries.value = 0;
      const api = getClientApi();
      deps.connectEventsIfNeeded?.();
      bootStage.value = 'server';
      void deps.modelProvider.loadProviders();
      const loadConfig = () => trace('config', 'load', (reportError) => configStore().loadConfig(reportError));
      const requestFirstPage = () => {
        let groups!: FiredSessionGroupPage;
        const firstPage = trace('sessions', 'first-page', (reportError) => {
          groups = sessionListStore().fireFirstSessionGroupPage(options, reportError);
          return groups.firstPage;
        });
        return { ...groups, firstPage };
      };
      const early = firstLoad ? { config: loadConfig(), firstPage: requestFirstPage() } : undefined;
      await Promise.all([
        trace('server', 'health', () => api.getHealth()).catch(() => null),
        trace('server', 'server-meta', (reportError) => configStore().refreshServerMeta(reportError)),
        trace('server', 'models', (reportError) => deps.modelProvider.loadModels(reportError)),
      ]);
      options.signal.throwIfAborted();

      if (!firstLoad) await trace('auth', 'check', (reportError) => authStore().checkAuth(reportError));
      options.signal.throwIfAborted();
      bootStage.value = 'config';
      await (early?.config ?? loadConfig());
      options.signal.throwIfAborted();

      bootStage.value = 'sessions';
      const firedGroups = early?.firstPage ?? requestFirstPage();
      options.signal = firedGroups.signal;
      await loadWorkspaces((step, request) => trace('sessions', `workspaces.${step}`, request));
      options.signal.throwIfAborted();
      const initialLoad = await trace('sessions', 'initial', (reportError) =>
        sessionListStore().loadInitialSessionsByWorkspace(firedGroups, reportError));
      options.signal.throwIfAborted();
      let missedEventIds: string[] = [];
      if (initialLoad !== undefined) {
        if (firstLoad && deps.settleWorkspaceTrust !== undefined) {
          await Promise.race([deps.settleWorkspaceTrust(), wait(TRUST_BEFORE_LIST_MS)]);
          options.signal.throwIfAborted();
        }
        const alreadyListed = new Set(sessionsStore().sessions.map((s) => s.id));
        missedEventIds = initialLoad.sessions
          .map((s) => s.id)
          .filter((id) => !alreadyListed.has(id) &&
            connectionStore().sessionEventCount(id) !== (firedGroups.eventCountsAtRequest.get(id) ?? 0));
        sessionListStore().setSessionsPreservingLiveUsage(initialLoad.sessions);
        const landing = firstLoad ? landingSessionId() : undefined;
        if (landing !== undefined) deps.prefetchConversation?.(landing);
      }
      const liveHydrateIds = sessionListStore().takePendingLiveHydrateIds();
      const hydratedLiveIds = new Set<string>();
      const hydrateTarget = async (id: string) => {
        if (!liveHydrateIds.includes(id)) return;
        await trace(bootStage.value, 'hydrate', (reportError) =>
          sessionListStore().hydrateLiveSession(id, { ...options, background: false }, reportError));
        options.signal.throwIfAborted();
        hydratedLiveIds.add(id);
      };
      const refreshFlat = !firstLoad && initialLoad !== undefined && sessionListStore().flatSessionsSeeded;

      const missingActiveId = sessionsStore().activeSessionId;
      if (
        missingActiveId !== undefined &&
        !sessionsStore().sessions.some((s) => s.id === missingActiveId)
      ) {
        const outcome = await trace(bootStage.value, 'fetch', () => deps.sessionSelection.fetchSessionIntoList(missingActiveId, options));
        options.signal.throwIfAborted();
        if (outcome === 'not-found' && sessionsStore().activeSessionId === missingActiveId) {
          deps.leaveToDraft();
        }
      }
      const statusActiveId = sessionsStore().activeSessionId;
      if (statusActiveId !== undefined) {
        await hydrateTarget(statusActiveId);
        options.signal.throwIfAborted();
      }

      bootStage.value = 'session';
      const mostRecent = sessionsStore().sessions[0];
      const persisted = workspacesStore().storedActiveWorkspaceId;
      const persistedStillExists =
        persisted !== null && mergedWorkspaces.value.some((w) => w.id === persisted);
      if (!persistedStillExists && mostRecent) {
        workspacesStore().selectWorkspace(workspacesStore().workspaceIdForSession(mostRecent));
      }

      await deps.bindSessionRoute();
      const currentLoc = typeof window !== 'undefined' ? routeLocation() : { pathname: '/' };
      const deepLinkMainView = mainViewFromLocation(currentLoc);
      sessionShellStore().mainView = deepLinkMainView;
      const deepLinkPluginPage = readPluginPageFromLocation(currentLoc);
      if (deepLinkPluginPage !== undefined) {
        if (checkPluginPageAvailability(deepLinkPluginPage.key) !== 'unavailable') {
          openPluginPageFromRoute(deepLinkPluginPage.key);
        } else {
          activePluginPageKey.value = null;
        }
      }
      const urlSessionId =
        typeof window !== 'undefined' ? readSessionIdFromLocation(currentLoc) : undefined;
      let allowMostRecent = true;
      if (!sessionsStore().activeSessionId && urlSessionId !== undefined) {
        const outcome = sessionsStore().sessions.some((s) => s.id === urlSessionId)
          ? 'ok'
          : await trace('session', 'fetch', () => deps.sessionSelection.fetchSessionIntoList(urlSessionId, options));
        options.signal.throwIfAborted();
        allowMostRecent = outcome === 'not-found';
        if (outcome === 'ok' && !sessionsStore().activeSessionId) {
          await hydrateTarget(urlSessionId);
          if (!sessionsStore().activeSessionId && !sessionListStore().hasDeletedTombstone(urlSessionId)) {
            await trace('session', 'select', () => deps.sessionSelection.selectSession(urlSessionId, { urlMode: 'replace', skipTrack: true }));
            options.signal.throwIfAborted();
          }
        }
      }

      const nextSession = sessionsStore().sessions[0];
      const mobileRootLanding =
        deepLinkMainView === 'chat' &&
        urlSessionId === undefined &&
        activePluginPageKey.value === null &&
        onMobileDevice();
      if (firstLoad && !sessionsStore().activeSessionId && allowMostRecent && !mobileRootLanding && nextSession !== undefined) {
        await hydrateTarget(nextSession.id);
        if (!sessionsStore().activeSessionId && !sessionListStore().hasDeletedTombstone(nextSession.id)) {
          await trace('session', 'select', () => deps.sessionSelection.selectSession(nextSession.id, {
            urlMode: deepLinkMainView !== 'chat' || activePluginPageKey.value !== null ? 'none' : 'replace',
            skipTrack: true,
          }));
          options.signal.throwIfAborted();
        }
      } else if (
        firstLoad &&
        deepLinkPluginPage !== undefined &&
        activePluginPageKey.value === null &&
        !sessionsStore().activeSessionId
      ) {
        deps.leaveToDraft();
      }

      deps.resumeObservationReads?.();
      const backgroundOptions = sessionListStore().backgroundReadOptions(options);
      if (initialLoad?.finishInBackground !== undefined) {
        void initialLoad.finishInBackground(backgroundOptions);
      }
      for (const id of new Set([...liveHydrateIds, ...missedEventIds])) {
        const missedEvents = missedEventIds.includes(id);
        if (hydratedLiveIds.has(id) && !missedEvents) continue;
        void sessionListStore().hydrateLiveSession(id, backgroundOptions, undefined, missedEvents).then(() => {
          if (backgroundOptions.signal.aborted || sessionListStore().hasDeletedTombstone(id) ||
            sessionListStore().hasArchiveTombstone(id)) return;
        });
      }
      backfillPinnedSessions(backgroundOptions);
      if (refreshFlat) {
        sessionListStore().flatSessionsSeeded = false;
        sessionListStore().flatSessionsNextPageToken = null;
        sessionListStore().flatSessionsHasMore = true;
        sessionViewsStore().setFlatSessionsFrontier(null);
        void fetchFlatSessionsFirstPage(backgroundOptions).catch((err) => {
          if (!backgroundOptions.signal.aborted) pushOperationFailure('ensureFlatSessions', err);
        });
      }
    } catch (err) {
      traceStatus = options.signal.aborted ? 'cancelled' : 'failed';
      if (!options.signal.aborted) pushOperationFailure('load', err);
    } finally {
      if (controller === run && !options.signal.aborted) {
        sessionShellStore().loading = false;
        if (authResolved) {
          initialized.value = true;
          whenIdle(run.signal, () => {
            void refreshSwitchConfigs({ signal: run.signal });
          });
        }
      }
      traceKeyEvent('app:load:complete', {
        status: traceStatus,
        sessionId: sessionsStore().activeSessionId,
        sessionCount: sessionsStore().sessions.length,
        workspaceCount: workspacesStore().workspaces.length,
        durationMs: Date.now() - startedAt,
      });
    }
  }

  return {
    initialized,
    bootStage,
    bootRetries,
    load,
    cancel,
  };
}

export type UseWorkspaceBoot = ReturnType<typeof createWorkspaceBoot>;
