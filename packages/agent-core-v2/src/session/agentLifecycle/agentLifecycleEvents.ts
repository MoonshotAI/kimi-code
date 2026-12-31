/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { Event2 } from '#/app/event/event2';

export type AgentOpenSource = 'startup' | 'resume' | 'fork' | 'subagent';

export type AgentCloseReason = 'remove' | 'session_close' | 'evicted' | 'open_failed';

export interface AgentOpeningPayload {
  readonly agentId: string;
  readonly source: AgentOpenSource;
  readonly reopened: boolean;
  readonly parentAgentId?: string;
  readonly forkedFrom?: string;
  readonly profile?: string;
}

export class AgentOpening extends Event2<AgentOpeningPayload> {
  static override readonly type = 'agent.opening';
  static override readonly observable = true;
}
export interface AgentOpening extends AgentOpeningPayload {}

export type AgentOpenedPayload = AgentOpeningPayload;

export class AgentOpened extends Event2<AgentOpenedPayload> {
  static override readonly type = 'agent.opened';
  static override readonly observable = true;
}
export interface AgentOpened extends AgentOpenedPayload {}

export interface AgentClosingPayload {
  readonly agentId: string;
  readonly reason: AgentCloseReason;
}

export class AgentClosing extends Event2<AgentClosingPayload> {
  static override readonly type = 'agent.closing';
  static override readonly observable = true;
}
export interface AgentClosing extends AgentClosingPayload {}

export type AgentClosedPayload = AgentClosingPayload;

export class AgentClosed extends Event2<AgentClosedPayload> {
  static override readonly type = 'agent.closed';
  static override readonly observable = true;
}
export interface AgentClosed extends AgentClosedPayload {}
