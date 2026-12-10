
export type SessionUrlMode = 'push' | 'replace' | 'none';

const SESSION_PATH_PREFIX = '/sessions/';

export const SESSION_LINK_PREFIX = 'kimi-code://sessions/';

export const SESSION_ADMIN_PATH = '/admin/sessions';

export function isSessionAdminLocation(loc: Pick<Location, 'pathname'>): boolean {
  return loc.pathname === SESSION_ADMIN_PATH;
}

export function readSessionIdFromLocation(loc: Pick<Location, 'pathname'>): string | undefined {
  const { pathname } = loc;
  if (!pathname.startsWith(SESSION_PATH_PREFIX)) return undefined;
  const rest = pathname.slice(SESSION_PATH_PREFIX.length);
  if (!rest || rest.includes('/')) return undefined;
  try {
    const id = decodeURIComponent(rest);
    return id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

export function sessionUrl(sessionId: string | undefined): string {
  return sessionId === undefined || sessionId.length === 0
    ? '/'
    : `${SESSION_PATH_PREFIX}${encodeURIComponent(sessionId)}`;
}

export function sessionLink(sessionId: string): string {
  return `${SESSION_LINK_PREFIX}${encodeURIComponent(sessionId)}`;
}

export type TaskCenterTarget = { workspaceId: string; expectedHostId?: string | null } & (
  | { sessionId?: never; taskId?: never; executionId?: never }
  | { sessionId: string; taskId: string; executionId?: string }
);

export type TaskCenterPage = TaskCenterTarget | { kind: 'overview' };

export function taskCenterUrl(target: TaskCenterPage): string {
  if ('kind' in target) return '/tasks';
  const host = target.expectedHostId === undefined ? '' : target.expectedHostId === null ? '/local' : '/hosts/' + encodeURIComponent(target.expectedHostId);
  const base = '/workspaces/' + encodeURIComponent(target.workspaceId) + host + '/tasks';
  if (!target.sessionId) return base;
  const task = base + '/' + encodeURIComponent(target.sessionId) + '/' + encodeURIComponent(target.taskId);
  return target.executionId ? task + '/' + encodeURIComponent(target.executionId) : task;
}

export function readTaskCenterTargetFromLocation(loc: Pick<Location, 'pathname'>): TaskCenterPage | null | undefined {
  if (loc.pathname === '/tasks') return { kind: 'overview' };
  if (loc.pathname.startsWith('/tasks/')) return null;
  const match = /^\/workspaces\/([^/]*)(?:(\/local)|\/hosts\/([^/]+))?\/tasks(?:\/(.*))?$/.exec(loc.pathname);
  if (!match) return undefined;
  try {
    const workspaceId = decodeURIComponent(match[1]!);
    if (!workspaceId) return null;
    const source = match[2] ? { workspaceId, expectedHostId: null } : match[3] ? { workspaceId, expectedHostId: decodeURIComponent(match[3]) } : { workspaceId };
    if (match[4] === undefined) return source;
    const parts = match[4].split('/').map(decodeURIComponent);
    const [sessionId, taskId, executionId] = parts;
    if (!sessionId || !taskId || executionId === '' || parts.length > 3) return null;
    return executionId ? { ...source, sessionId, taskId, executionId } : { ...source, sessionId, taskId };
  } catch {
    return null;
  }
}

const DASHBOARD_PATH = '/dashboard';

export type DashboardTarget =
  | { kind: 'overview' }
  | { kind: 'detail'; workspaceId: string; cardId: string };

export function dashboardUrl(target: DashboardTarget): string {
  if (target.kind === 'overview') return DASHBOARD_PATH;
  return `${DASHBOARD_PATH}/workspaces/${encodeURIComponent(target.workspaceId)}/cards/${encodeURIComponent(target.cardId)}`;
}

export function readDashboardTargetFromLocation(loc: Pick<Location, 'pathname'>): DashboardTarget | null | undefined {
  const { pathname } = loc;
  if (pathname === DASHBOARD_PATH) return { kind: 'overview' };
  const modern = pathname.startsWith(`${DASHBOARD_PATH}/`);
  const legacy = /^\/workspaces\/[^/]*\/dashboard(?:\/|$)/.test(pathname);
  if (!modern && !legacy) return undefined;
  const match = modern
    ? /^\/dashboard\/workspaces\/([^/]+)\/cards\/([^/]+)$/.exec(pathname)
    : /^\/workspaces\/([^/]+)\/dashboard(?:\/cards\/([^/]+))?$/.exec(pathname);
  const workspace = match?.[1];
  if (!workspace) return null;
  const card = match?.[2];
  try {
    const workspaceId = decodeURIComponent(workspace);
    return card === undefined
      ? { kind: 'overview' }
      : { kind: 'detail', workspaceId, cardId: decodeURIComponent(card) };
  } catch {
    return null;
  }
}

export function parseSessionIdOrLink(input: string): string | undefined {
  const trimmed = input.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return undefined;
  if (trimmed.startsWith(SESSION_LINK_PREFIX)) {
    const rest = trimmed.slice(SESSION_LINK_PREFIX.length);
    if (rest.length === 0 || rest.includes('/')) return undefined;
    try {
      const id = decodeURIComponent(rest);
      return id.length > 0 ? id : undefined;
    } catch {
      return undefined;
    }
  }
  if (trimmed.startsWith(SESSION_PATH_PREFIX)) {
    return readSessionIdFromLocation({ pathname: trimmed });
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return readSessionIdFromLocation({ pathname: new URL(trimmed).pathname });
    } catch {
      return undefined;
    }
  }
  return trimmed.includes('/') ? undefined : trimmed;
}
