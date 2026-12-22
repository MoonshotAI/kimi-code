
import { ref } from 'vue';
import { safeGetString, safeSetString } from '@moonshot-ai/app-core/lib';

const KEY_ACTIVITY_RUN_FOLDING = 'kimi-web.activity-run-folding';

function loadActivityRunFolding(): boolean {
  return safeGetString(KEY_ACTIVITY_RUN_FOLDING) !== '0';
}

const activityRunFolding = ref<boolean>(loadActivityRunFolding());

function setActivityRunFolding(on: boolean): void {
  activityRunFolding.value = on;
  safeSetString(KEY_ACTIVITY_RUN_FOLDING, on ? '1' : '0');
}

export function useActivityRunFolding() {
  return {
    activityRunFolding,
    setActivityRunFolding,
  };
}
