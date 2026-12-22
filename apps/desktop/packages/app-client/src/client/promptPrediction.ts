import { v4 as randomUUID } from 'uuid';
import { computed, ref, shallowRef, triggerRef } from 'vue';
import type { KimiWebApi } from '@moonshot-ai/app-core/api';
import { turnResult, type ConversationTurnHeader } from '@moonshot-ai/app-core/conversation';
import { track } from '../contracts';

export const PROMPT_PREDICTION_MAX_TURN_AGE_MS = 15 * 60 * 1000;

export interface PromptPredictionSuggestion {
  readonly sessionId: string;
  readonly turnId: number;
  readonly predictionId: string;
  readonly text: string;
  readonly accepted: boolean;
  readonly acceptedRevision: number;
  readonly parked: boolean;
}

export interface EndedPredictionTurn {
  readonly sessionId: string;
  readonly sourceId: string;
  readonly turnId: number;
  readonly completed: boolean;
  readonly endedAt: number;
}

type PredictionApi = Pick<KimiWebApi, 'predictNextPrompt'>;

interface ActivePrediction {
  readonly api: PredictionApi;
  readonly sessionId: string;
  readonly sourceId: string;
  readonly turnId: number;
  readonly predictionId: string;
  readonly startedAt: number;
  parked: boolean;
  acceptKey: 'tab' | 'right' | undefined;
}

interface PredictionSuggestion extends ActivePrediction {
  readonly text: string;
  readonly accepted: boolean;
  readonly acceptedRevision: number;
}

function isPredictableTurn(turn: EndedPredictionTurn | undefined): turn is EndedPredictionTurn {
  if (turn === undefined || !turn.completed || !Number.isFinite(turn.endedAt)) return false;
  return Date.now() - turn.endedAt <= PROMPT_PREDICTION_MAX_TURN_AGE_MS;
}

export function createPromptPrediction(host: {
  api: () => PredictionApi;
  activeSessionId: () => string | undefined;
  isActiveSession: (sessionId: string) => boolean;
  canPredict: (sessionId: string) => boolean;
  hasEmptyInput: (sessionId: string) => boolean;
}) {
  const suggestion = ref<PredictionSuggestion | null>(null);
  const active = shallowRef<ActivePrediction | undefined>(undefined);
  const pending = ref<EndedPredictionTurn | undefined>(undefined);
  const lastEndedBySession = ref<Record<string, EndedPredictionTurn | undefined>>({});
  const attempted = new Set<string>();
  const predictionTarget = computed(() => {
    const sessionId = host.activeSessionId();
    return sessionId === undefined ? undefined : lastEndedBySession.value[sessionId];
  });

  function clearPending(sessionId?: string): void {
    if (pending.value === undefined || (sessionId !== undefined && pending.value.sessionId !== sessionId)) return;
    pending.value = undefined;
  }

  function clearForSession(sessionId?: string): void {
    clearPending(sessionId);
    if (active.value !== undefined && (sessionId === undefined || active.value.sessionId === sessionId)) {
      active.value = undefined;
    }
    const current = suggestion.value;
    if (current === null || (sessionId !== undefined && current.sessionId !== sessionId)) return;
    suggestion.value = null;
  }

  function handleTurnStarted(sessionId: string): void {
    if (lastEndedBySession.value[sessionId] !== undefined) {
      const next = { ...lastEndedBySession.value };
      delete next[sessionId];
      lastEndedBySession.value = next;
    }
    if (!host.isActiveSession(sessionId)) return;
    clearForSession(sessionId);
  }

  function recordTurnEnded(turn: EndedPredictionTurn): void {
    const existing = lastEndedBySession.value[turn.sessionId];
    if (existing !== undefined && existing.turnId > turn.turnId) return;
    if (
      existing !== undefined &&
      existing.sourceId === turn.sourceId &&
      existing.completed === turn.completed &&
      (existing.endedAt === turn.endedAt || (!Number.isFinite(turn.endedAt) && Number.isFinite(existing.endedAt)))
    ) {
      return;
    }
    const endedAt = Number.isFinite(turn.endedAt) || existing?.sourceId !== turn.sourceId ? turn.endedAt : existing.endedAt;
    const next: EndedPredictionTurn = { ...turn, endedAt };
    lastEndedBySession.value = { ...lastEndedBySession.value, [turn.sessionId]: next };
    if (!host.isActiveSession(turn.sessionId)) return;
    clearForSession(turn.sessionId);
    if (!isPredictableTurn(next)) return;
    pending.value = next;
    refresh();
  }

  function reduceTurnEnded(sessionId: string, turn: ConversationTurnHeader): void {
    if (turn.kind !== 'agent' || turn.status === 'running' || !Number.isSafeInteger(turn.ordinal)) return;
    const parsed = turn.ended_at === undefined ? Number.NaN : Date.parse(turn.ended_at);
    recordTurnEnded({
      sessionId,
      sourceId: turn.turn_id,
      turnId: turn.ordinal,
      completed: turnResult(turn) === 'completed',
      endedAt: parsed,
    });
  }

  function handleTurnsRemoved(sessionId: string, turnIds: readonly string[]): void {
    const removed = new Set(turnIds);
    for (const sourceId of removed) attempted.delete(`${sessionId}:${sourceId}`);
    const current = lastEndedBySession.value[sessionId];
    if (current !== undefined && removed.has(current.sourceId)) {
      const next = { ...lastEndedBySession.value };
      delete next[sessionId];
      lastEndedBySession.value = next;
    }
    if (pending.value?.sessionId === sessionId && removed.has(pending.value.sourceId)) clearPending(sessionId);
    if (suggestion.value?.sessionId === sessionId && removed.has(suggestion.value.sourceId)) suggestion.value = null;
  }

  function refresh(): void {
    const next = pending.value;
    if (next === undefined || active.value !== undefined || !host.canPredict(next.sessionId) || !host.hasEmptyInput(next.sessionId)) return;
    const key = `${next.sessionId}:${next.sourceId}`;
    pending.value = undefined;
    if (attempted.has(key) || !isPredictableTurn(next)) return;
    attempted.add(key);
    const current: ActivePrediction = {
      api: host.api(),
      sessionId: next.sessionId,
      sourceId: next.sourceId,
      turnId: next.turnId,
      predictionId: randomUUID(),
      startedAt: Date.now(),
      parked: false,
      acceptKey: undefined,
    };
    active.value = current;
    void current.api.predictNextPrompt(next.sessionId, {
      predictionId: current.predictionId,
      expectedTurnId: next.turnId,
    }).then((prediction) => {
      if (active.value !== current || prediction === null || !host.canPredict(next.sessionId)) return;
      suggestion.value = { ...current, text: prediction, accepted: false, acceptedRevision: 0, parked: current.parked || !host.hasEmptyInput(current.sessionId) };
      track('prediction_shown', {
        prediction_id: current.predictionId,
        turn_id: current.turnId,
        duration_ms: Date.now() - current.startedAt,
        prediction_chars: prediction.length,
      });
      if (current.acceptKey !== undefined) accept(current.acceptKey);
    }).catch(() => {}).finally(() => {
      if (active.value !== current) return;
      active.value = undefined;
      refresh();
    });
  }

  function handleTurnEnded(sessionId: string, sourceId: string, turnId: number, completed: boolean, endedAt = Date.now()): void {
    if (!Number.isSafeInteger(turnId)) return;
    recordTurnEnded({ sessionId, sourceId, turnId, completed, endedAt });
  }

  function handleInput(): void {
    clearPending();
    const current = active.value;
    if (current !== undefined) {
      const empty = host.hasEmptyInput(current.sessionId);
      current.parked = current.parked || !empty;
      if (!empty) current.acceptKey = undefined;
      triggerRef(active);
    }
    const currentSuggestion = suggestion.value;
    if (currentSuggestion?.accepted === false) {
      suggestion.value = { ...currentSuggestion, parked: currentSuggestion.parked || !host.hasEmptyInput(currentSuggestion.sessionId) };
    }
  }

  function handleSubmit(text: string): void {
    clearPending();
    const current = suggestion.value;
    if (current === null) return;
    suggestion.value = null;
    if (!current.accepted) return;
    track('prediction_submitted', {
      prediction_id: current.predictionId,
      turn_id: current.turnId,
      duration_ms: Date.now() - current.startedAt,
      prediction_chars: current.text.length,
      edited: text !== current.text,
    });
  }

  function canAttemptPrediction(): boolean {
    const target = predictionTarget.value;
    return isPredictableTurn(target) && host.isActiveSession(target.sessionId) && !attempted.has(`${target.sessionId}:${target.sourceId}`);
  }

  function accept(key: 'tab' | 'right'): string | null {
    const current = suggestion.value;
    if (current !== null) {
      if (!host.canPredict(current.sessionId) || !host.hasEmptyInput(current.sessionId)) return null;
      suggestion.value = { ...current, accepted: true, acceptedRevision: current.acceptedRevision + 1 };
      track('prediction_accepted', {
        prediction_id: current.predictionId,
        turn_id: current.turnId,
        duration_ms: Date.now() - current.startedAt,
        prediction_chars: current.text.length,
        key,
      });
      return current.text;
    }
    const currentActive = active.value;
    if (currentActive !== undefined) {
      if (!host.canPredict(currentActive.sessionId) || !host.hasEmptyInput(currentActive.sessionId)) return null;
      currentActive.acceptKey = key;
      triggerRef(active);
      return null;
    }
    const target = predictionTarget.value;
    if (!isPredictableTurn(target) || !host.isActiveSession(target.sessionId)) return null;
    pending.value = target;
    refresh();
    return null;
  }

  return {
    active,
    suggestion,
    predictionTarget,
    canAttemptPrediction,
    refresh,
    reduceTurnEnded,
    handleTurnsRemoved,
    handleTurnStarted,
    handleTurnEnded,
    handleInput,
    handleSubmit,
    accept,
  };
}
