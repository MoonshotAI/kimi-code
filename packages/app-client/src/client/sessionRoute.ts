import {
  dashboardUrl,
  readDashboardTargetFromLocation,
  isSessionAdminLocation,
  readSessionIdFromLocation,
  SESSION_ADMIN_PATH,
  sessionUrl,
  stripRcDevicePrefix,
  withRcQuery,
  type DashboardTarget,
  type SessionUrlMode,
} from '@moonshot-ai/app-core/lib';
import { v4 as randomUUID } from 'uuid';
import { createRouter, createWebHistory, parseQuery, type RouteLocationNormalized, type Router } from 'vue-router';
import { filesStore } from '../stores/files';
import { hostsStore } from '../stores/hosts';
import { promptStore } from '../stores/prompt';
import { warningsStore } from '../stores/warnings';
import { workspacesStore } from '../stores/workspaces';
import { routeBase, t } from './deps';
import type { ExtendedState } from './types';

type DraftEntry = 'newChat' | 'workspace';

interface DraftHistoryState {
  draftWorkspaceId?: string;
  draftEntry?: DraftEntry;
  draftKey?: string;
}

function currentDraftState(): DraftHistoryState | undefined {
  const workspaceId = workspacesStore().activeWorkspaceId;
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

function routePrefix(): string {
  const { pathname, origin } = window.location;
  const base = routeBase();
  const prefix = base?.pathname.replace(/\/$/, '');
  if (base && base.origin === origin && prefix && (pathname === prefix || pathname.startsWith(prefix + '/'))) {
    return prefix;
  }
  const stripped = stripRcDevicePrefix(pathname);
  if (stripped === pathname) return '';
  return pathname.endsWith(stripped) ? pathname.slice(0, -stripped.length) : pathname;
}

export function routeLocation(): Pick<Location, 'pathname'> {
  return { pathname: window.location.pathname.slice(routePrefix().length) || '/' };
}

export function showDashboard(rawState: ExtendedState, target: DashboardTarget | null): void {
  rawState.dashboardTarget = target;
  rawState.mainView = 'dashboard';
}

function onDraftPath(): boolean {
  if (typeof window === 'undefined') return false;
  const location = routeLocation();
  return !isSessionAdminLocation(location) && readDashboardTargetFromLocation(location) === undefined && readSessionIdFromLocation(location) === undefined;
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

export function createSessionRoute(rawState: ExtendedState, deps: SessionRouteDeps) {
  let router: Router | undefined;
  let binding: Promise<void> | undefined;
  let listening = false;
  let stepNavigation = 0;
  let stepDelta = 0;
  const goneSessions = new Set<string>();

  function sessionRouter(): Router {
    if (router) return router;
    const r = createRouter({
      history: createWebHistory(routePrefix() || '/'),
      routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
    });
    r.options.history.listen((_to, _from, info) => {
      stepDelta = info.delta;
    });
    r.beforeEach(() => {
      if (listening) stepNavigation = deps.beginNavigation();
    });
    r.beforeResolve(async (to) => {
      if (!listening) return true;
      const id = readSessionIdFromLocation({ pathname: stripRcDevicePrefix(to.path) });
      if (id === undefined || rawState.sessions.some((s) => s.id === id)) return true;
      if (goneSessions.delete(id)) return replaceWith(rawState.sessions[0]?.id);
      const step = stepNavigation;
      if (stepDelta) {
        const reverted = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
        void loadThenRetry(id, step, stepDelta, reverted);
        return false;
      }
      const outcome = await deps.fetchSessionIntoList(id);
      if (!deps.isCurrentNavigation(step) || outcome === 'ok') return true;
      warnLoadFailure(outcome);
      if (outcome === 'not-found') return replaceWith(rawState.sessions[0]?.id);
      if (rawState.mainView === 'dashboard') {
        return { ...replaceWith(undefined), path: routeLocation().pathname, state: undefined };
      }
      return rawState.mainView === 'sessionAdmin'
        ? { ...replaceWith(undefined), path: SESSION_ADMIN_PATH, state: undefined }
        : replaceWith(rawState.activeSessionId);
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
      query: parseQuery(withRcQuery('', window.location.search).slice(1)),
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
    const dashboard = readDashboardTargetFromLocation(location);
    if (dashboard !== undefined) {
      showDashboard(rawState, dashboard);
      return;
    }
    if (isSessionAdminLocation(location)) {
      rawState.mainView = 'sessionAdmin';
      return;
    }
    const returningFromDashboard = rawState.mainView === 'dashboard';
    rawState.mainView = 'chat';
    const id = readSessionIdFromLocation(location);
    if (id === undefined) {
      restoreDraft();
      showDraft();
    } else if (id !== rawState.activeSessionId || returningFromDashboard) {
      void deps.selectSession(id, { urlMode: 'none', skipTrack: true });
    }
  }

  function showDraft(): void {
    deps.setActiveSessionId(undefined);
    rawState.sessionLoading = false;
    filesStore().clearFileDiff();
  }

  function openDraft(entry?: DraftEntry): void {
    if (entry !== undefined) promptStore().setDraftEntry(entry);
    rawState.mainView = 'chat';
    showDraft();
    writeSessionUrl(undefined, 'push');
  }

  function leaveToDraft(): void {
    showDraft();
    writeSessionUrl(undefined, 'replace');
  }

  async function leaveSession(): Promise<void> {
    const next = rawState.sessions[0];
    if (next) await deps.selectSession(next.id, { urlMode: 'replace', skipTrack: true });
    else leaveToDraft();
  }

  function restoreDraft(): void {
    const { draftWorkspaceId, draftEntry } = landedDraftState();
    if (draftWorkspaceId === undefined) return;
    if (draftWorkspaceId !== workspacesStore().activeWorkspaceId) {
      const workspace = workspacesStore().mergedWorkspaces.find((candidate) => candidate.id === draftWorkspaceId);
      if (workspace === undefined || hostsStore().blocked(workspace.hostId)) return;
      workspacesStore().selectWorkspace(draftWorkspaceId);
    }
    if (draftEntry !== undefined && draftEntry !== promptStore().draftEntry) promptStore().setDraftEntry(draftEntry);
  }

  function watchDraftEntry(): () => boolean {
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

  function writeUrl(target: string, mode: SessionUrlMode, state?: DraftHistoryState): void {
    if (mode === 'none') return;
    if (typeof window === 'undefined' || !window.history) return;
    deps.beginNavigation();
    const sameEntry = routeLocation().pathname === target;
    if (sameEntry && state === undefined) return;
    const history = sessionRouter().options.history;
    const url = withRcQuery(target, window.location.search);
    if (mode === 'push' && !sameEntry) history.push(url, { ...state });
    else history.replace(url, { ...state });
  }

  function writeSessionUrl(sessionId: string | undefined, mode: SessionUrlMode): void {
    if (rawState.mainView !== 'chat') return;
    writeUrl(sessionUrl(sessionId), mode, sessionId === undefined ? currentDraftState() : undefined);
  }

  function openDashboard(...args: [] | [workspaceId: string, cardId: string]): void {
    const target: DashboardTarget = args.length === 0
      ? { kind: 'overview' }
      : { kind: 'detail', workspaceId: args[0], cardId: args[1] };
    showDashboard(rawState, target);
    writeUrl(dashboardUrl(target), 'push');
  }

  function openSessionAdmin(): void {
    rawState.mainView = 'sessionAdmin';
    writeUrl(SESSION_ADMIN_PATH, 'push');
  }

  function closeSessionAdmin(opts?: { urlMode?: 'push' | 'replace' }): void {
    if (rawState.mainView !== 'sessionAdmin') return;
    rawState.mainView = 'chat';
    writeSessionUrl(rawState.activeSessionId, opts?.urlMode ?? 'push');
  }

  function bindSessionRoute(): Promise<void> {
    if (typeof window === 'undefined' || !window.history) return Promise.resolve();
    binding ??= (async () => {
      const r = sessionRouter();
      await r.replace(r.options.history.location).catch(() => undefined);
      listening = true;
    })();
    return binding;
  }

  return {
    writeSessionUrl,
    openDashboard,
    openDraft,
    leaveToDraft,
    leaveSession,
    watchDraftEntry,
    openSessionAdmin,
    closeSessionAdmin,
    bindSessionRoute,
    sessionRouter,
  };
}
