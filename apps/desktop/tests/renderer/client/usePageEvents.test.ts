// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { KimiEventConnection } from '../../../src/renderer/core/api';
import { STORAGE_KEYS } from '../../../src/renderer/core/lib';
import { usePageEvents } from '../../../src/renderer/client/composables/usePageEvents';
import { setEventConn } from '../../../src/renderer/client/stores/connection';
import { sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';
import { projectsStore } from '../../../src/renderer/client/stores/projects';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { nextTick } from 'vue';

function staleConnection(): KimiEventConnection & { reconnect: ReturnType<typeof vi.fn> } {
  return { health: () => ({ stale: true }), reconnect: vi.fn() } as unknown as KimiEventConnection & {
    reconnect: ReturnType<typeof vi.fn>;
  };
}

afterEach(() => {
  setEventConn(null);
  sessionsStore().setActiveSessionId(undefined);
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('usePageEvents', () => {
  it('reconnects a stale socket when the page regains focus, comes back online or is shown again until stopped', () => {
    const connection = staleConnection();
    setEventConn(connection);
    const { listenToPageEvents } = usePageEvents();
    const stop = listenToPageEvents();

    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    expect(connection.reconnect).toHaveBeenCalledTimes(3);

    stop();
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
    expect(connection.reconnect).toHaveBeenCalledTimes(3);
  });

  it('picks up unread marks written by another window and clears the active one only once focused', () => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    sessionsStore().setActiveSessionId('active');
    const { listenToPageEvents } = usePageEvents();
    const stop = listenToPageEvents();

    window.localStorage.setItem(STORAGE_KEYS.unread, JSON.stringify({ active: true, other: true }));
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.unread }));
    expect(sessionViewsStore().unreadBySession.other).toBe(true);
    expect(sessionViewsStore().unreadBySession.active).toBe(true);

    document.dispatchEvent(new Event('visibilitychange'));
    expect(sessionViewsStore().unreadBySession.active).toBe(true);

    hasFocus.mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));
    stop();

    expect(sessionViewsStore().unreadBySession.other).toBe(true);
    expect(sessionViewsStore().unreadBySession.active).toBeUndefined();
  });

  it('keeps a covered Tower Project main chat unread until the chat itself shows, and leaves other sessions alone', async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    projectsStore().projects = [{ id: 'atlas', name: 'Atlas Reader', coordinatorSessionId: 'main' }] as never;
    sessionShellStore().mainChatOnScreen = false;
    sessionsStore().setActiveSessionId('main');
    sessionViewsStore().markUnread('main');
    sessionViewsStore().markManualUnread('plain');
    const stop = usePageEvents().listenToPageEvents();
    try {
      window.dispatchEvent(new Event('focus'));
      expect(sessionViewsStore().unreadBySession.main).toBe(true);
      sessionShellStore().mainChatOnScreen = true;
      await nextTick();
      expect(sessionViewsStore().unreadBySession.main).toBeUndefined();

      sessionsStore().setActiveSessionId('plain');
      sessionShellStore().mainChatOnScreen = false;
      await nextTick();
      sessionShellStore().mainChatOnScreen = true;
      await nextTick();
      expect(sessionViewsStore().unreadBySession.plain).toBe(true);
    } finally {
      stop();
      sessionViewsStore().clearUnread('plain');
      sessionShellStore().mainChatOnScreen = true;
      projectsStore().projects = [];
    }
  });
});
