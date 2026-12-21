import { ref, watch } from 'vue';
import {
  followUiPreferences,
  loadRunningSendMode,
  loadRunningSendSteerTipSeen,
  saveRunningSendMode,
  saveRunningSendSteerTipSeen,
  UI_PREFERENCE_KEYS,
  type RunningSendMode,
} from '@moonshot-ai/app-core/lib';

import { uiPreferencesStore } from '../stores/uiPreferences';

export type { RunningSendMode } from '@moonshot-ai/app-core/lib';

const runningSendMode = ref<RunningSendMode>(loadRunningSendMode());
const runningSendTipVisible = ref<boolean>(false);
let runningSendTipSeen = loadRunningSendSteerTipSeen();
let runningSendTipPending = false;

function syncFromPreferences(): void {
  runningSendMode.value = loadRunningSendMode();
  runningSendTipSeen = loadRunningSendSteerTipSeen();
  if (runningSendTipSeen) runningSendTipPending = false;
}

function showRunningSendTip(): void {
  runningSendTipPending = false;
  runningSendTipSeen = true;
  runningSendTipVisible.value = true;
  saveRunningSendSteerTipSeen(true);
}

followUiPreferences(
  [UI_PREFERENCE_KEYS.composerRunningSendMode, UI_PREFERENCE_KEYS.runningSendSteerTipDismissed],
  syncFromPreferences,
);

watch(
  () => uiPreferencesStore().liveSynced,
  (synced) => {
    if (!synced) return;
    syncFromPreferences();
    if (runningSendTipPending && !runningSendTipSeen) showRunningSendTip();
  },
);

function setRunningSendMode(mode: RunningSendMode): void {
  runningSendMode.value = mode;
  runningSendTipSeen = true;
  runningSendTipPending = false;
  runningSendTipVisible.value = false;
  saveRunningSendMode(mode);
  saveRunningSendSteerTipSeen(true);
}

function noteDefaultRunningSteerTriggered(): void {
  if (runningSendTipSeen || runningSendTipPending) return;
  if (!uiPreferencesStore().liveSynced) {
    runningSendTipPending = true;
    return;
  }
  if (loadRunningSendSteerTipSeen()) {
    runningSendTipSeen = true;
    return;
  }
  showRunningSendTip();
}

function dismissRunningSendTip(): void {
  runningSendTipSeen = true;
  runningSendTipPending = false;
  runningSendTipVisible.value = false;
  saveRunningSendSteerTipSeen(true);
}

export function runningSendModeOptions(t: (key: string) => string): { value: RunningSendMode; label: string }[] {
  return [
    { value: 'steer', label: t('settings.runningSendSteer') },
    { value: 'queue', label: t('settings.runningSendQueue') },
  ];
}

export function useRunningSendMode() {
  return {
    runningSendMode,
    runningSendTipVisible,
    setRunningSendMode,
    noteDefaultRunningSteerTriggered,
    dismissRunningSendTip,
  };
}
