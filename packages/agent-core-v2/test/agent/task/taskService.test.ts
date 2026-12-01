import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Readable, type Writable } from 'node:stream';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentConversationUndoParticipantRegistry } from '#/agent/contextMemory/conversationUndoParticipants';
import type { ContextMessage, TaskOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { renderNotificationXml } from '#/agent/task/notificationXml';
import { IAgentTaskService, type AgentTask, type AgentTaskInfo } from '#/agent/task/task';
import { TaskOutput } from '#/agent/task/taskOps';
import { AgentTaskService, taskNotificationDeliveryKey } from '#/agent/task/taskService';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { SubagentTask } from '#/agent/tools/agent/subagent-task';
import { ProcessTask } from '#/agent/tools/os/bash/process-task';
import { type WaitForInput } from '#/agent/tools/task/task-wait/task-wait';
import { WaitForTool } from '#/agent/tools/task/task-wait/taskWaitTool';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';
import { IFlagService } from '#/app/flag/flag';
import { ITaskService } from '#/app/task/task';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionProvider } from '#/features/reminder/types';
import { IHostClock } from '#/os/interface/hostClock';
import type { IHostProcess } from '#/os/interface/hostProcess';
import { IHostTimers } from '#/os/interface/hostTimers';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ISessionContext, makeSessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { EventDispatcherService } from '#/state/eventDispatcherService';
import { IWireService } from '#/wire/wire';
import { WireService } from '#/wire/wireService';

import { stubLog } from '../../_base/log/stubs';
import { stubFlag } from '../../app/flag/stubs';
import { stubGoal } from '../../features/goal/stubs';
import { createReminderStub } from '../../features/reminder/stubs';
import { executeTool } from '../../tools/fixtures/execute-tool';
import { stubAgentWire } from '../../wire/stubs';
import { stubContextMemory, type StubContextMemory } from '../contextMemory/stubs';
import { stubLoopWithHooks, type StubLoop } from '../loop/stubs';
import type { TaskServiceTestManager } from './stubs';

import { systemHostTimers } from '../../helpers/hostTimers';

function fakeProcessTask(): AgentTask {
  return {
    idPrefix: 'test',
    kind: 'process',
    description: 'fake process task',
    start: () => {},
    toInfo: (base) => ({ ...base, kind: 'process', command: 'echo', pid: 0, exitCode: null }),
  };
}

type RestoreHook = IEventDispatcher['hooks']['onDidRestore'];

const noopBlob: IAgentBlobService = {
  _serviceBrand: undefined,
  offloadParts: async (parts) => parts,
  loadParts: async (parts) => parts,
  isBlobRef: () => false,
};

function stubWireService(): IWireService {
  return stubAgentWire();
}

function registerAgentEventBus(
  ix: TestInstantiationService,
  disposables: DisposableStore,
): EventBusService {
  const eventBus = disposables.add(new EventBusService());
  ix.stub(ISessionEventBus, eventBus);
  ix.set(IEventBus, new SyncDescriptor(AgentEventBusView));
  eventBus.activateAgent(ix.get(IAgentScopeContext).agentContext);
  return eventBus;
}

describe('AgentTaskService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let eventBus: EventBusService;
  let injectionProviders: Map<string, ContextInjectionProvider>;

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    injectionProviders = new Map();
    ix.stub(ILogService, stubLog());
    ix.stub(IAgentConversationUndoParticipantRegistry, {
      register: () => toDisposable(() => {}),
      list: () => [],
    });
    ix.stub(IWireService, stubWireService());
    ix.stub(
      IAgentReminderService,
      createReminderStub({
        register: (name, provider) => {
          injectionProviders.set(name, provider as ContextInjectionProvider);
          return toDisposable(() => {
            injectionProviders.delete(name);
          });
        },
      }),
    );
    ix.stub(ITaskService, {
      run: () => {
        throw new Error('ITaskService.run is not used by this test');
      },
      defer: () => {
        throw new Error('ITaskService.defer is not used by this test');
      },
    });
    ix.stub(IAgentContextMemoryService, stubContextMemory());
    ix.stub(ITelemetryService, { track2: () => {} });
    ix.stub(IAgentToolRegistryService, {
      register: () => toDisposable(() => {}),
      resolve: () => undefined,
    });
    ix.stub(IFlagService, stubFlag());
    ix.stub(IAgentToolPolicyService, { isToolActive: () => false });
    ix.stub(IHostClock, { now: () => new Date() });
    ix.stub(IHostTimers, {
      setClampedTimeout: (callback: () => void, timeoutMs: number) =>
        setTimeout(callback, Math.min(timeoutMs, 2_147_483_647)),
      setTimeout: (callback: () => void, timeoutMs: number) => setTimeout(callback, timeoutMs),
      clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    });
    ix.stub(IAgentLoopService, stubLoopWithHooks());
    ix.stub(IConfigRegistry, { registerSection: () => {} });
    ix.stub(IConfigService, {
      get: (() => undefined) as IConfigService['get'],
    });
    ix.stub(
      ISessionContext,
      makeSessionContext({
        sessionId: 'test-session',
        workspaceId: 'test-ws',
        sessionDir: '/tmp/test-session',
        sessionScope: 'sessions/test-ws/test-session',
        cwd: '/tmp/test-session',
      }),
    );
    ix.stub(
      IAgentScopeContext,
      makeAgentScopeContext({
        agentId: 'main',
        agentScope: 'sessions/test-ws/test-session/agents/main',
      }),
    );
    eventBus = registerAgentEventBus(ix, disposables);
    ix.stub(IAtomicDocumentStore, {
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      list: async () => [],
    });
    ix.stub(IFileSystemStorageService, {
      read: async () => undefined,
      readStream: async function* () {},
      size: async () => undefined,
      write: async () => {},
      writeStream: async () => {},
      append: async () => {},
      list: async () => [],
      delete: async () => {},
      flush: async () => {},
      close: async () => {},
    });
    ix.stub(IAgentBlobService, noopBlob);
    ix.set(IAgentStateService, new AgentStateService());
    ix.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    ix.set(IAgentTaskService, new SyncDescriptor(AgentTaskService));
  });
  afterEach(() => disposables.dispose());

  it('registerTask / list / readOutput / stop', async () => {
    const svc = ix.get(IAgentTaskService);
    const id = svc.registerTask(fakeProcessTask());
    const listed = svc.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.taskId).toBe(id);
    expect(listed[0]?.kind).toBe('process');
    expect(await svc.readOutput(id)).toBe('');
    await svc.stop(id);
  });

  it('fires onDidChangeTask on registration, refresh and terminal state, and onDidAppendOutput per chunk', async () => {
    const svc = ix.get(IAgentTaskService);
    const changes: Array<{ taskId: string; status: string }> = [];
    const chunks: Array<{ taskId: string; offset: number; text: string }> = [];
    disposables.add(
      svc.onDidChangeTask((info) => {
        changes.push({ taskId: info.taskId, status: info.status });
      }),
    );
    disposables.add(svc.onDidAppendOutput((chunk) => chunks.push({ ...chunk })));

    const taskId = svc.registerTask(outputtingTask('first\nsecond\n'));
    expect(changes[0]).toEqual({ taskId, status: 'running' });

    svc.refresh(taskId);
    expect(changes.filter((change) => change.taskId === taskId)).toHaveLength(2);

    await svc.wait(taskId, 1000);

    expect(chunks).toEqual([
      { taskId, offset: 0, text: 'first\nsecond\n' },
    ]);
    expect(changes.at(-1)).toEqual({ taskId, status: 'completed' });
  });

  it('wait with a timeout beyond the timer ceiling does not resolve immediately', async () => {
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(fakeProcessTask());
    const waited = svc.wait(taskId, 10 * 365 * 24 * 3600 * 1000);
    const early = await Promise.race([
      waited.then(() => 'returned' as const),
      new Promise<'waiting'>((resolve) =>
        setTimeout(() => {
          resolve('waiting');
        }, 50),
      ),
    ]);
    expect(early).toBe('waiting');
    await svc.stop(taskId);
    await expect(waited).resolves.toMatchObject({ taskId });
  });

  function capturingWire(): { records: Record<string, unknown>[] } {
    const records: Record<string, unknown>[] = [];
    ix.stub(IWireService, {
      ...stubWireService(),
      appendRecord: (record: Record<string, unknown>) => {
        records.push(record);
      },
    } as IWireService);
    return { records };
  }

  function outputtingTask(output: string): AgentTask {
    return {
      ...fakeProcessTask(),
      start: async (sink) => {
        sink.appendOutput(output);
        await sink.settle({ status: 'completed' });
      },
    };
  }

  it('task.terminated dispatch carries the retained output tail as outputTail', async () => {
    const { records } = capturingWire();
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(outputtingTask('line one\nline two\n'));

    await svc.wait(taskId, 1000);

    const terminated = records.filter((record) => record['type'] === 'task.terminated');
    expect(terminated).toHaveLength(1);
    expect(terminated[0]).toMatchObject({
      info: { taskId, status: 'completed' },
      outputTail: 'line one\nline two\n',
    });
  });

  it('task.terminated outputTail is bounded to the last 4 KiB of retained output', async () => {
    const { records } = capturingWire();
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(outputtingTask('x'.repeat(8 * 1024)));

    await svc.wait(taskId, 1000);

    const terminated = records.find((record) => record['type'] === 'task.terminated');
    expect(terminated?.['outputTail']).toBe('x'.repeat(4 * 1024));
  });

  it('task.output publishes the incremental output chunk with the cumulative byte count', async () => {
    const { records } = capturingWire();
    const svc = ix.get(IAgentTaskService);
    const outputs: TaskOutput[] = [];
    disposables.add(
      eventBus.subscribe(TaskOutput, (event) => {
        outputs.push(event);
      }),
    );
    const taskId = svc.registerTask(outputtingTask('line one\n'));

    await svc.wait(taskId, 1000);

    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({
      taskId,
      chunk: 'line one\n',
      outputSizeBytes: 9,
    });
    expect(records.filter((record) => record['type'] === 'task.output')).toEqual([]);
  });

  it('does not detach a task registered as non-detachable', async () => {
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(fakeProcessTask(), { detached: false, detachable: false });

    expect(svc.detach(taskId)?.detached).toBe(false);
    expect(svc.getTask(taskId)?.detached).toBe(false);
  });

  it('task.output is not published for foreground tasks', async () => {
    const svc = ix.get(IAgentTaskService);
    const outputs: TaskOutput[] = [];
    disposables.add(
      eventBus.subscribe(TaskOutput, (event) => {
        outputs.push(event);
      }),
    );
    const taskId = svc.registerTask(outputtingTask('foreground line\n'), { detached: false });

    await svc.wait(taskId, 1000);

    expect(outputs).toEqual([]);
  });

  it('task.terminated dispatch omits outputTail when the task produced no output', async () => {
    const { records } = capturingWire();
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask({
      ...fakeProcessTask(),
      start: async (sink) => {
        await sink.settle({ status: 'completed' });
      },
    });

    await svc.wait(taskId, 1000);

    const terminated = records.find((record) => record['type'] === 'task.terminated');
    expect(terminated?.['outputTail']).toBeUndefined();
  });

  function stubLoop(): StubLoop {
    return ix.get(IAgentLoopService) as unknown as StubLoop;
  }

  async function waitForCondition(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }

  it('enqueues a terminal notification for a finished detached task, but not when suppression arms mid-build', async () => {
    let armOnRead = false;
    let svc!: IAgentTaskService;
    ix.stub(IFileSystemStorageService, {
      read: async () => undefined,
      readStream: async function* () {},
      size: async () => {
        if (armOnRead) await svc.suppressAllTerminalNotifications();
        return undefined;
      },
      write: async () => {},
      writeStream: async () => {},
      append: async () => {},
      list: async () => [],
      delete: async () => {},
      flush: async () => {},
    });
    svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(outputtingTask('done\n'));

    await svc.wait(taskId, 1000);
    const loop = stubLoop();
    await waitForCondition(() => loop.snapshot().hasPendingRequests);
    expect(loop.snapshot().hasPendingRequests).toBe(true);

    loop.drainNextBatch({ append: () => {} });
    armOnRead = true;
    const second = svc.registerTask(outputtingTask('done\n'));
    await svc.wait(second, 1000);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(loop.snapshot().hasPendingRequests).toBe(false);
  });

  it('markTasksDeliveredViaWait suppresses the automatic terminal notification', async () => {
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(outputtingTask('done\n'));
    svc.markTasksDeliveredViaWait([{ taskId, status: 'completed' }]);

    await svc.wait(taskId, 1000);
    const loop = stubLoop();
    await waitForCondition(() => loop.snapshot().hasPendingRequests);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(loop.snapshot().hasPendingRequests).toBe(false);
    expect(loop.launches).toEqual([]);

    const deliveryKey = `${taskId}\0completed\0task:${taskId}:completed`;
    const states = ix.get(IAgentStateService);
    await waitForCondition(() => states.get(taskNotificationDeliveryKey).length > 0);
    expect(states.get(taskNotificationDeliveryKey)).toContain(deliveryKey);
  });

  it('aborts an already-enqueued terminal notification when the task is marked delivered via wait or suppression arms', async () => {
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(outputtingTask('done\n'));

    await svc.wait(taskId, 1000);
    const loop = stubLoop();
    await waitForCondition(() => loop.snapshot().hasPendingRequests);
    expect(loop.snapshot().hasPendingRequests).toBe(true);

    svc.markTasksDeliveredViaWait([{ taskId, status: 'completed' }]);

    expect(loop.snapshot().hasPendingRequests).toBe(false);

    const second = svc.registerTask(outputtingTask('done\n'));
    await svc.wait(second, 1000);
    await waitForCondition(() => loop.snapshot().hasPendingRequests);
    expect(loop.snapshot().hasPendingRequests).toBe(true);

    await svc.suppressAllTerminalNotifications();

    expect(loop.snapshot().hasPendingRequests).toBe(false);
  });

  it('suppresses only the notification whose status was reported via wait', async () => {
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(outputtingTask('done\n'));
    svc.markTasksDeliveredViaWait([{ taskId, status: 'failed' }]);

    await svc.wait(taskId, 1000);
    const loop = stubLoop();
    await waitForCondition(() => loop.snapshot().hasPendingRequests);

    expect(loop.snapshot().hasPendingRequests).toBe(true);
  });

  it('keeps the automatic notification of tasks that were not reported via wait', async () => {
    const svc = ix.get(IAgentTaskService);
    const taskA = svc.registerTask(outputtingTask('a\n'));
    const taskB = svc.registerTask(outputtingTask('b\n'));
    svc.markTasksDeliveredViaWait([{ taskId: taskA, status: 'completed' }]);

    await svc.wait(taskA, 1000);
    await svc.wait(taskB, 1000);
    const loop = stubLoop();
    await waitForCondition(() => loop.snapshot().hasPendingRequests);

    const context = ix.get(IAgentContextMemoryService) as StubContextMemory;
    loop.drainNextBatch(context);

    const delivered = context.messages.filter((message) => message.origin?.kind === 'task');
    expect(delivered.map((message) => (message.origin as TaskOrigin).taskId)).toEqual([taskB]);
  });

  function waitContext(toolCallId: string, args: WaitForInput) {
    return { turnId: 0, toolCallId, args, signal: new AbortController().signal };
  }

  function waitResultString(result: { readonly output: string | readonly unknown[] }): string {
    expect(typeof result.output).toBe('string');
    return result.output as string;
  }

  function pendingSubagentTask(
    agentId: string,
    description: string,
  ): {
    task: SubagentTask;
    settle: (value: { result: string }) => void;
  } {
    let settle!: (value: { result: string }) => void;
    const completion = new Promise<{ result: string }>((resolve) => {
      settle = resolve;
    });
    return {
      task: new SubagentTask(
        { agentId, profileName: 'coder', completion },
        description,
        new AbortController(),
      ),
      settle,
    };
  }

  it('unwinds a nested wait chain leaf-first without deadlocking', async () => {
    const docs = mapBackedDocs();
    const bytes = new InMemoryStorageService();
    const mainSvc = buildAgentIx('main', docs, bytes).get(IAgentTaskService);
    const childSvc = buildAgentIx('child-1', docs, bytes).get(IAgentTaskService);
    const mainTool = new WaitForTool(
      mainSvc,
      noopTelemetryService,
      stubFlag(true),
      stubGoal(),
      makeAgentScopeContext({ agentId: 'main', agentScope: 'main' }),
      systemHostTimers,
    );
    const childTool = new WaitForTool(
      childSvc,
      noopTelemetryService,
      stubFlag(true),
      stubGoal(),
      makeAgentScopeContext({ agentId: 'child-1', agentScope: 'child-1' }),
      systemHostTimers,
    );

    const leaf = pendingSubagentTask('agent-grandchild', 'leaf work');
    const taskC = childSvc.registerTask(leaf.task);
    await childSvc.suppressTerminalNotification(taskC);

    const childWait = executeTool(
      childTool,
      waitContext('wait_child', { timeout: 30, task_id: taskC }),
    );
    const order: string[] = [];
    void childWait.then(() => {
      order.push('childWait');
    });
    const completionM = childWait.then(() => {
      order.push('taskM');
      return { result: 'parent done after child' };
    });
    const taskM = mainSvc.registerTask(
      new SubagentTask(
        { agentId: 'agent-parent', profileName: 'coder', completion: completionM },
        'parent work',
        new AbortController(),
      ),
    );
    const mainWait = executeTool(
      mainTool,
      waitContext('wait_main', { timeout: 30, task_id: taskM }),
    );
    void mainWait.then(() => {
      order.push('mainWait');
    });

    leaf.settle({ result: 'leaf findings' });

    const childResult = waitResultString(await childWait);
    const mainResult = waitResultString(await mainWait);
    expect(childResult).toContain('wait_status: completed');
    expect(childResult).toContain('leaf findings');
    expect(mainResult).toContain('wait_status: completed');
    expect(mainResult).toContain('parent done after child');
    expect(order).toEqual(['childWait', 'taskM', 'mainWait']);
  });

  it('rejects waiting on a task owned by another agent, so a wait cycle cannot form', async () => {
    const docs = mapBackedDocs();
    const bytes = new InMemoryStorageService();
    const mainSvc = buildAgentIx('main', docs, bytes).get(IAgentTaskService);
    const childSvc = buildAgentIx('child-1', docs, bytes).get(IAgentTaskService);
    const mainTool = new WaitForTool(
      mainSvc,
      noopTelemetryService,
      stubFlag(true),
      stubGoal(),
      makeAgentScopeContext({ agentId: 'main', agentScope: 'main' }),
      systemHostTimers,
    );
    const childTool = new WaitForTool(
      childSvc,
      noopTelemetryService,
      stubFlag(true),
      stubGoal(),
      makeAgentScopeContext({ agentId: 'child-1', agentScope: 'child-1' }),
      systemHostTimers,
    );

    const parent = pendingSubagentTask('agent-parent', 'parent work');
    const taskM = mainSvc.registerTask(parent.task);
    const leaf = pendingSubagentTask('agent-grandchild', 'leaf work');
    const taskC = childSvc.registerTask(leaf.task);

    const childWaitingOnParent = await executeTool(
      childTool,
      waitContext('wait_cross_up', { timeout: 30, task_id: taskM }),
    );
    expect(childWaitingOnParent.isError).toBe(true);
    expect(waitResultString(childWaitingOnParent)).toContain(`Task not found: ${taskM}`);

    const parentWaitingOnChild = await executeTool(
      mainTool,
      waitContext('wait_cross_down', { timeout: 30, task_id: taskC }),
    );
    expect(parentWaitingOnChild.isError).toBe(true);
    expect(waitResultString(parentWaitingOnChild)).toContain(`Task not found: ${taskC}`);

    parent.settle({ result: 'parent done' });
    leaf.settle({ result: 'leaf done' });
  });

  function stubTaskConfig(value: unknown): void {
    ix.stub(IConfigService, {
      get: ((domain: string) => (domain === 'task' ? value : undefined)) as IConfigService['get'],
    });
  }

  function stubTaskWrites(): AgentTaskInfo[] {
    const writes: AgentTaskInfo[] = [];
    ix.stub(IAtomicDocumentStore, {
      get: async () => undefined,
      set: async <T>(_scope: string, _key: string, value: T) => {
        writes.push(value as AgentTaskInfo);
      },
      delete: async () => {},
      list: async () => [],
    });
    return writes;
  }

  function abortObservingTask(onAbort: (reason: unknown) => void): AgentTask {
    return {
      ...fakeProcessTask(),
      start: ({ signal }) => {
        if (signal.aborted) {
          onAbort(signal.reason);
          return;
        }
        signal.addEventListener('abort', () => onAbort(signal.reason));
      },
    };
  }

  it('stopAllOnExit suppresses and persists terminal state for detached tasks', async () => {
    const writes = stubTaskWrites();
    const svc = ix.get(IAgentTaskService);
    const first = svc.registerTask(fakeProcessTask());
    const second = svc.registerTask(fakeProcessTask());

    await svc.suppressAllTerminalNotifications();
    const third = svc.registerTask(fakeProcessTask());

    const stopped = await svc.stopAllOnExit('Session closed');

    expect(stopped.map((info) => info.taskId).toSorted()).toEqual(
      [first, second, third].toSorted(),
    );
    for (const taskId of [first, second, third]) {
      const info = svc.getTask(taskId);
      expect(info?.status).toBe('killed');
      expect(info?.stopReason).toBe('Session closed');
      expect(info?.terminalNotificationSuppressed).toBe(true);
      expect(writes.filter((write) => write.taskId === taskId).at(-1)).toMatchObject({
        status: 'killed',
        terminalNotificationSuppressed: true,
      });
    }
    expect(stubLoop().snapshot().hasPendingRequests).toBe(false);
  });

  it('stopAllOnExit does not persist a foreground-only task', async () => {
    const writes = stubTaskWrites();
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(fakeProcessTask(), { detached: false });

    await svc.stopAllOnExit('Session closed');

    expect(writes).toEqual([]);
    expect(svc.getTask(taskId)).toMatchObject({
      status: 'killed',
      detached: false,
      terminalNotificationSuppressed: undefined,
    });
  });

  it('stopAllOnExit still stops tasks when persistence fails', async () => {
    let writes = 0;
    ix.stub(IAtomicDocumentStore, {
      get: async () => undefined,
      set: async () => {
        writes += 1;
        if (writes === 1) throw new Error('disk full');
      },
      delete: async () => {},
      list: async () => [],
    });
    const svc = ix.get(IAgentTaskService);
    const first = svc.registerTask(fakeProcessTask());
    const second = svc.registerTask(fakeProcessTask());

    const stopped = await svc.stopAllOnExit('Session closed');

    expect(stopped.map((info) => info.taskId).toSorted()).toEqual([first, second].toSorted());
    expect(svc.getTask(first)?.status).toBe('killed');
    expect(svc.getTask(second)?.status).toBe('killed');
  });

  it('stopAllOnExit leaves tasks running and suppresses in flight without persisting the marker when keepAliveOnExit is set', async () => {
    stubTaskConfig({ keepAliveOnExit: true });
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(fakeProcessTask());

    const stopped = await svc.stopAllOnExit('Session closed');

    expect(stopped).toEqual([]);
    expect(svc.getTask(taskId)?.status).toBe('running');

    await svc.stop(taskId);

    expect(svc.getTask(taskId)?.status).toBe('killed');
    expect(svc.getTask(taskId)?.terminalNotificationSuppressed).toBeUndefined();
    expect(stubLoop().snapshot().hasPendingRequests).toBe(false);
  });

  it('dispose aborts live tasks as a last resort', async () => {
    const svc = ix.get(IAgentTaskService);
    let abortReason: unknown;
    svc.registerTask(
      abortObservingTask((reason) => (abortReason = reason)),
      {
        timeoutMs: 60_000,
      },
    );

    disposables.dispose();
    await Promise.resolve();

    expect(abortReason).toBe('Session closed');
  });

  it('scope disposal requests SIGKILL when a process ignores SIGTERM', async () => {
    const stdout = new Readable({ read() {} });
    const stderr = new Readable({ read() {} });
    let resolveWait!: (code: number) => void;
    const wait = new Promise<number>((resolve) => {
      resolveWait = resolve;
    });
    const kill = mock(async (signal: NodeJS.Signals) => {
      if (signal !== 'SIGKILL') return;
      stdout.push(null);
      stderr.push(null);
      resolveWait(137);
    });
    const proc = {
      stdin: { write: mock(), end: mock() } as unknown as Writable,
      stdout,
      stderr,
      pid: 4244,
      exitCode: null,
      wait: () => wait,
      kill,
      dispose: mock().mockResolvedValue(undefined),
    } as unknown as IHostProcess;
    const svc = ix.get(IAgentTaskService);
    svc.registerTask(new ProcessTask(proc, 'ignore-term', 'long-running process'));
    await Promise.resolve();

    disposables.dispose();
    await Promise.resolve();

    expect(kill).toHaveBeenNthCalledWith(1, 'SIGTERM');
    expect(kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
  });

  it('dispose leaves tasks running when keepAliveOnExit is set', async () => {
    stubTaskConfig({ keepAliveOnExit: true });
    const svc = ix.get(IAgentTaskService);
    let aborted = false;
    const forceStop = mock(async () => {});
    svc.registerTask({
      ...abortObservingTask(() => (aborted = true)),
      forceStop,
    });
    await Promise.resolve();

    disposables.dispose();

    expect(aborted).toBe(false);
    expect(forceStop).not.toHaveBeenCalled();
  });

  it('scope disposal leaves a process running when keepAliveOnExit is set, and its late settle stays silent after deactivation', async () => {
    const { records } = capturingWire();
    const track2 = mock();
    ix.stub(ITelemetryService, { track2 });
    stubTaskConfig({ keepAliveOnExit: true });
    const stdout = new Readable({ read() {} });
    const stderr = new Readable({ read() {} });
    let resolveWait!: (code: number) => void;
    const wait = new Promise<number>((resolve) => {
      resolveWait = resolve;
    });
    const proc = {
      stdin: { write: mock(), end: mock() } as unknown as Writable,
      stdout,
      stderr,
      pid: 4245,
      exitCode: null,
      wait: () => wait,
      kill: mock().mockResolvedValue(undefined),
      dispose: mock().mockResolvedValue(undefined),
    } as unknown as IHostProcess;
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(new ProcessTask(proc, 'keep-running', 'long-running process'));
    const agentContext = ix.get(IAgentScopeContext).agentContext;
    await Promise.resolve();

    disposables.dispose();
    await Promise.resolve();

    expect(proc.kill).not.toHaveBeenCalled();
    expect(proc.dispose).not.toHaveBeenCalled();

    eventBus.deactivateAgent(agentContext);
    stdout.push(null);
    stderr.push(null);
    resolveWait(0);
    await waitForCondition(() => svc.getTask(taskId)?.status === 'completed');

    expect(svc.getTask(taskId)?.status).toBe('completed');
    expect(records.filter((record) => record['type'] === 'task.terminated')).toHaveLength(0);
    expect(track2.mock.calls.map(([event]) => event)).toEqual([
      'background_task_created',
      'background_task_completed',
    ]);
  });

  it('stop requests force-stop when killGracePeriodMs is zero', async () => {
    stubTaskConfig({ killGracePeriodMs: 0 });
    const svc = ix.get(IAgentTaskService);
    let forceStopped = false;
    const taskId = svc.registerTask({
      ...fakeProcessTask(),
      start: () => new Promise<void>(() => {}),
      forceStop: async () => {
        forceStopped = true;
      },
    });

    const info = await svc.stop(taskId);

    expect(forceStopped).toBe(true);
    expect(info?.status).toBe('killed');
  });

  function mapBackedDocs(): IAtomicDocumentStore {
    const map = new Map<string, unknown>();
    return {
      _serviceBrand: undefined,
      get: async <T>(scope: string, key: string): Promise<T | undefined> =>
        map.get(`${scope}/${key}`) as T | undefined,
      set: async <T>(scope: string, key: string, value: T): Promise<void> => {
        map.set(`${scope}/${key}`, value);
      },
      delete: async (scope: string, key: string): Promise<void> => {
        map.delete(`${scope}/${key}`);
      },
      list: async (scope: string, prefix = ''): Promise<readonly string[]> =>
        [...map.keys()]
          .filter((key) => key.startsWith(`${scope}/${prefix}`))
          .map((key) => key.slice(scope.length + 1)),
    } as unknown as IAtomicDocumentStore;
  }

  function buildAgentIx(
    agentId: string,
    docs: IAtomicDocumentStore,
    bytes: IFileSystemStorageService,
  ): TestInstantiationService {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IFlagService, stubFlag());
    ix.stub(IAgentToolRegistryService, { resolve: () => undefined });
    ix.stub(IAgentToolPolicyService, { isToolActive: () => false });
    ix.stub(IHostClock, { now: () => new Date() });
    ix.stub(IHostTimers, {
      setClampedTimeout: (callback: () => void, timeoutMs: number) =>
        setTimeout(callback, Math.min(timeoutMs, 2_147_483_647)),
      setTimeout: (callback: () => void, timeoutMs: number) => setTimeout(callback, timeoutMs),
      clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    });
    ix.stub(ILogService, stubLog());
    ix.stub(IAgentConversationUndoParticipantRegistry, {
      register: () => toDisposable(() => {}),
      list: () => [],
    });
    ix.stub(IWireService, stubWireService());
    ix.stub(IAgentReminderService, createReminderStub());
    ix.stub(ITaskService, {
      run: () => {
        throw new Error('ITaskService.run is not used by this test');
      },
      defer: () => {
        throw new Error('ITaskService.defer is not used by this test');
      },
    });
    ix.stub(IAgentContextMemoryService, stubContextMemory());
    ix.stub(ITelemetryService, { track2: () => {} });
    ix.stub(IAgentLoopService, stubLoopWithHooks());
    ix.stub(IConfigService, {
      get: (() => undefined) as IConfigService['get'],
    });
    ix.stub(
      ISessionContext,
      makeSessionContext({
        sessionId: 'test-session',
        workspaceId: 'test-ws',
        sessionDir: '/tmp/test-session',
        sessionScope: 'sessions/test-ws/test-session',
        cwd: '/tmp/test-session',
      }),
    );
    ix.stub(
      IAgentScopeContext,
      makeAgentScopeContext({
        agentId,
        agentScope: `sessions/test-ws/test-session/agents/${agentId}`,
      }),
    );
    ix.stub(IAtomicDocumentStore, docs);
    ix.stub(IFileSystemStorageService, bytes);
    ix.stub(IAgentBlobService, noopBlob);
    registerAgentEventBus(ix, disposables);
    ix.set(IAgentStateService, new AgentStateService());
    ix.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    ix.set(IAgentTaskService, new SyncDescriptor(AgentTaskService));
    return ix;
  }

  function buildWiredAgentIx(
    agentId: string,
    docs: IAtomicDocumentStore,
    bytes: IFileSystemStorageService,
    context: StubContextMemory,
  ): TestInstantiationService {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IFlagService, stubFlag());
    ix.stub(IAgentToolRegistryService, { resolve: () => undefined });
    ix.stub(IAgentToolPolicyService, { isToolActive: () => false });
    ix.stub(IHostClock, { now: () => new Date() });
    ix.stub(IHostTimers, {
      setClampedTimeout: (callback: () => void, timeoutMs: number) =>
        setTimeout(callback, Math.min(timeoutMs, 2_147_483_647)),
      setTimeout: (callback: () => void, timeoutMs: number) => setTimeout(callback, timeoutMs),
      clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    });
    ix.stub(ILogService, stubLog());
    ix.stub(IAgentConversationUndoParticipantRegistry, {
      register: () => toDisposable(() => {}),
      list: () => [],
    });
    ix.stub(IAgentReminderService, createReminderStub());
    ix.stub(ITaskService, {
      run: () => {
        throw new Error('ITaskService.run is not used by this test');
      },
      defer: () => {
        throw new Error('ITaskService.defer is not used by this test');
      },
    });
    ix.stub(IAgentContextMemoryService, context);
    ix.stub(ITelemetryService, { track2: () => {} });
    ix.stub(IAgentLoopService, stubLoopWithHooks());
    ix.stub(IConfigService, {
      get: (() => undefined) as IConfigService['get'],
    });
    ix.stub(
      ISessionContext,
      makeSessionContext({
        sessionId: 'test-session',
        workspaceId: 'test-ws',
        sessionDir: '/tmp/test-session',
        sessionScope: 'sessions/test-ws/test-session',
        cwd: '/tmp/test-session',
      }),
    );
    ix.stub(
      IAgentScopeContext,
      makeAgentScopeContext({
        agentId,
        agentScope: `sessions/test-ws/test-session/agents/${agentId}`,
      }),
    );
    ix.stub(IAtomicDocumentStore, docs);
    ix.stub(IFileSystemStorageService, bytes);
    ix.stub(IAgentBlobService, noopBlob);
    registerAgentEventBus(ix, disposables);
    ix.set(IAppendLogStore, new SyncDescriptor(AppendLogStore));
    const sessionLocks = new InMemorySessionLockService();
    ix.stub(ISessionLockService, sessionLocks);
    ix.set(IWireService, new SyncDescriptor(WireService));
    ix.set(IAgentStateService, new AgentStateService());
    ix.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    ix.set(IAgentTaskService, new SyncDescriptor(AgentTaskService));
    return ix;
  }

  it('rebuilds wait-delivered keys on restore and skips their re-delivery', async () => {
    const docs = mapBackedDocs();
    const bytes = new InMemoryStorageService();

    const one = buildWiredAgentIx('main', docs, bytes, stubContextMemory());
    const svc1 = one.get(IAgentTaskService);
    await one.get(IEventDispatcher).restore();

    const taskA = svc1.registerTask(outputtingTask('a\n'));
    const taskB = svc1.registerTask(outputtingTask('b\n'));
    svc1.markTasksDeliveredViaWait([{ taskId: taskA, status: 'completed' }]);
    await svc1.wait(taskA, 1000);
    await svc1.wait(taskB, 1000);
    await one.get(IEventDispatcher).flush();

    const context2 = stubContextMemory();
    const two = buildWiredAgentIx('main', docs, bytes, context2);
    two.get(IAgentTaskService);
    await two.get(IEventDispatcher).restore();

    const keyA = `${taskA}\0completed\0task:${taskA}:completed`;
    expect(two.get(IAgentStateService).get(taskNotificationDeliveryKey)).toContain(keyA);
    const redelivered = context2.messages.filter((message) => message.origin?.kind === 'task');
    expect(redelivered.map((message) => (message.origin as TaskOrigin).taskId)).toEqual([taskB]);
  });

  it('restore touches only the agent own task records', async () => {
    const docs = mapBackedDocs();
    const bytes = new InMemoryStorageService();
    const subScope = 'sessions/test-ws/test-session/agents/agent-1';
    await docs.set(`${subScope}/tasks`, 'bash-abcdef01.json', {
      taskId: 'bash-abcdef01',
      kind: 'process',
      command: 'sleep 60',
      description: 'sub task',
      pid: 4242,
      startedAt: 1,
      endedAt: null,
      exitCode: null,
      status: 'running',
      detached: true,
    });

    const main = buildAgentIx('main', docs, bytes).get(IAgentTaskService) as TaskServiceTestManager;
    await main.loadFromDisk();
    const lost = await main.reconcile();

    expect(lost).toEqual([]);
    expect(main.list(false)).toEqual([]);
    const untouched = await docs.get<{ status: string }>(`${subScope}/tasks`, 'bash-abcdef01.json');
    expect(untouched?.status).toBe('running');

    const sub = buildAgentIx('agent-1', docs, bytes).get(
      IAgentTaskService,
    ) as TaskServiceTestManager;
    await sub.loadFromDisk();
    const subLost = await sub.reconcile();
    expect(subLost.map((info) => info.taskId)).toEqual(['bash-abcdef01']);
    expect(subLost[0]?.status).toBe('lost');
  });

  it('main restore claims a previous v2 session task with its legacy output path', async () => {
    const docs = mapBackedDocs();
    const bytes = new InMemoryStorageService();
    const sessionScope = 'sessions/test-ws/test-session';
    const taskId = 'bash-legacy01';
    await docs.set(`${sessionScope}/tasks`, `${taskId}.json`, {
      taskId,
      kind: 'process',
      command: 'echo legacy',
      description: 'legacy task',
      pid: 4242,
      startedAt: 1,
      endedAt: 2,
      exitCode: 0,
      status: 'completed',
      detached: true,
    });
    await bytes.write(
      `${sessionScope}/tasks/${taskId}`,
      'output.log',
      new TextEncoder().encode('legacy output'),
    );
    let restoreHook!: RestoreHook;
    const mainIx = buildAgentIx('main', docs, bytes);
    const main = mainIx.get(IAgentTaskService);
    restoreHook = mainIx.get(IEventDispatcher).hooks.onDidRestore;

    await restoreHook.run({});

    expect(main.list(false)).toEqual([
      expect.objectContaining({ taskId, description: 'legacy task', status: 'completed' }),
    ]);
    expect(await main.getOutputSnapshot(taskId, 100)).toEqual({
      outputPath: `/tmp/test-session/tasks/${taskId}/output.log`,
      outputSizeBytes: 13,
      previewBytes: 13,
      truncated: false,
      fullOutputAvailable: true,
      preview: 'legacy output',
    });
  });

  it('subagent restore does not claim previous v2 session tasks', async () => {
    const docs = mapBackedDocs();
    const bytes = new InMemoryStorageService();
    const sessionScope = 'sessions/test-ws/test-session';
    const taskId = 'bash-legacy02';
    await docs.set(`${sessionScope}/tasks`, `${taskId}.json`, {
      taskId,
      kind: 'process',
      command: 'echo legacy',
      description: 'legacy task',
      pid: 4242,
      startedAt: 1,
      endedAt: 2,
      exitCode: 0,
      status: 'completed',
      detached: true,
    });
    let restoreHook!: RestoreHook;
    const subIx = buildAgentIx('agent-1', docs, bytes);
    const subagent = subIx.get(IAgentTaskService);
    restoreHook = subIx.get(IEventDispatcher).hooks.onDidRestore;

    await restoreHook.run({});

    expect(subagent.list(false)).toEqual([]);
  });

  function compactionSummary(text: string): ContextMessage {
    return {
      role: 'user',
      content: [{ type: 'text', text }],
      toolCalls: [],
      origin: { kind: 'compaction_summary' },
    };
  }

  function publishCompactionSplice(): void {
    eventBus.publish(
      new ContextSpliced({
        agentId: 'main',
        start: 0,
        deleteCount: 2,
        messages: [compactionSummary('Compacted summary.')],
      }),
      ix.get(IAgentScopeContext).agentContext,
    );
  }

  async function backgroundTaskReminder(
    context: ContextInjectionContext = {
      injectedPositions: [],
      lastInjectedAt: null,
      isNewTurn: false,
    },
  ): Promise<string | undefined> {
    const provider = injectionProviders.get('background_task_status');
    expect(provider).toBeDefined();
    const content = await provider!(context);
    return typeof content === 'string' ? content : undefined;
  }

  it('injects active background task status when compaction dropped the original launch context', async () => {
    const svc = ix.get(IAgentTaskService);
    const taskId = svc.registerTask(fakeProcessTask());

    expect(await backgroundTaskReminder()).toBeUndefined();

    publishCompactionSplice();

    const reminder = await backgroundTaskReminder();
    expect(reminder).toContain('The conversation was compacted');
    expect(reminder).toContain(
      'gone — but the tasks are still running from before. Do not start duplicates. Use TaskList to list them, TaskOutput for a non-blocking status/output snapshot',
    );
    expect(reminder).toContain('active_background_tasks: 1');
    expect(reminder).toContain(taskId);
    expect(reminder).toContain('TaskOutput');
    expect(reminder).toContain('TaskList');
    expect(reminder).toContain('TaskStop');
    expect(await backgroundTaskReminder()).toBeUndefined();

    await svc.stop(taskId);
  });

  it('does not carry post-compaction task reminder eligibility forward when no task is active', async () => {
    const svc = ix.get(IAgentTaskService);
    publishCompactionSplice();

    expect(await backgroundTaskReminder()).toBeUndefined();

    const taskId = svc.registerTask(fakeProcessTask());
    expect(await backgroundTaskReminder()).toBeUndefined();

    await svc.stop(taskId);
  });

  const MiB = 1024 * 1024;
  const LIMIT_BYTES = 16 * MiB;

  function streamingProcess(chunks: string[]): {
    proc: IHostProcess;
    kill: ReturnType<typeof mock>;
  } {
    const stdout = Readable.from(chunks);
    const stderr = Readable.from([]);
    let resolveWait!: (code: number) => void;
    const waitP = new Promise<number>((resolve) => {
      resolveWait = resolve;
    });
    stdout.on('end', () => {
      resolveWait(0);
    });
    const kill = mock(async (signal: string) => {
      stdout.destroy();
      resolveWait(signal === 'SIGKILL' ? 137 : 143);
    });
    const proc = {
      stdin: { write: mock(), end: mock() } as unknown as Writable,
      stdout,
      stderr,
      pid: 4242,
      exitCode: null,
      wait: () => waitP,
      kill,
      dispose: mock().mockResolvedValue(undefined),
    } as unknown as IHostProcess;
    return { proc, kill };
  }

  function sigtermIgnoringProcess(chunks: string[]): {
    proc: IHostProcess;
    kill: ReturnType<typeof mock>;
  } {
    const stdout = Readable.from(chunks);
    const stderr = Readable.from([]);
    let resolveWait!: (code: number) => void;
    const waitP = new Promise<number>((resolve) => {
      resolveWait = resolve;
    });
    stdout.on('end', () => {
      resolveWait(0);
    });
    const kill = mock(async (signal: string) => {
      if (signal === 'SIGKILL') {
        stdout.destroy();
        resolveWait(137);
      }
    });
    const proc = {
      stdin: { write: mock(), end: mock() } as unknown as Writable,
      stdout,
      stderr,
      pid: 4243,
      exitCode: null,
      wait: () => waitP,
      kill,
      dispose: mock().mockResolvedValue(undefined),
    } as unknown as IHostProcess;
    return { proc, kill };
  }

  function agentLikeTask(result: string, description: string): AgentTask {
    return {
      idPrefix: 'agent',
      kind: 'agent',
      description,
      start: async (sink) => {
        sink.appendOutput(result);
        await sink.settle({ status: 'completed' });
      },
      toInfo: (base) => ({ ...base, kind: 'agent' }),
    };
  }

  async function waitForTerminal(
    svc: IAgentTaskService,
    taskId: string,
    timeoutMs = 30_000,
  ): Promise<AgentTaskInfo | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const info = await svc.wait(taskId, 5);
      if (
        info?.status === 'completed' ||
        info?.status === 'failed' ||
        info?.status === 'timed_out' ||
        info?.status === 'killed' ||
        info?.status === 'lost'
      ) {
        return info;
      }
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return svc.getTask(taskId);
  }

  function serviceWithAppendCounter(): {
    svc: IAgentTaskService;
    persistedChars: () => number;
  } {
    let persistedChars = 0;
    ix.stub(IFileSystemStorageService, {
      read: async () => undefined,
      readStream: async function* () {},
      size: async () => undefined,
      write: async () => {},
      writeStream: async () => {},
      append: async (_scope: string, _key: string, chunk: Uint8Array) => {
        persistedChars += chunk.byteLength;
      },
      list: async () => [],
      delete: async () => {},
      flush: async () => {},
      close: async () => {},
    });
    return { svc: ix.get(IAgentTaskService), persistedChars: () => persistedChars };
  }

  it('terminates a foreground command that exceeds the output limit and stops forwarding', async () => {
    const svc = ix.get(IAgentTaskService);
    const chunks = Array.from({ length: 20 }, () => 'x'.repeat(MiB));
    const { proc, kill } = streamingProcess(chunks);

    let forwardedChars = 0;
    const onOutput = mock((_kind: 'stdout' | 'stderr', text: string) => {
      forwardedChars += text.length;
    });

    const taskId = svc.registerTask(
      new ProcessTask(proc, 'b3sum --length 18446744073709551615', 'hash', onOutput),
      { detached: false, signal: new AbortController().signal, timeoutMs: 60_000 },
    );

    const info = await waitForTerminal(svc, taskId);

    expect(info?.status).toBe('killed');
    expect(info?.stopReason ?? '').toMatch(/output limit/i);
    expect(kill).toHaveBeenCalledWith('SIGTERM');
    expect(forwardedChars).toBeLessThanOrEqual(LIMIT_BYTES);
  });

  it('also terminates a detached (background) task for the same output', async () => {
    const svc = ix.get(IAgentTaskService);
    const chunks = Array.from({ length: 20 }, () => 'x'.repeat(MiB));
    const { proc, kill } = streamingProcess(chunks);

    const taskId = svc.registerTask(new ProcessTask(proc, 'producer', 'bg'), {
      detached: true,
      timeoutMs: 60_000,
    });

    const info = await waitForTerminal(svc, taskId);

    expect(info?.status).toBe('killed');
    expect(info?.stopReason ?? '').toMatch(/output limit/i);
    expect(kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('stops enqueuing output to disk once the foreground cap trips', async () => {
    const { svc, persistedChars } = serviceWithAppendCounter();

    const chunks = Array.from({ length: 20 }, () => 'x'.repeat(MiB));
    const { proc } = sigtermIgnoringProcess(chunks);

    const taskId = svc.registerTask(new ProcessTask(proc, 'runaway', 'hash', () => {}), {
      detached: false,
      signal: new AbortController().signal,
      timeoutMs: 60_000,
    });

    const info = await waitForTerminal(svc, taskId);

    expect(info?.status).toBe('killed');
    expect(persistedChars()).toBeLessThanOrEqual(17 * MiB);
  });

  it('stops appending persisted output once the output limit trips for a detached process task', async () => {
    const { svc, persistedChars } = serviceWithAppendCounter();

    const chunks = Array.from({ length: 20 }, () => 'x'.repeat(MiB));
    const { proc } = sigtermIgnoringProcess(chunks);

    const taskId = svc.registerTask(new ProcessTask(proc, 'runaway', 'bg', () => {}), {
      detached: true,
      timeoutMs: 60_000,
    });

    const info = await waitForTerminal(svc, taskId);
    await svc.getOutputSnapshot(taskId, 1);

    expect(info?.status).toBe('killed');
    expect(persistedChars()).toBeLessThanOrEqual(17 * MiB);
  });

  it('does not cap or drop a detached subagent result larger than the limit', async () => {
    const { svc } = serviceWithAppendCounter();

    const bigResult = 'y'.repeat(20 * MiB);
    const taskId = svc.registerTask(agentLikeTask(bigResult, 'big subagent result'), {
      detached: true,
      timeoutMs: 60_000,
    });

    const info = await waitForTerminal(svc, taskId);
    const snapshot = await svc.getOutputSnapshot(taskId, 64);

    expect(info?.status).toBe('completed');
    expect(snapshot.outputSizeBytes).toBeGreaterThanOrEqual(bigResult.length);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.preview).toHaveLength(64);
  });
});

describe('Agent task notification XML', () => {
  it('renders task notifications with escaped attributes and generic children', () => {
    const text = renderNotificationXml({
      id: 'n_"1&2',
      category: 'task',
      type: 'task.done',
      source_kind: 'background_task',
      source_id: 'bg&1',
      title: 'Task finished',
      severity: 'info',
      body: 'The task completed.',
      children: [
        [
          '<output-file path="/tmp/logs/a&amp;b/output.log" bytes="1234">',
          'Read the output file to retrieve the result: /tmp/logs/a&amp;b/output.log',
          '</output-file>',
        ].join('\n'),
      ],
    });

    expect(text).toContain('id="n_&quot;1&amp;2"');
    expect(text).toContain('source_id="bg&amp;1"');
    expect(text).toContain('Title: Task finished');
    expect(text).toContain('Severity: info');
    expect(text).toContain('<output-file path="/tmp/logs/a&amp;b/output.log" bytes="1234">');
    expect(text).toContain(
      'Read the output file to retrieve the result: /tmp/logs/a&amp;b/output.log',
    );
    expect(text).not.toContain('<task-notification>');
    expect(text.trimEnd()).toMatch(/<\/notification>$/);
  });

  it('renders an agent_id attribute when the notification carries one', () => {
    const text = renderNotificationXml({
      id: 'n_lost1',
      category: 'task',
      type: 'task.lost',
      source_kind: 'background_task',
      source_id: 'agent-w7gq3wwj',
      agent_id: 'agent-0',
      title: 'Background agent lost',
      severity: 'warning',
      body: 'Background agent 1 lost.',
    });

    expect(text).toContain('source_id="agent-w7gq3wwj"');
    expect(text).toContain('agent_id="agent-0"');
  });

  it('omits the agent_id attribute when the notification does not carry one', () => {
    const text = renderNotificationXml({
      id: 'n_bash',
      category: 'task',
      type: 'task.completed',
      source_kind: 'background_task',
      source_id: 'bash-abcdef00',
      title: 'Background task completed',
      severity: 'info',
      body: 'echo done completed.',
    });

    expect(text).not.toContain('agent_id=');
  });

  it('ignores unrelated fields while applying attribute fallbacks', () => {
    const text = renderNotificationXml({
      id: '',
      source_kind: 'host',
      tail_output: 'should stay out of the XML',
    });

    expect(text).toContain('id="unknown"');
    expect(text).toContain('category="unknown"');
    expect(text).not.toContain('<task-notification>');
    expect(text).not.toContain('should stay out of the XML');
  });
});
