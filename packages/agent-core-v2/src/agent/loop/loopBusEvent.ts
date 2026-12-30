import { isLoopEmittedType, type LoopEmitted } from '@moonshot-ai/core/loop/index';

export type AgentLoopBusEvent = LoopEmitted & {
  readonly agentId: string;
  readonly time: number;
};

export function isLoopEvent(event: { readonly type: string }): event is AgentLoopBusEvent {
  return isLoopEmittedType(event.type);
}
