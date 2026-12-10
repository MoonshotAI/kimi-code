import { readonly, ref } from 'vue';
import { STORAGE_KEYS, safeGetJson } from '../lib/storage';

const quotaAutoResumeEnabledState = ref(
  safeGetJson<boolean>(STORAGE_KEYS.quotaAutoResume) === true,
);

export function setQuotaAutoResumeEnabled(enabled: boolean): void {
  quotaAutoResumeEnabledState.value = enabled;
}

export function useQuotaAutoResume() {
  return {
    quotaAutoResumeEnabled: readonly(quotaAutoResumeEnabledState),
    setQuotaAutoResumeEnabled,
  };
}
