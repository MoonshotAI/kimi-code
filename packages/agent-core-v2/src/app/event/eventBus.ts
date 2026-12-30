import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

export type { LoopEmitted };

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type IDisposable } from '#/_base/di/lifecycle';
import type { AgentContext } from '#/agent/agentContext/agentContext';

import type { AgentDomainTrait, Event2, Event2Class } from './event2';

export interface BusEvent {
  readonly type: string;
  readonly time: number;
  readonly agentId?: string;
}

export type AgentLoopBusEvent<T extends LoopEmitted['type'] = LoopEmitted['type']> =
  Extract<LoopEmitted, { readonly type: T }> & {
    readonly agentId: string;
    readonly time: number;
  };

const LOOP_EMITTED_TYPE_MAP: { readonly [K in LoopEmitted['type']]: true } = {
  'prompt.submitted': true,
  'prompt.notified': true,
  'prompt.reminded': true,
  'prompt.steered': true,
  'prompt.canceled': true,
  'turn.started': true,
  'turn.resumed': true,
  'turn.ended': true,
  'message.appended': true,
  'step.started': true,
  'step.ended': true,
  'llm.started': true,
  'llm.requested': true,
  'llm.notice': true,
  'llm.retry': true,
  'llm.ended': true,
  'llm.delta.response_header': true,
  'llm.delta.request_id': true,
  'llm.delta.timing': true,
  'llm.delta.part': true,
  'llm.delta.usage': true,
  'llm.delta.finish': true,
  'llm.delta.tool_call_end': true,
  'llm.delta.message_id': true,
  'tool.started': true,
  'tool.delta': true,
  'tool.ended': true,
  'tool.async_ended': true,
  'hook.failed': true,
  'context.settled': true,
  'context.rejected': true,
  'system_prompt.settled': true,
  'tools.settled': true,
};

export const LOOP_EMITTED_TYPES: ReadonlySet<string> = new Set(Object.keys(LOOP_EMITTED_TYPE_MAP));

export function isLoopEvent(event: unknown): event is AgentLoopBusEvent {
  if (typeof event !== 'object' || event === null) return false;
  const candidate = event as { readonly type?: unknown; readonly agentId?: unknown };
  return (
    typeof candidate.type === 'string' &&
    LOOP_EMITTED_TYPES.has(candidate.type) &&
    typeof candidate.agentId === 'string'
  );
}

export interface IEventBus {
  readonly _serviceBrand: undefined;

  publish(event: AgentLoopBusEvent, agent?: AgentContext): void;
  publish(event: BusEvent, agent?: AgentContext): void;
  subscribe(handler: (event: BusEvent) => void): IDisposable;
  subscribe<P, E extends Event2<P>>(cls: Event2Class<P, E>, handler: (event: E) => void): IDisposable;
  subscribe<T extends LoopEmitted['type']>(
    type: T,
    handler: (event: AgentLoopBusEvent<T>) => void,
  ): IDisposable;
  subscribe(type: string, handler: (event: BusEvent) => void): IDisposable;
}

export const IEventBus: ServiceIdentifier<IEventBus> = createDecorator<IEventBus>('eventBus');

export interface ISessionEventBus extends IEventBus {
  activateAgent(agent: AgentContext): void;
  deactivateAgent(agent: AgentContext): void;
  isAgentActive(agent: AgentContext): boolean;
  sourceOf(event: BusEvent): AgentContext | undefined;
  subscribeAgent(agent: AgentContext, handler: (event: BusEvent) => void): IDisposable;
  subscribeAgent<T extends LoopEmitted['type']>(
    agent: AgentContext,
    type: T,
    handler: (event: AgentLoopBusEvent<T>) => void,
  ): IDisposable;
  subscribeAgent(
    agent: AgentContext,
    type: string,
    handler: (event: BusEvent) => void,
  ): IDisposable;
  onAgent<P extends AgentDomainTrait, E extends Event2<P>>(
    agent: AgentContext,
    cls: Event2Class<P, E>,
    handler: (event: E) => void,
  ): IDisposable;
  onAgent<T extends LoopEmitted['type']>(
    agent: AgentContext,
    type: T,
    handler: (event: AgentLoopBusEvent<T>) => void,
  ): IDisposable;
  onAgent(
    agent: AgentContext,
    type: string,
    handler: (event: BusEvent & AgentDomainTrait) => void,
  ): IDisposable;
}

export const ISessionEventBus: ServiceIdentifier<ISessionEventBus> =
  createDecorator<ISessionEventBus>('sessionEventBus');
