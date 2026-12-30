import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { Emitter } from '#/_base/event';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';

import type { AgentDomainTrait, Event2, Event2Class } from './event2';
import {
  IEventBus,
  ISessionEventBus,
  type AgentLoopBusEvent,
  type BusEvent,
} from './eventBus';

function isAgentDomainEvent(event: BusEvent): event is BusEvent & AgentDomainTrait {
  const cls = (event as { readonly constructor?: Partial<Event2Class> }).constructor;
  if (typeof cls?.agentDomain === 'boolean') return cls.agentDomain;
  return typeof event.agentId === 'string';
}

class AgentChannel {
  readonly all: Emitter<BusEvent>;

  constructor(agentId: string) {
    this.all = new Emitter<BusEvent>(`agent:${agentId}`);
  }

  dispose(): void {
    this.all.dispose();
  }
}

export class EventBusService extends Service implements ISessionEventBus {
  declare readonly _serviceBrand: undefined;

  private readonly allEmitter = this._register(new Emitter<BusEvent>('*'));
  private readonly perType = new Map<string, Emitter<BusEvent>>();
  private readonly perAgent = new Map<string, AgentChannel>();
  private readonly agents = new Map<string, AgentContext>();
  private readonly sources = new WeakMap<BusEvent, AgentContext>();
  private disposedBus = false;

  activateAgent(agent: AgentContext): void {
    const previous = this.agents.get(agent.agentId);
    if (previous !== undefined && previous !== agent) {
      const channel = this.perAgent.get(agent.agentId);
      if (channel !== undefined) {
        this.perAgent.delete(agent.agentId);
        channel.dispose();
      }
    }
    this.agents.set(agent.agentId, agent);
  }

  deactivateAgent(agent: AgentContext): void {
    if (this.agents.get(agent.agentId) !== agent) return;
    this.agents.delete(agent.agentId);
    const channel = this.perAgent.get(agent.agentId);
    if (channel !== undefined) {
      this.perAgent.delete(agent.agentId);
      channel.dispose();
    }
  }

  isAgentActive(agent: AgentContext): boolean {
    return this.agents.get(agent.agentId) === agent;
  }

  publish(event: AgentLoopBusEvent, agent?: AgentContext): void;
  publish(event: BusEvent, agent?: AgentContext): void;
  publish(event: BusEvent, agent?: AgentContext): void {
    if (isAgentDomainEvent(event)) {
      if (
        agent === undefined ||
        this.agents.get(agent.agentId) !== agent ||
        event.agentId !== agent.agentId
      ) {
        throw new Error(`Agent event '${event.type}' has no active lifecycle context`);
      }
    }
    if (agent !== undefined) this.sources.set(event, agent);
    this.allEmitter.fire(event);
    const channel =
      agent === undefined || !this.isAgentActive(agent)
        ? undefined
        : this.perAgent.get(agent.agentId);
    channel?.all.fire(event);
    this.perType.get(event.type)?.fire(event);
  }

  sourceOf(event: BusEvent): AgentContext | undefined {
    return this.sources.get(event);
  }

  override dispose(): void {
    this.disposedBus = true;
    for (const channel of this.perAgent.values()) channel.dispose();
    this.perAgent.clear();
    super.dispose();
  }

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
  subscribeAgent(
    agent: AgentContext,
    typeOrHandler: string | ((event: BusEvent) => void),
    handler?: (event: any) => void,
  ): IDisposable {
    if (this.disposedBus) return Disposable.None;
    if (!this.isAgentActive(agent)) {
      throw new Error(
        `Agent ${agent.agentId}:${String(agent.generation)} is not the active lifecycle context`,
      );
    }
    if (typeof typeOrHandler === 'function') {
      return this.channelFor(agent.agentId).all.event(typeOrHandler);
    }
    const matches = (event: BusEvent): boolean => {
      if (isAgentDomainEvent(event)) {
        return this.isAgentActive(agent) && event.agentId === agent.agentId;
      }
      return this.sourceOf(event) === agent;
    };
    return this.subscribe(typeOrHandler, (event) => {
      if (matches(event)) handler!(event);
    });
  }

  private channelFor(agentId: string): AgentChannel {
    let channel = this.perAgent.get(agentId);
    if (channel === undefined) {
      channel = new AgentChannel(agentId);
      this.perAgent.set(agentId, channel);
    }
    return channel;
  }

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
  onAgent(
    agent: AgentContext,
    typeOrClass: string | Event2Class<any, any>,
    handler: (event: any) => void,
  ): IDisposable {
    if (this.agents.get(agent.agentId) !== agent) {
      throw new Error(
        `Agent ${agent.agentId}:${String(agent.generation)} is not the active lifecycle context`,
      );
    }
    const type = typeof typeOrClass === 'string' ? typeOrClass : typeOrClass.type;
    return this.subscribe(type, (event) => {
      if (this.agents.get(agent.agentId) === agent && event.agentId === agent.agentId) {
        handler(event);
      }
    });
  }

  listenerCounts(): {
    all: number;
    perType: Record<string, number>;
    perAgent: Record<string, number>;
  } {
    const perType: Record<string, number> = {};
    for (const [type, emitter] of this.perType) {
      perType[type] = emitter.listenerCount;
    }
    const perAgent: Record<string, number> = {};
    for (const [agentId, channel] of this.perAgent) {
      perAgent[agentId] = channel.all.listenerCount;
    }
    return { all: this.allEmitter.listenerCount, perType, perAgent };
  }

  subscribe(handler: (event: BusEvent) => void): IDisposable;
  subscribe<P, E extends Event2<P>>(
    cls: Event2Class<P, E>,
    handler: (event: E) => void,
  ): IDisposable;
  subscribe<T extends LoopEmitted['type']>(
    type: T,
    handler: (event: AgentLoopBusEvent<T>) => void,
  ): IDisposable;
  subscribe(type: string, handler: (event: BusEvent) => void): IDisposable;
  subscribe(
    typeOrHandler: string | Event2Class<any, any> | ((event: BusEvent) => void),
    handler?: (event: any) => void,
  ): IDisposable {
    if (typeof typeOrHandler === 'function' && !('type' in typeOrHandler)) {
      return this.allEmitter.event(typeOrHandler as (event: BusEvent) => void);
    }
    const type = typeof typeOrHandler === 'string' ? typeOrHandler : typeOrHandler.type;
    let emitter = this.perType.get(type);
    if (emitter === undefined) {
      emitter = this._register(new Emitter<BusEvent>(type));
      this.perType.set(type, emitter);
    }
    return emitter.event(handler!);
  }
}

export class AgentEventBusView extends Service implements IEventBus {
  declare readonly _serviceBrand: undefined;
  private readonly agent: AgentContext;

  constructor(
    @ISessionEventBus private readonly bus: ISessionEventBus,
    @IAgentScopeContext scope: IAgentScopeContext,
  ) {
    super();
    this.agent = scope.agentContext;
  }

  activateAgent(agent: AgentContext): void {
    this.bus.activateAgent(agent);
  }

  deactivateAgent(agent: AgentContext): void {
    this.bus.deactivateAgent(agent);
  }

  publish(event: AgentLoopBusEvent, agent?: AgentContext): void;
  publish(event: BusEvent, agent?: AgentContext): void;
  publish(event: BusEvent, agent: AgentContext = this.agent): void {
    if (agent !== this.agent) throw new Error('Agent event bus view received a foreign context');
    this.bus.publish(event, this.agent);
  }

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
  onAgent(
    agent: AgentContext,
    typeOrClass: string | Event2Class<any, any>,
    handler: (event: any) => void,
  ): IDisposable {
    if (agent !== this.agent) throw new Error('Agent event bus view received a foreign context');
    return this.bus.onAgent(agent, typeOrClass as string, handler);
  }

  subscribe(handler: (event: BusEvent) => void): IDisposable;
  subscribe<P, E extends Event2<P>>(
    cls: Event2Class<P, E>,
    handler: (event: E) => void,
  ): IDisposable;
  subscribe<T extends LoopEmitted['type']>(
    type: T,
    handler: (event: AgentLoopBusEvent<T>) => void,
  ): IDisposable;
  subscribe(type: string, handler: (event: BusEvent) => void): IDisposable;
  subscribe(
    typeOrHandler: string | Event2Class<any, any> | ((event: BusEvent) => void),
    handler?: (event: any) => void,
  ): IDisposable {
    if ((this.bus as unknown) === undefined) return { dispose: () => {} };
    const matches = (event: BusEvent): boolean => {
      if (isAgentDomainEvent(event)) {
        return this.bus.isAgentActive(this.agent) && event.agentId === this.agent.agentId;
      }
      return this.bus.sourceOf(event) === this.agent;
    };
    if (typeof typeOrHandler === 'function' && !('type' in typeOrHandler)) {
      return this.bus.subscribeAgent(this.agent, typeOrHandler as (event: BusEvent) => void);
    }
    const type = typeof typeOrHandler === 'string' ? typeOrHandler : typeOrHandler.type;
    return this.bus.subscribe(type, (event) => {
      if (matches(event)) handler!(event);
    });
  }
}
