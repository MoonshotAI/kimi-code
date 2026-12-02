import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { modelsStore } from '../src/stores/models';

const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => { storage.clear(); },
});

function storedRecentModels(): unknown {
  const raw = storage.get(STORAGE_KEYS.recentModels);
  if (raw === undefined) throw new Error('recent models were not persisted');
  return JSON.parse(raw);
}

beforeEach(() => {
  storage.clear();
  modelsStore().$patch({ recentModelIds: [] });
});

describe('models store recent models', () => {
  it('records a target before its previous model, moves repeated uses to the front, and persists the result', () => {
    const store = modelsStore();

    store.noteRecentModel('provider/b', 'provider/a');
    store.noteRecentModel('provider/c', 'provider/b');
    store.noteRecentModel('provider/a');

    expect(store.recentModelIds).toEqual(['provider/a', 'provider/c', 'provider/b']);
    expect(storedRecentModels()).toEqual([
      'provider/a',
      'provider/c',
      'provider/b',
    ]);
  });

  it('keeps the twenty most recent ids in storage', () => {
    const store = modelsStore();
    store.$patch({
      recentModelIds: Array.from({ length: 20 }, (_, index) => `provider/model-${index}`),
    });

    store.noteRecentModel('provider/new');

    expect(store.recentModelIds).toHaveLength(20);
    expect(store.recentModelIds[0]).toBe('provider/new');
    expect(store.recentModelIds.at(-1)).toBe('provider/model-18');
  });
});
