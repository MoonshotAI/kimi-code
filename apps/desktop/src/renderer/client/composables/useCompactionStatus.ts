import { computed } from 'vue';
import type { CompactionStatus } from '../../core/api';
import { agentStatesStore } from '../stores/agentStates';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';

const MAIN_AGENT_ID = 'main';

function createCompactionStatus() {
  const compaction = computed<CompactionStatus | null>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    const state = agentStatesStore().stateOf(sid, MAIN_AGENT_ID);
    if (!state?.compacting && promptStore().compactRequestFor(sid) !== 'compact') return null;
    const startedAt = state?.compactingStartedAt;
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
