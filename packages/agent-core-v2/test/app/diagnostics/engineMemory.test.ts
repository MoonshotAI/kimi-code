import { expect, it } from 'vitest';
import { Emitter } from '#/_base/event';
import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { EngineMemory } from '#/app/diagnostics/engineMemory';
import { ISessionEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { AgentClosed } from '#/session/agentLifecycle/agentLifecycleEvents';
import { ISessionSubagentService, type AgentRunStateChange } from '#/features/subagent/session/subagent';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { IAgentLifecycleService, type AgentScopeCreatedEvent } from '#/session/agentLifecycle/agentLifecycle';
import { IWireService } from '#/wire/wire';

it('counts only the current agent generation and detaches its listeners when a session leaves', () => {
  const create = new Emitter<AgentScopeCreatedEvent>();
  const closing = new Emitter<AgentContext>();
  const sessionClosed = new Emitter<{ sessionId: string }>();
  const bus = new EventBusService();
  const runState = new Emitter<AgentRunStateChange>();
  const lifecycle = { list: () => [], onDidCreateScope: create.event, registerClosingHook: closing.event };
  const services = new Map<unknown, unknown>([[ISessionEventBus, bus], [IAgentLifecycleService, lifecycle], [ISessionSubagentService, { onDidChangeAgentRunState: runState.event }]]);
  const session = { id: 'private-session', accessor: { get: (id: unknown) => services.get(id) } } as ISessionScopeHandle;
  const manager = { list: () => [session], onDidCloseSession: sessionClosed.event };
  const memory = new EngineMemory(manager);
  const join = (generation: number, readOnly: boolean) => {
    const context = { agentId: 'private-agent', generation } as AgentContext;
    const sources = new Map<unknown, unknown>([
      [IWireService, { readOnly, lineCount: () => generation * 10 }],
      [IAgentTaskOutputService, { memoryStats: () => ({ bodies: 1, handles: 1, writers: 1, readers: 2, queues: 0 }) }],
    ]);
    const handle = { accessor: { get: (id: unknown) => sources.get(id) } } as IAgentScopeHandle;
    create.fire({ context, handle });
    return context;
  };
  try {
    const a = join(1, false);
    runState.fire({ agentId: a.agentId, state: 'settled', outcome: 'completed' });
    expect(memory.snapshot()).toMatchObject({ retiredScopes: 1, activeScopes: 0, wireRecords: 10,
      outputHandles: 1, outputWriters: 1, outputReaders: 2 });
    runState.fire({ agentId: a.agentId, state: 'started' });
    expect(memory.snapshot().activeScopes).toBe(1);
    closing.fire(a);
    expect(memory.snapshot().closingScopes).toBe(1);
    join(2, true);
    bus.publish(new AgentClosed({ agentId: a.agentId, reason: 'remove' }), a);
    expect(memory.snapshot()).toMatchObject({ readOnlyScopes: 1, wireRecords: 20, closingScopes: 0,
      largest: [{ slot: expect.any(Number), wireRecords: 20, scopes: 1 }] });
    sessionClosed.fire({ sessionId: session.id });
    expect(memory.snapshot()).toMatchObject({ sessions: 0, wireRecords: 0, largest: [] });
    expect([create.listenerCount, closing.listenerCount]).toEqual([0, 0]);
    memory.dispose();
    expect(sessionClosed.listenerCount).toBe(0);
  } finally {
    memory.dispose();
    bus.dispose();
    create.dispose();
    closing.dispose();
    sessionClosed.dispose();
    runState.dispose();
  }
});

it('lists the agents of each session by the size of their journals', () => {
  const create = new Emitter<AgentScopeCreatedEvent>();
  const bus = new EventBusService();
  const log = { info: () => {} };
  const runState = new Emitter<AgentRunStateChange>();
  const lifecycle = { list: () => [], onDidCreateScope: create.event, registerClosingHook: () => ({ dispose: () => {} }) };
  const services = new Map<unknown, unknown>([[ISessionEventBus, bus], [IAgentLifecycleService, lifecycle], [ILogService, log], [ISessionSubagentService, { onDidChangeAgentRunState: runState.event }]]);
  const session = { id: 'private-session', accessor: { get: (id: unknown) => services.get(id) } } as ISessionScopeHandle;
  const memory = new EngineMemory({ list: () => [session] });
  const join = (agentId: string, wireRecords: number, wireBytes: number | undefined, readOnly = false) => {
    const sources = new Map<unknown, unknown>([
      [IWireService, { readOnly, lineCount: () => wireRecords, journalBytes: () => wireBytes }],
      [IAgentTaskOutputService, { memoryStats: () => ({ bodies: 0, handles: 0, writers: 0, readers: 0, queues: 0 }) }],
    ]);
    create.fire({
      context: { agentId, generation: 1 } as AgentContext,
      handle: { accessor: { get: (id: unknown) => sources.get(id) } } as IAgentScopeHandle,
    });
  };
  try {
    join('main', 40, 4_000);
    join('agent-small', 5, 500);
    join('agent-large', 30, 9_000);
    join('agent-unsized', 7, undefined, true);
    for (let i = 0; i < 6; i++) join(`agent-${i}`, 1, 100 + i);
    runState.fire({ agentId: 'agent-large', state: 'settled', outcome: 'completed' });
    const sample = memory.snapshot();
    expect(sample).toMatchObject({ subagentScopes: 9, wireRecords: 88, wireBytes: 14_115,
      largest: [{ wireRecords: 88, wireBytes: 14_115, scopes: 10 }] });
    expect(sample.details).toEqual([{
      log, scopes: 10, subagentScopes: 9, wireRecords: 88, wireBytes: 14_115,
      agents: [
        { agentId: 'agent-large', state: 'retired', wireRecords: 30, wireBytes: 9_000 },
        { agentId: 'main', state: 'active', wireRecords: 40, wireBytes: 4_000 },
        { agentId: 'agent-small', state: 'active', wireRecords: 5, wireBytes: 500 },
        ...[5, 4, 3, 2, 1].map(i => ({ agentId: `agent-${i}`, state: 'active', wireRecords: 1, wireBytes: 100 + i })),
      ],
    }]);
  } finally {
    memory.dispose();
    bus.dispose();
    create.dispose();
    runState.dispose();
  }
});
