import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { projectNews } from '../../../src/renderer/client/composables/projectNews';
import { sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  setActivePinia(createPinia());
  sessionViewsStore().reloadUnread();
});

describe('project news', () => {
  it('is unread only while the main session is unread, by the store ordinary sessions use', () => {
    const atlas = { coordinatorSessionId: 's-atlas', threadCounts: { waitingOnYou: 0 } };
    expect(projectNews(atlas)).toEqual({ waiting: 0, unread: false });
    sessionViewsStore().markUnread('s-atlas');
    expect(projectNews(atlas).unread).toBe(true);
    sessionViewsStore().clearUnread('s-atlas');
    expect(projectNews(atlas).unread).toBe(false);
    sessionViewsStore().markManualUnread('s-atlas');
    expect(projectNews(atlas).unread).toBe(true);
  });

  it('counts waiting sub-sessions as a state that never makes the project unread', () => {
    sessionViewsStore().markUnread('s-other');
    expect(projectNews({ coordinatorSessionId: 's-atlas', threadCounts: { waitingOnYou: 2 } })).toEqual({ waiting: 2, unread: false });
    expect(projectNews({ waiting: 1 })).toEqual({ waiting: 1, unread: false });
  });
});
