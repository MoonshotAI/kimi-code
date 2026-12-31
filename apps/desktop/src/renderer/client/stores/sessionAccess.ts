import { reactive } from 'vue';
import { defineStore } from 'pinia';
import type { AppSessionLockHolder, AppTakeoverSessionResponse } from '../../core/api';
import { clientPinia } from './pinia';

export interface SessionReadOnlyInfo {
  readonly holder?: AppSessionLockHolder;
  readonly reason: 'takeover' | 'in-use';
  readonly activity?: AppTakeoverSessionResponse['activity'];
  readonly backgroundTaskCount?: number;
}

export const useSessionAccessStore = defineStore('kimi.sessionAccess', () => {
  const readOnlyBySession = reactive<Record<string, SessionReadOnlyInfo>>({});

  function setReadOnly(sessionId: string, info: SessionReadOnlyInfo): void {
    const current = readOnlyBySession[sessionId];
    readOnlyBySession[sessionId] =
      current?.reason === 'takeover' && info.reason === 'in-use' ? { ...info, reason: 'takeover' } : info;
  }

  function clearReadOnly(sessionId: string): void {
    delete readOnlyBySession[sessionId];
  }

  function isReadOnly(sessionId: string | undefined): boolean {
    return sessionId !== undefined && readOnlyBySession[sessionId] !== undefined;
  }

  function reset(): void {
    for (const key of Object.keys(readOnlyBySession)) delete readOnlyBySession[key];
  }

  return {
    readOnlyBySession,
    setReadOnly,
    clearReadOnly,
    isReadOnly,
    reset,
  };
});

export function sessionAccessStore() {
  return useSessionAccessStore(clientPinia);
}
