
export type SessionUrlMode = 'push' | 'replace' | 'none';

const SESSION_PATH_PREFIX = '/sessions/';

export const SESSION_LINK_PREFIX = 'kimi-code://sessions/';

export const THREAD_LINK_PREFIX = 'kimi-code://threads/';

export function threadLink(threadId: string): string {
  return `${THREAD_LINK_PREFIX}${encodeURIComponent(threadId)}`;
}

const MAIN_VIEW_PATHS = {
  sessionAdmin: '/admin/sessions',
} as const;

export type StandaloneMainView = keyof typeof MAIN_VIEW_PATHS;

export type MainView = 'chat' | StandaloneMainView;

export function mainViewFromLocation(loc: Pick<Location, 'pathname'>): MainView {
  for (const [view, path] of Object.entries(MAIN_VIEW_PATHS)) {
    if (path === loc.pathname) return view as StandaloneMainView;
  }
  return 'chat';
}

export function mainViewPath(view: MainView): string | undefined {
  return view === 'chat' ? undefined : MAIN_VIEW_PATHS[view];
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
