import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppAgentState, AppAgentUsage, AppSessionMcpServer, AppTodoItem } from '../../core/api';
import { clientPinia } from './pinia';

const NO_TODOS: readonly AppTodoItem[] = Object.freeze([]);
const NO_MCP_SERVERS: readonly AppSessionMcpServer[] = Object.freeze([]);

function withLatestSettings(applied: AppAgentState | undefined, next: AppAgentState): AppAgentState {
  if (applied?.profileRevision === undefined || next.profileRevision === undefined) return next;
  if (next.profileRevision >= applied.profileRevision) return next;
  return { ...applied, status: next.status, compacting: next.compacting, compactingStartedAt: next.compactingStartedAt };
}

interface AgentEntry {
  state?: AppAgentState;
  usage?: AppAgentUsage;
  todos?: readonly AppTodoItem[];
  mcpServers?: readonly AppSessionMcpServer[];
}

export const useAgentStatesStore = defineStore('kimi.agentStates', () => {
  const bySession = ref<Record<string, Record<string, AgentEntry>>>({});

  function entryFor(sessionId: string, agentId: string): AgentEntry {
    const agents = (bySession.value[sessionId] ??= {});
    return (agents[agentId] ??= {});
  }

  function stateOf(sessionId: string, agentId: string): AppAgentState | undefined {
    return bySession.value[sessionId]?.[agentId]?.state;
  }

  function running(sessionId: string, agentId: string): boolean {
    return stateOf(sessionId, agentId)?.status === 'running';
  }

  function usageOf(sessionId: string, agentId: string): AppAgentUsage | undefined {
    return bySession.value[sessionId]?.[agentId]?.usage;
  }

  function todosOf(sessionId: string, agentId: string): readonly AppTodoItem[] {
    return bySession.value[sessionId]?.[agentId]?.todos ?? NO_TODOS;
  }

  function mcpServersOf(sessionId: string, agentId: string): readonly AppSessionMcpServer[] {
    return bySession.value[sessionId]?.[agentId]?.mcpServers ?? NO_MCP_SERVERS;
  }

  function setState(sessionId: string, agentId: string, state: AppAgentState): AppAgentState {
    const entry = entryFor(sessionId, agentId);
    entry.state = withLatestSettings(entry.state, state);
    return entry.state;
  }

  function applySettings(sessionId: string, agentId: string, state: AppAgentState): void {
    const entry = entryFor(sessionId, agentId);
    const current = entry.state;
    const settings = withLatestSettings(current, state);
    entry.state = current === undefined
      ? settings
      : { ...settings, status: current.status, compacting: current.compacting, compactingStartedAt: current.compactingStartedAt };
  }

  function forgetProfileRevisions(servedBy: (sessionId: string) => boolean): void {
    for (const [sessionId, agents] of Object.entries(bySession.value)) {
      if (!servedBy(sessionId)) continue;
      for (const entry of Object.values(agents)) {
        if (entry.state?.profileRevision === undefined) continue;
        const { profileRevision: _forgotten, ...state } = entry.state;
        entry.state = state;
      }
    }
  }

  function setUsage(sessionId: string, agentId: string, usage: AppAgentUsage): void {
    entryFor(sessionId, agentId).usage = usage;
  }

  function setTodos(sessionId: string, agentId: string, todos: readonly AppTodoItem[]): void {
    entryFor(sessionId, agentId).todos = todos;
  }

  function setMcpServers(sessionId: string, agentId: string, servers: readonly AppSessionMcpServer[]): void {
    entryFor(sessionId, agentId).mcpServers = servers;
  }

  function $resetSession(sessionId: string): void {
    if (bySession.value[sessionId] === undefined) return;
    const { [sessionId]: _removed, ...rest } = bySession.value;
    bySession.value = rest;
  }

  function forgetAgent(sessionId: string, agentId: string): void {
    const agents = bySession.value[sessionId];
    if (agents?.[agentId] === undefined) return;
    const { [agentId]: _removed, ...rest } = agents;
    bySession.value = { ...bySession.value, [sessionId]: rest };
  }

  function resetAgentStates(): void {
    bySession.value = {};
  }

  return {
    bySession,
    stateOf,
    running,
    usageOf,
    todosOf,
    mcpServersOf,
    setState,
    applySettings,
    forgetProfileRevisions,
    setUsage,
    setTodos,
    setMcpServers,
    $resetSession,
    forgetAgent,
    resetAgentStates,
  };
});

export function agentStatesStore() {
  return useAgentStatesStore(clientPinia);
}
