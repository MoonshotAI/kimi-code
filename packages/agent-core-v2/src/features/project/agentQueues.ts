import type { UserMessage } from '@moonshot-ai/core/llm/message';

import type { PendingProjectMessage, PersistedQueuedPrompt } from './projectTypes';

export interface QueuedAgentInput {
  readonly id: string;
  readonly createdAt: number;
  /** The entry handed to the agent's loop. */
  readonly entry: UserMessage;
  /** Set for a message between the coordinator and a thread; unset for a user prompt. */
  readonly message?: PendingProjectMessage;
  /** Already handed to the running turn; stored until that turn has taken it, but no longer waiting. */
  readonly steered?: boolean;
}

/**
 * What each agent of a project session has accepted but not started yet, in delivery order.
 * It mirrors the inbox of a live agent and is the only copy for an agent that is not running.
 */
export class AgentQueues {
  private readonly byAgent = new Map<string, QueuedAgentInput[]>();

  of(agentId: string): readonly QueuedAgentInput[] {
    return this.byAgent.get(agentId) ?? [];
  }

  has(agentId: string, id: string): boolean {
    return this.of(agentId).some((item) => item.id === id);
  }

  find(id: string): readonly { readonly agentId: string; readonly item: QueuedAgentInput }[] {
    return [...this.byAgent].flatMap(([agentId, items]) =>
      items.filter((item) => item.id === id).map((item) => ({ agentId, item })),
    );
  }

  add(agentId: string, item: QueuedAgentInput): boolean {
    if (this.has(agentId, item.id)) return false;
    this.byAgent.set(agentId, [...this.of(agentId), item]);
    return true;
  }

  remove(agentId: string, ids: readonly string[]): boolean {
    const before = this.of(agentId);
    const after = before.filter((item) => !ids.includes(item.id));
    if (after.length === before.length) return false;
    if (after.length === 0) this.byAgent.delete(agentId);
    else this.byAgent.set(agentId, after);
    return true;
  }

  drop(agentId: string): boolean {
    return this.byAgent.delete(agentId);
  }

  /** Puts the items named in `ids` into that order; items that are not named keep their places. */
  reorder(agentId: string, ids: readonly string[]): boolean {
    const before = this.of(agentId);
    const named = before.filter((item) => ids.includes(item.id)).toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    const after = before.map((item) => (ids.includes(item.id) ? named.shift()! : item));
    if (after.every((item, index) => item === before[index])) return false;
    this.byAgent.set(agentId, after);
    return true;
  }

  /** Messages that wait for their receiver, oldest first; for one agent in delivery order. */
  messages(agentId?: string): readonly PendingProjectMessage[] {
    const lists = agentId === undefined ? [...this.byAgent.values()] : [this.of(agentId)];
    const messages = lists.flatMap((items) =>
      items.flatMap((item) => (item.steered === true ? [] : (item.message ?? []))),
    );
    return agentId === undefined ? messages.toSorted((a, b) => a.createdAt - b.createdAt) : messages;
  }

  allMessages(): PendingProjectMessage[] {
    return [...this.byAgent.values()].flatMap((items) => items.flatMap((item) => item.message ?? []));
  }

  prompts(): PersistedQueuedPrompt[] {
    return [...this.byAgent].flatMap(([agentId, items]) =>
      items
        .filter((item) => item.message === undefined)
        .map((item) => ({ agentId, promptId: item.id, createdAt: item.createdAt, prompt: item.entry })),
    );
  }

  order(): Record<string, string[]> {
    return Object.fromEntries([...this.byAgent].map(([agentId, items]) => [agentId, items.map((item) => item.id)]));
  }
}
