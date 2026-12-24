import { computed, type Ref } from 'vue';
import { getClientApi } from '../client/api';
import { agentStatesStore } from '../stores/agentStates';

export function useCoordinatorRequest(sessionId: Ref<string | undefined>) {
  const running = computed(
    () => sessionId.value !== undefined && agentStatesStore().running(sessionId.value, 'main'),
  );

  async function ask(text: string): Promise<void> {
    if (sessionId.value === undefined) return;
    await getClientApi().submitPrompt(sessionId.value, {
      promptId: `coordinator_request_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      agentId: 'main',
      delivery: 'queue',
      content: [{ type: 'text', text }],
    });
  }

  return { running, ask };
}
