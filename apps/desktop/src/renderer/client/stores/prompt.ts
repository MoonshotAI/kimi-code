import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppMessage, AppQueuedInput, PendingCompaction } from '../../core/api';
import type { PromptEnvelope, QueuedPrompt } from '../client/types';
import { steeredQueueMessage } from '../client/optimisticUserMessage';
import { clientPinia } from './pinia';

export function movedQueue(
  entries: readonly AppQueuedInput[],
  promptId: string,
  beforePromptId: string | undefined,
): readonly AppQueuedInput[] | undefined {
  const moved = entries.find((entry) => entry.promptId === promptId);
  if (moved === undefined || promptId === beforePromptId) return undefined;
  const rest = entries.filter((entry) => entry.promptId !== promptId);
  const index = beforePromptId === undefined ? rest.length : rest.findIndex((entry) => entry.promptId === beforePromptId);
  if (index < 0) return undefined;
  return [...rest.slice(0, index), moved, ...rest.slice(index)];
}

function isPlacedSteer(message: AppMessage): boolean {
  return message.metadata?.['kimiWeb.steerPlaced'] === true && message.metadata['kimiWeb.steered'] === true;
}

function withQueuedSteer(message: AppMessage, input: AppQueuedInput | undefined): AppMessage {
  if (input === undefined || (input.steer === undefined && !isPlacedSteer(message))) return message;
  const checking = input.steer === 'checking';
  if (message.metadata?.['kimiWeb.steerPlaced'] === true && isPlacedSteer(message) === checking) return message;
  return {
    ...message,
    metadata: {
      ...message.metadata,
      'kimiWeb.steerPlaced': true,
      'kimiWeb.steered': checking ? true : undefined,
      'kimiWeb.steerPhase': checking ? 'accepted' : undefined,
      'kimiWeb.queued': checking ? undefined : true,
      'kimiWeb.shownBeforeQueued': undefined,
    },
  };
}

export const usePromptStore = defineStore('kimi.prompt', () => {
  const queueBySession = ref<Record<string, readonly AppQueuedInput[]>>({});
  const confirmedQueueBySession = new Map<string, readonly AppQueuedInput[]>();
  const queueSnapshotWaiters = new Map<string, Set<string>>();
  const pendingCompactionBySession = ref<Record<string, PendingCompaction>>({});

  const queuedBySession = ref<Record<string, QueuedPrompt[]>>({});
  const inFlightBySession = ref<Record<string, boolean>>({});
  const optimisticMessagesBySession = ref<Record<string, AppMessage[]>>({});
  const heldFirstPromptBySession = ref<Record<string, AppMessage>>({});
  const draftEntry = ref<'newChat' | 'workspace'>('newChat');
  const draftEntryNonce = ref(0);

  const queueFlushFailures = new Map<string, { key: string; count: number }>();
  const unsettledCompactionSessions = new Set<string>();
  const startingFirstPromptWorkspaces = reactive(new Map<string, 'direct' | 'composer'>());
  const continueStartingSessions = reactive(new Set<string>());
  const continueStartingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const compactRequests = reactive(new Map<string, 'compact' | 'queue'>());
  const compactStartingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let queueEntryCounter = 0;

  const isStartingFirstPrompt = computed(() => startingFirstPromptWorkspaces.size > 0);
  const isStartingWithoutDraft = computed(() => [...startingFirstPromptWorkspaces.values()].includes('direct'));

  function showQueue(sid: string, inputs: readonly AppQueuedInput[]): void {
    queueBySession.value = { ...queueBySession.value, [sid]: inputs };
  }

  function restoreConfirmedQueue(sid: string): void {
    const confirmed = confirmedQueueBySession.get(sid);
    if (confirmed !== undefined) showQueue(sid, confirmed);
  }

  function confirmQueueMove(sid: string, promptId: string, beforePromptId: string | undefined): void {
    const moved = movedQueue(confirmedQueueBySession.get(sid) ?? [], promptId, beforePromptId);
    if (moved !== undefined) confirmedQueueBySession.set(sid, moved);
  }

  function awaitQueueSnapshots(): void {
    queueSnapshotWaiters.clear();
    for (const [sid, messages] of Object.entries(optimisticMessagesBySession.value)) {
      const accepted = messages.flatMap((message) =>
        message.metadata?.['kimiWeb.queued'] === true || isPlacedSteer(message) ? [message.metadata?.['kimiWeb.promptId'] as string] : [],
      );
      if (accepted.length > 0) queueSnapshotWaiters.set(sid, new Set(accepted));
    }
  }

  function setQueue(sid: string, inputs: readonly AppQueuedInput[], canceledPromptIds: readonly string[] = []): void {
    const withdrawn = queueSnapshotWaiters.get(sid);
    queueSnapshotWaiters.delete(sid);
    const previous = queueBySession.value[sid] ?? [];
    if (inputs.length === 0) clearQueue(sid);
    else {
      confirmedQueueBySession.set(sid, inputs);
      showQueue(sid, inputs);
    }
    const shown = optimisticMessagesBySession.value[sid] ?? [];
    const known = new Set(shown.map((message) => message.metadata?.['kimiWeb.promptId']));
    const unknown = inputs.filter((input) => input.steer === 'checking' && !known.has(input.promptId));
    const current = [...shown, ...unknown.map((input) => ({ ...steeredQueueMessage(sid, `msg_queued_${input.promptId}`, input), createdAt: input.createdAt }))];
    if (current.length === 0) return;
    const listed = new Map(inputs.map((input) => [input.promptId, input] as const));
    const dequeued = new Set(previous.flatMap((input) => (listed.has(input.promptId) ? [] : [input.promptId])));
    const canceled = new Set(canceledPromptIds.filter((id) => !listed.has(id)));
    let changed = false;
    const remaining: AppMessage[] = [];
    for (const entry of current) {
      const promptId = entry.metadata?.['kimiWeb.promptId'] as string;
      const message = withQueuedSteer(entry, listed.get(promptId));
      if (message !== entry) changed = true;
      if (!listed.has(promptId) && (canceled.has(promptId) || withdrawn?.has(promptId) === true)) {
        changed = true;
        if (!canceled.has(promptId) && isPlacedSteer(message)) {
          remaining.push({ ...message, metadata: { ...message.metadata, 'kimiWeb.steerMissed': true } });
          continue;
        }
        if (!canceled.has(promptId) && message.metadata?.['kimiWeb.unanswered'] === true) {
          remaining.push({ ...message, metadata: { ...message.metadata, 'kimiWeb.missingFromQueue': true } });
        }
        continue;
      }
      if (listed.has(promptId) && message.metadata?.['kimiWeb.missingFromQueue'] === true) {
        changed = true;
        remaining.push({ ...message, metadata: { ...message.metadata, 'kimiWeb.missingFromQueue': undefined } });
        continue;
      }
      if (dequeued.has(promptId) && message.metadata?.['kimiWeb.queued'] === true && message.metadata?.['kimiWeb.dequeued'] !== true) {
        changed = true;
        remaining.push({ ...message, metadata: { ...message.metadata, 'kimiWeb.dequeued': true } });
        continue;
      }
      remaining.push(message);
    }
    if (changed) setOptimisticMessages(sid, remaining);
  }

  function dropQueueEntry(sid: string, promptId: string): void {
    const confirmed = confirmedQueueBySession.get(sid);
    if (confirmed !== undefined) confirmedQueueBySession.set(sid, confirmed.filter((entry) => entry.promptId !== promptId));
    const shown = queueBySession.value[sid];
    if (shown !== undefined) showQueue(sid, shown.filter((entry) => entry.promptId !== promptId));
  }

  function clearQueue(sid: string): void {
    confirmedQueueBySession.delete(sid);
    if (queueBySession.value[sid] === undefined) return;
    const next = { ...queueBySession.value };
    delete next[sid];
    queueBySession.value = next;
  }

  function setPendingCompaction(sid: string, pending: PendingCompaction | undefined): void {
    const next = { ...pendingCompactionBySession.value };
    if (pending === undefined) delete next[sid];
    else next[sid] = pending;
    pendingCompactionBySession.value = next;
  }

  function nextQueueEntryId(): string {
    queueEntryCounter += 1;
    return `${Date.now().toString(36)}-${queueEntryCounter}`;
  }

  function enqueueForSession(sid: string, prompt: PromptEnvelope, editText?: string): void {
    const current = queuedBySession.value[sid] ?? [];
    const entry = {
      ...prompt,
      editText,
      enqueuedAt: Date.now(),
      id: nextQueueEntryId(),
    };
    queuedBySession.value = {
      ...queuedBySession.value,
      [sid]: [...current, entry],
    };
  }

  function removeQueuedAt(
    sid: string,
    index: number,
  ): { previousHead: QueuedPrompt | undefined; nextHead: QueuedPrompt | undefined } | null {
    const current = queuedBySession.value[sid] ?? [];
    if (index < 0 || index >= current.length) return null;
    const next = [...current];
    next.splice(index, 1);
    queuedBySession.value = { ...queuedBySession.value, [sid]: next };
    return { previousHead: current[0], nextHead: next[0] };
  }

  function removeQueuedById(sid: string, id: string): QueuedPrompt | undefined {
    const current = queuedBySession.value[sid] ?? [];
    const index = current.findIndex((entry) => entry.id === id);
    if (index < 0) return undefined;
    const next = [...current];
    const [removed] = next.splice(index, 1);
    queuedBySession.value = { ...queuedBySession.value, [sid]: next };
    return removed;
  }

  function moveQueued(
    sid: string,
    from: number,
    to: number,
  ): { previousHead: QueuedPrompt | undefined; nextHead: QueuedPrompt | undefined } | null {
    const current = queuedBySession.value[sid] ?? [];
    if (from === to) return null;
    if (from < 0 || from >= current.length || to < 0 || to >= current.length) return null;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    if (moved === undefined) return null;
    next.splice(to, 0, moved);
    queuedBySession.value = { ...queuedBySession.value, [sid]: next };
    return { previousHead: current[0], nextHead: next[0] };
  }

  function dropQueueHead(sid: string): QueuedPrompt | undefined {
    const [next, ...rest] = queuedBySession.value[sid] ?? [];
    if (next === undefined) return undefined;
    queuedBySession.value = { ...queuedBySession.value, [sid]: rest };
    return next;
  }

  function restoreQueueEntry(sid: string, entry: QueuedPrompt, index = 0): void {
    const current = queuedBySession.value[sid] ?? [];
    const restored = [...current];
    restored.splice(Math.min(index, restored.length), 0, entry);
    queuedBySession.value = { ...queuedBySession.value, [sid]: restored };
  }

  function queueFlushFailureFor(sid: string): { key: string; count: number } | undefined {
    return queueFlushFailures.get(sid);
  }

  function noteQueueFlushFailure(sid: string, key: string, count: number): void {
    queueFlushFailures.set(sid, { key, count });
  }

  function clearQueueFlushFailure(sid: string): void {
    queueFlushFailures.delete(sid);
  }

  function noteCompactionStarted(sid: string): void {
    settleCompactStart(sid);
    unsettledCompactionSessions.add(sid);
  }

  function noteCompactionSettled(sid: string): void {
    settleCompactStart(sid);
    unsettledCompactionSessions.delete(sid);
  }

  function hasUnsettledCompaction(sid: string): boolean {
    return unsettledCompactionSessions.has(sid);
  }

  function setInFlight(sid: string, value: boolean): void {
    inFlightBySession.value = { ...inFlightBySession.value, [sid]: value };
  }

  function addOptimisticMessage(sid: string, message: AppMessage): void {
    optimisticMessagesBySession.value = {
      ...optimisticMessagesBySession.value,
      [sid]: [...(optimisticMessagesBySession.value[sid] ?? []), message],
    };
  }

  function setOptimisticMessages(sid: string, messages: AppMessage[]): void {
    const next = { ...optimisticMessagesBySession.value };
    if (messages.length > 0) next[sid] = messages;
    else delete next[sid];
    optimisticMessagesBySession.value = next;
  }

  function removeOptimisticMessage(sid: string, id: string): void {
    const remaining = (optimisticMessagesBySession.value[sid] ?? []).filter((m) => m.id !== id);
    const next = { ...optimisticMessagesBySession.value };
    if (remaining.length > 0) next[sid] = remaining;
    else delete next[sid];
    optimisticMessagesBySession.value = next;
  }

  function patchOptimisticMessage(sid: string, id: string, patch: Record<string, unknown>): void {
    const current = optimisticMessagesBySession.value[sid];
    if (current === undefined) return;
    optimisticMessagesBySession.value = {
      ...optimisticMessagesBySession.value,
      [sid]: current.map((m) => (m.id === id ? { ...m, metadata: { ...m.metadata, ...patch } } : m)),
    };
  }

  function clearOptimisticMessages(sid: string): void {
    if (optimisticMessagesBySession.value[sid] === undefined) return;
    const next = { ...optimisticMessagesBySession.value };
    delete next[sid];
    optimisticMessagesBySession.value = next;
  }

  function holdFirstPrompt(sid: string, message: AppMessage): void {
    heldFirstPromptBySession.value = { ...heldFirstPromptBySession.value, [sid]: message };
  }

  function releaseHeldFirstPrompt(sid: string): AppMessage | undefined {
    const held = heldFirstPromptBySession.value[sid];
    if (held === undefined) return undefined;
    const next = { ...heldFirstPromptBySession.value };
    delete next[sid];
    heldFirstPromptBySession.value = next;
    return held;
  }

  function hasHeldFirstPrompt(sid: string): boolean {
    return heldFirstPromptBySession.value[sid] !== undefined;
  }

  function tryBeginStartingFirstPrompt(workspaceId: string, source: 'direct' | 'composer' = 'direct'): boolean {
    if (startingFirstPromptWorkspaces.has(workspaceId)) return false;
    startingFirstPromptWorkspaces.set(workspaceId, source);
    return true;
  }

  function endStartingFirstPrompt(workspaceId: string): void {
    startingFirstPromptWorkspaces.delete(workspaceId);
  }

  function clearTimedSession(
    sessions: Pick<Set<string>, 'delete'>,
    timers: Map<string, ReturnType<typeof setTimeout>>,
    sid: string,
  ): void {
    const existing = timers.get(sid);
    if (existing !== undefined) {
      clearTimeout(existing);
      timers.delete(sid);
    }
    sessions.delete(sid);
  }

  function armTimedSession(
    sessions: Pick<Set<string>, 'delete'>,
    timers: Map<string, ReturnType<typeof setTimeout>>,
    sid: string,
    ms: number,
  ): void {
    const existing = timers.get(sid);
    if (existing !== undefined) clearTimeout(existing);
    timers.set(
      sid,
      setTimeout(() => {
        timers.delete(sid);
        sessions.delete(sid);
      }, ms),
    );
  }

  function beginContinueTurnStart(sid: string): void {
    continueStartingSessions.add(sid);
    armTimedSession(continueStartingSessions, continueStartingTimers, sid, 2000);
  }

  function settleContinueTurnStart(sid: string): void {
    clearTimedSession(continueStartingSessions, continueStartingTimers, sid);
  }

  function isContinueTurnStarting(sid: string): boolean {
    return continueStartingSessions.has(sid);
  }

  function beginCompactStart(sid: string, mode: 'compact' | 'queue'): void {
    settleCompactStart(sid);
    compactRequests.set(sid, mode);
  }

  function holdCompactStartGrace(sid: string): void {
    if (!compactRequests.has(sid)) return;
    compactRequests.set(sid, 'compact');
    armTimedSession(compactRequests, compactStartingTimers, sid, 500);
  }

  function settleCompactStart(sid: string): void {
    clearTimedSession(compactRequests, compactStartingTimers, sid);
  }

  function compactRequestFor(sid: string) {
    return compactRequests.get(sid);
  }

  function setDraftEntry(entry: 'newChat' | 'workspace'): void {
    draftEntry.value = entry;
    draftEntryNonce.value += 1;
  }

  function forgetPromptState(sid: string): void {
    queueFlushFailures.delete(sid);
    unsettledCompactionSessions.delete(sid);
    releaseHeldFirstPrompt(sid);
    settleContinueTurnStart(sid);
    settleCompactStart(sid);
    clearQueue(sid);
    setPendingCompaction(sid, undefined);
  }

  function forgetLocalTurnState(sid: string): void {
    forgetPromptState(sid);
  }

  function clearQueued(sid: string): void {
    if (queuedBySession.value[sid] === undefined) return;
    const next = { ...queuedBySession.value };
    delete next[sid];
    queuedBySession.value = next;
  }

  function clearInFlight(sid: string): void {
    if (inFlightBySession.value[sid] === undefined) return;
    const next = { ...inFlightBySession.value };
    delete next[sid];
    inFlightBySession.value = next;
  }

  return {
    queueBySession,
    pendingCompactionBySession,
    queuedBySession,
    inFlightBySession,
    optimisticMessagesBySession,
    heldFirstPromptBySession,
    draftEntry,
    draftEntryNonce,
    isStartingFirstPrompt,
    isStartingWithoutDraft,
    showQueue,
    setQueue,
    clearQueue,
    dropQueueEntry,
    restoreConfirmedQueue,
    confirmQueueMove,
    awaitQueueSnapshots,
    setPendingCompaction,
    enqueueForSession,
    removeQueuedAt,
    removeQueuedById,
    moveQueued,
    dropQueueHead,
    restoreQueueEntry,
    queueFlushFailureFor,
    noteQueueFlushFailure,
    clearQueueFlushFailure,
    noteCompactionStarted,
    noteCompactionSettled,
    hasUnsettledCompaction,
    setInFlight,
    addOptimisticMessage,
    setOptimisticMessages,
    removeOptimisticMessage,
    patchOptimisticMessage,
    clearOptimisticMessages,
    holdFirstPrompt,
    releaseHeldFirstPrompt,
    hasHeldFirstPrompt,
    tryBeginStartingFirstPrompt,
    endStartingFirstPrompt,
    beginContinueTurnStart,
    settleContinueTurnStart,
    isContinueTurnStarting,
    beginCompactStart,
    holdCompactStartGrace,
    settleCompactStart,
    compactRequestFor,
    setDraftEntry,
    forgetPromptState,
    forgetLocalTurnState,
    clearQueued,
    clearInFlight,
  };
});

export function promptStore() {
  return usePromptStore(clientPinia);
}
