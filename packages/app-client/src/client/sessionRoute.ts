import {
  isSessionAdminLocation,
  readSessionIdFromLocation,
  SESSION_ADMIN_PATH,
  sessionUrl,
  stripRcDevicePrefix,
  withRcQuery,
  type SessionUrlMode,
} from '@moonshot-ai/app-core/lib';
import { createRouter, createWebHistory, parseQuery, type RouteLocationNormalized, type Router } from 'vue-router';
import { filesStore } from '../stores/files';
import { hostsStore } from '../stores/hosts';
import { promptStore } from '../stores/prompt';
import { warningsStore } from '../stores/warnings';
import { workspacesStore } from '../stores/workspaces';
import { t } from './deps';
import type { ExtendedState } from './types';

type DraftEntry = 'newChat' | 'workspace';

interface DraftHistoryState {
  draftWorkspaceId?: string;
  draftEntry?: DraftEntry;
}

function currentDraftState(): DraftHistoryState | undefined {
  const workspaceId = workspacesStore().activeWorkspaceId;
  return typeof workspaceId === 'string'
    ? { draftWorkspaceId: workspaceId, draftEntry: promptStore().draftEntry }
    : undefined;
}

function landedDraftState(): DraftHistoryState {
  const state = window.history.state as DraftHistoryState | null | undefined;
  return {
    draftWorkspaceId: typeof state?.draftWorkspaceId === 'string' ? state.draftWorkspaceId : undefined,
    draftEntry: state?.draftEntry === 'newChat' || state?.draftEntry === 'workspace' ? state.draftEntry : undefined,
  };
}

export function routeLocation(): Pick<Location, 'pathname'> {
  return { pathname: stripRcDevicePrefix(window.location.pathname) };
}

export function onDraftRoute(workspaceId: string): boolean {
  if (typeof window === 'undefined' || routeLocation().pathname !== sessionUrl(undefined)) return false;
  const landed = landedDraftState().draftWorkspaceId;
  return landed === undefined || landed === workspaceId;
}

export interface SessionRouteDeps {
  selectSession: (
    sessionId: string,
    opts?: { urlMode?: SessionUrlMode; skipTrack?: boolean },
  ) => Promise<void>;
  fetchSessionIntoList: (sessionId: string) => Promise<'ok' | 'not-found' | 'error'>;
  setActiveSessionId: (id: string | undefined) => void;
  cancelPendingSelection: () => void;
}

export function createSessionRoute(rawState: ExtendedState, deps: SessionRouteDeps) {
  let router: Router | undefined;
  let binding: Promise<void> | undefined;
  let listening = false;
  let routeVersion = 0;
  let stepVersion = 0;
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
      if (!listening) return;
      stepVersion = ++routeVersion;
      deps.cancelPendingSelection();
    });
    r.beforeResolve((to) => {
      if (!listening) return true;
      const id = readSessionIdFromLocation({ pathname: stripRcDevicePrefix(to.path) });
      if (id === undefined || rawState.sessions.some((s) => s.id === id)) return true;
      if (goneSessions.delete(id)) {
        const next = rawState.sessions[0];
        return {
          path: sessionUrl(next?.id),
          query: parseQuery(withRcQuery('', window.location.search).slice(1)),
          state: next === undefined ? { ...currentDraftState() } : undefined,
          replace: true,
        };
      }
      if (!stepDelta) return true;
      const reverted = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
      void loadThenRetry(id, stepVersion, stepDelta, reverted);
      return false;
    });
    r.afterEach((to, _from, failure) => {
      if (!listening || failure || stepVersion !== routeVersion) return;
      applyLocation(to);
    });
    router = r;
    return r;
  }

  async function loadThenRetry(id: string, step: number, delta: number, reverted: Promise<void>): Promise<void> {
    const [outcome] = await Promise.all([deps.fetchSessionIntoList(id), reverted]);
    if (step !== routeVersion) return;
    if (outcome !== 'ok') {
      warningsStore().pushWarning({
        severity: 'warning',
        title: t(outcome === 'not-found' ? 'sessions.notFound' : 'sessions.openFailed'),
      });
    }
    if (outcome === 'error' || !delta) return;
    if (outcome === 'not-found') goneSessions.add(id);
    sessionRouter().go(delta);
  }

  function applyLocation(to: RouteLocationNormalized): void {
    const location = { pathname: stripRcDevicePrefix(to.path) };
    if (isSessionAdminLocation(location)) {
      rawState.mainView = 'sessionAdmin';
      return;
    }
    rawState.mainView = 'chat';
    const id = readSessionIdFromLocation(location);
    if (id === undefined) {
      restoreDraft();
      showDraft();
    } else if (id !== rawState.activeSessionId) {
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

  function writeUrl(target: string, mode: SessionUrlMode, state?: DraftHistoryState): void {
    if (mode === 'none') return;
    if (typeof window === 'undefined' || !window.history) return;
    routeVersion += 1;
    const sameEntry = routeLocation().pathname === target;
    if (sameEntry && (state === undefined || sameDraftState(state))) return;
    const history = sessionRouter().options.history;
    const url = withRcQuery(target, window.location.search);
    if (mode === 'push' && !sameEntry) history.push(url, { ...state });
    else history.replace(url, { ...state });
  }

  function sameDraftState(state: DraftHistoryState): boolean {
    const landed = landedDraftState();
    return landed.draftWorkspaceId === state.draftWorkspaceId && landed.draftEntry === state.draftEntry;
  }

  function writeSessionUrl(sessionId: string | undefined, mode: SessionUrlMode): void {
    if (rawState.mainView !== 'chat') return;
    writeUrl(sessionUrl(sessionId), mode, sessionId === undefined ? currentDraftState() : undefined);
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
    openDraft,
    leaveToDraft,
    leaveSession,
    openSessionAdmin,
    closeSessionAdmin,
    bindSessionRoute,
    sessionRouter,
  };
}
