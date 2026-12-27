import { expect, it } from 'vitest';
import { Emitter } from '#/_base/event';
import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { EngineMemory } from '#/app/diagnostics/engineMemory';
import { ISessionEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { SubagentCompleted, SubagentStarted } from '#/features/subagent/session/mirrorAgentRun';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { IAgentLifecycleService, type AgentScopeCreatedEvent } from '#/session/agentLifecycle/agentLifecycle';
import { IWireService } from '#/wire/wire';

it('counts only the current agent generation and detaches its listeners when a session leaves', () => {
  const create = new Emitter<AgentScopeCreatedEvent>();
  const closing = new Emitter<AgentContext>();
  const closed = new Emitter<AgentContext>();
  const sessionClosed = new Emitter<{ sessionId: string }>();
  const bus = new EventBusService();
  const lifecycle = { list: () => [], onDidCreateScope: create.event, onWillClose: closing.event, onDidClose: closed.event };
  const services = new Map<unknown, unknown>([[ISessionEventBus, bus], [IAgentLifecycleService, lifecycle]]);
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
    bus.publish(new SubagentCompleted({ subagentId: a.agentId, resultSummary: 'private-body' }));
    expect(memory.snapshot()).toMatchObject({ retiredScopes: 1, activeScopes: 0, wireRecords: 10,
      outputHandles: 1, outputWriters: 1, outputReaders: 2 });
    bus.publish(new SubagentStarted({ subagentId: a.agentId }));
    expect(memory.snapshot().activeScopes).toBe(1);
    closing.fire(a);
    expect(memory.snapshot().closingScopes).toBe(1);
    join(2, true);
    closed.fire(a);
    expect(memory.snapshot()).toMatchObject({ readOnlyScopes: 1, wireRecords: 20, closingScopes: 0,
      largest: [{ slot: expect.any(Number), wireRecords: 20, scopes: 1 }] });
    sessionClosed.fire({ sessionId: session.id });
    expect(memory.snapshot()).toMatchObject({ sessions: 0, wireRecords: 0, largest: [] });
    expect([create.listenerCount, closing.listenerCount, closed.listenerCount]).toEqual([0, 0, 0]);
    memory.dispose();
    expect(sessionClosed.listenerCount).toBe(0);
  } finally {
    memory.dispose();
    bus.dispose();
    create.dispose();
    closing.dispose();
    closed.dispose();
    sessionClosed.dispose();
  }
});
