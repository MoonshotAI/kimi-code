import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProjectThread } from '../../../src/renderer/core/api';
import { createPinia, setActivePinia } from 'pinia';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { projectThreadFixture } from '../../../src/renderer/client/testing';
import { PROJECT_NEWS_STORAGE_KEY, projectNewsStore, useProjectNewsStore } from '../../../src/renderer/client/stores/projectNews';

const START = Date.parse('2026-12-24T10:00:00.000Z');
const at = (minutes: number): string => new Date(START + minutes * 60_000).toISOString();

type Thread = Pick<AppProjectThread, 'id' | 'status' | 'lastTurn'>;
const ended = (minutes: number, over: Partial<Thread> = {}): Thread => ({
  id: 'a',
  status: 'idle',
  lastTurn: { outcome: 'completed', at: at(minutes) },
  ...over,
});

const storage = new Map<string, string>();
const fresh = () => useProjectNewsStore(createPinia());

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.useFakeTimers({ now: START });
  setActivePinia(createPinia());
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

describe('project news', () => {
  it('counts everything from before the first start as seen', () => {
    const store = fresh();
    expect(store.threadHasNews(ended(-1))).toBe(false);
    expect(store.threadHasNews(ended(1))).toBe(true);
    vi.setSystemTime(START + 5 * 60_000);
    expect(fresh().threadHasNews(ended(1))).toBe(true);
  });

  it('is news until the thread was on screen, and again after the next finish', () => {
    const store = fresh();
    vi.setSystemTime(START + 2 * 60_000);
    store.markSeen('a');
    expect(store.threadHasNews(ended(1))).toBe(false);
    expect(store.threadHasNews(ended(1, { id: 'b' }))).toBe(true);
    expect(store.threadHasNews(ended(3))).toBe(true);
    expect(fresh().threadHasNews(ended(1))).toBe(false);
  });

  it('marks a finish as seen even when its clock is ahead', () => {
    const store = fresh();
    store.markSeen('a', at(4));
    expect(store.threadHasNews(ended(4))).toBe(false);
  });

  it('is news for finished turns only', () => {
    const store = fresh();
    for (const outcome of ['completed', 'failed', 'interrupted'] as const) {
      expect(store.threadHasNews(ended(1, { lastTurn: { outcome, at: at(1) } }))).toBe(true);
    }
    expect(store.threadHasNews(ended(1, { lastTurn: { outcome: 'stopped', at: at(1) } }))).toBe(false);
    for (const status of ['working', 'queued', 'waiting_on_you', 'done'] as const) {
      expect(store.threadHasNews(ended(1, { status }))).toBe(false);
    }
  });

  it('counts a done thread as read, also after it is reopened, until its next turn ends', () => {
    const store = projectNewsStore();
    store.reloadSeen();
    const done = projectThreadFixture({ ...ended(2), title: 'A', status: 'done' });
    expect(store.projectNews({ recentFinishes: [{ threadId: 'a', at: at(2) }] }).finished).toBe(1);
    projectActions().setSessionThreads('chat', [done]);
    expect(store.projectNews({ recentFinishes: [{ threadId: 'a', at: at(2) }] }).finished).toBe(0);
    expect(store.threadHasNews(ended(2))).toBe(false);
    expect(fresh().threadHasNews(ended(2))).toBe(false);
    expect(store.threadHasNews(ended(3))).toBe(true);
  });

  it('sums a project up, each thread once', () => {
    const store = fresh();
    const summary = {
      threadCounts: { waitingOnYou: 3 },
      recentFinishes: [{ threadId: 'a', at: at(2) }, { threadId: 'a', at: at(1) }, { threadId: 'b', at: at(1) }, { threadId: 'c', at: at(-1) }],
    };
    expect(store.projectNews(summary)).toEqual({ waiting: 3, finished: 2 });
    store.markSeen('a', at(2));
    expect(store.projectNews(summary)).toEqual({ waiting: 3, finished: 1 });
    expect(store.projectNews({})).toEqual({ waiting: 0, finished: 0 });
  });

  it('follows another window and survives broken data', () => {
    const store = fresh();
    fresh().markSeen('a', at(2));
    expect(store.threadHasNews(ended(1))).toBe(true);
    store.reloadSeen();
    expect(store.threadHasNews(ended(1))).toBe(false);
    storage.set(PROJECT_NEWS_STORAGE_KEY, '{broken');
    expect(fresh().threadHasNews(ended(-1))).toBe(false);
  });

  it('keeps a bounded number of threads without bringing old news back', () => {
    const seenAt = (index: number) => START + index * 1000 + 1000;
    storage.set(PROJECT_NEWS_STORAGE_KEY, JSON.stringify({
      since: START,
      seen: Object.fromEntries(Array.from({ length: 1999 }, (_, index) => [`t${index}`, seenAt(index)])),
    }));
    const store = fresh();
    for (let index = 1999; index < 2005; index += 1) {
      vi.setSystemTime(seenAt(index));
      store.markSeen(`t${index}`);
    }
    const stored = JSON.parse(storage.get(PROJECT_NEWS_STORAGE_KEY)!) as { seen: Record<string, number> };
    expect(Object.keys(stored.seen).length).toBeLessThanOrEqual(2000);
    expect(stored.seen['t0']).toBeUndefined();
    expect(stored.seen['t2004']).toBe(seenAt(2004));
    expect(store.threadHasNews(ended(0, { id: 't0' }))).toBe(false);
  });
});
