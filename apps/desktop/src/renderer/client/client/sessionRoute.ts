import {
  hasDesktopBridge,
  mainViewFromLocation,
  mainViewPath,
  pluginPageUrl,
  readPluginPageFromLocation,
  readSessionIdFromLocation,
  sessionUrl,
  stripRcDevicePrefix,
  withRouteQuery,
  type SessionUrlMode,
  type StandaloneMainView,
} from '../../core/lib';
import { v4 as randomUUID } from 'uuid';
import { shallowRef } from 'vue';
import { createRouter, createWebHistory, parseQuery, type RouteLocationNormalized, type Router } from 'vue-router';
import { useWorkspaceViews } from '../composables/useWorkspaceViews';
import { isMobileDeviceFamily } from '../composables/useIsMobile';
import {
  activePluginPageKey,
  bindPluginPageRouteController,
  checkPluginPageAvailability,
  openPluginPageFromRoute,
} from '../plugins/pluginPageRouteBridge';
import { filesStore } from '../stores/files';
import { hostsStore } from '../stores/hosts';
import { promptStore } from '../stores/prompt';
import { warningsStore } from '../stores/warnings';
import { workspacesStore } from '../stores/workspaces';
import { sessionUrlRoutingEnabled, t } from './deps';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionsStore } from '../stores/sessions';

type DraftEntry = 'newChat' | 'workspace';

interface DraftHistoryState {
  draftWorkspaceId?: string;
  draftEntry?: DraftEntry;
  draftKey?: string;
}

function currentDraftState(): DraftHistoryState | undefined {
  const { activeWorkspaceId } = useWorkspaceViews();
  const workspaceId = activeWorkspaceId.value;
  return typeof workspaceId === 'string'
    ? { draftWorkspaceId: workspaceId, draftEntry: promptStore().draftEntry, draftKey: randomUUID() }
    : undefined;
}

function landedDraftState(): DraftHistoryState {
  const state = window.history.state as DraftHistoryState | null | undefined;
  return {
    draftWorkspaceId: typeof state?.draftWorkspaceId === 'string' ? state.draftWorkspaceId : undefined,
    draftEntry: state?.draftEntry === 'newChat' || state?.draftEntry === 'workspace' ? state.draftEntry : undefined,
    draftKey: typeof state?.draftKey === 'string' ? state.draftKey : undefined,
  };
}

export function routeLocation(): Pick<Location, 'pathname'> {
  return { pathname: stripRcDevicePrefix(window.location.pathname) };
}

interface StandaloneMainViewRoute {
  open: (view: StandaloneMainView) => void;
  close: () => void;
}

const standaloneMainViewRoute = shallowRef<StandaloneMainViewRoute | null>(null);

export function getStandaloneMainViewRoute(): StandaloneMainViewRoute | null {
  return standaloneMainViewRoute.value;
}

function onDraftPath(): boolean {
  if (typeof window === 'undefined') return false;
  const location = routeLocation();
  return (
    mainViewFromLocation(location) === 'chat' &&
    readSessionIdFromLocation(location) === undefined &&
    readPluginPageFromLocation(location) === undefined
  );
}

function canOpenSessionAdmin(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return true;
  return !isMobileDeviceFamily({
    userAgent: navigator.userAgent ?? '',
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    hasDesktopBridge: hasDesktopBridge(),
  });
}

export interface SessionRouteDeps {
  selectSession: (
    sessionId: string,
    opts?: { urlMode?: SessionUrlMode; skipTrack?: boolean },
  ) => Promise<void>;
  fetchSessionIntoList: (sessionId: string) => Promise<'ok' | 'not-found' | 'error'>;
  setActiveSessionId: (id: string | undefined) => void;
  beginNavigation: () => number;
  isCurrentNavigation: (navigation: number) => boolean;
}

export function createSessionRoute(deps: SessionRouteDeps) {
  let router: Router | undefined;
  let binding: Promise<void> | undefined;
  let listening = false;
  let stepNavigation = 0;
  let stepDelta = 0;
  const goneSessions = new Set<string>();

  function sessionRouter(): Router {
    if (router) return router;
    const r = createRouter({
      history: createWebHistory('/'),
      routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
    });
    r.options.history.listen((_to, _from, info) => {
      stepDelta = info.delta;
    });
    r.beforeEach(() => {
      if (listening) stepNavigation = deps.beginNavigation();
    });
    r.beforeResolve(async (to) => {
      if (
        mainViewFromLocation({ pathname: stripRcDevicePrefix(to.path) }) === 'sessionAdmin' &&
        !canOpenSessionAdmin()
      ) {
        return replaceWith(sessionsStore().activeSessionId);
      }
      if (!listening) return true;
      const id = readSessionIdFromLocation({ pathname: stripRcDevicePrefix(to.path) });
      if (id === undefined || sessionsStore().sessions.some((s) => s.id === id)) return true;
      if (goneSessions.delete(id)) return replaceWith(sessionsStore().sessions[0]?.id);
      const step = stepNavigation;
      if (stepDelta) {
        const reverted = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
        void loadThenRetry(id, step, stepDelta, reverted);
        return false;
      }
      const outcome = await deps.fetchSessionIntoList(id);
      if (!deps.isCurrentNavigation(step) || outcome === 'ok') return true;
      warnLoadFailure(outcome);
      if (outcome === 'not-found') return replaceWith(sessionsStore().sessions[0]?.id);
      const standalonePath = mainViewPath(sessionShellStore().mainView);
      return standalonePath !== undefined
        ? { ...replaceWith(undefined), path: standalonePath, state: undefined }
        : replaceWith(sessionsStore().activeSessionId);
    });
    r.afterEach((to, _from, failure) => {
      if (!listening || failure || !deps.isCurrentNavigation(stepNavigation)) return;
      applyLocation(to);
    });
    router = r;
    return r;
  }

  function replaceWith(sessionId: string | undefined) {
    return {
      path: sessionUrl(sessionId),
      query: parseQuery(withRouteQuery('', window.location.search).slice(1)),
      state: sessionId === undefined ? { ...currentDraftState() } : undefined,
      replace: true,
    };
  }

  function warnLoadFailure(outcome: 'not-found' | 'error'): void {
    warningsStore().pushWarning({
      severity: 'warning',
      title: t(outcome === 'not-found' ? 'sessions.notFound' : 'sessions.openFailed'),
    });
  }

  async function loadThenRetry(id: string, step: number, delta: number, reverted: Promise<void>): Promise<void> {
    const [outcome] = await Promise.all([deps.fetchSessionIntoList(id), reverted]);
    if (!deps.isCurrentNavigation(step)) return;
    if (outcome !== 'ok') warnLoadFailure(outcome);
    if (outcome === 'error') return;
    if (outcome === 'not-found') goneSessions.add(id);
    sessionRouter().go(delta);
  }

  function applyLocation(to: RouteLocationNormalized): void {
    const location = { pathname: stripRcDevicePrefix(to.path) };
    const pluginPage = readPluginPageFromLocation(location);
    if (pluginPage !== undefined) {
      sessionShellStore().mainView = 'chat';
      if (checkPluginPageAvailability(pluginPage.key) === 'unavailable') {
        activePluginPageKey.value = null;
        const fallbackSid = sessionsStore().activeSessionId;
        if (fallbackSid === undefined) {
          showDraft();
        }
        writeUrl(
          sessionUrl(fallbackSid),
          'replace',
          fallbackSid === undefined ? currentDraftState() : undefined,
        );
        return;
      }
      openPluginPageFromRoute(pluginPage.key);
      return;
    }
    if (activePluginPageKey.value !== null) {
      activePluginPageKey.value = null;
    }
    const view = mainViewFromLocation(location);
    sessionShellStore().mainView = view;
    if (view !== 'chat') return;
    const id = readSessionIdFromLocation(location);
    if (id === undefined) {
      restoreDraft();
      showDraft();
    } else if (id !== sessionsStore().activeSessionId) {
      void deps.selectSession(id, { urlMode: 'none', skipTrack: true });
    }
  }

  function showDraft(): void {
    deps.setActiveSessionId(undefined);
    sessionShellStore().sessionLoading = false;
    filesStore().clearFileDiff();
  }

  function openDraft(entry?: DraftEntry): void {
    if (entry !== undefined) promptStore().setDraftEntry(entry);
    sessionShellStore().mainView = 'chat';
    showDraft();
    writeSessionUrl(undefined, 'push');
  }

  function leaveToDraft(): void {
    showDraft();
    writeSessionUrl(undefined, 'replace');
  }

  async function leaveSession(): Promise<void> {
    const next = sessionsStore().sessions[0];
    if (next) await deps.selectSession(next.id, { urlMode: 'replace', skipTrack: true });
    else leaveToDraft();
  }

  function restoreDraft(): void {
    const { draftWorkspaceId, draftEntry } = landedDraftState();
    if (draftWorkspaceId === undefined) return;
    const { activeWorkspaceId, mergedWorkspaces } = useWorkspaceViews();
    if (draftWorkspaceId !== activeWorkspaceId.value) {
      const workspace = mergedWorkspaces.value.find((candidate) => candidate.id === draftWorkspaceId);
      if (workspace === undefined || hostsStore().blocked(workspace.hostId)) return;
      workspacesStore().selectWorkspace(draftWorkspaceId);
    }
    if (draftEntry !== undefined && draftEntry !== promptStore().draftEntry) promptStore().setDraftEntry(draftEntry);
  }

  function watchDraftEntry(): () => boolean {
    if (!sessionUrlRoutingEnabled()) return () => true;
    if (!onDraftPath()) return () => false;
    const key = landedDraftState().draftKey ?? keyDraftEntry();
    return () => onDraftPath() && landedDraftState().draftKey === key;
  }

  function keyDraftEntry(): string {
    const draftKey = randomUUID();
    const history = sessionRouter().options.history;
    history.replace(history.location, { draftKey });
    return draftKey;
  }

  function isOnPluginPageRoute(): boolean {
    if (typeof window === 'undefined') return false;
    return readPluginPageFromLocation(routeLocation()) !== undefined;
  }

  function writeUrl(target: string, mode: SessionUrlMode, state?: DraftHistoryState): void {
    if (mode === 'none' || !sessionUrlRoutingEnabled()) return;
    if (typeof window === 'undefined' || !window.history) return;
    deps.beginNavigation();
    const sameEntry = routeLocation().pathname === target;
    if (sameEntry && state === undefined) return;
    const history = sessionRouter().options.history;
    const url = withRouteQuery(target, window.location.search);
    if (mode === 'push' && !sameEntry) history.push(url, { ...state });
    else history.replace(url, { ...state });
  }

  function writeSessionUrl(sessionId: string | undefined, mode: SessionUrlMode): void {
    if (sessionShellStore().mainView !== 'chat') return;
    if (mode === 'push' && activePluginPageKey.value !== null) {
      activePluginPageKey.value = null;
    }
    if (mode !== 'push' && activePluginPageKey.value !== null) {
      return;
    }
    writeUrl(sessionUrl(sessionId), mode, sessionId === undefined ? currentDraftState() : undefined);
  }

  function openMainView(view: StandaloneMainView): void {
    if (view === 'sessionAdmin' && !canOpenSessionAdmin()) return;
    const path = mainViewPath(view);
    if (path === undefined) return;
    activePluginPageKey.value = null;
    sessionShellStore().mainView = view;
    writeUrl(path, 'push');
  }

  bindPluginPageRouteController({
    writePluginPageUrl: (pageKey, mode) => {
      const target = pluginPageUrl(pageKey);
      if (target === undefined) return;
      writeUrl(target, mode);
    },
    restoreSessionFromPluginPage: (mode) => {
      sessionShellStore().mainView = 'chat';
      const sid = sessionsStore().activeSessionId;
      if (sid === undefined) {
        showDraft();
      }
      writeUrl(sessionUrl(sid), mode, sid === undefined ? currentDraftState() : undefined);
    },
    isOnPluginPageRoute,
  });

  function closeMainView(opts?: { urlMode?: 'push' | 'replace' }): void {
    if (sessionShellStore().mainView === 'chat') return;
    sessionShellStore().mainView = 'chat';
    writeSessionUrl(sessionsStore().activeSessionId, opts?.urlMode ?? 'push');
  }

  function openSessionAdmin(): void {
    openMainView('sessionAdmin');
  }

  function closeSessionAdmin(opts?: { urlMode?: 'push' | 'replace' }): void {
    if (sessionShellStore().mainView !== 'sessionAdmin') return;
    closeMainView(opts);
  }

  function bindSessionRoute(): Promise<void> {
    if (typeof window === 'undefined' || !window.history || !sessionUrlRoutingEnabled()) return Promise.resolve();
    binding ??= (async () => {
      const r = sessionRouter();
      await r.replace(r.options.history.location).catch(() => undefined);
      listening = true;
    })();
    return binding;
  }

  standaloneMainViewRoute.value = { open: openMainView, close: closeMainView };

  return {
    writeSessionUrl,
    openDraft,
    leaveToDraft,
    leaveSession,
    watchDraftEntry,
    openMainView,
    closeMainView,
    openSessionAdmin,
    closeSessionAdmin,
    bindSessionRoute,
    sessionRouter,
  };
}
