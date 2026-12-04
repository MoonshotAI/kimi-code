import type { LlmRequest } from '#/llm/request';
import type { LlmOutcome, LlmRunEvent } from '#/llm/response';
import type { LlmRecoveryRecord } from './recovery';

export interface LlmRunObservation {
  attempt?(
    request: LlmRequest,
    info: { readonly appliedRecoveries: readonly LlmRecoveryRecord[] },
  ): void;
  event?(event: LlmRunEvent): void;
  settle?(outcome: LlmOutcome, signal: AbortSignal): void;
}

export interface LlmRunObserver {
  start?(request: LlmRequest): LlmRunObservation | undefined;
}

export interface LlmObserverRegistry {
  readonly observer: LlmRunObserver;
  add(observer: LlmRunObserver): () => void;
}

export function createLlmObserverRegistry(
  source: () => readonly LlmRunObserver[] = () => [],
): LlmObserverRegistry {
  const added: LlmRunObserver[] = [];
  return {
    add(observer) {
      added.push(observer);
      return () => {
        const index = added.indexOf(observer);
        if (index >= 0) added.splice(index, 1);
      };
    },
    observer: {
      start(request) {
        const observations: LlmRunObservation[] = [];
        for (const listener of [...source(), ...added]) {
          const observation = listener.start?.(request);
          if (observation !== undefined) observations.push(observation);
        }
        if (observations.length === 0) return undefined;
        return {
          attempt(attemptRequest, info) {
            for (const observation of observations) observation.attempt?.(attemptRequest, info);
          },
          event(event) {
            for (const observation of observations) observation.event?.(event);
          },
          settle(outcome, signal) {
            for (const observation of observations) observation.settle?.(outcome, signal);
          },
        };
      },
    },
  };
}
