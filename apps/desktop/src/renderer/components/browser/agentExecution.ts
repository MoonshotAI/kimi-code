import type { ConversationTurn } from '@moonshot-ai/app-core/conversation';
import { useConversations } from '@moonshot-ai/app-client/composables';
import { waitForSessionExecution, type SessionExecutionState } from '@moonshot-ai/app-client/lib';
import { agentStatesStore, approvalsStore, connectionStore, projectsStore } from '@moonshot-ai/app-client/stores';

function awaitedApprovals(turn: ConversationTurn): string[] {
  return turn.items.flatMap(item => item.type === 'tool_call' && item.stage === 'awaiting_approval' && item.interaction_id !== undefined ? [item.interaction_id] : []);
}

export function useThreadExecution() {
  const { auxiliaryConversations } = useConversations();
  const seen = new Set<string>();

  function deleted(sessionId: string, threadId: string): boolean {
    const key = `${sessionId}\0${threadId}`;
    if (projectsStore().threadsFor(sessionId).some(thread => thread.id === threadId)) {
      seen.add(key);
      return false;
    }
    return seen.has(key);
  }

  function state(sessionId: string, threadId: string, expectedTurnNumber?: number): SessionExecutionState {
    if (deleted(sessionId, threadId)) return { turnId: null, status: 'idle' };
    const entry = auxiliaryConversations.getEntry(sessionId, threadId);
    const _trackedVersion = entry?.version.value;
    if (connectionStore().connection !== 'connected' || entry?.loaded !== true) return { turnId: null, status: 'unknown' };
    const turn = entry.view.turns.at(-1);
    if (expectedTurnNumber !== undefined) {
      if (turn?.turn_number === undefined || turn.turn_number < expectedTurnNumber) return { turnId: null, status: 'unknown' };
      if (turn.turn_number !== expectedTurnNumber || turn.kind !== 'agent' || turn.status !== 'running') return { turnId: null, status: 'idle' };
    }
    const turnId = turn?.turn_id ?? null;
    if (turn === undefined || (turn.status !== 'running' && !agentStatesStore().running(sessionId, threadId))) return { turnId, status: 'idle' };
    const awaited = awaitedApprovals(turn);
    if (awaited.length === 0) return { turnId, status: 'running' };
    const resolving = awaited.every(id => approvalsStore().isApprovalAnswered(sessionId, id));
    return resolving ? { turnId, status: 'paused', resolving } : { turnId, status: 'paused' };
  }

  return {
    state,
    wait: (sessionId: string, threadId: string, timeoutMs: number, expectedTurnNumber?: number, signal?: AbortSignal) => waitForSessionExecution({
      read: () => state(sessionId, threadId, expectedTurnNumber), turnActive: () => false, timeoutMs, signal,
    }),
    retain(sessionId: string, threadId: string): (() => void) & { ready: Promise<void> } {
      const entry = auxiliaryConversations.activate(sessionId, threadId);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        auxiliaryConversations.deactivate(sessionId, threadId);
      };
      return Object.assign(release, { ready: auxiliaryConversations.whenLoaded(entry) });
    },
  };
}
