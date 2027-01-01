/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { Event2 } from '#/app/event/event2';

export type AgentOpenSource = 'startup' | 'resume' | 'fork' | 'subagent';

export type AgentCloseReason = 'remove' | 'session_close' | 'evicted' | 'open_failed';

export interface AgentOpenAttribution {
  readonly parentToolCallId?: string;
  readonly parentToolCallUuid?: string;
  readonly description?: string;
  readonly swarmIndex?: number;
  readonly runInBackground?: boolean;
}

export interface AgentOpenedPayload {
  readonly agentId: string;
  readonly source: AgentOpenSource;
  readonly reopened: boolean;
  readonly parentAgentId?: string;
  readonly forkedFrom?: string;
  readonly profile?: string;
  readonly parentToolCallId?: string;
  readonly parentToolCallUuid?: string;
  readonly description?: string;
  readonly swarmIndex?: number;
  readonly runInBackground?: boolean;
  readonly model?: string;
  readonly thinkingEffort?: string;
}

export class AgentOpened extends Event2<AgentOpenedPayload> {
  static override readonly type = 'agent.opened';
  static override readonly observable = true;
}
export interface AgentOpened extends AgentOpenedPayload {}

export interface AgentClosedPayload {
  readonly agentId: string;
  readonly reason: AgentCloseReason;
}

export class AgentClosed extends Event2<AgentClosedPayload> {
  static override readonly type = 'agent.closed';
  static override readonly observable = true;
}
export interface AgentClosed extends AgentClosedPayload {}
