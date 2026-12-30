import type { AppMessage } from '../../core/api';
import { findPromptTurn } from '../../core/conversation';
import { promptStore } from '../stores/prompt';
import { useMainConversation } from './useMainConversation';

let optimisticMsgSeq = 0;

function promptIdOf(message: AppMessage): string | undefined {
  const promptId = message.metadata?.['kimiWeb.promptId'];
  return typeof promptId === 'string' ? promptId : undefined;
}

function isAwaitingServerQueue(message: AppMessage): boolean {
  return message.metadata?.['kimiWeb.queued'] === true && message.metadata?.['kimiWeb.dequeued'] !== true;
}

function isShownWhileAwaitingQueue(message: AppMessage): boolean {
  return message.metadata?.['kimiWeb.steered'] === true || message.metadata?.['kimiWeb.shownBeforeQueued'] === true;
}

function hasSeenAgentRun(message: AppMessage): boolean {
  return message.metadata?.['kimiWeb.agentRan'] === true;
}

function isUnlaunchedAcceptedSteer(message: AppMessage): boolean {
  return (
    message.metadata?.['kimiWeb.steered'] === true &&
    message.metadata?.['kimiWeb.steerPhase'] === 'accepted' &&
    message.metadata?.['kimiWeb.steerMissed'] !== true
  );
}

export function useOptimisticPrompts() {
  const {
    mainConversationOf,
    mainTurnsOf,
    mainTurnRunning,
    mainCompacting,
    isMainCompactingOrStarting,
    openerPromptId,
  } = useMainConversation();

  function nextOptimisticMsgId(): string {
    optimisticMsgSeq += 1;
    return `msg_opt_${Date.now().toString(36)}_${optimisticMsgSeq}`;
  }

  function unechoedOptimisticMessages(sid: string): AppMessage[] {
    const optimistic = promptStore().optimisticMessagesBySession[sid] ?? [];
    if (optimistic.length === 0) return optimistic;
    const entry = mainConversationOf(sid);
    const _trackedVersion = entry?.version.value;
    const turns = entry?.view.turns ?? [];
    return optimistic.filter((message) => {
      const promptId = promptIdOf(message);
      return promptId === undefined || findPromptTurn(turns, promptId) === undefined;
    });
  }

  function pruneEchoedPrompts(sid: string): void {
    const unechoed = unechoedOptimisticMessages(sid);
    if (unechoed.length !== (promptStore().optimisticMessagesBySession[sid]?.length ?? 0)) {
      promptStore().setOptimisticMessages(sid, unechoed);
    }
  }

  function pendingOptimisticMessages(sid: string): { transcript: AppMessage[]; queue: AppMessage[] } {
    const unechoed = unechoedOptimisticMessages(sid);
    const transcript: AppMessage[] = [];
    const queue: AppMessage[] = [];
    if (unechoed.length === 0) return { transcript, queue };
    const listed = new Set((promptStore().queueBySession[sid] ?? []).map((input) => input.promptId));
    const latestByPromptId = new Map<string, number>();
    unechoed.forEach((message, index) => {
      const promptId = promptIdOf(message);
      if (promptId !== undefined) latestByPromptId.set(promptId, index);
    });
    unechoed.forEach((message, index) => {
      const promptId = promptIdOf(message);
      if (promptId === undefined) {
        transcript.push(message);
        return;
      }
      if (latestByPromptId.get(promptId) !== index) return;
      if (listed.has(promptId)) {
        if (message.metadata?.['kimiWeb.steered'] === true) transcript.push(message);
        return;
      }
      if (isAwaitingServerQueue(message) && !isShownWhileAwaitingQueue(message)) queue.push(message);
      else transcript.push(message);
    });
    return { transcript, queue };
  }

  function pendingTranscriptOptimisticMessages(sid: string): AppMessage[] {
    return pendingOptimisticMessages(sid).transcript;
  }

  function pendingQueueOptimisticMessages(sid: string): AppMessage[] {
    return pendingOptimisticMessages(sid).queue;
  }

  function noteAgentRunStarted(sid: string): void {
    const opener = openerPromptId(mainTurnsOf(sid).findLast((turn) => turn.status === 'running'));
    const queued = new Set((promptStore().queueBySession[sid] ?? []).map((input) => input.promptId));
    const next = unechoedOptimisticMessages(sid).find((message) => {
      const promptId = promptIdOf(message);
      return promptId !== undefined && !queued.has(promptId) && !isAwaitingServerQueue(message);
    });
    if (next === undefined || opener !== undefined) return;
    promptStore().patchOptimisticMessage(sid, next.id, { 'kimiWeb.agentRan': true });
  }

  function noteDequeuedPromptsRunning(sid: string): void {
    for (const message of promptStore().optimisticMessagesBySession[sid] ?? []) {
      if (message.metadata?.['kimiWeb.dequeued'] !== true || hasSeenAgentRun(message)) continue;
      promptStore().patchOptimisticMessage(sid, message.id, { 'kimiWeb.agentRan': true });
    }
  }

  function noteAgentRunRecorded(sid: string, openerId: string | undefined): void {
    const messages = promptStore().optimisticMessagesBySession[sid] ?? [];
    const recorded = messages.findIndex((message) => promptIdOf(message) === openerId);
    for (const [index, message] of messages.entries()) {
      const ran = index < recorded ? true : undefined;
      if (index === recorded || message.metadata?.['kimiWeb.agentRan'] === ran) continue;
      promptStore().patchOptimisticMessage(sid, message.id, { 'kimiWeb.agentRan': ran });
    }
  }

  function noteAgentUpdatesMissed(): void {
    for (const [sid, messages] of Object.entries(promptStore().optimisticMessagesBySession)) {
      for (const message of messages) {
        promptStore().patchOptimisticMessage(sid, message.id, { 'kimiWeb.updatesMissed': true, 'kimiWeb.agentRan': undefined });
      }
    }
  }

  function settleMissedPrompts(sid: string): void {
    const missed = unechoedOptimisticMessages(sid).filter((message) => message.metadata?.['kimiWeb.updatesMissed'] === true);
    if (missed.length === 0) return;
    const inFlight = promptStore().inFlightBySession[sid] === true;
    const busy = mainTurnRunning(sid) || mainCompacting(sid) || promptStore().pendingCompactionBySession[sid] !== undefined;
    const recordedRunning = mainTurnsOf(sid).findLast((turn) => turn.kind === 'agent')?.status === 'running';
    for (const message of missed) {
      const ran = message.metadata?.['kimiWeb.steerPlaced'] === true ? !recordedRunning : !inFlight && !busy;
      promptStore().patchOptimisticMessage(sid, message.id, {
        'kimiWeb.updatesMissed': undefined,
        ...(ran ? { 'kimiWeb.agentRan': true } : {}),
      });
    }
    pruneSettledOptimisticPrompts(sid);
  }

  function pruneMissedSteers(sid: string): void {
    const messages = promptStore().optimisticMessagesBySession[sid] ?? [];
    if (messages.some((message) => message.metadata?.['kimiWeb.steerMissed'] === true)) pruneSettledOptimisticPrompts(sid);
  }

  function pruneSettledOptimisticPrompts(sid: string): void {
    if (promptStore().inFlightBySession[sid] === true) return;
    if (mainTurnRunning(sid) || mainCompacting(sid) || promptStore().pendingCompactionBySession[sid] !== undefined) return;
    const current = promptStore().optimisticMessagesBySession[sid] ?? [];
    if (current.length === 0) return;
    const queued = new Set((promptStore().queueBySession[sid] ?? []).map((input) => input.promptId));
    const turns = mainTurnsOf(sid);
    const remaining = current.filter((message) => {
      const promptId = promptIdOf(message);
      if (promptId === undefined) return false;
      if (queued.has(promptId) || isAwaitingServerQueue(message) || isUnlaunchedAcceptedSteer(message)) return true;
      if (!hasSeenAgentRun(message)) return true;
      return findPromptTurn(turns, promptId) !== undefined;
    });
    if (remaining.length !== current.length) promptStore().setOptimisticMessages(sid, remaining);
  }

  function keepQueuedOptimisticPrompts(sid: string): void {
    const queued = new Set((promptStore().queueBySession[sid] ?? []).map((input) => input.promptId));
    const current = promptStore().optimisticMessagesBySession[sid] ?? [];
    const turns = mainTurnsOf(sid);
    const retained = current.filter((message) => {
      const promptId = promptIdOf(message);
      if (promptId === undefined) return false;
      if (queued.has(promptId) || isAwaitingServerQueue(message) || isUnlaunchedAcceptedSteer(message)) return true;
      return !hasSeenAgentRun(message) && findPromptTurn(turns, promptId) === undefined;
    });
    promptStore().setOptimisticMessages(sid, retained);
  }

  function mainPromptIdToAbort(sessionId: string): string | undefined {
    const tail = mainTurnsOf(sessionId).at(-1);
    if (tail?.status === 'running') return openerPromptId(tail);
    if (isMainCompactingOrStarting(sessionId)) return undefined;
    const queued = new Set((promptStore().queueBySession[sessionId] ?? []).map((input) => input.promptId));
    const pending = unechoedOptimisticMessages(sessionId).findLast((message) => {
      const promptId = promptIdOf(message);
      return promptId !== undefined && !queued.has(promptId);
    });
    return pending === undefined ? undefined : promptIdOf(pending);
  }

  return {
    promptIdOf,
    nextOptimisticMsgId,
    unechoedOptimisticMessages,
    pruneEchoedPrompts,
    pendingTranscriptOptimisticMessages,
    pendingQueueOptimisticMessages,
    noteAgentRunStarted,
    noteDequeuedPromptsRunning,
    noteAgentRunRecorded,
    noteAgentUpdatesMissed,
    settleMissedPrompts,
    pruneMissedSteers,
    pruneSettledOptimisticPrompts,
    keepQueuedOptimisticPrompts,
    mainPromptIdToAbort,
  };
}
