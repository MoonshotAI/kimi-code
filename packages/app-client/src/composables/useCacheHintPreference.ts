import { ref } from 'vue';
import { safeGetString, safeSetString } from '@moonshot-ai/app-core/lib';

const KEY_CACHE_HINT = 'kimi-web.cache-expiry-hint';

const cacheHintEnabled = ref(safeGetString(KEY_CACHE_HINT) !== '0');

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY_CACHE_HINT) {
      cacheHintEnabled.value = event.newValue !== '0';
    }
  });
}

function setCacheHintEnabled(on: boolean): void {
  cacheHintEnabled.value = on;
  safeSetString(KEY_CACHE_HINT, on ? '1' : '0');
}

export function useCacheHintPreference() {
  return {
    cacheHintEnabled,
    setCacheHintEnabled,
  };
}
