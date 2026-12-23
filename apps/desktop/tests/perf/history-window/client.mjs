import { ref, watch } from 'vue';
import { sessionReadScope } from '../../../src/renderer/client/client/observationScope';
import { startKimiClient, useKimiWebClient as realClient } from '../../../src/renderer/client/client/useKimiWebClient';
export * from '../../../src/renderer/client/client/index';

startKimiClient();

export const turns = ref([]);
export const sessionId = ref('history-a');
watch(sessionId, id => sessionReadScope.activate(id), { immediate: true, flush: 'sync' });
export const active = ref(false);
export const hasMore = ref(false);
export const loadingMore = ref(false);
export let older = [];
export const timing = { olderDelayMs: 120 };
export function setOlder(value) { older = value; hasMore.value = true; }
export const status = { model: 'Replay', modelId: '', ctxUsed: 0, ctxMax: 128000, permission: 'manual', branch: '', cwd: '/tmp/history-replay', isGitRepo: false };

export async function loadOlderMessages() {
  loadingMore.value = true;
  await new Promise(resolve => setTimeout(resolve, timing.olderDelayMs));
  turns.value = [...older, ...turns.value];
  hasMore.value = false;
  loadingMore.value = false;
}

export function useKimiWebClient() {
  return { ...realClient(), activeSessionId: sessionId };
}
