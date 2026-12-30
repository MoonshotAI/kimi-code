import { isRcLocation, mainViewFromLocation, mainViewPath, readSessionIdFromLocation, stripRcDevicePrefix } from '../../core/lib';

export type MobileTabKey = 'sessions' | 'tower' | 'projects' | 'devices';

export type OverlayPage =
  | { kind: 'projectSessions'; workspaceId: string }
  | { kind: 'deviceDetail'; deviceId: string }
  | { kind: 'addProject' };

export type NarrowDetail = { kind: 'chat'; sessionId?: string } | OverlayPage;

export interface MobileRouteLocation {
  pathname: string;
  search: string;
  hash?: string;
}

export interface MobileRouteState {
  narrow: NarrowDetail | null;
  activeTab: MobileTabKey;
}

function isMobileTab(value: string | null): value is MobileTabKey {
  return value === 'sessions' || value === 'projects' || value === 'devices';
}

function rootPathname(loc: MobileRouteLocation): string {
  if (!isRcLocation(loc)) return '/';
  const clean = stripRcDevicePrefix(loc.pathname);
  const match = /^\/devices\/[^/]+/.exec(loc.pathname);
  if (match && clean !== loc.pathname) return `${match[0]}/`;
  return '/';
}

export function parseMobileLocation(loc: MobileRouteLocation): MobileRouteState {
  const pathname = stripRcDevicePrefix(loc.pathname);
  const params = new URLSearchParams(loc.search);
  const sid = readSessionIdFromLocation({ pathname });
  if (sid !== undefined) {
    return { narrow: { kind: 'chat', sessionId: sid }, activeTab: 'sessions' };
  }
  if (mainViewFromLocation({ pathname }) === 'projects') return { narrow: null, activeTab: 'tower' };
  const mView = params.get('mView');
  const mId = params.get('mId');
  switch (mView ?? '') {
    case 'chat':
      return { narrow: { kind: 'chat' }, activeTab: 'sessions' };
    case 'project':
      return mId
        ? { narrow: { kind: 'projectSessions', workspaceId: mId }, activeTab: 'projects' }
        : { narrow: null, activeTab: 'sessions' };
    case 'device':
      return mId
        ? { narrow: { kind: 'deviceDetail', deviceId: mId }, activeTab: 'devices' }
        : { narrow: null, activeTab: 'sessions' };
    case 'add':
      return { narrow: { kind: 'addProject' }, activeTab: 'projects' };
    default: {
      const mTab = params.get('mTab');
      return { narrow: null, activeTab: isMobileTab(mTab) ? mTab : 'sessions' };
    }
  }
}

export function buildMobileUrl(
  loc: MobileRouteLocation,
  narrow: NarrowDetail | null,
  activeTab: MobileTabKey,
): string {
  const url = new URL(rootPathname(loc) + (loc.search || ''), 'http://m.local');
  url.searchParams.delete('mView');
  url.searchParams.delete('mId');
  url.searchParams.delete('mTab');

  let pathname = url.pathname;
  if (narrow === null) {
    if (activeTab === 'tower') pathname = pathname.replace(/\/$/, '') + mainViewPath('projects');
    else if (activeTab !== 'sessions') url.searchParams.set('mTab', activeTab);
  } else if (narrow.kind === 'chat') {
    if (narrow.sessionId) {
      pathname = pathname.replace(/\/$/, '') + '/sessions/' + encodeURIComponent(narrow.sessionId);
    } else {
      url.searchParams.set('mView', 'chat');
    }
  } else if (narrow.kind === 'projectSessions') {
    url.searchParams.set('mView', 'project');
    url.searchParams.set('mId', narrow.workspaceId);
  } else if (narrow.kind === 'deviceDetail') {
    url.searchParams.set('mView', 'device');
    url.searchParams.set('mId', narrow.deviceId);
  } else if (narrow.kind === 'addProject') {
    url.searchParams.set('mView', 'add');
  }

  const search = url.searchParams.toString();
  return pathname + (search ? `?${search}` : '') + (loc.hash || '');
}
