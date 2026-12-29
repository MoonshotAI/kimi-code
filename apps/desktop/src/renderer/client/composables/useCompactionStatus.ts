import { computed } from 'vue';
import type { CompactionStatus } from '../../core/api';
import { agentStatesStore } from '../stores/agentStates';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { useMainConversation } from './useMainConversation';

const MAIN_AGENT_ID = 'main';

function createCompactionStatus() {
  const { isMainCompactingOrStarting } = useMainConversation();

  const compaction = computed<CompactionStatus | null>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid || !isMainCompactingOrStarting(sid)) return null;
    const startedAt = agentStatesStore().stateOf(sid, MAIN_AGENT_ID)?.compactingStartedAt;
    return { status: 'running', ...(startedAt === undefined ? {} : { startedAt }) };
  });

  const pendingCompaction = computed(() => {
    const sid = sessionsStore().activeSessionId;
    return sid === undefined ? undefined : promptStore().pendingCompactionBySession[sid];
  });

  return { compaction, pendingCompaction };
}

let sharedCompactionStatus: ReturnType<typeof createCompactionStatus> | undefined;

export function useCompactionStatus() {
  sharedCompactionStatus ??= createCompactionStatus();
  return sharedCompactionStatus;
}
