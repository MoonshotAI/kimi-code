import { ref } from 'vue';

const KEY_EXTERNAL_SESSION_SYNC = 'kimi-web.external-session-sync';

function storageGet(key: string): string | null {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    globalThis.localStorage.setItem(key, value);
  } catch {
    return;
  }
}

function loadExternalSessionSync(): boolean {
  const raw = storageGet(KEY_EXTERNAL_SESSION_SYNC);
  return raw !== '0';
}

const externalSessionSyncEnabled = ref(loadExternalSessionSync());

function setExternalSessionSyncEnabled(enabled: boolean): void {
  externalSessionSyncEnabled.value = enabled;
  storageSet(KEY_EXTERNAL_SESSION_SYNC, enabled ? '1' : '0');
}

function toggleExternalSessionSync(): boolean {
  const next = !externalSessionSyncEnabled.value;
  setExternalSessionSyncEnabled(next);
  return next;
}

export function useExternalSessionSync() {
  return {
    externalSessionSyncEnabled,
    setExternalSessionSyncEnabled,
    toggleExternalSessionSync,
  };
}
