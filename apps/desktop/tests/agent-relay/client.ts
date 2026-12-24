import { computed, ref } from 'vue';
import { useKimiWebClient as client } from '../../src/renderer/client/client/index';
import { sid, mainTurns, queued, status, tasks, running } from './scenario';
export * from '../../src/renderer/client/client/index';
export function useKimiWebClient() {
  return { ...client(), activeSessionId: ref(sid), turns: computed(() => [...mainTurns.value]), queued: computed(() => [...queued.value]), status, tasks,
    sessionLoading: ref(false), activity: computed(() => running.value ? 'running' : 'idle'), working: running, turnActive: running,
    chatGateVerdict: ref('ok'), activeSessionEnvironment: ref('ready'), hasMoreMessages: ref(false),
    models: ref([{ id: 'kimi', name: 'Kimi K3.1', displayName: 'Kimi K3.1', capabilities: [] }]),
  };
}
