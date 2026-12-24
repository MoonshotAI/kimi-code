import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import type { IAgentLoopService } from '#/agent/loop/loop';
import type { IEventBus } from '#/app/event/eventBus';

import type { PromptStatus } from '../protocol/rest-prompt';

function snapshotPromptStatus(loop: IAgentLoopService, promptId: string): PromptStatus | undefined {
  const snap = loop.promptSnapshot(promptId);
  if (snap === undefined) return undefined;
  if (snap.state === 'running' || snap.state === 'steered') return 'running';
  if (snap.state === 'blocked') return 'blocked';
  if (snap.state === 'failed') return 'failed';
  if (snap.state === 'cancelled') return 'queued';
  if (snap.state === 'completed') return 'running';
  return undefined;
}

function promptEventId(event: { readonly type: string }): string | undefined {
  const promptId = (event as { readonly promptId?: unknown }).promptId;
  return typeof promptId === 'string' ? promptId : undefined;
}

function steeredPromptIds(event: { readonly type: string }): readonly unknown[] {
  const promptIds = (event as { readonly promptIds?: unknown }).promptIds;
  return Array.isArray(promptIds) ? promptIds : [];
}

function turnCarriesPrompt(
  event: Extract<LoopEmitted, { type: 'turn.started' | 'turn.resumed' | 'turn.ended' }>,
  promptId: string,
): boolean {
  return event.promptId === promptId || event.promptIds.includes(promptId);
}

function legacyEndStatus(outcome: Extract<LoopEmitted, { type: 'turn.ended' }>['outcome']): PromptStatus {
  if (outcome.type === 'blocked') return outcome.cause.reason === 'blocked' ? 'blocked' : 'failed';
  return outcome.type === 'failed' ? 'failed' : 'running';
}

export function waitForLegacyPromptStatus(
  loop: IAgentLoopService,
  events: IEventBus,
  promptId: string,
  acceptedAs: 'turn' | 'steer' | 'queue',
): Promise<PromptStatus> {
  if (acceptedAs === 'queue') return Promise.resolve('queued');

  return new Promise<PromptStatus>((resolve) => {
    let active = true;
    let boundTurnId: number | undefined;

    const finish = (status: PromptStatus): void => {
      if (!active) return;
      active = false;
      subscription.dispose();
      resolve(status);
    };

    const onCoreEvent = (event: LoopEmitted): void => {
      if (event.type === 'turn.started' || event.type === 'turn.resumed') {
        if (turnCarriesPrompt(event, promptId)) boundTurnId = event.turnId;
        return;
      }
      if (event.type === 'message.appended') {
        if (event.message !== undefined && event.promptId === promptId) finish('running');
        return;
      }
      if (event.type === 'step.started') {
        if (boundTurnId !== undefined && event.turnId === boundTurnId) finish('running');
        return;
      }
      if (event.type === 'turn.ended') {
        if (event.turnId === boundTurnId || turnCarriesPrompt(event, promptId)) finish(legacyEndStatus(event.outcome));
        return;
      }
      if (event.type === 'prompt.canceled' && event.canceled && event.promptId === promptId) finish('queued');
    };

    const subscription = events.subscribe((event) => {
      if (event instanceof CoreLoopEvent) {
        onCoreEvent(event.event);
        return;
      }
      if (event.type === 'prompt.aborted' && promptEventId(event) === promptId) {
        finish('queued');
        return;
      }
      if (event.type === 'prompt.steered' && steeredPromptIds(event).includes(promptId)) finish('running');
    });
    const status = snapshotPromptStatus(loop, promptId);
    if (status !== undefined) finish(status);
  });
}

export function watchPromptSettlements(events: IEventBus): {
  settle(promptId: string, discard: () => void | Promise<void>): void;
  dispose(): void;
} {
  const settledIds = new Set<string>();
  const turnOf = new Map<string, number>();
  const endedTurnIds = new Set<number>();
  const parentOf = new Map<string, string>();
  let armed: { id: string; discard: () => void | Promise<void> } | undefined;
  const isSettled = (promptId: string): boolean => {
    if (settledIds.has(promptId)) return true;
    const turnId = turnOf.get(promptId);
    if (turnId !== undefined && endedTurnIds.has(turnId)) return true;
    const parentId = parentOf.get(promptId);
    return parentId !== undefined && parentId !== promptId && isSettled(parentId);
  };
  const release = (): void => {
    if (armed === undefined || !isSettled(armed.id)) return;
    const { discard } = armed;
    armed = undefined;
    subscription.dispose();
    void discard();
  };
  const onCoreEvent = (event: LoopEmitted): void => {
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      for (const id of event.promptIds) turnOf.set(id, event.turnId);
      if (event.promptId !== undefined) turnOf.set(event.promptId, event.turnId);
      return;
    }
    if (event.type === 'message.appended') {
      if (event.promptId !== undefined) turnOf.set(event.promptId, event.turnId);
      return;
    }
    if (event.type === 'turn.ended') {
      endedTurnIds.add(event.turnId);
      for (const id of event.promptIds) settledIds.add(id);
      release();
      return;
    }
    if (event.type !== 'prompt.canceled' || !event.canceled) return;
    settledIds.add(event.promptId);
    release();
  };
  const subscription = events.subscribe((event) => {
    if (event instanceof CoreLoopEvent) {
      onCoreEvent(event.event);
      return;
    }
    if (event.type === 'prompt.steered') {
      const activePromptId = (event as { readonly activePromptId?: unknown }).activePromptId;
      if (typeof activePromptId !== 'string') return;
      for (const childId of steeredPromptIds(event)) {
        if (typeof childId === 'string') parentOf.set(childId, activePromptId);
      }
      return;
    }
    if (event.type !== 'prompt.aborted') return;
    const id = promptEventId(event);
    if (id === undefined) return;
    settledIds.add(id);
    release();
  });
  return {
    settle(promptId: string, discard: () => void | Promise<void>): void {
      armed = { id: promptId, discard };
      release();
    },
    dispose(): void {
      armed = undefined;
      subscription.dispose();
    },
  };
}
