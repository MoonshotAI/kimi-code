import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KimiWebApi } from '@moonshot-ai/app-core/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { createSessionRoute } from '../src/client/sessionRoute';
import type { ExtendedState } from '../src/client/types';

function fakeWindow(pathname: string) {
  return {
    location: { pathname, search: '' },
    history: { pushState: vi.fn(), replaceState: vi.fn() },
    addEventListener: vi.fn(),
  };
}

function route() {
  const state = { mainView: 'chat', activeSessionId: undefined, sessions: [] } as unknown as ExtendedState;
  return createSessionRoute(state, {
    selectSession: async () => {},
    fetchSessionIntoList: async () => 'ok',
    setActiveSessionId: () => {},
  });
}

function install(sessionUrlRouting?: boolean): void {
  setKimiClientDeps({
    api: () => ({}) as KimiWebApi,
    t: (key) => key,
    ...(sessionUrlRouting === undefined ? {} : { sessionUrlRouting }),
  });
}

describe('session url routing', () => {
  let win: ReturnType<typeof fakeWindow>;

  beforeEach(() => {
    win = fakeWindow('/browser-chat-layer.html');
    vi.stubGlobal('window', win);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetKimiClientDeps();
  });

  it('writes the session url and listens for history by default', () => {
    install();
    const r = route();
    r.writeSessionUrl('session-1', 'push');
    r.writeSessionUrl(undefined, 'replace');
    r.bindSessionRoute();
    expect(win.history.pushState).toHaveBeenCalledOnce();
    expect(win.history.replaceState).toHaveBeenCalledOnce();
    expect(win.addEventListener).toHaveBeenCalledWith('popstate', expect.any(Function));
  });

  it('leaves the page url and history alone when the host turns routing off', () => {
    install(false);
    const r = route();
    r.writeSessionUrl('session-1', 'push');
    r.writeSessionUrl(undefined, 'replace');
    r.openSessionAdmin();
    r.bindSessionRoute();
    expect(win.history.pushState).not.toHaveBeenCalled();
    expect(win.history.replaceState).not.toHaveBeenCalled();
    expect(win.addEventListener).not.toHaveBeenCalled();
  });
});
