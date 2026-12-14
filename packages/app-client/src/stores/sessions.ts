
import { ref } from 'vue';
import { defineStore } from 'pinia';
import { shallowEqualArray, type AppSession } from '@moonshot-ai/app-core/api';
import {
  followUiPreferences,
  insertSessionByRecency,
  loadPinnedSessions,
  savePinnedSessions,
  UI_PREFERENCE_KEYS,
} from '@moonshot-ai/app-core/lib';
import { clientPinia } from './pinia';

export const useSessionsStore = defineStore('kimi.sessions', () => {
  const sessions = ref<AppSession[]>([]);
  const activeSessionId = ref<string | undefined>(undefined);
  const pinnedSessionIds = ref<string[]>(loadPinnedSessions());
  followUiPreferences([UI_PREFERENCE_KEYS.sidebarPinnedSessions], () => {
    pinnedSessionIds.value = loadPinnedSessions();
  });

  function setSessions(next: AppSession[]): void {
    sessions.value = next;
  }
  function updateSession(id: string, update: (session: AppSession) => AppSession): void {
    sessions.value = sessions.value.map((s) => (s.id === id ? update(s) : s));
  }
  function upsertSessionSorted(session: AppSession): void {
    sessions.value = insertSessionByRecency(sessions.value, session);
  }
  function appendSession(session: AppSession): void {
    sessions.value = [...sessions.value, session];
  }
  function removeSession(id: string): void {
    sessions.value = sessions.value.filter((s) => s.id !== id);
  }

  function setActiveSessionId(id: string | undefined): void {
    activeSessionId.value = id;
  }

  function setPinnedSessionIds(ids: string[]): void {
    if (shallowEqualArray(pinnedSessionIds.value, ids)) return;
    pinnedSessionIds.value = ids;
    savePinnedSessions(ids);
  }

  return {
    sessions,
    activeSessionId,
    pinnedSessionIds,
    setSessions,
    updateSession,
    upsertSessionSorted,
    appendSession,
    removeSession,
    setActiveSessionId,
    setPinnedSessionIds,
  };
});

export function sessionsStore() {
  return useSessionsStore(clientPinia);
}
