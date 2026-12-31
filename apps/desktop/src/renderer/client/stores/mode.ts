import { reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import type { ThinkingLevel } from '../../core/api';
import {
  safeGetString,
  safeRemove,
  safeSetString,
  STORAGE_KEYS,
} from '../../core/lib';
import { clientPinia } from './pinia';

safeRemove(STORAGE_KEYS.thinking);

function loadModeMapFromStorage(key: string): Record<string, boolean> {
  const raw = safeGetString(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === true) out[id] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function saveModeMapToStorage(key: string, map: Record<string, boolean>): void {
  try {
    const out: Record<string, true> = {};
    for (const [id, value] of Object.entries(map)) {
      if (value) out[id] = true;
    }
    safeSetString(key, JSON.stringify(out));
  } catch {
  }
}

function loadModeListMapFromStorage(key: string): Record<string, string[]> {
  const raw = safeGetString(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      const modes = [...new Set(value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0))];
      if (modes.length > 0) out[id] = modes;
    }
    return out;
  } catch {
    return {};
  }
}

function saveModeListMapToStorage(key: string, map: Record<string, string[]>): void {
  try {
    const out: Record<string, string[]> = {};
    for (const [id, value] of Object.entries(map)) {
      if (Array.isArray(value) && value.length > 0) out[id] = [...value];
    }
    safeSetString(key, JSON.stringify(out));
  } catch {
  }
}

let pluginDevWriteSeq = 0;
let pluginModesWriteSeq = 0;

export function markPluginDevPending(
  state: { pendingPluginDevBySession: Record<string, number> },
  sessionId: string,
): number {
  const token = ++pluginDevWriteSeq;
  state.pendingPluginDevBySession[sessionId] = token;
  return token;
}

export function ackPluginDevPending(
  state: { pendingPluginDevBySession: Record<string, number> },
  sessionId: string,
  token: number | undefined,
): boolean {
  if (token === undefined || state.pendingPluginDevBySession[sessionId] !== token) return false;
  delete state.pendingPluginDevBySession[sessionId];
  return true;
}

export function foldDaemonPluginDevMode(
  state: {
    pluginDevModeBySession: Record<string, boolean>;
    pendingPluginDevBySession: Record<string, number>;
  },
  sessionId: string,
  daemonMode: boolean,
): void {
  if (state.pendingPluginDevBySession[sessionId] !== undefined) return;
  state.pluginDevModeBySession[sessionId] = daemonMode;
}

export function markPluginModesPending(
  state: { pendingPluginModesBySession: Record<string, number> },
  sessionId: string,
): number {
  const token = ++pluginModesWriteSeq;
  state.pendingPluginModesBySession[sessionId] = token;
  return token;
}

export function ackPluginModesPending(
  state: { pendingPluginModesBySession: Record<string, number> },
  sessionId: string,
  token: number | undefined,
): boolean {
  if (token === undefined || state.pendingPluginModesBySession[sessionId] !== token) return false;
  delete state.pendingPluginModesBySession[sessionId];
  return true;
}

export function foldDaemonPluginModes(
  state: {
    pluginModesBySession: Record<string, string[]>;
    pendingPluginModesBySession: Record<string, number>;
  },
  sessionId: string,
  daemonModes: readonly string[],
): void {
  if (state.pendingPluginModesBySession[sessionId] !== undefined) return;
  if (daemonModes.length === 0) {
    delete state.pluginModesBySession[sessionId];
  } else {
    state.pluginModesBySession[sessionId] = [...daemonModes];
  }
}

export const useModeStore = defineStore('kimi.mode', () => {
  const thinking = ref<ThinkingLevel | undefined>(undefined);
  const draftThinkingExplicit = ref(false);
  const thinkingBySession = ref<Record<string, ThinkingLevel>>({});
  const pendingThinkingBySession = ref<Record<string, number>>({});
  const planModeBySession = ref<Record<string, boolean>>(loadModeMapFromStorage(STORAGE_KEYS.planMode));
  const planArmedBySession = ref<Record<string, boolean>>(loadModeMapFromStorage(STORAGE_KEYS.planArmed));
  const pendingPlanBySession = ref<Record<string, number>>({});
  const swarmModeBySession = ref<Record<string, boolean>>(loadModeMapFromStorage(STORAGE_KEYS.swarmMode));
  const pendingSwarmBySession = ref<Record<string, number>>({});
  const towerModeBySession = ref<Record<string, boolean>>(loadModeMapFromStorage(STORAGE_KEYS.towerMode));
  const pendingTowerBySession = ref<Record<string, number>>({});
  const pluginDevModeBySession = ref<Record<string, boolean>>(
    loadModeMapFromStorage(STORAGE_KEYS.pluginDevMode),
  );
  const pendingPluginDevBySession = ref<Record<string, number>>({});
  const pluginModesBySession = ref<Record<string, string[]>>(
    loadModeListMapFromStorage(STORAGE_KEYS.pluginModes),
  );
  const pendingPluginModesBySession = ref<Record<string, number>>({});
  const goalModeBySession = ref<Record<string, boolean>>(loadModeMapFromStorage(STORAGE_KEYS.goalMode));
  const draftModes = reactive<{
    planMode: boolean;
    swarmMode: boolean;
    towerMode: boolean;
    towerBase?: string;
    pluginDevMode?: boolean;
    pluginModes?: string[];
    goalMode: boolean;
  }>({
    planMode: false,
    swarmMode: false,
    towerMode: false,
    towerBase: undefined,
    goalMode: false,
  });

  function savePlanModeToStorage(): void {
    saveModeMapToStorage(STORAGE_KEYS.planArmed, planArmedBySession.value);
  }

  function saveSwarmModeToStorage(): void {
    saveModeMapToStorage(STORAGE_KEYS.swarmMode, swarmModeBySession.value);
  }

  function saveTowerModeToStorage(): void {
    saveModeMapToStorage(STORAGE_KEYS.towerMode, towerModeBySession.value);
  }

  function savePluginDevModeToStorage(): void {
    saveModeMapToStorage(STORAGE_KEYS.pluginDevMode, pluginDevModeBySession.value);
  }

  function savePluginModesToStorage(): void {
    saveModeListMapToStorage(STORAGE_KEYS.pluginModes, pluginModesBySession.value);
  }

  function saveGoalModeToStorage(): void {
    saveModeMapToStorage(STORAGE_KEYS.goalMode, goalModeBySession.value);
  }

  function forgetSession(sessionId: string): void {
    delete planModeBySession.value[sessionId];
    delete planArmedBySession.value[sessionId];
    delete pendingPlanBySession.value[sessionId];
    delete swarmModeBySession.value[sessionId];
    delete pendingSwarmBySession.value[sessionId];
    delete towerModeBySession.value[sessionId];
    delete pendingTowerBySession.value[sessionId];
    delete pluginDevModeBySession.value[sessionId];
    delete pendingPluginDevBySession.value[sessionId];
    delete pluginModesBySession.value[sessionId];
    delete pendingPluginModesBySession.value[sessionId];
    delete goalModeBySession.value[sessionId];
    delete thinkingBySession.value[sessionId];
    delete pendingThinkingBySession.value[sessionId];
    savePlanModeToStorage();
    saveSwarmModeToStorage();
    saveTowerModeToStorage();
    savePluginDevModeToStorage();
    savePluginModesToStorage();
    saveGoalModeToStorage();
  }

  function resetMode(): void {
    thinking.value = undefined;
    draftThinkingExplicit.value = false;
    thinkingBySession.value = {};
    pendingThinkingBySession.value = {};
    planModeBySession.value = {};
    planArmedBySession.value = {};
    pendingPlanBySession.value = {};
    swarmModeBySession.value = {};
    pendingSwarmBySession.value = {};
    towerModeBySession.value = {};
    pendingTowerBySession.value = {};
    pluginDevModeBySession.value = {};
    pendingPluginDevBySession.value = {};
    pluginModesBySession.value = {};
    pendingPluginModesBySession.value = {};
    goalModeBySession.value = {};
    draftModes.planMode = false;
    draftModes.swarmMode = false;
    draftModes.towerMode = false;
    draftModes.towerBase = undefined;
    delete draftModes.pluginDevMode;
    delete draftModes.pluginModes;
    draftModes.goalMode = false;
  }

  return {
    thinking,
    draftThinkingExplicit,
    thinkingBySession,
    pendingThinkingBySession,
    planModeBySession,
    planArmedBySession,
    pendingPlanBySession,
    swarmModeBySession,
    pendingSwarmBySession,
    towerModeBySession,
    pendingTowerBySession,
    pluginDevModeBySession,
    pendingPluginDevBySession,
    pluginModesBySession,
    pendingPluginModesBySession,
    goalModeBySession,
    draftModes,
    savePlanModeToStorage,
    saveSwarmModeToStorage,
    saveTowerModeToStorage,
    savePluginDevModeToStorage,
    savePluginModesToStorage,
    saveGoalModeToStorage,
    forgetSession,
    resetMode,
  };
});

export function modeStore() {
  return useModeStore(clientPinia);
}
