import { describe, expect, it } from 'vitest';
import { buildMobileUrl, parseMobileLocation, type NarrowDetail } from '../../src/renderer/components/mobile/mobileRoute';

describe('mobile shell route mapping', () => {
  it('maps session detail pathnames to chat detail and back', () => {
    const state = parseMobileLocation({ pathname: '/sessions/s-1', search: '?rc=1' });
    expect(state).toEqual({ narrow: { kind: 'chat', sessionId: 's-1' }, activeTab: 'sessions' });
    expect(buildMobileUrl({ pathname: '/sessions/s-1', search: '?rc=1' }, state.narrow, state.activeTab)).toBe('/sessions/s-1?rc=1');
  });

  it('keeps the RC device path prefix on session URLs and parses it back', () => {
    const loc = { pathname: '/devices/dev-9/sessions/s-2', search: '?rc=1' };
    const state = parseMobileLocation(loc);
    expect(state.narrow).toEqual({ kind: 'chat', sessionId: 's-2' });
    expect(buildMobileUrl(loc, state.narrow, state.activeTab)).toBe('/devices/dev-9/sessions/s-2?rc=1');
  });

  it('distinguishes draft detail from list root on the root pathname', () => {
    const draftUrl = buildMobileUrl({ pathname: '/', search: '?rc=1' }, { kind: 'chat' }, 'sessions');
    expect(draftUrl).toBe('/?rc=1&mView=chat');
    expect(parseMobileLocation({ pathname: '/', search: '?rc=1&mView=chat' })).toEqual({
      narrow: { kind: 'chat' },
      activeTab: 'sessions',
    });
    expect(parseMobileLocation({ pathname: '/', search: '?rc=1' })).toEqual({
      narrow: null,
      activeTab: 'sessions',
    });
  });

  it('round-trips overlay pages', () => {
    const cases: { narrow: NarrowDetail; tab: 'projects' | 'devices' }[] = [
      { narrow: { kind: 'projectSessions', workspaceId: 'w-1' }, tab: 'projects' },
      { narrow: { kind: 'deviceDetail', deviceId: 'dev-1' }, tab: 'devices' },
      { narrow: { kind: 'addProject' }, tab: 'projects' },
    ];
    for (const { narrow, tab } of cases) {
      const url = buildMobileUrl({ pathname: '/', search: '?rc=1' }, narrow, tab);
      const parsed = parseMobileLocation({ pathname: '/', search: url.slice(url.indexOf('?')) });
      expect(parsed.narrow).toEqual(narrow);
    }
  });

  it('round-trips non-default root tabs on list root', () => {
    for (const tab of ['devices', 'projects'] as const) {
      const url = buildMobileUrl({ pathname: '/', search: '?rc=1' }, null, tab);
      const parsed = parseMobileLocation({ pathname: '/', search: url.slice(url.indexOf('?')) });
      expect(parsed).toEqual({ narrow: null, activeTab: tab });
    }
  });
});

describe('the Tower tab', () => {
  it('lives at the address of the Tower Projects page', () => {
    for (const [pathname, search, url] of [
      ['/', '?rc=1', '/projects?rc=1'],
      ['/sessions/s-1', '', '/projects'],
      ['/devices/dev-9/', '?rc=1', '/devices/dev-9/projects?rc=1'],
    ] as const) {
      expect(buildMobileUrl({ pathname, search }, null, 'tower')).toBe(url);
      expect(parseMobileLocation(new URL(url, 'http://phone.test'))).toEqual({ narrow: null, activeTab: 'tower' });
    }
    expect(buildMobileUrl({ pathname: '/devices/dev-9/projects', search: '?rc=1' }, null, 'sessions')).toBe('/devices/dev-9/?rc=1');
  });
});

describe('local mobile route device prefix cleanup', () => {
  it('strips fake /devices/<id> prefix from local non-RC URLs and keeps root route state', () => {
    const loc = { pathname: '/devices/dev-9/', search: '?mTab=devices' };
    expect(buildMobileUrl(loc, null, 'devices')).toBe('/?mTab=devices');
    expect(buildMobileUrl(loc, { kind: 'chat', sessionId: 's-1' }, 'sessions')).toBe('/sessions/s-1');
  });
});
