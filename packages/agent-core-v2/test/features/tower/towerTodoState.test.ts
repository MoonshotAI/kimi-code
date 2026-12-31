import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolApprovalService } from '#/features/permission/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { Event } from '#/_base/event';
import { IConfigService } from '#/app/config/config';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { IFeatureManager } from '#/app/feature/featureManager';
import { IFlagService } from '#/app/flag/flag';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IBashParserService } from '#/features/bash/parser/bashParser';
import { BashParserService } from '#/features/bash/parser/bashParserService';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { AgentTodoService, IAgentTodoService } from '#/features/todo/todoService';
import { ToolsUpdateStore } from '#/features/todo/todoOps';
import type { TodoItem } from '#/features/todo/todoItem';
import { ContextUndone } from '#/agent/undo/undoService';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests, TOWER_TOOL_CONTRIBUTIONS } from '#/features/tower/towerFeature';
import { AgentTowerService } from '#/features/tower/towerService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionPermissionModeCoordinator } from '#/features/permission/session/permissionMode/sessionPermissionModeCoordinator';
import { SessionPermissionModeCoordinator } from '#/features/permission/session/permissionMode/sessionPermissionModeCoordinatorService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { AGENT_WIRE_RECORD_KEY, type WireRecord } from '#/wire/record';

import { stubConfigService } from '../../app/config/stubs';
import { stubFlag } from '../../app/flag/stubs';
import { stubLog } from '../../_base/log/stubs';
import { stubToolExecutorEvents } from '../../agent/toolExecutor/stubs';
import { registerAppendLogStore } from '../../persistence/appendLog';
import { createReminderStub } from '../reminder/stubs';
import { stubLoopWithHooks } from '../../agent/loop/stubs';
import {
  registerTestAgentWire,
  registerTestEventDispatcher,
  restoreTestEventDispatcher,
  testWireScope,
} from '../../wire/stubs';

const SESSION_ID = 'session-tower-todo';

interface Env {
  readonly ix: TestInstantiationService;
  readonly dispatcher: IEventDispatcher;
  readonly log: IAppendLogStore;
  readonly scope: string;
  readonly todo: AgentTodoService;
  readonly executor: ReturnType<typeof stubToolExecutorEvents>;
  readonly tower: IAgentTowerService;
}

describe('tower todo state cleanup', () => {
  let disposables: DisposableStore;

  beforeEach(() => {
    disposables = new DisposableStore();
  });

  afterEach(() => {
    disposables.dispose();
    _setTowerFeatureAssembledForTests(undefined);
  });

  function setupEnv(label: string, towerFlag = true, towerFirst = false, agentId = 'main'): Env {
    _setTowerFeatureAssembledForTests(true);
    const ix = disposables.add(new TestInstantiationService());
    const scope = testWireScope('wire', label);
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix);
    ix.set(IEventBus, new SyncDescriptor(EventBusService));
    const executor = stubToolExecutorEvents();
    ix.stub(IAgentToolExecutorService, executor.executor);
    ix.stub(IAgentToolApprovalService, { formatDenyMessage: (message: string) => message });
    ix.stub(ITelemetryService, { track2: () => {} });
    ix.stub(IFlagService, stubFlag((id) => towerFlag && id === TOWER_FLAG_ID));
    ix.stub(ISessionManager, { get: () => undefined } as unknown as ISessionManager);
    ix.stub(IFeatureManager, {
      onDidChangeUnits: () => ({ dispose: () => {} }),
    } as unknown as IFeatureManager);
    ix.stub(IAgentToolPolicyService, { isToolActive: () => true } as unknown as IAgentToolPolicyService);
    ix.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
      messages: () => [],
      data: () => ({ profileName: 'agent' }),
    } as unknown as IAgentLoopService);
    for (const tool of TOWER_TOOL_CONTRIBUTIONS) {
      ix.set(tool.id, new SyncDescriptor(tool.ctor));
    }
    ix.set(IAgentToolRegistryService, new SyncDescriptor(AgentToolRegistryService));
    ix.stub(IAgentReminderService, createReminderStub());
    ix.stub(ILogService, stubLog());
    ix.stub(ISessionContext, { cwd: '/nonexistent-tower-repo', sessionId: SESSION_ID } as unknown as ISessionContext);
    registerTestAgentWire(ix, scope, { log: ix.get(IAppendLogStore), eventBus: ix.get(IEventBus) });
    const scopeContext = makeAgentScopeContext({ agentId, agentScope: scope, generation: 0 });
    ix.stub(IAgentScopeContext, scopeContext);
    const bus = ix.get(IEventBus) as ISessionEventBus;
    if (typeof bus.activateAgent === 'function') {
      bus.activateAgent(scopeContext.agentContext);
      ix.set(ISessionEventBus, bus);
    }
    ix.set(ISessionPermissionModeCoordinator, new SyncDescriptor(SessionPermissionModeCoordinator));
    ix.set(IBashParserService, new SyncDescriptor(BashParserService));
    ix.set(IConfigService, { ...stubConfigService(), onDidChangeConfiguration: Event.None });

    const dispatcher = registerTestEventDispatcher(ix);
    ix.set(IAgentTodoService, new SyncDescriptor(AgentTodoService));
    ix.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
    let todo: AgentTodoService;
    let tower: IAgentTowerService;
    if (towerFirst) {
      tower = ix.get(IAgentTowerService);
      todo = ix.get(IAgentTodoService) as AgentTodoService;
    } else {
      todo = ix.get(IAgentTodoService) as AgentTodoService;
      tower = ix.get(IAgentTowerService);
    }
    disposables.add({ dispose: () => todo.dispose() });
    return { ix, dispatcher, log: ix.get(IAppendLogStore), scope, todo, executor, tower };
  }

  async function readRecords(log: IAppendLogStore, scope: string): Promise<WireRecord[]> {
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(scope, AGENT_WIRE_RECORD_KEY)) {
      records.push(record);
    }
    return records;
  }

  it('clears existing todos on enter, notifies change listeners with [], blocks further TodoList writes, and does not resurrect on exit', async () => {
    const env = setupEnv('enter-clear');
    await restoreTestEventDispatcher(env.dispatcher, env.log, env.scope, []);

    const observed: (readonly TodoItem[])[] = [];
    env.todo.onDidChange((items) => observed.push(items));
    const items = [
      { title: 'pre-tower in progress', status: 'in_progress' as const },
      { title: 'pre-tower pending', status: 'pending' as const },
    ];
    await env.todo.replace(items);
    expect(env.todo.get()).toEqual(items);

    expect(await env.tower.enter()).toEqual({ entered: true });
    expect(env.tower.isActive).toBe(true);
    expect(env.todo.get()).toEqual([]);
    expect(observed.at(-1)).toEqual([]);

    const decision = await env.executor.fireBeforeExecute({
      turnId: 1,
      signal: new AbortController().signal,
      toolCall: { type: 'function', id: 'todo-veto', name: 'TodoList', arguments: '{}' },
      toolCalls: [],
      args: {},
      execution: { approvalRule: 'TodoList' },
    });
    expect(decision?.kind).toBe('deny');
    expect(env.todo.get()).toEqual([]);

    await env.tower.exit();
    expect(env.todo.get()).toEqual([]);
    await env.todo.replace([{ title: 'after tower', status: 'pending' }]);
    expect(env.todo.get()).toEqual([{ title: 'after tower', status: 'pending' }]);
  });

  it('does not write a redundant todo clear record when todos are already empty on enter', async () => {
    const env = setupEnv('enter-empty');
    await restoreTestEventDispatcher(env.dispatcher, env.log, env.scope, []);
    const clearSpy: Mock<() => Promise<void>> = vi.spyOn(env.todo, 'clear');

    expect(await env.tower.enter()).toEqual({ entered: true });

    expect(clearSpy).not.toHaveBeenCalled();
    const records = await readRecords(env.log, env.scope);
    expect(records.some((record) => record.type === 'tools.update_store')).toBe(false);
  });

  it('clears leftover todos persisted by an older version when restoring an active tower, independent of instantiation order', async () => {
    for (const towerFirst of [true, false]) {
      const first = setupEnv(`legacy-source-${String(towerFirst)}`);
      await restoreTestEventDispatcher(first.dispatcher, first.log, first.scope, []);
      await first.todo.replace([{ title: 'leftover from old tower', status: 'in_progress' }]);
      const records = await readRecords(first.log, first.scope);
      records.push({
        type: 'tower_mode.enter',
        agentId: 'main',
        sessionId: SESSION_ID,
        time: Date.now(),
      } as WireRecord);

      const second = setupEnv(`legacy-restore-${String(towerFirst)}`, true, towerFirst);
      const { tower, todo } = second;

      await restoreTestEventDispatcher(
        second.dispatcher,
        second.log,
        second.scope,
        records,
      );

      expect(tower.isActive).toBe(true);
      expect(todo.get()).toEqual([]);
      await second.dispatcher.flush();
      const afterRestoreRecords = await readRecords(second.log, second.scope);
      const todoRecords = afterRestoreRecords.filter(
        (record) => record.type === 'tools.update_store',
      );
      const lastTodoRecord = todoRecords.at(-1) as unknown as ToolsUpdateStore;
      expect(lastTodoRecord.value).toEqual([]);

      const third = setupEnv(`legacy-restore-again-${String(towerFirst)}`, true);
      const thirdTodo = third.todo;
      await restoreTestEventDispatcher(
        third.dispatcher,
        third.log,
        third.scope,
        afterRestoreRecords,
      );
      expect(third.tower.isActive).toBe(true);
      expect(thirdTodo.get()).toEqual([]);
      await third.dispatcher.flush();
      const thirdRecords = await readRecords(third.log, third.scope);
      expect(
        thirdRecords.filter((record) => record.type === 'tools.update_store'),
      ).toHaveLength(todoRecords.length);
    }
  });

  it('leaves persisted todos untouched when restoring a session whose tower is not active', async () => {
    const first = setupEnv('inactive-source');
    await restoreTestEventDispatcher(first.dispatcher, first.log, first.scope, []);
    await first.todo.replace([{ title: 'normal todo outside tower', status: 'in_progress' }]);
    const records = await readRecords(first.log, first.scope);

    const second = setupEnv('inactive-restore');
    await restoreTestEventDispatcher(second.dispatcher, second.log, second.scope, records);

    expect(second.tower.isActive).toBe(false);
    expect(second.todo.get()).toEqual([
      { title: 'normal todo outside tower', status: 'in_progress' },
    ]);
  });

  it('does not clear todos when tower is not active on a non-main agent', async () => {
    const env = setupEnv('non-main', true, false, 'worker-1');
    await restoreTestEventDispatcher(env.dispatcher, env.log, env.scope, []);
    await env.todo.replace([{ title: 'worker own todo', status: 'in_progress' }]);

    expect(await env.tower.enter()).toEqual({ entered: false, reason: 'not-main-agent' });
    expect(env.todo.get()).toEqual([{ title: 'worker own todo', status: 'in_progress' }]);
  });

  it('clears todos rolled back by an undo that crosses tower entry while keeping tower active', async () => {
    const env = setupEnv('undo-active');
    await restoreTestEventDispatcher(env.dispatcher, env.log, env.scope, []);
    const items = [{ title: 'from before tower', status: 'in_progress' as const }];
    await env.todo.replace(items);
    expect(await env.tower.enter()).toEqual({ entered: true });
    expect(env.todo.get()).toEqual([]);

    const observed: (readonly TodoItem[])[] = [];
    env.todo.onDidChange((next) => observed.push(next));
    await env.todo.replace(items);
    await env.dispatcher.dispatch(new ContextUndone({ agentId: 'main', turns: 1 }));
    await env.dispatcher.flush();

    expect(env.tower.isActive).toBe(true);
    expect(env.todo.get()).toEqual([]);
    expect(observed.at(-1)).toEqual([]);
    const records = await readRecords(env.log, env.scope);
    const lastTodoRecord = records.filter((record) => record.type === 'tools.update_store').at(-1);
    expect((lastTodoRecord as unknown as ToolsUpdateStore).value).toEqual([]);
  });

  it('leaves todos rolled back by undo untouched when tower is not active', async () => {
    const env = setupEnv('undo-inactive');
    await restoreTestEventDispatcher(env.dispatcher, env.log, env.scope, []);
    const items = [{ title: 'normal todo', status: 'pending' as const }];
    const clearSpy = vi.spyOn(env.todo, 'clear');
    await env.todo.replace(items);

    await env.dispatcher.dispatch(new ContextUndone({ agentId: 'main', turns: 1 }));
    await env.dispatcher.flush();

    expect(clearSpy).not.toHaveBeenCalled();
    expect(env.todo.get()).toEqual(items);
  });

  it('does not enter tower when clearing existing todos fails on enter', async () => {
    const env = setupEnv('enter-clear-fails');
    await restoreTestEventDispatcher(env.dispatcher, env.log, env.scope, []);
    await env.todo.replace([{ title: 'pre-tower', status: 'pending' }]);
    vi.spyOn(env.todo, 'clear').mockRejectedValueOnce(new Error('todo store unavailable'));

    await expect(env.tower.enter()).rejects.toThrow('todo store unavailable');

    expect(env.tower.isActive).toBe(false);
    await env.dispatcher.flush();
    const records = await readRecords(env.log, env.scope);
    expect(records.some((record) => record.type === 'tower_mode.enter')).toBe(false);
  });

  it('still restores an active tower when clearing leftover todos fails', async () => {
    const first = setupEnv('restore-fail-source');
    await restoreTestEventDispatcher(first.dispatcher, first.log, first.scope, []);
    await first.todo.replace([{ title: 'leftover', status: 'in_progress' }]);
    const records = await readRecords(first.log, first.scope);
    records.push({
      type: 'tower_mode.enter',
      agentId: 'main',
      sessionId: SESSION_ID,
      time: Date.now(),
    } as WireRecord);

    const second = setupEnv('restore-fail-target');
    vi.spyOn(second.todo, 'clear').mockRejectedValueOnce(new Error('todo store unavailable'));

    await expect(
      restoreTestEventDispatcher(second.dispatcher, second.log, second.scope, records),
    ).resolves.toBeUndefined();
    expect(second.tower.isActive).toBe(true);
  });
});
