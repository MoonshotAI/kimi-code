/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import type { IDisposable } from '#/_base/di/lifecycle';
import { AgentEvent2 } from '#/app/event/event2';
import type { IEventBus } from '#/app/event/eventBus';

export interface AgentLoopEventPayload {
  readonly agentId: string;
  readonly event: LoopEmitted;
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
