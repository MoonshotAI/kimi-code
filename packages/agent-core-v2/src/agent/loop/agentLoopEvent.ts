/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import type { LoopEmitted, LoopTurn } from '@moonshot-ai/core/loop/index';

import type { IDisposable } from '#/_base/di/lifecycle';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import { USER_PROMPT_ORIGIN, type PromptOrigin } from '#/agent/contextMemory/types';
import { AgentEvent2 } from '#/app/event/event2';
import type { IEventBus } from '#/app/event/eventBus';
import { turnPromptText } from './turnPromptSummary';

export interface AgentLoopEventPayload {
  readonly agentId: string;
  readonly event: LoopEmitted;
  readonly turn?: LoopTurn;
}

export class AgentLoopEvent extends AgentEvent2<AgentLoopEventPayload> {
  static override readonly type = 'agent.loop.event';
  static override readonly durable = false;
  static override readonly observable = true;
}
export interface AgentLoopEvent extends AgentLoopEventPayload {}

export function onLoopEvent<T extends LoopEmitted['type']>(
  bus: IEventBus,
  type: T,
  handler: (event: Extract<LoopEmitted, { type: T }>, envelope: AgentLoopEvent) => void,
): IDisposable {
  return bus.subscribe(AgentLoopEvent, (envelope) => {
    if (envelope.event.type !== type) return;
    handler(envelope.event as Extract<LoopEmitted, { type: T }>, envelope);
  });
}

export interface TurnStart {
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: PromptOrigin;
  readonly prompt?: string;
}

export function turnStartFromFacts(turn: LoopTurn): TurnStart {
  const origin = (turn.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
  const promptId = turn.headPromptId;
  const base = promptId === undefined ? { turnId: turn.id, origin } : { turnId: turn.id, promptId, origin };
  if (turn.message === undefined) return base;
  const prompt = turnPromptText(
    turn.message.content.filter((part) => !isUserPromptSubmitHookPart(part)),
    origin,
  );
  return prompt === undefined ? base : { ...base, prompt };
}

export function onLoopTurnStarted(
  bus: IEventBus,
  handler: (turn: LoopTurn, envelope: AgentLoopEvent) => void,
): IDisposable {
  let lastStartedTurnId: number | undefined;
  return bus.subscribe(AgentLoopEvent, (envelope) => {
    const { event, turn } = envelope;
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      lastStartedTurnId = undefined;
    } else if (
      event.type !== 'step.started' &&
      !(event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify'))
    ) {
      return;
    }
    if (turn === undefined || turn.starting || turn.startBlocked || !turn.gatePassed || lastStartedTurnId === turn.id) return;
    lastStartedTurnId = turn.id;
    handler(turn, envelope);
  });
}
