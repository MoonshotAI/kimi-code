import { computed } from 'vue';
import { markPlanPending, markSwarmPending, markTowerPending } from '../../core/lib';
import type { PersistSessionProfilePatch } from '../client/useModelProviderState';
import { notifySwarmModeEnabled } from '../lib/modeNotifications';
import {
  ackPluginModesPending,
  markPluginDevPending,
  markPluginModesPending,
  modeStore,
} from '../stores/mode';
import { sessionsStore } from '../stores/sessions';
import { useSessionProfile } from './useSessionProfile';

export interface SessionModesDeps {
  persistSessionProfile: (patch: PersistSessionProfilePatch, sessionId?: string) => Promise<boolean>;
}

export function createSessionModes({ persistSessionProfile }: SessionModesDeps) {
  const planMode = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return modeStore().draftModes.planMode;
    return modeStore().planModeBySession[sid] ?? false;
  });
  const planArmed = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    return sid ? (modeStore().planArmedBySession[sid] ?? false) : modeStore().draftModes.planMode;
  });
  const swarmMode = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return modeStore().draftModes.swarmMode;
    return modeStore().swarmModeBySession[sid] ?? false;
  });
  const towerMode = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return modeStore().draftModes.towerMode;
    return modeStore().towerModeBySession[sid] ?? false;
  });
  const pluginDevMode = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return modeStore().draftModes.pluginDevMode === true;
    return modeStore().pluginDevModeBySession[sid] ?? false;
  });
  const pluginModes = computed<readonly string[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return modeStore().draftModes.pluginModes ?? [];
    return modeStore().pluginModesBySession[sid] ?? [];
  });
  const goalMode = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    return sid ? (modeStore().goalModeBySession[sid] ?? false) : modeStore().draftModes.goalMode;
  });

  function setPlanMode(on: boolean): void {
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      if (on) void setTowerMode(false);
      modeStore().planArmedBySession = { ...modeStore().planArmedBySession, [sid]: on };
      modeStore().savePlanModeToStorage();
      if (!on && (modeStore().planModeBySession[sid] ?? false)) {
        modeStore().planModeBySession = { ...modeStore().planModeBySession, [sid]: false };
        markPlanPending(modeStore(), sid);
        void persistSessionProfile({ planMode: false }, sid);
      }
    } else {
      if (on && modeStore().draftModes.towerMode) modeStore().draftModes.towerMode = false;
      modeStore().draftModes.planMode = on;
    }
  }

  function setSwarmMode(on: boolean): void {
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      if (on) {
        modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sid]: false };
        modeStore().saveTowerModeToStorage();
        markTowerPending(modeStore(), sid);
      }
      modeStore().swarmModeBySession = { ...modeStore().swarmModeBySession, [sid]: on };
      modeStore().saveSwarmModeToStorage();
      markSwarmPending(modeStore(), sid);
      void persistSessionProfile({ swarmMode: on, towerMode: on ? false : undefined });
    } else {
      if (on && modeStore().draftModes.towerMode) modeStore().draftModes.towerMode = false;
      modeStore().draftModes.swarmMode = on;
    }
  }

  function setTowerMode(on: boolean, base?: string): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      const armedGoal = on && (modeStore().goalModeBySession[sid] ?? false);
      if (on) {
        modeStore().swarmModeBySession = { ...modeStore().swarmModeBySession, [sid]: false };
        modeStore().saveSwarmModeToStorage();
        markSwarmPending(modeStore(), sid);
        if (modeStore().planArmedBySession[sid] ?? false) {
          modeStore().planArmedBySession = { ...modeStore().planArmedBySession, [sid]: false };
        }
        modeStore().planModeBySession = { ...modeStore().planModeBySession, [sid]: false };
        modeStore().savePlanModeToStorage();
        markPlanPending(modeStore(), sid);
        if (armedGoal) {
          modeStore().goalModeBySession = { ...modeStore().goalModeBySession, [sid]: false };
          modeStore().saveGoalModeToStorage();
        }
      }
      modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sid]: on };
      modeStore().saveTowerModeToStorage();
      markTowerPending(modeStore(), sid);
      const persisted = persistSessionProfile(
        {
          towerMode: on,
          towerBase: on ? base : undefined,
          swarmMode: on ? false : undefined,
          planMode: on ? false : undefined,
        },
        sid,
      );
      if (!armedGoal) return persisted;
      const restoreArmedGoal = (): void => {
        modeStore().goalModeBySession = { ...modeStore().goalModeBySession, [sid]: true };
        modeStore().saveGoalModeToStorage();
      };
      return persisted.then(
        (ok) => {
          if (!ok && !(modeStore().towerModeBySession[sid] ?? false)) restoreArmedGoal();
          return ok;
        },
        (error: unknown) => {
          if (!(modeStore().towerModeBySession[sid] ?? false)) restoreArmedGoal();
          throw error;
        },
      );
    }
    if (on && modeStore().draftModes.swarmMode) modeStore().draftModes.swarmMode = false;
    if (on && modeStore().draftModes.planMode) modeStore().draftModes.planMode = false;
    if (on && modeStore().draftModes.goalMode) modeStore().draftModes.goalMode = false;
    modeStore().draftModes.towerMode = on;
    modeStore().draftModes.towerBase = on ? base : undefined;
    return Promise.resolve(true);
  }

  function setGoalMode(on: boolean): void {
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      if (on && (modeStore().towerModeBySession[sid] ?? false)) void setTowerMode(false);
      modeStore().goalModeBySession = { ...modeStore().goalModeBySession, [sid]: on };
      modeStore().saveGoalModeToStorage();
    } else {
      if (on && modeStore().draftModes.towerMode) {
        modeStore().draftModes.towerMode = false;
        modeStore().draftModes.towerBase = undefined;
      }
      modeStore().draftModes.goalMode = on;
    }
  }

  function togglePlanMode(): void {
    const sid = sessionsStore().activeSessionId;
    const current = sid
      ? (modeStore().planArmedBySession[sid] ?? false) || (modeStore().planModeBySession[sid] ?? false)
      : modeStore().draftModes.planMode;
    setPlanMode(!current);
  }

  function enableSwarmMode(): void {
    const sid = sessionsStore().activeSessionId;
    const current = sid ? (modeStore().swarmModeBySession[sid] ?? false) : modeStore().draftModes.swarmMode;
    if (current) return;
    setSwarmMode(true);
    notifySwarmModeEnabled();
  }

  function toggleSwarmMode(): void {
    const sid = sessionsStore().activeSessionId;
    const current = sid ? (modeStore().swarmModeBySession[sid] ?? false) : modeStore().draftModes.swarmMode;
    if (current) {
      setSwarmMode(false);
      return;
    }
    enableSwarmMode();
  }

  function toggleGoalMode(): void {
    const sid = sessionsStore().activeSessionId;
    const current = sid ? (modeStore().goalModeBySession[sid] ?? false) : modeStore().draftModes.goalMode;
    setGoalMode(!current);
  }

  function setPluginDevMode(on: boolean): void {
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      modeStore().pluginDevModeBySession = { ...modeStore().pluginDevModeBySession, [sid]: on };
      modeStore().savePluginDevModeToStorage();
      markPluginDevPending(modeStore(), sid);
      void persistSessionProfile({ pluginDevMode: on }, sid);
    } else if (on) {
      modeStore().draftModes.pluginDevMode = true;
    } else {
      delete modeStore().draftModes.pluginDevMode;
    }
  }

  function toggleTowerMode(): void {
    const sid = sessionsStore().activeSessionId;
    const current = sid ? (modeStore().towerModeBySession[sid] ?? false) : modeStore().draftModes.towerMode;
    void setTowerMode(!current);
  }

  function togglePluginDevMode(): void {
    const sid = sessionsStore().activeSessionId;
    const current = sid ? (modeStore().pluginDevModeBySession[sid] ?? false) : modeStore().draftModes.pluginDevMode === true;
    setPluginDevMode(!current);
  }

  function setPluginModes(nextModes: readonly string[]): void {
    const normalized = [...new Set(nextModes.map((item) => item.trim()).filter((item) => item.length > 0))];
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      const prevModes = [...(modeStore().pluginModesBySession[sid] ?? [])];
      const applySessionModes = (modes: readonly string[]): void => {
        const nextMap = { ...modeStore().pluginModesBySession };
        if (modes.length === 0) {
          delete nextMap[sid];
        } else {
          nextMap[sid] = [...modes];
        }
        modeStore().pluginModesBySession = nextMap;
        modeStore().savePluginModesToStorage();
      };
      applySessionModes(normalized);
      const token = markPluginModesPending(modeStore(), sid);
      const rollbackIfCurrent = (): void => {
        const pending = modeStore().pendingPluginModesBySession[sid];
        if (pending !== undefined && pending !== token) return;
        ackPluginModesPending(modeStore(), sid, token);
        applySessionModes(prevModes);
      };
      void persistSessionProfile({ pluginModes: normalized }, sid).then(
        (ok) => {
          if (!ok) rollbackIfCurrent();
        },
        () => {
          rollbackIfCurrent();
        },
      );
    } else if (normalized.length > 0) {
      modeStore().draftModes.pluginModes = normalized;
    } else {
      delete modeStore().draftModes.pluginModes;
    }
  }

  function setPluginMode(modeKey: string, on: boolean): void {
    const normalizedKey = modeKey.trim();
    if (!normalizedKey) return;
    const current = pluginModes.value;
    const exists = current.includes(normalizedKey);
    if (on && !exists) {
      setPluginModes([...current, normalizedKey]);
    } else if (!on && exists) {
      setPluginModes(current.filter((item) => item !== normalizedKey));
    }
  }

  function togglePluginMode(modeKey: string): void {
    const normalizedKey = modeKey.trim();
    if (!normalizedKey) return;
    setPluginMode(normalizedKey, !pluginModes.value.includes(normalizedKey));
  }

  return {
    planMode,
    planArmed,
    swarmMode,
    towerMode,
    pluginDevMode,
    pluginModes,
    goalMode,
    setPlanMode,
    setSwarmMode,
    setTowerMode,
    setPluginDevMode,
    setPluginModes,
    setPluginMode,
    setGoalMode,
    enableSwarmMode,
    togglePlanMode,
    toggleSwarmMode,
    toggleGoalMode,
    toggleTowerMode,
    togglePluginDevMode,
    togglePluginMode,
  };
}

let sharedSessionModes: ReturnType<typeof createSessionModes> | undefined;

export function useSessionModes() {
  sharedSessionModes ??= createSessionModes(useSessionProfile());
  return sharedSessionModes;
}
