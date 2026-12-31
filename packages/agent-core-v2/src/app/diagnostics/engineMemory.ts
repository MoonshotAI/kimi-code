import { randomInt } from 'node:crypto';

import { DisposableStore, type IDisposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { ISessionEventBus } from '#/app/event/eventBus';
import type { ISessionManager } from '#/app/sessionManager/sessionManager';
import { SubagentCancelled, SubagentCompleted, SubagentFailed, SubagentStarted } from '#/features/subagent/session/mirrorAgentRun';
import { SubagentSuspended } from '#/features/swarm/session/sessionSwarmService';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { AgentClosed } from '#/session/agentLifecycle/agentLifecycleEvents';
import { IWireService } from '#/wire/wire';

const LARGEST_AGENTS_PER_SESSION = 8;

interface AgentSample {
  readonly generation: number;
  readonly wire: WeakRef<IWireService>;
  readonly output: WeakRef<IAgentTaskOutputService>;
  state: 'active' | 'retired' | 'closing';
}

interface SessionSample {
  readonly slot: number;
  readonly log: Pick<ILogService, 'info'>;
  readonly agents: Map<string, AgentSample>;
  readonly subscriptions: DisposableStore;
}

export interface EngineMemoryAgent {
  agentId: string;
  state: 'active' | 'retired' | 'readOnly' | 'closing';
  wireRecords: number;
  wireBytes: number;
}

export interface EngineMemorySession {
  log: Pick<ILogService, 'info'>;
  scopes: number;
  subagentScopes: number;
  wireRecords: number;
  wireBytes: number;
  agents: EngineMemoryAgent[];
}

export interface EngineMemorySample {
  sessions: number;
  activeScopes: number;
  retiredScopes: number;
  readOnlyScopes: number;
  closingScopes: number;
  subagentScopes: number;
  wireRecords: number;
  wireBytes: number;
  outputBodies: number;
  outputHandles: number;
  outputWriters: number;
  outputReaders: number;
  outputQueues: number;
  unavailable: number;
  largest: { slot: number; wireRecords: number; wireBytes: number; scopes: number }[];
  details: EngineMemorySession[];
}

function watchSession(handle: ISessionScopeHandle): SessionSample {
  const lifecycle = handle.accessor.get(IAgentLifecycleService);
  const bus = handle.accessor.get(ISessionEventBus);
  const agents = new Map<string, AgentSample>();
  const subscriptions = new DisposableStore();
  const add = (agentId: string, generation: number, agent: IAgentScopeHandle) => {
    agents.set(agentId, {
      generation,
      wire: new WeakRef(agent.accessor.get(IWireService)),
      output: new WeakRef(agent.accessor.get(IAgentTaskOutputService)),
      state: 'active',
    });
  };
  const retire = ({ subagentId }: { subagentId: string }) => {
    const agent = agents.get(subagentId);
    if (agent?.state === 'active') agent.state = 'retired';
  };
  const revive = ({ subagentId }: { subagentId: string }) => {
    const agent = agents.get(subagentId);
    if (agent?.state === 'retired') agent.state = 'active';
  };
  try {
    for (const context of lifecycle.list()) {
      const agent = lifecycle.handleOf(context.agentId);
      if (agent) add(context.agentId, context.generation, agent);
    }
    subscriptions.add(lifecycle.onDidCreateScope(({ context, handle: agent }) => {
      add(context.agentId, context.generation, agent);
    }));
    subscriptions.add(lifecycle.registerClosingHook(({ agentId, generation }) => {
      const agent = agents.get(agentId);
      if (agent?.generation === generation) agent.state = 'closing';
    }));
    subscriptions.add(bus.subscribe(AgentClosed, (event) => {
      const source = bus.sourceOf(event);
      if (source !== undefined && agents.get(source.agentId)?.generation === source.generation) agents.delete(source.agentId);
    }));
    subscriptions.add(bus.subscribe(SubagentCompleted, retire));
    subscriptions.add(bus.subscribe(SubagentFailed, retire));
    subscriptions.add(bus.subscribe(SubagentCancelled, retire));
    subscriptions.add(bus.subscribe(SubagentStarted, revive));
    subscriptions.add(bus.subscribe(SubagentSuspended, revive));
    return { slot: randomInt(2 ** 32), log: handle.accessor.get(ILogService), agents, subscriptions };
  } catch (error) {
    subscriptions.dispose();
    throw error;
  }
}

export class EngineMemory implements IDisposable {
  private readonly sessions = new Map<string, SessionSample>();
  private readonly subscriptions = new DisposableStore();

  constructor(manager: Pick<ISessionManager, 'list' | 'onDidCreateSession' | 'onDidCloseSession' | 'onDidArchiveSession'>) {
    const remove = (id: string) => {
      this.sessions.get(id)?.subscriptions.dispose();
      this.sessions.delete(id);
    };
    const add = (handle: ISessionScopeHandle) => {
      remove(handle.id);
      this.sessions.set(handle.id, watchSession(handle));
    };
    if (manager.onDidCreateSession) this.subscriptions.add(manager.onDidCreateSession(({ handle }) => add(handle)));
    if (manager.onDidCloseSession) this.subscriptions.add(manager.onDidCloseSession(({ sessionId }) => remove(sessionId)));
    if (manager.onDidArchiveSession) this.subscriptions.add(manager.onDidArchiveSession(({ sessionId }) => remove(sessionId)));
    try {
      for (const handle of manager.list()) add(handle);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  snapshot(): EngineMemorySample {
    const totals: EngineMemorySample = {
      sessions: this.sessions.size, activeScopes: 0, retiredScopes: 0, readOnlyScopes: 0, closingScopes: 0,
      subagentScopes: 0, wireRecords: 0, wireBytes: 0, outputBodies: 0, outputHandles: 0, outputWriters: 0,
      outputReaders: 0, outputQueues: 0, unavailable: 0, largest: [], details: [],
    };
    for (const { slot, log, agents } of this.sessions.values()) {
      const detail: EngineMemorySession = { log, scopes: agents.size, subagentScopes: 0, wireRecords: 0, wireBytes: 0, agents: [] };
      for (const [agentId, agent] of agents) {
        if (agentId !== MAIN_AGENT_ID) detail.subagentScopes++;
        try {
          const wire = agent.wire.deref();
          const state: EngineMemoryAgent['state'] = agent.state !== 'closing' && wire?.readOnly ? 'readOnly' : agent.state;
          if (state === 'closing') totals.closingScopes++;
          else if (state === 'readOnly') totals.readOnlyScopes++;
          else if (state === 'retired') totals.retiredScopes++;
          else totals.activeScopes++;
          if (wire) {
            const sample = { agentId, state, wireRecords: wire.lineCount(), wireBytes: wire.journalBytes?.() ?? 0 };
            detail.wireRecords += sample.wireRecords;
            detail.wireBytes += sample.wireBytes;
            detail.agents.push(sample);
          } else totals.unavailable++;
        } catch {
          totals.unavailable++;
        }
        try {
          const output = agent.output.deref()?.memoryStats?.();
          if (output) {
            totals.outputBodies += output.bodies;
            totals.outputHandles += output.handles;
            totals.outputWriters += output.writers;
            totals.outputReaders += output.readers;
            totals.outputQueues += output.queues;
          } else totals.unavailable++;
        } catch {
          totals.unavailable++;
        }
      }
      detail.agents.sort((a, b) => b.wireBytes - a.wireBytes || b.wireRecords - a.wireRecords);
      detail.agents.length = Math.min(detail.agents.length, LARGEST_AGENTS_PER_SESSION);
      totals.subagentScopes += detail.subagentScopes;
      totals.wireRecords += detail.wireRecords;
      totals.wireBytes += detail.wireBytes;
      totals.details.push(detail);
      totals.largest.push({ slot, wireRecords: detail.wireRecords, wireBytes: detail.wireBytes, scopes: agents.size });
      totals.largest.sort((a, b) => b.wireRecords - a.wireRecords);
      if (totals.largest.length > 5) totals.largest.pop();
    }
    return totals;
  }

  dispose(): void {
    this.subscriptions.dispose();
    for (const session of this.sessions.values()) session.subscriptions.dispose();
    this.sessions.clear();
  }
}
