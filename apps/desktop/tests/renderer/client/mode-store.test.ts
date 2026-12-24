import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia } from 'pinia';
import { STORAGE_KEYS } from '../../../src/renderer/core/lib';
import { modeStore, useModeStore } from '../../../src/renderer/client/stores/mode';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(data.keys()).at(index) ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

function installStorage(storage: Storage): void {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
}

beforeEach(() => {
  installStorage(createMemoryStorage());
  modeStore().resetMode();
  sessionsStore().setActiveSessionId(undefined);
});

describe('mode store persistence', () => {
  it('loads only true-valued entries from storage on creation', () => {
    localStorage.setItem(STORAGE_KEYS.planArmed, JSON.stringify({ a: true, b: false, c: 1, d: 'true' }));
    const store = useModeStore(createPinia());
    expect(store.planArmedBySession).toEqual({ a: true });
  });

  it('treats malformed storage payloads as empty', () => {
    localStorage.setItem(STORAGE_KEYS.swarmMode, 'not-json');
    localStorage.setItem(STORAGE_KEYS.goalMode, JSON.stringify([1, 2]));
    const store = useModeStore(createPinia());
    expect(store.swarmModeBySession).toEqual({});
    expect(store.goalModeBySession).toEqual({});
  });

  it('saves only truthy entries back to storage', () => {
    const store = modeStore();
    store.planArmedBySession = { a: true, b: false };
    store.savePlanModeToStorage();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.planArmed)!)).toEqual({ a: true });
  });
});

describe('mode store resetMode', () => {
  it('restores the initial state', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const store = modeStore();
    store.thinking = 'high';
    store.draftThinkingExplicit = true;
    store.thinkingBySession = { sess_1: 'high' };
    store.pendingThinkingBySession = { sess_1: 1 };
    store.planModeBySession = { sess_1: true };
    store.planArmedBySession = { sess_1: true };
    store.pendingPlanBySession = { sess_1: 1 };
    store.swarmModeBySession = { sess_1: true };
    store.pendingSwarmBySession = { sess_1: 1 };
    store.towerModeBySession = { sess_1: true };
    store.pendingTowerBySession = { sess_1: 1 };
    store.goalModeBySession = { sess_1: true };
    store.draftModes.planMode = true;

    store.resetMode();

    expect(store.thinking).toBeUndefined();
    expect(store.draftThinkingExplicit).toBe(false);
    expect(store.thinkingBySession).toEqual({});
    expect(store.pendingThinkingBySession).toEqual({});
    expect(store.planModeBySession).toEqual({});
    expect(store.planArmedBySession).toEqual({});
    expect(store.pendingPlanBySession).toEqual({});
    expect(store.swarmModeBySession).toEqual({});
    expect(store.pendingSwarmBySession).toEqual({});
    expect(store.towerModeBySession).toEqual({});
    expect(store.pendingTowerBySession).toEqual({});
    expect(store.goalModeBySession).toEqual({});
    expect(store.draftModes).toEqual({ planMode: false, swarmMode: false, towerMode: false, towerBase: undefined, goalMode: false });
  });
});
