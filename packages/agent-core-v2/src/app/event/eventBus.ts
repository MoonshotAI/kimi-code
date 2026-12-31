import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type IDisposable } from '#/_base/di/lifecycle';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type { AgentLoopBusEvent } from '#/agent/loop/loopBusEvent';

import type { AgentDomainTrait, Event2, Event2Class } from './event2';

export interface BusEvent {
  readonly type: string;
  readonly time?: number;
  readonly agentId?: string;
}

export type AnyBusEvent = Event2<any> | AgentLoopBusEvent | (BusEvent & Record<string, unknown>);

export interface IEventBus {
  readonly _serviceBrand: undefined;

  publish(event: AnyBusEvent, agent?: AgentContext): void;
  subscribe(handler: (event: AnyBusEvent) => void): IDisposable;
  subscribe<P, E extends Event2<P>>(cls: Event2Class<P, E>, handler: (event: E) => void): IDisposable;
  subscribe<T extends LoopEmitted['type']>(
    type: T,
    handler: (event: Extract<AgentLoopBusEvent, { type: T }>) => void,
  ): IDisposable;
  subscribe(type: string, handler: (event: AnyBusEvent) => void): IDisposable;
}

export const IEventBus: ServiceIdentifier<IEventBus> = createDecorator<IEventBus>('eventBus');

export interface ISessionEventBus extends IEventBus {
  activateAgent(agent: AgentContext): void;
  deactivateAgent(agent: AgentContext): void;
  isAgentActive(agent: AgentContext): boolean;
  sourceOf(event: AnyBusEvent): AgentContext | undefined;
  subscribeAgent(agent: AgentContext, handler: (event: AnyBusEvent) => void): IDisposable;
  subscribeAgent(
    agent: AgentContext,
    type: string,
    handler: (event: AnyBusEvent) => void,
  ): IDisposable;
  onAgent<P extends AgentDomainTrait, E extends Event2<P>>(
    agent: AgentContext,
    cls: Event2Class<P, E>,
    handler: (event: E) => void,
  ): IDisposable;
  onAgent(
    agent: AgentContext,
    type: string,
    handler: (event: AnyBusEvent & AgentDomainTrait) => void,
  ): IDisposable;
}

export const ISessionEventBus: ServiceIdentifier<ISessionEventBus> =
  createDecorator<ISessionEventBus>('sessionEventBus');
