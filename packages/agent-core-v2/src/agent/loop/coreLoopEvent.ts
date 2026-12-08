/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import type { Message, UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted, TurnOutcome, TurnTrigger } from '@moonshot-ai/core/loop/index';

import type { IDisposable } from '#/_base/di/lifecycle';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import { USER_PROMPT_ORIGIN, type PromptOrigin } from '#/agent/contextMemory/types';
import { AgentEvent2 } from '#/app/event/event2';
import type { IEventBus } from '#/app/event/eventBus';
import { ErrorCodes, Error2, toKimiErrorPayload } from '#/errors';

import { turnPromptText, type TurnEndReason } from './turnEvents';
import type { TurnEndedPayload } from './turnOps';

export interface CoreLoopEventPayload {
  readonly agentId: string;
  readonly event: LoopEmitted;
  readonly committed?: TurnEndedPayload;
}

export class CoreLoopEvent extends AgentEvent2<CoreLoopEventPayload> {
  static override readonly type = 'core.loop.event';
  static override readonly durable = false;
  static override readonly observable = true;
}
export interface CoreLoopEvent extends CoreLoopEventPayload {}

export function onCoreLoopEvent<T extends LoopEmitted['type']>(
  bus: IEventBus,
  type: T,
  handler: (event: Extract<LoopEmitted, { type: T }>, envelope: CoreLoopEvent) => void,
): IDisposable {
  return bus.subscribe(CoreLoopEvent, (envelope) => {
    if (envelope.event.type !== type) return;
    handler(envelope.event as Extract<LoopEmitted, { type: T }>, envelope);
  });
}

export interface CoreTurnStart {
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: PromptOrigin;
  readonly prompt?: string;
}

export interface CoreTurnEndResult {
  readonly reason: TurnEndReason;
  readonly error?: KimiErrorPayload;
}

export interface CoreTurnLifecycleHandlers {
  readonly onStarted?: (
    turnId: number,
    envelope: CoreLoopEvent,
    started: CoreTurnStart,
  ) => void;
  readonly onEnded?: (
    event: Extract<LoopEmitted, { type: 'turn.ended' }>,
    envelope: CoreLoopEvent,
  ) => void;
}

export interface CoreTurnLifecycleOptions {
  readonly fallbackMessage?: (agentId: string) => UserMessage | undefined;
}

export function onCoreTurnLifecycle(
  bus: IEventBus,
  handlers: CoreTurnLifecycleHandlers,
  options: CoreTurnLifecycleOptions = {},
): IDisposable {
  const activeTurns = new Map<string, number>();
  const turnMessages = new Map<string, UserMessage | undefined>();
  const turnTriggers = new Map<string, TurnTrigger>();
  return bus.subscribe(CoreLoopEvent, (envelope) => {
    const { agentId, event } = envelope;
    if (event.type === 'turn.started') {
      turnMessages.set(agentId, event.message);
      turnTriggers.set(agentId, event.trigger);
    } else if (
      event.type === 'message.appended' &&
      (event.source === 'normal' || event.source === 'notify') &&
      event.message.role === 'user'
    ) {
      turnMessages.set(agentId, event.message);
    }
    if (event.type === 'turn.ended') {
      turnMessages.delete(agentId);
      turnTriggers.delete(agentId);
      if (activeTurns.get(agentId) !== event.turnId) return;
      activeTurns.delete(agentId);
      handlers.onEnded?.(event, envelope);
      return;
    }
    const startsTurn =
      event.type === 'step.started' ||
      event.type === 'turn.resumed' ||
      (event.type === 'turn.started' && event.promptOnly === true);
    if (!startsTurn) return;
    if (activeTurns.get(agentId) === event.turnId) return;
    activeTurns.set(agentId, event.turnId);
    const trigger = turnTriggers.get(agentId) ?? 'continue';
    const message =
      event.type === 'turn.resumed' || trigger === 'continue'
        ? options.fallbackMessage?.(agentId)
        : turnMessages.get(agentId);
    handlers.onStarted?.(event.turnId, envelope, coreTurnStart(event.turnId, message));
  });
}

export function coreTurnStart(turnId: number, message?: UserMessage): CoreTurnStart {
  const origin = (message?.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
  const promptId = message?.attributes?.promptId;
  const base = promptId === undefined ? { turnId, origin } : { turnId, promptId, origin };
  if (message === undefined) return base;
  const prompt = turnPromptText(
    message.content.filter((part) => !isUserPromptSubmitHookPart(part)),
    origin,
  );
  return prompt === undefined ? base : { ...base, prompt };
}

export function lastUserMessage(messages: readonly Message[]): UserMessage | undefined {
  return messages.findLast((item): item is UserMessage => item.role === 'user');
}

export function turnOutcomeReason(outcome: TurnOutcome): TurnEndReason {
  switch (outcome.type) {
    case 'done':
      return 'completed';
    case 'aborted':
      return 'cancelled';
    case 'failed':
      return 'failed';
    case 'blocked':
      return 'blocked';
  }
}

export function turnOutcomeResult(outcome: TurnOutcome): CoreTurnEndResult {
  switch (outcome.type) {
    case 'done':
      return { reason: 'completed' };
    case 'aborted':
      return { reason: 'cancelled' };
    case 'failed':
      return { reason: 'failed', error: toKimiErrorPayload(outcome.error ?? new Error('Turn failed')) };
    case 'blocked':
      return {
        reason: 'failed',
        error: toKimiErrorPayload(
          new Error2(ErrorCodes.INTERNAL, outcome.cause.message ?? outcome.cause.reason),
        ),
      };
  }
}
