import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia } from 'pinia';
import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { modeStore, setModeHooks, useModeStore } from '../src/stores/mode';
import { sessionsStore } from '../src/stores/sessions';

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

afterEach(() => {
  setModeHooks(null);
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

describe('mode store setPlanMode', () => {
  it('arms locally without a plan write, disarms tower, and persists the armed map', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const persist = vi.fn().mockResolvedValue(true);
    setModeHooks({ persistSessionProfile: persist });

    modeStore().setPlanMode(true);

    expect(modeStore().planArmedBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.planArmed)!)).toEqual({ sess_1: true });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith({ towerMode: false }, 'sess_1');
  });

  it('disarming a live plan mode clears it, marks pending, and writes the profile', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const persist = vi.fn().mockResolvedValue(true);
    setModeHooks({ persistSessionProfile: persist });
    modeStore().planModeBySession = { sess_1: true };

    modeStore().setPlanMode(false);

    expect(modeStore().planArmedBySession.sess_1).toBe(false);
    expect(modeStore().planModeBySession.sess_1).toBe(false);
    expect(modeStore().pendingPlanBySession.sess_1).toBeTypeOf('number');
    expect(persist).toHaveBeenCalledWith({ planMode: false }, 'sess_1');
  });

  it('disarming without a live plan mode skips the profile write', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const persist = vi.fn().mockResolvedValue(true);
    setModeHooks({ persistSessionProfile: persist });

    modeStore().setPlanMode(false);

    expect(persist).not.toHaveBeenCalled();
    expect(modeStore().pendingPlanBySession.sess_1).toBeUndefined();
  });

  it('stages the draft when no session is active', () => {
    modeStore().setPlanMode(true);
    expect(modeStore().draftModes.planMode).toBe(true);
    expect(modeStore().planArmedBySession).toEqual({});
  });
});

describe('mode store setSwarmMode', () => {
  it('writes the mode, marks pending, and persists the profile', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const persist = vi.fn().mockResolvedValue(true);
    setModeHooks({ persistSessionProfile: persist });

    modeStore().setSwarmMode(true);

    expect(modeStore().swarmModeBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.swarmMode)!)).toEqual({ sess_1: true });
    expect(modeStore().pendingSwarmBySession.sess_1).toBeTypeOf('number');
    expect(persist).toHaveBeenCalledWith({ swarmMode: true, towerMode: false });
  });

  it('stages the draft when no session is active', () => {
    modeStore().setSwarmMode(true);
    expect(modeStore().draftModes.swarmMode).toBe(true);
    expect(modeStore().swarmModeBySession).toEqual({});
  });
});

describe('mode store setGoalMode', () => {
  it('writes the mode and persists without a profile write', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const persist = vi.fn().mockResolvedValue(true);
    setModeHooks({ persistSessionProfile: persist });

    modeStore().setGoalMode(true);

    expect(modeStore().goalModeBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.goalMode)!)).toEqual({ sess_1: true });
    expect(persist).not.toHaveBeenCalled();
  });

  it('stages the draft when no session is active', () => {
    modeStore().setGoalMode(true);
    expect(modeStore().draftModes.goalMode).toBe(true);
  });
});

describe('mode store projections', () => {
  it('falls back to the draft modes when no session is active', () => {
    modeStore().draftModes.planMode = true;
    modeStore().draftModes.swarmMode = true;
    modeStore().draftModes.goalMode = true;
    expect(modeStore().planMode).toBe(true);
    expect(modeStore().planArmed).toBe(true);
    expect(modeStore().swarmMode).toBe(true);
    expect(modeStore().goalMode).toBe(true);
  });

  it('reads the per-session maps when a session is active', () => {
    sessionsStore().setActiveSessionId('sess_1');
    modeStore().planModeBySession = { sess_1: true };
    modeStore().planArmedBySession = { sess_1: true };
    modeStore().swarmModeBySession = { sess_1: false };
    modeStore().goalModeBySession = { sess_1: true };
    modeStore().draftModes.swarmMode = true;

    expect(modeStore().planMode).toBe(true);
    expect(modeStore().planArmed).toBe(true);
    expect(modeStore().swarmMode).toBe(false);
    expect(modeStore().goalMode).toBe(true);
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
    store.specModeBySession = { sess_1: true };
    store.swarmModeBySession = { sess_1: true };
    store.pendingSwarmBySession = { sess_1: 1 };
    store.helloWorldModeBySession = { sess_1: true };
    store.towerModeBySession = { sess_1: true };
    store.pendingTowerBySession = { sess_1: 1 };
    store.goalModeBySession = { sess_1: true };
    store.draftModes.planMode = true;
    store.draftModes.specMode = true;
    store.draftModes.helloWorldMode = true;

    store.resetMode();

    expect(store.thinking).toBeUndefined();
    expect(store.draftThinkingExplicit).toBe(false);
    expect(store.thinkingBySession).toEqual({});
    expect(store.pendingThinkingBySession).toEqual({});
    expect(store.planModeBySession).toEqual({});
    expect(store.planArmedBySession).toEqual({});
    expect(store.pendingPlanBySession).toEqual({});
    expect(store.specModeBySession).toEqual({});
    expect(store.swarmModeBySession).toEqual({});
    expect(store.pendingSwarmBySession).toEqual({});
    expect(store.helloWorldModeBySession).toEqual({});
    expect(store.towerModeBySession).toEqual({});
    expect(store.pendingTowerBySession).toEqual({});
    expect(store.goalModeBySession).toEqual({});
    expect(store.draftModes).toEqual({
      planMode: false,
      specMode: false,
      swarmMode: false,
      helloWorldMode: false,
      towerMode: false,
      towerBase: undefined,
      goalMode: false,
    });
  });
});
