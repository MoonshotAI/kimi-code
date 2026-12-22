import { computed, shallowRef } from 'vue';
import { safeGetString, safeRemove, safeSetString, STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { isDebugModeEnabled } from '../lib/trace';

const contextVisible = shallowRef(safeGetString(STORAGE_KEYS.debugContextHidden) !== '1');

function setDebugContextVisible(visible: boolean): void {
  if (contextVisible.value === visible) return;
  if (visible) safeRemove(STORAGE_KEYS.debugContextHidden);
  else safeSetString(STORAGE_KEYS.debugContextHidden, '1');
  contextVisible.value = visible;
}

export function useDebugContextOverlay() {
  const debugModeEnabled = computed(() => isDebugModeEnabled());
  const debugContextVisible = computed(() => contextVisible.value);
  const showDebugContext = computed(() => debugModeEnabled.value && contextVisible.value);

  function toggleDebugContext(): void {
    setDebugContextVisible(!contextVisible.value);
  }

  return {
    debugModeEnabled,
    debugContextVisible,
    showDebugContext,
    setDebugContextVisible,
    toggleDebugContext,
  };
}
