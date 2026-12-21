/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import type { UserMessage } from '@moonshot-ai/core/llm/message';
import type { Cause, LoopEmitted, TurnOutcome } from '@moonshot-ai/core/loop/index';

import type { IDisposable } from '#/_base/di/lifecycle';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import { USER_PROMPT_ORIGIN, type PromptOrigin } from '#/agent/contextMemory/types';
import { AgentEvent2 } from '#/app/event/event2';
import type { IEventBus } from '#/app/event/eventBus';
import { ErrorCodes, Error2 } from '#/errors';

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

interface OpenTurn {
  readonly turnId: number;
  readonly message?: UserMessage;
  readonly origin?: PromptOrigin;
  readonly promptId?: string;
  started: boolean;
}

function openTurnFromEnvelope(event: Extract<LoopEmitted, { type: 'turn.started' | 'turn.resumed' }>): OpenTurn {
  return {
    turnId: event.turnId,
    ...(event.message === undefined ? {} : { message: event.message }),
    ...(event.origin === undefined ? {} : { origin: event.origin as PromptOrigin }),
    ...(event.promptId === undefined ? {} : { promptId: event.promptId }),
    started: event.type === 'turn.resumed' || event.promptOnly === true,
  };
}

export function onCoreTurnLifecycle(
  bus: IEventBus,
  handlers: CoreTurnLifecycleHandlers,
): IDisposable {
  const openTurns = new Map<string, OpenTurn>();
  return bus.subscribe(CoreLoopEvent, (envelope) => {
    const { agentId, event } = envelope;
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      const open = openTurnFromEnvelope(event);
      openTurns.set(agentId, open);
      if (open.started) handlers.onStarted?.(event.turnId, envelope, coreTurnStart(open.turnId, open.message, open.origin, open.promptId));
      return;
    }
    if (event.type === 'step.started') {
      const previous = openTurns.get(agentId);
      if (previous !== undefined && previous.turnId === event.turnId && previous.started) return;
      const open: OpenTurn = previous !== undefined && previous.turnId === event.turnId
        ? { ...previous, started: true }
        : { turnId: event.turnId, started: true };
      openTurns.set(agentId, open);
      handlers.onStarted?.(event.turnId, envelope, coreTurnStart(open.turnId, open.message, open.origin, open.promptId));
      return;
    }
    if (event.type !== 'turn.ended') return;
    const open = openTurns.get(agentId);
    if (open?.turnId !== event.turnId) return;
    openTurns.delete(agentId);
    if (!open.started) return;
    handlers.onEnded?.(event, envelope);
  });
}

export function coreTurnStart(
  turnId: number,
  message?: UserMessage,
  originOverride?: PromptOrigin,
  promptIdOverride?: string,
): CoreTurnStart {
  const origin = originOverride ?? (message?.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
  const promptId = promptIdOverride ?? message?.attributes?.promptId;
  const base = promptId === undefined ? { turnId, origin } : { turnId, promptId, origin };
  if (message === undefined) return base;
  const prompt = turnPromptText(
    message.content.filter((part) => !isUserPromptSubmitHookPart(part)),
    origin,
  );
  return prompt === undefined ? base : { ...base, prompt };
}

export function isTurnStartingBlocked(outcome: TurnOutcome): outcome is Extract<TurnOutcome, { type: 'blocked' }> {
  return outcome.type === 'blocked' && outcome.at === 'turn.starting';
}

export function turnStartingBlockedError(cause: Cause): Error2 {
  const message = cause.message ?? cause.reason;
  return new Error2(cause.reason === 'blocked' ? ErrorCodes.PROMPT_BLOCKED : ErrorCodes.INTERNAL, message);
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
