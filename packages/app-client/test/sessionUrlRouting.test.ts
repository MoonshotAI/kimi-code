// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { createSessionRoute } from '../src/client/sessionRoute';
import type { ExtendedState } from '../src/client/types';

function route() {
  const state = { mainView: 'chat', activeSessionId: undefined, sessions: [] } as unknown as ExtendedState;
  let navigation = 0;
  return createSessionRoute(state, {
    selectSession: async () => {},
    fetchSessionIntoList: async () => 'ok',
    setActiveSessionId: () => {},
    beginNavigation: () => ++navigation,
    isCurrentNavigation: (step) => step === navigation,
  });
}

function install(sessionUrlRouting?: boolean): void {
  setKimiClientDeps({
    t: (key) => key,
    sessionUrlRouting,
  });
}

describe('session url routing', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/browser-chat-layer.html');
  });

  afterEach(() => {
    resetKimiClientDeps();
  });

  it('writes the session url and listens for history by default', async () => {
    const pushState = vi.spyOn(window.history, 'pushState');
    const replaceState = vi.spyOn(window.history, 'replaceState');
    install();
    const r = route();
    r.writeSessionUrl('session-1', 'push');
    r.writeSessionUrl(undefined, 'replace');
    await r.bindSessionRoute();
    expect(window.location.pathname).toBe('/');
    expect(pushState).toHaveBeenCalledOnce();
    expect(replaceState).toHaveBeenCalled();
    pushState.mockRestore();
    replaceState.mockRestore();
  });

  it('leaves the page url and history alone when the host turns routing off', async () => {
    const pushState = vi.spyOn(window.history, 'pushState');
    const replaceState = vi.spyOn(window.history, 'replaceState');
    install(false);
    const r = route();
    r.writeSessionUrl('session-1', 'push');
    r.writeSessionUrl(undefined, 'replace');
    r.openSessionAdmin();
    r.watchDraftEntry();
    await r.bindSessionRoute();
    expect(window.location.pathname).toBe('/browser-chat-layer.html');
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    pushState.mockRestore();
    replaceState.mockRestore();
  });
});
