
import { withRcQuery } from './rcDevices';

export type SessionUrlMode = 'push' | 'replace' | 'none';

const SESSION_PATH_PREFIX = '/sessions/';
const PLUGIN_PAGE_PATH_PREFIX = '/plugins/';

export const SESSION_LINK_PREFIX = 'kimi-code://sessions/';

export const THREAD_LINK_PREFIX = 'kimi-code://threads/';

export function threadLink(threadId: string): string {
  return `${THREAD_LINK_PREFIX}${encodeURIComponent(threadId)}`;
}

export interface PluginPageLocation {
  pluginId: string;
  pageId: string;
  key: string;
}

const MAIN_VIEW_PATHS = {
  sessionAdmin: '/admin/sessions',
  extensions: '/extensions',
} as const;

type MainViewWithoutUrl = 'projects';

export type StandaloneMainView = keyof typeof MAIN_VIEW_PATHS | MainViewWithoutUrl;

export type MainView = 'chat' | StandaloneMainView;

export function mainViewFromLocation(loc: Pick<Location, 'pathname'>): MainView {
  for (const [view, path] of Object.entries(MAIN_VIEW_PATHS)) {
    if (path === loc.pathname) return view as StandaloneMainView;
  }
  return 'chat';
}

export function mainViewPath(view: MainView): string | undefined {
  return view === 'chat' || view === 'projects' ? undefined : MAIN_VIEW_PATHS[view];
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

export function readPluginPageFromLocation(
  loc: Pick<Location, 'pathname'>,
): PluginPageLocation | undefined {
  const { pathname } = loc;
  if (!pathname.startsWith(PLUGIN_PAGE_PATH_PREFIX)) return undefined;
  const rest = pathname.slice(PLUGIN_PAGE_PATH_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return undefined;
  const rawPluginId = rest.slice(0, slash);
  const rawPageId = rest.slice(slash + 1);
  if (rawPageId.length === 0 || rawPageId.includes('/')) return undefined;
  try {
    const pluginId = decodeURIComponent(rawPluginId);
    const pageId = decodeURIComponent(rawPageId);
    if (pluginId.length === 0 || pageId.length === 0 || pluginId.includes(':')) {
      return undefined;
    }
    return {
      pluginId,
      pageId,
      key: `${pluginId}:${pageId}`,
    };
  } catch {
    return undefined;
  }
}

export function pluginPageUrl(pageKey: string): string | undefined {
  const sep = pageKey.indexOf(':');
  if (sep <= 0 || sep === pageKey.length - 1) return undefined;
  const pluginId = pageKey.slice(0, sep);
  const pageId = pageKey.slice(sep + 1);
  return `${PLUGIN_PAGE_PATH_PREFIX}${encodeURIComponent(pluginId)}/${encodeURIComponent(pageId)}`;
}

export function withRouteQuery(path: string, search: string): string {
  const base = withRcQuery(path, search);
  if (!search) return base;
  const pluginDebug = new URLSearchParams(search).get('pluginDebug')?.trim();
  if (!pluginDebug) return base;
  const queryIndex = base.indexOf('?');
  const pathname = queryIndex === -1 ? base : base.slice(0, queryIndex);
  const params = new URLSearchParams(queryIndex === -1 ? '' : base.slice(queryIndex + 1));
  params.set('pluginDebug', pluginDebug);
  return `${pathname}?${params.toString()}`;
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
