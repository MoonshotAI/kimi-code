import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../../src/renderer/core/lib';
import { ackPluginDevPending, foldDaemonPluginDevMode, modeStore } from '../../../src/renderer/client/stores/mode';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createSessionModes, useSessionModes } from '../../../src/renderer/client/composables/useSessionModes';

const notifySwarmEnabled = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/client/lib/modeNotifications', () => ({ notifySwarmModeEnabled: notifySwarmEnabled }));

const persist = vi.fn<(patch: object, sessionId?: string) => Promise<boolean>>();
const modes = createSessionModes({ persistSessionProfile: persist });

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
      data.set(key, value);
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
  notifySwarmEnabled.mockReset();
  persist.mockReset().mockResolvedValue(true);
  modeStore().resetMode();
  sessionsStore().setActiveSessionId(undefined);
});

describe('setPlanMode', () => {
  it('arms locally without a plan write, disarms tower, and persists the armed map', () => {
    sessionsStore().setActiveSessionId('sess_1');

    modes.setPlanMode(true);

    expect(modeStore().planArmedBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.planArmed)!)).toEqual({ sess_1: true });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith({ towerMode: false }, 'sess_1');
  });

  it('disarming a live plan mode clears it, marks pending, and writes the profile', () => {
    sessionsStore().setActiveSessionId('sess_1');
    modeStore().planModeBySession = { sess_1: true };

    modes.setPlanMode(false);

    expect(modeStore().planArmedBySession.sess_1).toBe(false);
    expect(modeStore().planModeBySession.sess_1).toBe(false);
    expect(modeStore().pendingPlanBySession.sess_1).toBeTypeOf('number');
    expect(persist).toHaveBeenCalledWith({ planMode: false }, 'sess_1');
  });

  it('disarming without a live plan mode skips the profile write', () => {
    sessionsStore().setActiveSessionId('sess_1');

    modes.setPlanMode(false);

    expect(persist).not.toHaveBeenCalled();
    expect(modeStore().pendingPlanBySession.sess_1).toBeUndefined();
  });

  it('stages the draft when no session is active', () => {
    modes.setPlanMode(true);
    expect(modeStore().draftModes.planMode).toBe(true);
    expect(modeStore().planArmedBySession).toEqual({});
  });
});

describe('setSwarmMode', () => {
  it('writes the mode, marks pending, and persists the profile', () => {
    sessionsStore().setActiveSessionId('sess_1');

    modes.setSwarmMode(true);

    expect(modeStore().swarmModeBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.swarmMode)!)).toEqual({ sess_1: true });
    expect(modeStore().pendingSwarmBySession.sess_1).toBeTypeOf('number');
    expect(persist).toHaveBeenCalledWith({ swarmMode: true, towerMode: false });
  });

  it('stages the draft when no session is active', () => {
    modes.setSwarmMode(true);
    expect(modeStore().draftModes.swarmMode).toBe(true);
    expect(modeStore().swarmModeBySession).toEqual({});
  });
});

describe('enableSwarmMode', () => {
  beforeEach(() => {
    sessionsStore().setActiveSessionId('sess_1');
  });

  it('turns swarm on without asking and shows the usage notice', () => {
    modes.enableSwarmMode();

    expect(modeStore().swarmModeBySession.sess_1).toBe(true);
    expect(persist).toHaveBeenCalledWith({ swarmMode: true, towerMode: false });
    expect(notifySwarmEnabled).toHaveBeenCalledOnce();
  });

  it('shows the usage notice when a draft turns swarm on', () => {
    sessionsStore().setActiveSessionId(undefined);

    modes.enableSwarmMode();

    expect(modeStore().draftModes.swarmMode).toBe(true);
    expect(notifySwarmEnabled).toHaveBeenCalledOnce();
  });

  it('does nothing when swarm is already on', () => {
    modeStore().swarmModeBySession = { sess_1: true };

    modes.enableSwarmMode();

    expect(persist).not.toHaveBeenCalled();
    expect(notifySwarmEnabled).not.toHaveBeenCalled();
  });

  it('turns swarm off without a notice', () => {
    modeStore().swarmModeBySession = { sess_1: true };

    modes.toggleSwarmMode();

    expect(modeStore().swarmModeBySession.sess_1).toBe(false);
    expect(notifySwarmEnabled).not.toHaveBeenCalled();
  });

  it('turns swarm on from the toggle with the same notice', () => {
    modes.toggleSwarmMode();

    expect(modeStore().swarmModeBySession.sess_1).toBe(true);
    expect(notifySwarmEnabled).toHaveBeenCalledOnce();
  });
});

describe('setGoalMode', () => {
  it('writes the mode and persists without a profile write', () => {
    sessionsStore().setActiveSessionId('sess_1');

    modes.setGoalMode(true);

    expect(modeStore().goalModeBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.goalMode)!)).toEqual({ sess_1: true });
    expect(persist).not.toHaveBeenCalled();
  });

  it('stages the draft when no session is active', () => {
    modes.setGoalMode(true);
    expect(modeStore().draftModes.goalMode).toBe(true);
  });

  it('disarms an active tower mode when enabling goal mode for a session', () => {
    sessionsStore().setActiveSessionId('sess_1');
    modeStore().towerModeBySession = { sess_1: true };

    modes.setGoalMode(true);

    expect(modeStore().goalModeBySession.sess_1).toBe(true);
    expect(modeStore().towerModeBySession.sess_1).toBe(false);
    expect(persist).toHaveBeenCalledWith({ towerMode: false }, 'sess_1');
  });

  it('disarms draft tower mode when enabling draft goal mode', () => {
    modeStore().draftModes.towerMode = true;
    modeStore().draftModes.towerBase = 'main';

    modes.setGoalMode(true);

    expect(modeStore().draftModes.goalMode).toBe(true);
    expect(modeStore().draftModes.towerMode).toBe(false);
    expect(modeStore().draftModes.towerBase).toBeUndefined();
  });
});

describe('setTowerMode', () => {
  it('disarms plan, swarm, and goal modes when enabling tower mode for a session', async () => {
    sessionsStore().setActiveSessionId('sess_1');
    modeStore().planArmedBySession = { sess_1: true };
    modeStore().planModeBySession = { sess_1: true };
    modeStore().swarmModeBySession = { sess_1: true };
    modeStore().goalModeBySession = { sess_1: true };

    await modes.setTowerMode(true);

    expect(modeStore().towerModeBySession.sess_1).toBe(true);
    expect(modeStore().planArmedBySession.sess_1).toBe(false);
    expect(modeStore().planModeBySession.sess_1).toBe(false);
    expect(modeStore().swarmModeBySession.sess_1).toBe(false);
    expect(modeStore().goalModeBySession.sess_1).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.goalMode)!)).toEqual({});
    expect(persist).toHaveBeenCalledWith(
      { towerMode: true, towerBase: undefined, swarmMode: false, planMode: false },
      'sess_1',
    );
  });

  it('restores armed goal mode when enabling tower mode fails for a session', async () => {
    sessionsStore().setActiveSessionId('sess_1');
    persist.mockImplementation(async () => {
      modeStore().towerModeBySession = { sess_1: false };
      return false;
    });
    modeStore().goalModeBySession = { sess_1: true };
    modeStore().saveGoalModeToStorage();

    const ok = await modes.setTowerMode(true);

    expect(ok).toBe(false);
    expect(modeStore().goalModeBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.goalMode)!)).toEqual({ sess_1: true });
  });

  it('restores armed goal mode when enabling tower mode rejects for a session', async () => {
    sessionsStore().setActiveSessionId('sess_1');
    persist.mockImplementation(async () => {
      modeStore().towerModeBySession = { sess_1: false };
      throw new Error('network down');
    });
    modeStore().goalModeBySession = { sess_1: true };
    modeStore().saveGoalModeToStorage();

    await expect(modes.setTowerMode(true)).rejects.toThrow('network down');

    expect(modeStore().goalModeBySession.sess_1).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.goalMode)!)).toEqual({ sess_1: true });
  });

  it('does not re-arm goal when tower is active but an earlier profile write failed', async () => {
    sessionsStore().setActiveSessionId('sess_1');
    persist.mockResolvedValue(false);
    modeStore().goalModeBySession = { sess_1: true };
    modeStore().saveGoalModeToStorage();

    const ok = await modes.setTowerMode(true);

    expect(ok).toBe(false);
    expect(modeStore().towerModeBySession.sess_1).toBe(true);
    expect(modeStore().goalModeBySession.sess_1).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.goalMode)!)).toEqual({});
  });

  it('disarms draft plan, swarm, and goal modes when enabling draft tower mode', async () => {
    modeStore().draftModes.planMode = true;
    modeStore().draftModes.swarmMode = true;
    modeStore().draftModes.goalMode = true;

    await modes.setTowerMode(true);

    expect(modeStore().draftModes).toEqual({
      planMode: false,
      swarmMode: false,
      towerMode: true,
      towerBase: undefined,
      goalMode: false,
    });
  });
});

describe('mode switches in the composer menu', () => {
  it('turns plan and goal on and off for a new chat, one leaving tower mode', () => {
    const store = modeStore();
    modes.toggleTowerMode();
    expect(modes.towerMode.value).toBe(true);
    modes.togglePlanMode();
    expect(store.draftModes).toMatchObject({ planMode: true, towerMode: false, goalMode: false });
    modes.togglePlanMode();
    modes.toggleGoalMode();
    expect(store.draftModes).toMatchObject({ planMode: false, goalMode: true });
    modes.toggleGoalMode();
    expect(modes.goalMode.value).toBe(false);
    modes.toggleTowerMode();
    modes.toggleTowerMode();
    expect(modes.towerMode.value).toBe(false);
  });

  it('changes only the open session and tells the server which mode changed', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const store = modeStore();
    store.planModeBySession = { sess_1: true, sess_2: true };
    store.goalModeBySession = { sess_2: true };

    modes.togglePlanMode();
    expect(store.planModeBySession).toEqual({ sess_1: false, sess_2: true });
    expect(persist.mock.calls).toEqual([[{ planMode: false }, 'sess_1']]);

    modes.toggleGoalMode();
    expect(store.goalModeBySession).toEqual({ sess_1: true, sess_2: true });
    expect(persist).toHaveBeenCalledTimes(1);

    modes.toggleTowerMode();
    expect(store.towerModeBySession.sess_1).toBe(true);
    expect(store.goalModeBySession).toEqual({ sess_1: false, sess_2: true });
    expect(persist).toHaveBeenLastCalledWith({ towerMode: true, towerBase: undefined, swarmMode: false, planMode: false }, 'sess_1');
    modes.toggleTowerMode();
    expect(store.towerModeBySession.sess_1).toBe(false);
    expect(persist).toHaveBeenLastCalledWith({ towerMode: false, towerBase: undefined, swarmMode: undefined, planMode: undefined }, 'sess_1');
  });

  it('keeps plugin development for a new chat apart from the open session', () => {
    const store = modeStore();
    modes.togglePluginDevMode();
    expect(modes.pluginDevMode.value).toBe(true);
    expect(store.draftModes.pluginDevMode).toBe(true);

    sessionsStore().setActiveSessionId('sess_1');
    expect(modes.pluginDevMode.value).toBe(false);
    modes.togglePluginDevMode();
    expect(modes.pluginDevMode.value).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.pluginDevMode)!)).toEqual({ sess_1: true });
    expect(persist).toHaveBeenLastCalledWith({ pluginDevMode: true }, 'sess_1');
    modes.togglePluginDevMode();
    expect(modes.pluginDevMode.value).toBe(false);
    expect(persist).toHaveBeenLastCalledWith({ pluginDevMode: false }, 'sess_1');

    sessionsStore().setActiveSessionId(undefined);
    expect(modes.pluginDevMode.value).toBe(true);
    modes.togglePluginDevMode();
    expect(modes.pluginDevMode.value).toBe(false);
    expect(store.draftModes).not.toHaveProperty('pluginDevMode');
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it('keeps the picked plugin development mode until its own save is done, then follows the server', () => {
    sessionsStore().setActiveSessionId('sess_1');
    const store = modeStore();
    modes.setPluginDevMode(true);
    const first = store.pendingPluginDevBySession.sess_1;
    modes.setPluginDevMode(true);
    const latest = store.pendingPluginDevBySession.sess_1;

    foldDaemonPluginDevMode(store, 'sess_1', false);
    expect(ackPluginDevPending(store, 'sess_1', first)).toBe(false);
    expect(ackPluginDevPending(store, 'sess_1', undefined)).toBe(false);
    foldDaemonPluginDevMode(store, 'sess_1', false);
    expect(modes.pluginDevMode.value).toBe(true);

    expect(ackPluginDevPending(store, 'sess_1', latest)).toBe(true);
    foldDaemonPluginDevMode(store, 'sess_1', false);
    expect(modes.pluginDevMode.value).toBe(false);
  });
});

describe('active session modes', () => {
  it('falls back to the draft modes when no session is active', () => {
    modeStore().draftModes.planMode = true;
    modeStore().draftModes.swarmMode = true;
    modeStore().draftModes.goalMode = true;
    expect(modes.planMode.value).toBe(true);
    expect(modes.planArmed.value).toBe(true);
    expect(modes.swarmMode.value).toBe(true);
    expect(modes.goalMode.value).toBe(true);
  });

  it('reads the per-session maps when a session is active', () => {
    sessionsStore().setActiveSessionId('sess_1');
    modeStore().planModeBySession = { sess_1: true };
    modeStore().planArmedBySession = { sess_1: true };
    modeStore().swarmModeBySession = { sess_1: false };
    modeStore().goalModeBySession = { sess_1: true };
    modeStore().draftModes.swarmMode = true;

    expect(modes.planMode.value).toBe(true);
    expect(modes.planArmed.value).toBe(true);
    expect(modes.swarmMode.value).toBe(false);
    expect(modes.goalMode.value).toBe(true);
  });
});


describe('useSessionModes', () => {
  it('returns one shared instance', () => {
    expect(useSessionModes()).toBe(useSessionModes());
  });
});
