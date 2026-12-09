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
import { routeBase } from './deps';
import type { ExtendedState } from './types';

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

export interface SessionRouteDeps {
  selectSession: (
    sessionId: string,
    opts?: { urlMode?: SessionUrlMode; skipTrack?: boolean },
  ) => Promise<void>;
  fetchSessionIntoList: (sessionId: string) => Promise<'ok' | 'not-found' | 'error'>;
  invalidateNavigation: () => void;
  setActiveSessionId: (id: string | undefined) => void;
}

export function createSessionRoute(rawState: ExtendedState, deps: SessionRouteDeps) {
  let routeGeneration = 0;
  function invalidateNavigation(): void {
    routeGeneration++;
    deps.invalidateNavigation();
  }

  function openDashboard(...args: [] | [workspaceId: string, cardId: string]): void {
    invalidateNavigation();
    const target: DashboardTarget = args.length === 0
      ? { kind: 'overview' }
      : { kind: 'detail', workspaceId: args[0], cardId: args[1] };
    showDashboard(rawState, target);
    writeUrl(dashboardUrl(target), 'push');
  }

  function writeUrl(target: string, mode: SessionUrlMode): void {
    if (mode === 'none') return;
    if (typeof window === 'undefined' || !window.history) return;
    if (routeLocation().pathname === target) return;
    const carried = withRcQuery(routePrefix() + target, window.location.search);
    try {
      if (mode === 'push') window.history.pushState(null, '', carried);
      else window.history.replaceState(null, '', carried);
    } catch {
    }
  }

  function writeSessionUrl(sessionId: string | undefined, mode: SessionUrlMode): void {
    if (rawState.mainView !== 'chat') return;
    writeUrl(sessionUrl(sessionId), mode);
  }

  function openSessionAdmin(): void {
    if (rawState.mainView === 'sessionAdmin') return;
    invalidateNavigation();
    rawState.mainView = 'sessionAdmin';
    writeUrl(SESSION_ADMIN_PATH, 'push');
  }

  function closeSessionAdmin(opts?: { urlMode?: 'push' | 'replace' }): void {
    if (rawState.mainView !== 'sessionAdmin') return;
    rawState.mainView = 'chat';
    writeSessionUrl(rawState.activeSessionId, opts?.urlMode ?? 'push');
  }

  function onSessionRoutePopState(): void {
    invalidateNavigation();
    const generation = routeGeneration;
    const dashboard = readDashboardTargetFromLocation(routeLocation());
    if (dashboard !== undefined) {
      showDashboard(rawState, dashboard);
      return;
    }
    if (isSessionAdminLocation(routeLocation())) {
      rawState.mainView = 'sessionAdmin';
      return;
    }
    const returningFromDashboard = rawState.mainView === 'dashboard';
    rawState.mainView = 'chat';
    const id = readSessionIdFromLocation(routeLocation());
    if (id === undefined) {
      deps.setActiveSessionId(undefined);
      return;
    }
    if (id === rawState.activeSessionId && !returningFromDashboard) return;
    if (rawState.sessions.some((s) => s.id === id)) {
      void deps.selectSession(id, { urlMode: 'none', skipTrack: true });
      return;
    }
    void (async () => {
      const outcome = await deps.fetchSessionIntoList(id);
      if (generation !== routeGeneration || readSessionIdFromLocation(routeLocation()) !== id) return;
      if (outcome === 'ok') {
        await deps.selectSession(id, { urlMode: 'none', skipTrack: true });
        return;
      }
      const next = rawState.sessions[0];
      if (next) {
        await deps.selectSession(next.id, { urlMode: 'replace', skipTrack: true });
      } else {
        deps.setActiveSessionId(undefined);
        writeSessionUrl(undefined, 'replace');
      }
    })();
  }

  let sessionRouteBound = false;
  function bindSessionRoute(): void {
    if (sessionRouteBound || typeof window === 'undefined') return;
    sessionRouteBound = true;
    window.addEventListener('popstate', onSessionRoutePopState);
  }

  return {
    writeSessionUrl,
    openDashboard,
    openSessionAdmin,
    closeSessionAdmin,
    onSessionRoutePopState,
    bindSessionRoute,
  };
}
