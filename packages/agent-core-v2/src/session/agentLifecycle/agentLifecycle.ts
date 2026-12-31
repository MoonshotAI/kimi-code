import type { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { Event, IWaitUntil } from '#/_base/event';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type { BindAgentInput, ProfileBindingSnapshot } from '#/features/agentProfile/agent/profile';
import type { AgentMeta } from '#/session/sessionMetadata/sessionMetadata';
import type { Loop } from '@moonshot-ai/core/loop/index';
import type { ToolDescription as Tool } from '@moonshot-ai/core/llm/message';

import type { AgentCloseReason, AgentOpenSource } from './agentLifecycleEvents';

export interface AgentScopeCreatedEvent {
  readonly context: AgentContext;
  readonly handle: IAgentScopeHandle;
  readonly meta?: AgentMeta;
}

export interface AgentOpeningHookEvent extends IWaitUntil {
  readonly agentId: string;
  readonly meta: AgentMeta;
  readonly source: AgentOpenSource;
  readonly reopened: boolean;
  contributeSeed<T>(id: ServiceIdentifier<T>, value: T | SyncDescriptor<T>): void;
}

export interface AgentOpenedEvent {
  readonly context: AgentContext;
  readonly handle: IAgentScopeHandle;
  readonly loop: Loop;
  readonly meta: AgentMeta;
  readonly source: AgentOpenSource;
  readonly reopened: boolean;
}

export interface AgentClosingHookEvent extends AgentContext, IWaitUntil {
  readonly context: AgentContext;
  readonly handle?: IAgentScopeHandle;
  readonly loop?: Loop;
  readonly reason: AgentCloseReason;
}

export interface AgentClosedEvent extends AgentContext {
  readonly context: AgentContext;
  readonly reason: AgentCloseReason;
}

export const MAIN_AGENT_ID = 'main';

export interface CreateAgentOptions {
  readonly agentId?: string;
  readonly binding?: BindAgentInput;
  readonly initialProfile?: ProfileBindingSnapshot;
  readonly initialTools?: readonly Tool[];
  readonly environmentId?: string;
  readonly environmentCwd?: string;
  readonly forkedFrom?: string;
  readonly labels?: Readonly<Record<string, string>>;
}

export interface ForkAgentOptions {
  readonly agentId?: string;
  readonly binding?: Partial<BindAgentInput>;
  readonly labels?: Readonly<Record<string, string>>;
}

export interface RemoveAgentOptions {
  readonly reason?: Exclude<AgentCloseReason, 'open_failed'>;
}

export interface AgentListFilter {
  readonly prefix?: string;
}

export interface IAgentLifecycleService {
  readonly _serviceBrand: undefined;

  readonly onAgentOpening: Event<AgentOpeningHookEvent>;
  readonly onDidCreate: Event<AgentContext>;
  readonly onDidCreateScope: Event<AgentScopeCreatedEvent>;
  readonly onAgentOpened: Event<AgentOpenedEvent>;
  readonly onAgentClosing: Event<AgentClosingHookEvent>;
  readonly onAgentClosed: Event<AgentClosedEvent>;

  create(opts?: CreateAgentOptions): Promise<AgentContext>;

  fork(source: AgentContext, opts?: ForkAgentOptions): Promise<AgentContext>;

  get(agentId: string): AgentContext | undefined;
  list(filter?: AgentListFilter): readonly AgentContext[];
  remove(agent: AgentContext, opts?: RemoveAgentOptions): Promise<void>;
  removeById?(agentId: string, opts?: RemoveAgentOptions): Promise<void>;

  handleOf(agentId: string): IAgentScopeHandle | undefined;
  whenCreateSettled?(agentId?: string): Promise<void>;

  adopt(handle: IAgentScopeHandle): AgentContext;
}

export const IAgentLifecycleService: ServiceIdentifier<IAgentLifecycleService> =
  createDecorator<IAgentLifecycleService>('agentLifecycleService');
