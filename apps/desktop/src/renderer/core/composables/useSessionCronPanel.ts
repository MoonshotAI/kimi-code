import { readonly, ref } from 'vue';
import { STORAGE_KEYS, safeGetString } from '../lib/storage';

const sessionCronPanelState = ref<boolean>(safeGetString(STORAGE_KEYS.sessionCronPanel) === '1');

export function setSessionCronPanel(on: boolean): void {
  sessionCronPanelState.value = on;
}

export function useSessionCronPanel() {
  return {
    sessionCronPanel: readonly(sessionCronPanelState),
    setSessionCronPanel,
  };
}
