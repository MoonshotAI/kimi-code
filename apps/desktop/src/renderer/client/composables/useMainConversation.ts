import { watch } from 'vue';
import { openingItem, type ConversationTurn } from '../../core/conversation';
import { sessionReadScope } from '../client/observationScope';
import { waitForSessionExecution, type SessionExecutionState } from '../lib/sessionExecutionReadiness';
import { agentStatesStore } from '../stores/agentStates';
import { approvalsStore } from '../stores/approvals';
import { connectionStore, getEventConn } from '../stores/connection';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { useConversations, type ConversationEntry } from './useConversations';
import { useSessionViews } from './useSessionViews';
import { useDebugContextOverlay } from './useDebugContextOverlay';

const MAIN_AGENT_ID = 'main';

function awaitedInteractionIds(turn: ConversationTurn | undefined): string[] {
  return (turn?.items ?? []).flatMap((item) =>
    item.type === 'tool_call' && item.stage === 'awaiting_approval' && item.interaction_id !== undefined
      ? [item.interaction_id]
      : [],
  );
}

function openerPromptId(turn: ConversationTurn | undefined): string | undefined {
  const opener = turn === undefined ? undefined : openingItem(turn);
  return opener?.type === 'user_message' && opener.placement === 'opener' ? opener.prompt_ids[0] : undefined;
}

function isBlockingTaskOutput(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false;
  const timeout = (input as { timeout?: unknown }).timeout;
  return typeof timeout === 'number' && timeout > 0;
}

export function useMainConversation() {
  const { mainConversations, auxiliaryConversations } = useConversations();

  function mainConversationOf(sessionId: string): ConversationEntry | undefined {
    return mainConversations.getEntry(sessionId, MAIN_AGENT_ID);
  }

  function mainTurnsOf(sessionId: string): readonly ConversationTurn[] {
    return mainConversationOf(sessionId)?.view.turns ?? [];
  }

  function mainTurnRunning(sessionId: string): boolean {
    return mainAgentRunning(sessionId) || latestMainAgentTurnRunning(sessionId);
  }

  function mainAgentRunning(sessionId: string): boolean {
    const state = agentStatesStore().stateOf(sessionId, MAIN_AGENT_ID);
    if (state === undefined) return sessionsStore().sessions.find((session) => session.id === sessionId)?.mainTurnActive === true;
    return state.status === 'running';
  }

  function latestMainAgentTurnRunning(sessionId: string): boolean {
    const entry = mainConversationOf(sessionId);
    const _trackedVersion = entry?.version.value;
    if (entry?.loaded !== true || entry.loadError !== undefined) return false;
    return entry.view.turns.findLast((turn) => turn.kind === 'agent')?.status === 'running';
  }

  function mainCompacting(sessionId: string): boolean {
    return agentStatesStore().stateOf(sessionId, MAIN_AGENT_ID)?.compacting === true;
  }

  function isMainCompactingOrStarting(sessionId: string): boolean {
    return mainCompacting(sessionId) || promptStore().isCompactStarting(sessionId);
  }

  function activeMainConversation(): ConversationEntry | null {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    const entry = mainConversationOf(sid);
    const _trackedVersion = entry?.version.value;
    return entry !== undefined && entry.loaded ? entry : null;
  }

  function sessionExecutionState(sessionId: string, expectedTurnNumber?: number): SessionExecutionState {
    const entry = mainConversationOf(sessionId);
    const _trackedVersion = entry?.version.value;
    if (connectionStore().connection !== 'connected' || entry?.loaded !== true) {
      return { turnId: null, status: 'unknown' };
    }
    const turn = entry.view.turns.at(-1);
    const turnId = turn?.turn_id ?? null;
    if (expectedTurnNumber !== undefined) {
      if (turn?.turn_number === undefined || turn.turn_number < expectedTurnNumber) return { turnId: null, status: 'unknown' };
      if (turn.turn_number !== expectedTurnNumber || turn.kind !== 'agent' || turn.status !== 'running') return { turnId: null, status: 'idle' };
    }
    if (!mainTurnRunning(sessionId)) return { turnId, status: 'idle' };
    const awaited = awaitedInteractionIds(turn);
    if (awaited.length > 0) {
      const resolving = awaited.every((interactionId) => approvalsStore().isApprovalAnswered(sessionId, interactionId));
      return resolving ? { turnId, status: 'paused', resolving } : { turnId, status: 'paused' };
    }
    return { turnId, status: 'running' };
  }

  function awaitSessionExecutionState(sessionId: string, timeoutMs: number, expectedTurnNumber?: number, signal?: AbortSignal): Promise<SessionExecutionState> {
    return waitForSessionExecution({
      read: () => sessionExecutionState(sessionId, expectedTurnNumber),
      turnActive: () => expectedTurnNumber === undefined && useSessionViews().isMainTurnActive(sessionId),
      timeoutMs,
      signal,
    });
  }

  function mainWaitForCallId(sessionId: string): string | undefined {
    const tail = mainTurnsOf(sessionId).at(-1);
    if (tail?.status !== 'running') return undefined;
    const wait = tail.items.findLast(
      (item) =>
        item.type === 'tool_call' &&
        item.status === 'running' &&
        item.input !== undefined &&
        (item.name === 'WaitFor' || (item.name === 'TaskOutput' && isBlockingTaskOutput(item.input))),
    );
    return wait?.item_id;
  }

  function mainWaitForWaiting(sessionId: string): boolean {
    return mainWaitForCallId(sessionId) !== undefined;
  }

  function hasLoadedMessages(sessionId: string): boolean {
    return mainConversationOf(sessionId)?.loaded === true;
  }

  function whenMainConversationLoaded(sessionId: string): Promise<void> {
    const entry = mainConversationOf(sessionId);
    return entry === undefined ? Promise.resolve() : mainConversations.whenLoaded(entry);
  }

  function retainSessionExecution(sessionId: string): (() => void) & { ready: Promise<void> } {
    const entry = mainConversations.activate(sessionId, MAIN_AGENT_ID);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      mainConversations.deactivate(sessionId, MAIN_AGENT_ID);
    };
    return Object.assign(release, { ready: mainConversations.whenLoaded(entry) });
  }

  function observeActiveMainConversation(): () => void {
    return watch(
      () => sessionsStore().activeSessionId,
      (sid, prevSid) => {
        sessionReadScope.activate(sid);
        if (sid) mainConversations.activate(sid, MAIN_AGENT_ID);
        if (prevSid !== undefined && prevSid !== sid) mainConversations.deactivate(prevSid, MAIN_AGENT_ID);
      },
      { immediate: true },
    );
  }

  function observeDebugContext(): () => void {
    const { showDebugContext } = useDebugContextOverlay();
    return watch(showDebugContext, (enabled) => {
      mainConversations.replaceWithNextPage();
      auxiliaryConversations.replaceWithNextPage();
      getEventConn()?.setDebugContext(enabled);
    });
  }

  return {
    mainConversationOf,
    mainTurnsOf,
    mainTurnRunning,
    latestMainAgentTurnRunning,
    mainCompacting,
    isMainCompactingOrStarting,
    activeMainConversation,
    sessionExecutionState,
    awaitSessionExecutionState,
    retainSessionExecution,
    mainWaitForWaiting,
    openerPromptId,
    hasLoadedMessages,
    whenMainConversationLoaded,
    observeActiveMainConversation,
    observeDebugContext,
  };
}
