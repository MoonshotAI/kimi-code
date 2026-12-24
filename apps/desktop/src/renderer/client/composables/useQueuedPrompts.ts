import { computed } from 'vue';
import type { QueuedPromptView } from '../../core/client/types';
import { getClientApi } from '../client/api';
import { queuedPromptViews } from '../client/queuedPromptViews';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { useOptimisticPrompts } from './useOptimisticPrompts';

function createQueuedPrompts() {
  const { pendingQueueOptimisticMessages } = useOptimisticPrompts();
  const queued = computed<QueuedPromptView[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    return queuedPromptViews(getClientApi(), sid, {
      held: promptStore().queuedBySession[sid] ?? [],
      confirmed: promptStore().queueBySession[sid] ?? [],
      sending: pendingQueueOptimisticMessages(sid),
    });
  });

  return { queued };
}

let sharedQueuedPrompts: ReturnType<typeof createQueuedPrompts> | undefined;

export function useQueuedPrompts() {
  sharedQueuedPrompts ??= createQueuedPrompts();
  return sharedQueuedPrompts;
}
