import type { InjectionKey } from 'vue';
import type { AgentMember, ChatTurn } from '../../core/client/types';

// View data only. A scoped provider is installed by the renderer fixture, never by the daemon.
export interface AgentNote {
  id: string;
  agentId: string;
  direction: 'relay' | 'reply' | 'direct' | 'answer';
  text: string;
  summary?: string;
}
export interface AgentMessages {
  sessionId: string;
  members: ReadonlyMap<string, AgentMember>;
  notes: ReadonlyMap<string, AgentNote>;
  drafts: Map<string, string>;
  send: (agentId: string, text: string) => boolean;
}
export const AgentMessagesKey: InjectionKey<AgentMessages> = Symbol('agent-messages');

export function canMessage(member: AgentMember): boolean {
  return member.kind === 'subagent' && member.status === 'running' && member.phase === 'working';
}

export function shortSummary(text: string, max = 28): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const first = flat.split(/(?<=[。！？!?])\s*/)[0] ?? flat;
  const clause = first.length >= 8 && first.length <= max + 2 ? first : flat;
  return clause.length > max ? `${clause.slice(0, max)}…` : clause;
}
