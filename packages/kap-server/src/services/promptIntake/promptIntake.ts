import type { IDisposable } from '@moonshot-ai/agent-core-v2';

export interface PromptIntakeAttempt {
  readonly sessionId: string;
  readonly agentId: string;
  readonly promptId: string;
  readonly signal: AbortSignal;
}

interface IntakeEntry extends PromptIntakeAttempt {
  readonly controller: AbortController;
  admitted: boolean;
}

const attemptsBySession = new Map<string, Set<IntakeEntry>>();
const listeners = new Set<(sessionId: string) => void>();

function notify(sessionId: string): void {
  for (const listener of Array.from(listeners)) listener(sessionId);
}

export const promptIntake = {
  begin(sessionId: string, agentId: string, promptId: string): PromptIntakeAttempt {
    const controller = new AbortController();
    const entry: IntakeEntry = { sessionId, agentId, promptId, signal: controller.signal, controller, admitted: false };
    let attempts = attemptsBySession.get(sessionId);
    if (attempts === undefined) {
      attempts = new Set();
      attemptsBySession.set(sessionId, attempts);
    }
    attempts.add(entry);
    notify(sessionId);
    return entry;
  },

  markAdmitted(attempt: PromptIntakeAttempt): void {
    for (const entry of attemptsBySession.get(attempt.sessionId) ?? []) {
      if (entry !== attempt || entry.admitted) continue;
      entry.admitted = true;
      notify(attempt.sessionId);
      return;
    }
  },

  end(attempt: PromptIntakeAttempt): void {
    const attempts = attemptsBySession.get(attempt.sessionId);
    if (attempts === undefined) return;
    for (const entry of attempts) {
      if (entry !== attempt) continue;
      attempts.delete(entry);
      if (attempts.size === 0) attemptsBySession.delete(attempt.sessionId);
      notify(attempt.sessionId);
      return;
    }
  },

  stopPreparing(sessionId: string, promptId: string): boolean {
    let stopped = false;
    for (const entry of attemptsBySession.get(sessionId) ?? []) {
      if (entry.promptId !== promptId || entry.admitted) continue;
      entry.controller.abort();
      stopped = true;
    }
    return stopped;
  },

  stopPrompt(sessionId: string, promptId: string): boolean {
    let stopped = false;
    for (const entry of attemptsBySession.get(sessionId) ?? []) {
      if (entry.promptId !== promptId) continue;
      entry.controller.abort();
      stopped = true;
    }
    return stopped;
  },

  inFlight(sessionId: string, agentId: string): readonly string[] {
    const promptIds: string[] = [];
    for (const entry of attemptsBySession.get(sessionId) ?? []) {
      if (entry.agentId === agentId) promptIds.push(entry.promptId);
    }
    return promptIds;
  },

  onDidChange(listener: (sessionId: string) => void): IDisposable {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  },
};
