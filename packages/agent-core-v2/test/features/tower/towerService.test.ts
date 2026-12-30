import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { deferred, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { call, httpError, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type TestContext } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { registerAppendLogStore } from '../../persistence/appendLog';
import { createReminderStub } from '../reminder/stubs';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { TurnEnded } from '#/agent/loop/turnOps';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { PromptSubmitted } from '#/agent/prompt/promptEvents';
import { WarningIssued } from '#/agent/profile/profileOps';
import { isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { runWillBeginStepHooks, stubLoopWithHooks, type StubLoop } from '../../agent/loop/stubs';
import { TOWER_HANDOVER_ORIGIN_NAME, handoverAutoStopAtMs } from '#/features/tower/handover';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ToolAuthorizationDecision } from '#/agent/permissionPolicy/types';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { stubPermissionModeService } from '../../agent/permissionMode/stubs';

import { STATE_FILE, TowerStore, type TowerState } from '#/features/tower/protocol/index';
import { TowerCompleteOp, TowerReviewOp, TowerSendOp } from '#/features/tower/sandbox/ops/messaging';
import {
  IAgentTowerService,
  TOWER_FLAG_ID,
  towerEnterFailureMessage,
  type TowerEnterFailure,
} from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests, TOWER_TOOL_CONTRIBUTIONS } from '#/features/tower/towerFeature';
import {
  AgentTowerService,
  TOWER_AUTO_WAKE_COOLDOWN_MS,
  TOWER_AUTO_WAKE_LIMIT,
  TOWER_INBOX_WAKE_VARIANT,
  TOWER_MODE_TOOLS,
} from '#/features/tower/towerService';
import { towerKey, TowerInboxSent, type TowerInboxSentPayload } from '#/features/tower/towerOps';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { TaskTerminatedNotice } from '#/features/task/agent/taskOps';
import { IAgentTaskService } from '#/features/task/agent/task';
import { SubagentStarted } from '#/features/subagent/session/mirrorAgentRun';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { EventBusService } from '#/app/event/eventBusService';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { BashParserService } from '#/app/bashParser/bashParserService';
import { IConfigService } from '#/app/config/config';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { SessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinatorService';
import { stubConfigService } from '../../app/config/stubs';
import { Event } from '#/_base/event';
import { resetUnexpectedErrorHandler, setUnexpectedErrorHandler } from '#/_base/errors/unexpectedError';
import { IFeatureManager } from '#/app/feature/featureManager';
import { IFlagService } from '#/app/flag/flag';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  ISessionActivityView,
  type SessionPendingInteraction,
} from '#/session/sessionActivity/sessionActivity';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import type { ToolCall } from '#human/message';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ToolAccesses } from '#/tool/toolContract';
import { AGENT_WIRE_RECORD_KEY, type WireRecord } from '#/wire/record';

import { stubToolExecutorEvents, vetoOf, type TestToolHookContext, type ToolExecutorEventStubs } from '../../agent/toolExecutor/stubs';
import { runNativeTool as executeTool } from '../../tools/fixtures/execute-tool';
import { stubFlag } from '../../app/flag/stubs';
import { stubLog } from '../../_base/log/stubs';
import {
  appService,
  createTestAgent,
  openTestAgent,
  testkitAgentFixtures,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';
import {
  registerTestAgentWire,
  registerTestEventDispatcher,
  restoreTestEventDispatcher,
  testWireScope,
} from '../../wire/stubs';

const execFileAsync = promisify(execFile);

async function initGitRepo(repo: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.email', 'tower-test@example.com'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.name', 'Tower Test'], { cwd: repo });
}

_setTowerFeatureAssembledForTests(true);

const signal = new AbortController().signal;

let mainAgentContext: ReturnType<typeof makeAgentScopeContext>['agentContext'];

function stubMainAgentScope(ix: TestInstantiationService): void {
  const agentScope = makeAgentScopeContext({
    agentId: 'main',
    agentScope: testWireScope('wire', 'tower-test'),
    generation: 0,
  });
  ix.stub(IAgentScopeContext, agentScope);
  mainAgentContext = agentScope.agentContext;
  const bus = ix.get(IEventBus) as ISessionEventBus;
  if (typeof bus.activateAgent === 'function') {
    bus.activateAgent(agentScope.agentContext);
    ix.set(ISessionEventBus, bus);
  }
  ix.set(ISessionPermissionModeCoordinator, new SyncDescriptor(SessionPermissionModeCoordinator));
  ix.set(IBashParserService, new SyncDescriptor(BashParserService));
  ix.set(IConfigService, { ...stubConfigService(), onDidChangeConfiguration: Event.None });
}

function registerTowerToolServices(target: TestInstantiationService): void {
  for (const tool of TOWER_TOOL_CONTRIBUTIONS) {
    target.set(tool.id, new SyncDescriptor(tool.ctor));
  }
  target.set(IAgentToolRegistryService, new SyncDescriptor(AgentToolRegistryService));
  if (target.get(IAgentToolPolicyService) === undefined) {
    target.set(IAgentToolPolicyService, { isToolActive: () => true } as unknown as IAgentToolPolicyService);
  }
}

function registeredTowerToolNames(target: TestInstantiationService): string[] {
  return target
    .get(IAgentToolRegistryService)
    .list()
    .map((tool) => tool.name)
    .filter((name) => TOWER_MODE_TOOLS.includes(name));
}

const SORTED_TOWER_MODE_TOOLS: readonly string[] = [...TOWER_MODE_TOOLS].toSorted();

function publishAsMain(ix: TestInstantiationService, event: Parameters<IEventBus['publish']>[0]): void {
  ix.get(IEventBus).publish(event, mainAgentContext);
}

function dispatchTowerTurnEnded(ix: TestInstantiationService, turnId: number): Promise<void> {
  return ix.get(IEventDispatcher).dispatch(new TurnEnded({ agentId: 'main', turnId, reason: 'completed' }));
}

function toolCall(name: string, id: string): ToolCall {
  return { type: 'function', id, name, arguments: '{}' };
}

function hookContext(toolCalls: ToolCall[]): TestToolHookContext {
  return {
    turnId: 0,
    signal,
    toolCall: toolCalls[0]!,
    toolCalls,
    args: {},
    execution: { approvalRule: toolCalls[0]!.name },
  };
}

function writeHookContext(toolName: string, paths: readonly string[]): TestToolHookContext {
  const call = toolCall(toolName, `call_${toolName.toLowerCase()}`);
  return {
    turnId: 0,
    signal,
    toolCall: call,
    toolCalls: [call],
    args: {},
    execution: {
      approvalRule: toolName,
      accesses: paths.flatMap((path) => ToolAccesses.writeFile(path)),
    },
  };
}

describe('AgentTowerService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let executorEvents: ToolExecutorEventStubs;
  let permissionGateRan: boolean;
  let formatDenyMessage: Mock<(message: string) => string>;
  let telemetryTrack2: Mock<(event: string, properties?: unknown) => void>;
  let towerFlagOn: boolean;
  let loopStarted: boolean;
  let policyInactiveTools: string[];
  let liveSessions: Map<string, { busy: boolean; pendingInteraction: SessionPendingInteraction; exit: Mock<() => Promise<void>>; title?: string; metadataReadFails?: boolean }>;
  let fireUnitsChanged: () => void = () => {};

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix);
    ix.set(IEventBus, new SyncDescriptor(EventBusService));
    executorEvents = stubToolExecutorEvents();
    permissionGateRan = false;
    disposables.add(executorEvents.executor.registerPermitting(() => {
      permissionGateRan = true;
    }));
    ix.stub(IAgentToolExecutorService, executorEvents.executor);
    formatDenyMessage = vi.fn((message: string) => message);
    ix.stub(IAgentToolApprovalService, { formatDenyMessage });
    telemetryTrack2 = vi.fn();
    ix.stub(ITelemetryService, { track2: telemetryTrack2 });
    towerFlagOn = true;
    ix.stub(IFlagService, stubFlag((id) => towerFlagOn && id === TOWER_FLAG_ID));
    ix.stub(IAgentPermissionModeService, stubPermissionModeService(() => 'manual'));
    liveSessions = new Map();
    ix.stub(ISessionManager, {
      get: (id: string) => {
        const stub = liveSessions.get(id);
        if (stub === undefined) return undefined;
        return {
          accessor: {
            get: (token: unknown) => {
              if (token === (ISessionActivityView as unknown)) {
                return {
                  state: () => ({
                    busy: stub.busy,
                    mainTurnActive: stub.busy,
                    pendingInteraction: stub.pendingInteraction,
                  }),
                };
              }
              if (token === (IAgentLifecycleService as unknown)) {
                return {
                  handleOf: () => ({
                    accessor: {
                      get: (agentToken: unknown) =>
                        agentToken === (IAgentTowerService as unknown)
                          ? { exit: stub.exit }
                          : undefined,
                    },
                  }),
                };
              }
              if (token === (ISessionMetadata as unknown)) {
                return {
                  read: async () => {
                    if (stub.metadataReadFails === true) throw new Error('metadata read failed');
                    return { title: stub.title };
                  },
                };
              }
              return undefined;
            },
          },
        };
      },
    } as unknown as ISessionManager);
    ix.stub(IFeatureManager, {
      onDidChangeUnits: (handler: () => void) => {
        fireUnitsChanged = handler;
        return { dispose: () => {} };
      },
    } as unknown as IFeatureManager);
    loopStarted = false;
    policyInactiveTools = [];
    ix.stub(IAgentToolPolicyService, {
      isToolActive: (name: string) => !policyInactiveTools.includes(name),
    } as unknown as IAgentToolPolicyService);
    ix.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
      data: () => ({ profileName: undefined }),
      get started() { return loopStarted; },
    } as unknown as IAgentLoopService);
    registerTowerToolServices(ix);
    ix.stub(
      IAgentReminderService,
      createReminderStub(),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(ISessionContext, { cwd: '/nonexistent-tower-repo' } as unknown as ISessionContext);
    registerTestAgentWire(ix, testWireScope('wire', 'tower-test'), {
      log: ix.get(IAppendLogStore),
      eventBus: ix.get(IEventBus),
    });
    stubMainAgentScope(ix);
    registerTestEventDispatcher(ix);
    ix.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
  });
  afterEach(() => disposables.dispose());

  async function fire(
    ctx: TestToolHookContext,
  ): Promise<ToolAuthorizationDecision | undefined> {
    return executorEvents.fireBeforeExecute(ctx);
  }

  it('enter / exit toggle isActive and emit agent.status.updated via wire', async () => {
    const tower = ix.get(IAgentTowerService);
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );

    expect(tower.isActive).toBe(false);
    await expect(tower.enter()).resolves.toEqual({ entered: true });
    expect(tower.isActive).toBe(true);
    await tower.exit();
    expect(tower.isActive).toBe(false);
    loopStarted = true;
    await expect(tower.enter()).resolves.toEqual({ entered: true });
    expect(tower.isActive).toBe(true);
    await tower.exit();
    expect(tower.isActive).toBe(false);

    expect(events).toEqual([
      { type: 'agent.status.updated', towerMode: true },
      { type: 'agent.status.updated', towerMode: false },
      { type: 'agent.status.updated', towerMode: true },
      { type: 'agent.status.updated', towerMode: false },
    ]);
  });

  it('enter / exit are idempotent while already in that state', async () => {
    const tower = ix.get(IAgentTowerService);
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );

    await tower.exit();
    expect(tower.isActive).toBe(false);
    await tower.enter();
    await tower.enter();
    expect(tower.isActive).toBe(true);

    expect(events).toEqual([{ type: 'agent.status.updated', towerMode: true }]);
  });

  it('offers non-waiting branch leases and always releases them', async () => {
    const tower = ix.get(IAgentTowerService);
    let release!: () => void;
    const running = tower.withBranchLease(
      'feat/leased',
      () => new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    expect(tower.isBranchLeased('feat/leased')).toBe(true);
    await expect(tower.withBranchLease('feat/leased', () => Promise.resolve())).rejects.toThrow(
      /not waiting/,
    );
    await tower.withBranchLease('feat/other', () => Promise.resolve());
    release();
    await running;
    expect(tower.isBranchLeased('feat/leased')).toBe(false);

    await expect(
      tower.withBranchLease('feat/leased', () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect(tower.isBranchLeased('feat/leased')).toBe(false);
  });

  it('tracks tower_mode_enter and tower_mode_exit on transitions only', async () => {
    const tower = ix.get(IAgentTowerService);

    await tower.enter();
    expect(telemetryTrack2).toHaveBeenCalledWith('tower_mode_enter', {
      outcome: 'entered',
      reason: undefined,
    });

    telemetryTrack2.mockClear();
    await tower.exit();
    expect(telemetryTrack2).toHaveBeenCalledWith('tower_mode_exit', { reason: 'user' });

    telemetryTrack2.mockClear();
    await tower.exit();
    expect(telemetryTrack2).not.toHaveBeenCalled();
  });

  it('enter(base) prepares the workspace base and records the session owner', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-base-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['branch', 'develop'], { cwd: repo });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-base' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('develop');

      expect(tower.isActive).toBe(true);
      const state = await new TowerStore(repo).load();
      expect(state.base).toBe('develop');
      expect(state.sessionId).toBe('session-base');

      await tower.exit();
      expect(tower.isActive).toBe(false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) creates the branch from HEAD, switches to it, and initializes the workspace on a fresh tower', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-create-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-create' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('integration');

      expect(tower.isActive).toBe(true);
      const { stdout: checkout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo });
      expect(checkout.trim()).toBe('integration');
      const { stdout: branchTip } = await execFileAsync('git', ['rev-parse', 'integration'], { cwd: repo });
      const { stdout: mainTip } = await execFileAsync('git', ['rev-parse', 'main'], { cwd: repo });
      expect(branchTip).toBe(mainTip);
      const state = await new TowerStore(repo).load();
      expect(state.base).toBe('integration');
      expect(state.sessionId).toBe('session-create');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) rejects an invalid branch name and does not activate', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-bad-base-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-base' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter('no..dots')).rejects.toThrow('git checkout -b no..dots failed');

      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
      expect(await new TowerStore(repo).isInitialized()).toBe(false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) rebases an already-initialized workspace when no missions are open', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-existing-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['branch', 'develop'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-previous', 'main');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-next' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('develop');

      expect(tower.isActive).toBe(true);
      const state = await store.load();
      expect(state.base).toBe('develop');
      const { stdout: checkout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo });
      expect(checkout.trim()).toBe('main');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) creates the missing branch and rebases an already-initialized workspace', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-rebase-create-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-previous', 'main');
      await writeFile(join(repo, 'README.md'), '# dirty wip\n');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-next' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('add-new-feature');

      expect(tower.isActive).toBe(true);
      const { stdout: checkout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo });
      expect(checkout.trim()).toBe('add-new-feature');
      const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd: repo });
      expect(status.trim()).toBe('');
      const { stdout: wip } = await execFileAsync('git', ['show', 'add-new-feature:README.md'], { cwd: repo });
      expect(wip.trim()).toBe('# dirty wip');
      expect((await store.load()).base).toBe('add-new-feature');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) re-anchors the workspace while missions are open', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-reanchor-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['branch', 'develop'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-previous', 'main');
      await store.plan([{ title: 'engine', scope: ['src/engine/**'] }]);
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-next' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('develop');

      expect(tower.isActive).toBe(true);
      const state = await store.load();
      expect(state.base).toBe('develop');
      expect(state.missions).toHaveLength(1);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) on a dirty checkout commits the changes onto the new base and switches to it', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-dirty-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const { stdout: mainTip } = await execFileAsync('git', ['rev-parse', 'main'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# dirty wip\n');
      await writeFile(join(repo, 'wip-note.ts'), 'export const wip = 1;\n');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-dirty' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('integration');

      expect(tower.isActive).toBe(true);
      const { stdout: checkout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo });
      expect(checkout.trim()).toBe('integration');
      const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd: repo });
      expect(status.trim()).toBe('');
      const { stdout: wipReadme } = await execFileAsync('git', ['show', 'integration:README.md'], { cwd: repo });
      expect(wipReadme.trim()).toBe('# dirty wip');
      const { stdout: wipNew } = await execFileAsync('git', ['show', 'integration:wip-note.ts'], { cwd: repo });
      expect(wipNew).toContain('export const wip = 1;');
      const { stdout: mainTipAfter } = await execFileAsync('git', ['rev-parse', 'main'], { cwd: repo });
      expect(mainTipAfter).toBe(mainTip);
      const store = new TowerStore(repo);
      expect((await store.load()).base).toBe('integration');

      await store.plan([{ title: 'engine', scope: ['src/**'] }]);
      const mission = (await store.load()).missions[0]!;
      const added = await store.addWorktree(mission.worktree, mission.branch, 'integration');
      expect(added.spawnBase).toBeUndefined();
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) refuses a checkout with unmerged paths', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-unmerged-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['checkout', '-b', 'side'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# side\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'side'], { cwd: repo });
      await execFileAsync('git', ['checkout', 'main'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# main\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'main'], { cwd: repo });
      await execFileAsync('git', ['merge', 'side'], { cwd: repo }).catch(() => {});
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-unmerged' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter('integration')).rejects.toThrow('unmerged paths');

      expect(tower.isActive).toBe(false);
      const { stdout: branches } = await execFileAsync('git', ['branch', '--list', 'integration'], { cwd: repo });
      expect(branches.trim()).toBe('');
      expect(await new TowerStore(repo).isInitialized()).toBe(false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('re-enter while active only prepares the base again and does not re-dispatch', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-rebase-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['branch', 'develop'], { cwd: repo });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-base' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);
      const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
      disposables.add(
        ix.get(IEventBus).subscribe((e) => {
          if (e.type === 'agent.status.updated') {
            events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
          }
        }),
      );

      await tower.enter();

      await tower.enter('develop');
      expect(tower.isActive).toBe(true);
      expect((await new TowerStore(repo).load()).base).toBe('develop');

      await tower.enter('develop');
      await tower.enter();
      expect(tower.isActive).toBe(true);

      expect(events).toEqual([{ type: 'agent.status.updated', towerMode: true }]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('records a tower worker death into the tower protocol on task termination', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-death-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        missionId: 'M1',
        spawnedAt: new Date().toISOString(),
      });
      const infos: { msg: string; payload?: unknown }[] = [];
      ix.stub(ILogService, {
        ...stubLog(),
        info: (msg: string, payload?: unknown) => {
          infos.push({ msg, payload });
        },
      });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);
      await tower.enter();
      const deathRecorded = deferred();
      const originalMarkDied = TowerStore.prototype.markAgentDied;
      const markSpy = vi
        .spyOn(TowerStore.prototype, 'markAgentDied')
        .mockImplementation(function (this: TowerStore, agentId, status, reason, sessionId) {
          const pending = originalMarkDied.call(this, agentId, status, reason, sessionId);
          void pending.then(
            () => deathRecorded.resolve(),
            () => deathRecorded.resolve(),
          );
          return pending;
        });
      try {
        publishAsMain(
          ix,
          new TaskTerminatedNotice({
            agentId: 'main',
            info: {
              taskId: 'agent-dead1',
              kind: 'agent',
              description: 'tower worker w1: engine',
              status: 'failed',
              stopReason: 'provider blew up',
              startedAt: 1,
              endedAt: 2,
              agentId: 'agent-w1',
              subagentType: 'tower-worker',
            },
          }),
        );
        await deathRecorded.promise;
      } finally {
        markSpy.mockRestore();
      }

      const state = await store.load();
      expect(state.roster.agents[0]?.deathStatus).toBe('failed');
      expect(state.roster.agents[0]?.diedAt).toBeDefined();
      expect(state.roster.agents[0]?.deathReason).toBe('provider blew up');
      const activityLog = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
      expect(activityLog).toContain(' died ');
      expect(activityLog).toContain('session=session-main');
      expect(activityLog).toContain(`pid=${String(process.pid)}`);

      const notice = infos.find((entry) => entry.msg === 'tower: marking roster agent died');
      expect(notice?.payload).toMatchObject({
        event: 'TaskTerminatedNotice',
        agentId: 'agent-w1',
        taskId: 'agent-dead1',
        status: 'failed',
        stopReason: 'provider blew up',
        sessionId: 'session-main',
        pid: process.pid,
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('ignores completions and non-roster agents when recording deaths', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-death-skip-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        spawnedAt: new Date().toISOString(),
      });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const info = {
        taskId: 'agent-fine1',
        kind: 'agent' as const,
        description: 'tower worker w1: engine',
        startedAt: 1,
        endedAt: 2,
        agentId: 'agent-w1',
        subagentType: 'tower-worker',
      };
      const deathSettled = deferred();
      const originalMarkDied = TowerStore.prototype.markAgentDied;
      const markSpy = vi
        .spyOn(TowerStore.prototype, 'markAgentDied')
        .mockImplementation(function (this: TowerStore, agentId, status, reason, sessionId) {
          const pending = originalMarkDied.call(this, agentId, status, reason, sessionId);
          void pending.then(() => deathSettled.resolve(), () => deathSettled.resolve());
          return pending;
        });
      try {
        publishAsMain(
          ix,
          new TaskTerminatedNotice({ agentId: 'main', info: { ...info, status: 'completed' } }),
        );
        publishAsMain(
          ix,
          new TaskTerminatedNotice({
            agentId: 'main',
            info: { ...info, agentId: 'agent-stranger', status: 'failed' },
          }),
        );

        await deathSettled.promise;
        expect(markSpy).toHaveBeenCalledTimes(1);
        expect(markSpy).toHaveBeenCalledWith('agent-stranger', 'failed', undefined, 'session-main');
        const state = await store.load();
        expect(state.roster.agents[0]?.diedAt).toBeUndefined();
      } finally {
        markSpy.mockRestore();
      }
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('clears the death mark when the agent starts again', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-revive-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        missionId: 'M1',
        spawnedAt: new Date().toISOString(),
      });
      await store.markAgentDied('agent-w1', 'failed', 'provider blew up');
      const infos: { msg: string; payload?: unknown }[] = [];
      ix.stub(ILogService, {
        ...stubLog(),
        info: (msg: string, payload?: unknown) => {
          infos.push({ msg, payload });
        },
      });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);
      await tower.enter();
      const deathCleared = deferred();
      const originalClearDied = TowerStore.prototype.clearAgentDied;
      const clearSpy = vi
        .spyOn(TowerStore.prototype, 'clearAgentDied')
        .mockImplementation(function (this: TowerStore, agentId, sessionId) {
          const pending = originalClearDied.call(this, agentId, sessionId);
          void pending.then(
            () => deathCleared.resolve(),
            () => deathCleared.resolve(),
          );
          return pending;
        });
      try {
        publishAsMain(ix, new SubagentStarted({ subagentId: 'agent-w1' }));
        await deathCleared.promise;
      } finally {
        clearSpy.mockRestore();
      }

      const state = await store.load();
      expect(state.roster.agents[0]?.diedAt).toBeUndefined();
      expect(state.roster.agents[0]?.deathStatus).toBeUndefined();
      const log = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
      expect(log).toContain('revived');
      expect(log).toContain('session=session-main');
      expect(log).toContain(`pid=${String(process.pid)}`);

      const notice = infos.find((entry) => entry.msg === 'tower: clearing roster agent death mark');
      expect(notice?.payload).toMatchObject({
        event: 'SubagentStarted',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        pid: process.pid,
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('does not record or clear deaths while tower mode is inactive', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-death-inactive-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        spawnedAt: new Date().toISOString(),
      });
      await store.markAgentDied('agent-w1', 'failed', 'provider blew up');
      const infos: { msg: string; payload?: unknown }[] = [];
      ix.stub(ILogService, {
        ...stubLog(),
        info: (msg: string, payload?: unknown) => {
          infos.push({ msg, payload });
        },
      });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);
      expect(tower.isActive).toBe(false);

      const markSpy = vi.spyOn(TowerStore.prototype, 'markAgentDied');
      const clearSpy = vi.spyOn(TowerStore.prototype, 'clearAgentDied');
      try {
        publishAsMain(
          ix,
          new TaskTerminatedNotice({
            agentId: 'main',
            info: {
              taskId: 'agent-dead2',
              kind: 'agent',
              description: 'tower worker w1: engine',
              status: 'failed',
              stopReason: 'provider blew up',
              startedAt: 1,
              endedAt: 2,
              agentId: 'agent-w1',
              subagentType: 'tower-worker',
            },
          }),
        );
        publishAsMain(ix, new SubagentStarted({ subagentId: 'agent-w1' }));

        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(markSpy).not.toHaveBeenCalled();
        expect(clearSpy).not.toHaveBeenCalled();
      } finally {
        markSpy.mockRestore();
        clearSpy.mockRestore();
      }
      const state = await store.load();
      expect(state.roster.agents[0]?.diedAt).toBeDefined();
      expect(infos.some((entry) => entry.msg.startsWith('tower:'))).toBe(false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('leaves the roster untouched when another session owns the tower store', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-death-foreign-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        spawnedAt: new Date().toISOString(),
      });
      await store.registerAgent({
        name: 'w2',
        kind: 'worker',
        agentId: 'agent-w2',
        sessionId: 'session-main',
        spawnedAt: new Date().toISOString(),
      });
      const infos: { msg: string; payload?: unknown }[] = [];
      const bothSkipped = deferred();
      ix.stub(ILogService, {
        ...stubLog(),
        info: (msg: string, payload?: unknown) => {
          infos.push({ msg, payload });
          if (infos.filter((entry) => entry.msg.includes('skipping')).length === 2) bothSkipped.resolve();
        },
      });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);
      await tower.enter();
      expect(tower.isActive).toBe(true);

      const stateFile = store.abs(STATE_FILE);
      const owned = JSON.parse(await readFile(stateFile, 'utf8')) as TowerState;
      owned.sessionId = 'session-other';
      await writeFile(stateFile, `${JSON.stringify(owned, null, 2)}\n`);
      await store.markAgentDied('agent-w2', 'failed', 'provider blew up');

      publishAsMain(
        ix,
        new TaskTerminatedNotice({
          agentId: 'main',
          info: {
            taskId: 'agent-dead3',
            kind: 'agent',
            description: 'tower worker w1: engine',
            status: 'failed',
            stopReason: 'provider blew up',
            startedAt: 1,
            endedAt: 2,
            agentId: 'agent-w1',
            subagentType: 'tower-worker',
          },
        }),
      );
      publishAsMain(ix, new SubagentStarted({ subagentId: 'agent-w2' }));

      await bothSkipped.promise;
      const state = await store.load();
      expect(state.roster.agents[0]?.diedAt).toBeUndefined();
      expect(state.roster.agents[1]?.diedAt).toBeDefined();

      const activityLog = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
      expect(activityLog.split('\n').filter((line) => line.includes(' died '))).toHaveLength(1);
      expect(activityLog).not.toContain(' revived ');

      const skips = infos.filter((entry) => entry.msg.includes('skipping'));
      expect(skips.map((entry) => entry.msg).toSorted()).toEqual([
        'tower: skipping roster agent death clear — tower store is owned by another session',
        'tower: skipping roster agent death mark — tower store is owned by another session',
      ]);
      expect(skips.find((entry) => entry.msg.includes('death mark'))?.payload).toMatchObject({
        event: 'TaskTerminatedNotice',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        owner: 'session-other',
        pid: process.pid,
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) rebases the workspace while tower mode is already active', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-rebase-active-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['branch', 'develop'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main', 'main');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('main');
      expect(tower.isActive).toBe(true);

      await tower.enter('develop');

      expect((await store.load()).base).toBe('develop');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('dispatch persists enter/exit records and replay rebuilds the flag (silent)', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }
    expect(records).toEqual([
      { type: 'tower_mode.enter', agentId: 'main', time: expect.any(Number) },
    ]);

    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-replay'), {
      log: ix2.get(IAppendLogStore),
    });
    stubMainAgentScope(ix2);
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.get(IAgentStateService).contributeState(towerKey);
    await restoreTestEventDispatcher(
      dispatcher,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'tower-replay'),
      records,
    );
    expect(ix2.get(IAgentStateService).get(towerKey)).toBe(true);
  });

  it('replays legacy v1 tower_mode records written without a payload', async () => {
    const records: WireRecord[] = [
      { type: 'tower_mode.enter', time: 1 },
      { type: 'tower_mode.exit', time: 2 },
      { type: 'tower_mode.enter', time: 3 },
    ];

    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-legacy'), {
      log: ix2.get(IAppendLogStore),
    });
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.get(IAgentStateService).contributeState(towerKey);
    await restoreTestEventDispatcher(
      dispatcher,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'tower-legacy'),
      records,
    );
    expect(ix2.get(IAgentStateService).get(towerKey)).toBe(true);
  });

  it('leaves AskUserQuestion alone while tower mode is active (the tower may ask)', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const decision = await fire(hookContext([toolCall('AskUserQuestion', 'call_ask')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('abstains on AskUserQuestion while tower mode is inactive', async () => {
    ix.get(IAgentTowerService);

    const decision = await fire(hookContext([toolCall('AskUserQuestion', 'call_ask')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('vetoes TodoList while tower mode is active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const decision = await fire(hookContext([toolCall('TodoList', 'call_todo')]));

    expect(decision).toEqual({
      kind: 'deny',
      result: {
        output: expect.stringContaining('TodoList is not available while tower mode is active'),
        isError: true,
      },
    });
    expect(permissionGateRan).toBe(false);
    expect(formatDenyMessage).toHaveBeenCalledTimes(1);
  });

  it('abstains on TodoList while tower mode is inactive', async () => {
    ix.get(IAgentTowerService);

    const decision = await fire(hookContext([toolCall('TodoList', 'call_todo')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('vetoes AgentSwarm while tower mode is active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const decision = await fire(hookContext([toolCall('AgentSwarm', 'call_swarm')]));

    expect(decision).toEqual({
      kind: 'deny',
      result: {
        output: expect.stringContaining('AgentSwarm is not available while tower mode is active'),
        isError: true,
      },
    });
    expect(vetoOf(decision)?.output).toContain('tower.spawn');
    expect(vetoOf(decision)?.output).toContain('mutually exclusive');
    expect(vetoOf(decision)?.output).toContain('exit tower mode first');
    expect(permissionGateRan).toBe(false);
    expect(formatDenyMessage).toHaveBeenCalledTimes(1);
  });

  it('abstains on AgentSwarm while tower mode is inactive', async () => {
    ix.get(IAgentTowerService);

    const decision = await fire(hookContext([toolCall('AgentSwarm', 'call_swarm')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('abstains on other tools while tower mode is active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const decision = await fire(hookContext([toolCall('Bash', 'call_bash')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  function goalHookContext(
    toolName: 'CreateGoal' | 'UpdateGoal',
    args: Record<string, unknown>,
  ): TestToolHookContext {
    const call = toolCall(toolName, `call_${toolName.toLowerCase()}`);
    return {
      turnId: 0,
      signal,
      toolCall: call,
      toolCalls: [call],
      args,
      execution: { approvalRule: toolName },
    };
  }

  it('vetoes CreateGoal while tower mode is active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const decision = await fire(goalHookContext('CreateGoal', { objective: 'x' }));

    expect(decision).toEqual({
      kind: 'deny',
      result: {
        output: expect.stringContaining('CreateGoal is not available while tower mode is active'),
        isError: true,
      },
    });
    expect(vetoOf(decision)?.output).toContain('mutually exclusive');
    expect(vetoOf(decision)?.output).toContain('exit tower mode first');
    expect(permissionGateRan).toBe(false);
    expect(formatDenyMessage).toHaveBeenCalledTimes(1);
  });

  it('abstains on CreateGoal while tower mode is inactive', async () => {
    ix.get(IAgentTowerService);

    const decision = await fire(goalHookContext('CreateGoal', { objective: 'x' }));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('vetoes an UpdateGoal resume while tower mode is active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const decision = await fire(goalHookContext('UpdateGoal', { status: 'active' }));

    expect(decision).toEqual({
      kind: 'deny',
      result: {
        output: expect.stringContaining(
          'Resuming a goal is not available while tower mode is active',
        ),
        isError: true,
      },
    });
    expect(vetoOf(decision)?.output).toContain('exit tower mode first');
    expect(permissionGateRan).toBe(false);
    expect(formatDenyMessage).toHaveBeenCalledTimes(1);
  });

  it('abstains on an UpdateGoal complete while tower mode is active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const decision = await fire(goalHookContext('UpdateGoal', { status: 'complete' }));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('denies tower tools while the tower flag is off, even with the mode active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();
    expect(tower.isActive).toBe(true);
    towerFlagOn = false;

    const decision = await fire(hookContext([toolCall('TowerExec', 'call_td')]));

    expect(decision).toEqual({
      kind: 'deny',
      result: {
        output: expect.stringContaining('The tower experiment is disabled'),
        isError: true,
      },
    });
    expect(permissionGateRan).toBe(false);
    expect(formatDenyMessage).toHaveBeenCalledTimes(1);
  });

  it('enter() reports experiment-off while the tower flag is off', async () => {
    towerFlagOn = false;
    const tower = ix.get(IAgentTowerService);
    const events: { readonly type: string }[] = [];
    disposables.add(
      ix.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') events.push({ type: e.type });
      }),
    );

    await expect(tower.enter()).resolves.toEqual({ entered: false, reason: 'experiment-off' });

    expect(tower.isActive).toBe(false);
    expect(events).toEqual([]);
  });

  it('enter() reports feature-not-assembled until the feature is assembled — a live flag flip needs a restart', async () => {
    _setTowerFeatureAssembledForTests(false);
    try {
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter()).resolves.toEqual({ entered: false, reason: 'feature-not-assembled' });

      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      _setTowerFeatureAssembledForTests(true);
    }
  });

  it('enter() rejects activation when TowerExec is disabled by the session tool policy', async () => {
    policyInactiveTools.push('TowerExec');
    const tower = ix.get(IAgentTowerService);

    await expect(tower.enter()).resolves.toEqual({ entered: false, reason: 'tool-unavailable' });
    expect(tower.isActive).toBe(false);
  });

  it('publishes towerMode:false when the tower feature becomes unavailable while active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();
    expect(tower.isActive).toBe(true);
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );

    _setTowerFeatureAssembledForTests(false);
    try {
      fireUnitsChanged();

      expect(tower.isActive).toBe(false);
      expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: false });
    } finally {
      _setTowerFeatureAssembledForTests(true);
    }
  });

  it('publishes towerMode:false when the flag is disabled through a live config change', async () => {
    let fireConfigChanged: () => void = () => {};
    ix.stub(IConfigService, {
      onDidChangeConfiguration: (handler: () => void) => {
        fireConfigChanged = handler;
        return { dispose: () => {} };
      },
    } as unknown as IConfigService);
    const tower = ix.get(IAgentTowerService);
    await tower.enter();
    expect(tower.isActive).toBe(true);
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );

    towerFlagOn = false;
    fireConfigChanged();

    expect(tower.isActive).toBe(false);
    expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: false });

    towerFlagOn = true;
    fireConfigChanged();

    expect(tower.isActive).toBe(true);
    expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: true });
  });

  function stubLiveSession(
    id: string,
    init: { busy?: boolean; pendingInteraction?: SessionPendingInteraction; title?: string; metadataReadFails?: boolean } = {},
  ): Mock<() => Promise<void>> {
    const exit = vi.fn(() => Promise.resolve());
    liveSessions.set(id, {
      busy: init.busy ?? false,
      pendingInteraction: init.pendingInteraction ?? 'none',
      exit,
      title: init.title,
      metadataReadFails: init.metadataReadFails,
    });
    return exit;
  }

  it('enter() reports owned-by-live-session with the owner id while a busy foreign session owns the tower in this process', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-foreign-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      stubLiveSession('session-original', { busy: true });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter()).resolves.toEqual({
        entered: false,
        reason: 'owned-by-live-session',
        owner: 'session-original',
      });

      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) rejects a non-owner re-anchor while a live owner is busy and leaves the store untouched', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-reanchor-denied-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['branch', 'develop'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original', 'main');

      stubLiveSession('session-original', { busy: true });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter('develop')).resolves.toEqual({
        entered: false,
        reason: 'owned-by-live-session',
        owner: 'session-original',
      });

      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
      const state = await store.load();
      expect(state.base).toBe('main');
      expect(state.sessionId).toBe('session-original');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter(base) lets the owning session re-anchor the workspace base', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-owner-reanchor-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await execFileAsync('git', ['branch', 'develop'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main', 'main');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter('develop');

      expect(tower.isActive).toBe(true);
      expect((await store.load()).base).toBe('develop');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() reports owned-by-live-session while the owning session waits on an interaction', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-pending-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      stubLiveSession('session-original', { pendingInteraction: 'approval' });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter()).resolves.toEqual({
        entered: false,
        reason: 'owned-by-live-session',
        owner: 'session-original',
      });

      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() includes the live owner session title in the owned-by-live-session result', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-owner-title-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      stubLiveSession('session-original', { busy: true, title: 'Tower docs polish' });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter()).resolves.toEqual({
        entered: false,
        reason: 'owned-by-live-session',
        owner: 'session-original',
        ownerTitle: 'Tower docs polish',
      });

      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() bootstraps a non-git directory before preparing the requested base', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tower-enter-nogit-'));
    try {
      await writeFile(join(dir, 'notes.md'), '# scratch\n');
      ix.stub(ISessionContext, { cwd: dir, sessionId: 'session-fresh' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      const result = await tower.enter('tower-base');

      expect(result).toEqual({ entered: true });
      expect(tower.isActive).toBe(true);
      const { stdout: subject } = await execFileAsync('git', ['log', '-1', '--format=%s'], {
        cwd: dir,
      });
      expect(subject.trim()).toBe(
        'tower: snapshot of uncommitted base checkout changes (base tower-base)',
      );
      const { stdout: branch } = await execFileAsync('git', ['symbolic-ref', '--short', 'HEAD'], {
        cwd: dir,
      });
      expect(branch.trim()).toBe('tower-base');
      const { stdout: tracked } = await execFileAsync('git', ['ls-files'], { cwd: dir });
      expect(tracked).toContain('notes.md');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('enter() degrades to the owner id when the live owner has only a placeholder title', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-owner-untitled-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      stubLiveSession('session-original', { busy: true, title: 'New Session' });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      const result = await tower.enter();

      expect(result).toEqual({
        entered: false,
        reason: 'owned-by-live-session',
        owner: 'session-original',
        ownerTitle: undefined,
      });
      if (!result.entered) {
        expect(towerEnterFailureMessage(result)).toBe(
          'another live session owns the workspace tower (session session-original)',
        );
      }
      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() degrades to the owner id when the live owner metadata cannot be read', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-owner-unreadable-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      stubLiveSession('session-original', { busy: true, metadataReadFails: true });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      const result = await tower.enter();

      expect(result).toEqual({
        entered: false,
        reason: 'owned-by-live-session',
        owner: 'session-original',
        ownerTitle: undefined,
      });
      if (!result.entered) {
        expect(towerEnterFailureMessage(result)).toBe(
          'another live session owns the workspace tower (session session-original)',
        );
      }
      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() takes the tower over from a live but idle owner session', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-takeover-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      const ownerExit = stubLiveSession('session-original');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter();

      expect(tower.isActive).toBe(true);
      expect(ownerExit).toHaveBeenCalledTimes(1);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() awaits the outgoing owner\'s release before adopting the roster', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-takeover-order-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original');
      await store.registerAgent({
        name: 'worker-stale',
        agentId: 'agent-0',
        sessionId: 'session-original',
        kind: 'worker',
        spawnedAt: new Date().toISOString(),
      });

      let releaseResolve: (() => void) | undefined;
      const ownerExit = stubLiveSession('session-original');
      ownerExit.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            releaseResolve = resolve;
          }),
      );
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const adoptSpy = vi.spyOn(TowerStore.prototype, 'adopt');
      try {
        const tower = ix.get(IAgentTowerService);
        const entered = tower.enter();

        await vi.waitFor(() => expect(ownerExit).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(adoptSpy).not.toHaveBeenCalled();

        releaseResolve!();
        await entered;

        expect(adoptSpy).toHaveBeenCalledTimes(1);
        expect(tower.isActive).toBe(true);
        const state = await store.load();
        expect(state.sessionId).toBe('session-fork');
        expect(state.roster.agents).toEqual([]);
      } finally {
        adoptSpy.mockRestore();
      }
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() adopts the tower once the owning session is gone — TowerInit stays reachable', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-stale-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter();

      expect(tower.isActive).toBe(true);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() refuses to activate when the roster adoption cannot be persisted', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-adopt-fail-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original');
      await writeFile(join(repo, '.tower/comms/state.json'), '{corrupted\n');

      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter()).rejects.toThrow(/failed to adopt the tower workspace roster/);
      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() refuses to activate when the tower state is unreadable', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-state-unreadable-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original');
      await rm(join(repo, '.tower/comms/state.json'), { force: true });
      await mkdir(join(repo, '.tower/comms/state.json'));

      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await expect(tower.enter()).rejects.toThrow(/failed to adopt the tower workspace roster/);
      expect(tower.isActive).toBe(false);
      expect(registeredTowerToolNames(ix)).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('enter() retires the previous session\'s roster without requiring TowerInit', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-enter-roster-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original');
      await store.registerAgent({
        name: 'worker-stale',
        agentId: 'agent-0',
        sessionId: 'session-original',
        kind: 'worker',
        spawnedAt: new Date().toISOString(),
      });

      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter();

      const state = await store.load();
      expect(state.sessionId).toBe('session-fork');
      expect(state.roster.agents).toEqual([]);
      const log = await store.recentLog(5);
      expect(
        log.some((line) => line.includes(' adopt ') && line.includes('session=session-fork')),
      ).toBe(true);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('exit() releases workspace ownership recorded under this session', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-exit-release-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter();
      await tower.exit();

      expect(tower.isActive).toBe(false);
      await vi.waitFor(async () => {
        expect((await store.load()).sessionId).toBeUndefined();
      });
      const log = await store.recentLog(5);
      expect(log.some((line) => line.includes(' release ') && line.includes('session=session-main'))).toBe(true);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('exit() keeps workspace ownership recorded under another session', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-exit-foreign-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-fork' } as unknown as ISessionContext);
      const tower = ix.get(IAgentTowerService);

      await tower.enter();
      expect(tower.isActive).toBe(true);
      await store.adopt('session-third');

      let releaseSettled = Promise.resolve();
      const originalRelease = TowerStore.prototype.release;
      const releaseSpy = vi
        .spyOn(TowerStore.prototype, 'release')
        .mockImplementation(function (this: TowerStore, sessionId) {
          const pending = originalRelease.call(this, sessionId);
          releaseSettled = pending.then(
            () => undefined,
            () => undefined,
          );
          return pending;
        });
      try {
        await tower.exit();

        await vi.waitFor(() => expect(releaseSpy).toHaveBeenCalledWith('session-fork'));
        await releaseSettled;
        expect(tower.isActive).toBe(false);
        expect((await store.load()).sessionId).toBe('session-third');
      } finally {
        releaseSpy.mockRestore();
      }
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('does not veto TodoList while the tower flag is off, even with tower mode persisted active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();
    expect(tower.isActive).toBe(true);
    towerFlagOn = false;

    const decision = await fire(hookContext([toolCall('TodoList', 'call_todo')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
    expect(tower.isActive).toBe(false);
  });

  it('does not veto AgentSwarm while the tower flag is off, even with tower mode persisted active', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();
    expect(tower.isActive).toBe(true);
    towerFlagOn = false;

    const decision = await fire(hookContext([toolCall('AgentSwarm', 'call_swarm')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
    expect(tower.isActive).toBe(false);
  });

  it('enter and exit flip only tower state and never register or unregister tools', async () => {
    const tower = ix.get(IAgentTowerService);
    const registry = ix.get(IAgentToolRegistryService);
    const registerSpy = vi.spyOn(registry, 'register');
    const unregisterSpy = vi.spyOn(registry, 'unregister');

    await expect(tower.enter()).resolves.toEqual({ entered: true });
    expect(tower.isActive).toBe(true);
    await tower.exit();
    expect(tower.isActive).toBe(false);
    await expect(tower.enter()).resolves.toEqual({ entered: true });
    expect(tower.isActive).toBe(true);

    expect(registerSpy).not.toHaveBeenCalled();
    expect(unregisterSpy).not.toHaveBeenCalled();
  });

  it('enter reports not-main-agent and is inert on a non-main agent', async () => {
    ix.stub(
      IAgentScopeContext,
      makeAgentScopeContext({ agentId: 'test-agent', agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
    );
    const tower = ix.get(IAgentTowerService);

    await expect(tower.enter()).resolves.toEqual({ entered: false, reason: 'not-main-agent' });

    expect(tower.isActive).toBe(false);
    expect(registeredTowerToolNames(ix)).toEqual([]);

    await tower.exit();
    expect(registeredTowerToolNames(ix)).toEqual([]);
  });

  it('restore registers the tower tool set even with the loop already started and re-emits the status', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }
    expect(records).toEqual([
      { type: 'tower_mode.enter', agentId: 'main', time: expect.any(Number) },
    ]);

    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
    ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
    ix2.stub(ITelemetryService, { track2: () => {} });
    ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
    ix2.stub(ILogService, stubLog());
    ix2.stub(ISessionContext, { cwd: '/nonexistent-tower-repo' } as unknown as ISessionContext);
    ix2.stub(
      IAgentReminderService,
      createReminderStub(),
    );
    ix2.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
      started: true,
    } as unknown as IAgentLoopService);
    Object.assign(ix2.get(IAgentLoopService), {
      data: () => ({ profileName: undefined }),
    });
    registerTowerToolServices(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-restore'), {
      log: ix2.get(IAppendLogStore),
      eventBus: ix2.get(IEventBus),
    });
    stubMainAgentScope(ix2);
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix2.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );
    ix2.get(IAgentTowerService);

    await restoreTestEventDispatcher(
      dispatcher,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'tower-restore'),
      records,
    );

    expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: true });
  });

  it('exit clears persisted tower state even while the tower flag is off', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();
    expect(tower.isActive).toBe(true);

    towerFlagOn = false;
    expect(tower.isActive).toBe(false);

    await tower.exit();

    towerFlagOn = true;
    expect(tower.isActive).toBe(false);
  });

  it('keeps tower mode active across profile status updates', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    publishAsMain(ix, new AgentStatusUpdated({ agentId: 'main' }));

    expect(tower.isActive).toBe(true);
  });

  it('restore keeps the feature inert while the tower flag is off', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
    ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
    ix2.stub(ITelemetryService, { track2: () => {} });
    ix2.stub(IFlagService, stubFlag(() => false));
    ix2.stub(ILogService, stubLog());
    ix2.stub(ISessionContext, { cwd: '/nonexistent-tower-repo' } as unknown as ISessionContext);
    ix2.stub(
      IAgentReminderService,
      createReminderStub(),
    );
    ix2.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
    } as unknown as IAgentLoopService);
    Object.assign(ix2.get(IAgentLoopService), {
      data: () => ({ profileName: undefined }),
    });
    registerTowerToolServices(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-restore-flag-off'), {
      log: ix2.get(IAppendLogStore),
      eventBus: ix2.get(IEventBus),
    });
    stubMainAgentScope(ix2);
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix2.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );
    const restored = ix2.get(IAgentTowerService);

    await restoreTestEventDispatcher(
      dispatcher,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'tower-restore-flag-off'),
      records,
    );

    expect(restored.isActive).toBe(false);
    expect(registeredTowerToolNames(ix2)).toEqual([]);
    expect(events).toEqual([{ type: 'agent.status.updated', towerMode: false }]);
  });

  it('restore keeps a persisted enter record inert on a non-main agent', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    expect(records).toEqual([{ type: 'tower_mode.enter', agentId: 'main', time: expect.any(Number) }]);
    const foreign = await restoreOnChild(records);
    expect(foreign.entered).toBe(false);
    expect(foreign.errors).toEqual([expect.objectContaining({ message: expect.stringContaining("Malformed wire record type 'tower_mode.enter'") })]);

    const own = await restoreOnChild(records.map(record => ({ ...record, agentId: 'test-agent' })));
    expect(own.errors).toEqual([]);
    expect(own.entered).toBe(true);
  });

  async function restoreOnChild(records: WireRecord[]) {
    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
    ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
    ix2.stub(ITelemetryService, { track2: () => {} });
    ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
    ix2.stub(ILogService, stubLog());
    ix2.stub(ISessionContext, { cwd: '/nonexistent-tower-repo' } as unknown as ISessionContext);
    ix2.stub(
      IAgentReminderService,
      createReminderStub(),
    );
    ix2.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
    } as unknown as IAgentLoopService);
    Object.assign(ix2.get(IAgentLoopService), {
      data: () => ({ profileName: undefined }),
    });
    registerTowerToolServices(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-restore-non-main'), {
      agentId: 'test-agent',
      log: ix2.get(IAppendLogStore),
      eventBus: ix2.get(IEventBus),
    });
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix2.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );
    const restored = ix2.get(IAgentTowerService);

    const errors: unknown[] = [];
    setUnexpectedErrorHandler(error => errors.push(error));
    try {
      await restoreTestEventDispatcher(
        dispatcher,
        ix2.get(IAppendLogStore),
        testWireScope('wire', 'tower-restore-non-main'),
        records,
      );
    } finally {
      resetUnexpectedErrorHandler();
    }
    expect(restored.isActive).toBe(false);
    expect(registeredTowerToolNames(ix2)).toEqual([]);
    expect(events).toEqual([]);
    return { entered: ix2.get(IAgentStateService).get(towerKey), errors };
  }

  it('exits a replayed tower mode when the store owner is another session (fork)', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    const repo = await mkdtemp(join(tmpdir(), 'tower-fork-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      const ix2 = disposables.add(new TestInstantiationService());
      ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
      registerAppendLogStore(ix2);
      ix2.set(IEventBus, new SyncDescriptor(EventBusService));
      ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
      ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
      ix2.stub(ITelemetryService, { track2: () => {} });
      ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
      ix2.stub(ILogService, stubLog());
      ix2.stub(ISessionManager, {
        get: (id: string) => (id === 'session-original' ? {} : undefined),
      } as unknown as ISessionManager);
      ix2.stub(ISessionContext, {
        cwd: repo,
        sessionId: 'session-fork',
      } as unknown as ISessionContext);
      ix2.stub(
        IAgentReminderService,
        createReminderStub(),
      );
      ix2.stub(IAgentLoopService, {
        get: () => [],
        getActiveToolNames: () => undefined,
        beforeStart: () => ({ dispose: () => {} }),
      } as unknown as IAgentLoopService);
      Object.assign(ix2.get(IAgentLoopService), {
        data: () => ({ profileName: undefined }),
      });
      registerTowerToolServices(ix2);
      registerTestAgentWire(ix2, testWireScope('wire', 'tower-fork-restore'), {
        log: ix2.get(IAppendLogStore),
        eventBus: ix2.get(IEventBus),
      });
      stubMainAgentScope(ix2);
      const dispatcher = registerTestEventDispatcher(ix2);
      ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
      const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
      disposables.add(
        ix2.get(IEventBus).subscribe((e) => {
          if (e.type === 'agent.status.updated') {
            events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
          }
        }),
      );
      const restored = ix2.get(IAgentTowerService);

      let releaseSettled = Promise.resolve();
      const originalRelease = TowerStore.prototype.release;
      const releaseSpy = vi
        .spyOn(TowerStore.prototype, 'release')
        .mockImplementation(function (this: TowerStore, sessionId) {
          const pending = originalRelease.call(this, sessionId);
          releaseSettled = pending.then(
            () => undefined,
            () => undefined,
          );
          return pending;
        });
      try {
        await restoreTestEventDispatcher(
          dispatcher,
          ix2.get(IAppendLogStore),
          testWireScope('wire', 'tower-fork-restore'),
          records,
        );

        expect(restored.isActive).toBe(false);
        expect(registeredTowerToolNames(ix2)).toEqual([]);
        expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: false });
        await vi.waitFor(() => expect(releaseSpy).toHaveBeenCalledWith('session-fork'));
        await releaseSettled;
        expect((await new TowerStore(repo).load()).sessionId).toBe('session-original');
      } finally {
        releaseSpy.mockRestore();
      }
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('keeps a replayed tower mode when the store owner session is gone — and adopts the workspace', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    const repo = await mkdtemp(join(tmpdir(), 'tower-fork-stale-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original');
      await store.registerAgent({
        name: 'worker-stale',
        agentId: 'agent-0',
        sessionId: 'session-original',
        kind: 'worker',
        spawnedAt: new Date().toISOString(),
      });

      const ix2 = disposables.add(new TestInstantiationService());
      ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
      registerAppendLogStore(ix2);
      ix2.set(IEventBus, new SyncDescriptor(EventBusService));
      ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
      ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
      ix2.stub(ITelemetryService, { track2: () => {} });
      ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
      ix2.stub(ILogService, stubLog());
      ix2.stub(ISessionManager, {
        get: () => undefined,
      } as unknown as ISessionManager);
      ix2.stub(ISessionContext, {
        cwd: repo,
        sessionId: 'session-fork',
      } as unknown as ISessionContext);
      ix2.stub(
        IAgentReminderService,
        createReminderStub(),
      );
      ix2.stub(IAgentLoopService, {
        get: () => [],
        getActiveToolNames: () => undefined,
        beforeStart: () => ({ dispose: () => {} }),
      } as unknown as IAgentLoopService);
      Object.assign(ix2.get(IAgentLoopService), {
        data: () => ({ profileName: undefined }),
      });
      registerTowerToolServices(ix2);
      registerTestAgentWire(ix2, testWireScope('wire', 'tower-fork-stale-restore'), {
        log: ix2.get(IAppendLogStore),
        eventBus: ix2.get(IEventBus),
      });
      stubMainAgentScope(ix2);
      const dispatcher = registerTestEventDispatcher(ix2);
      ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
      const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
      disposables.add(
        ix2.get(IEventBus).subscribe((e) => {
          if (e.type === 'agent.status.updated') {
            events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
          }
        }),
      );
      const restored = ix2.get(IAgentTowerService);

      await restoreTestEventDispatcher(
        dispatcher,
        ix2.get(IAppendLogStore),
        testWireScope('wire', 'tower-fork-stale-restore'),
        records,
      );

      expect(restored.isActive).toBe(true);
        expect(events).not.toContainEqual({ type: 'agent.status.updated', towerMode: false });
      const state = await new TowerStore(repo).load();
      expect(state.sessionId).toBe('session-fork');
      expect(state.roster.agents).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('deactivates a replayed tower mode when the stale-owner adoption fails', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    const repo = await mkdtemp(join(tmpdir(), 'tower-fork-adopt-fail-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-original');
      await store.registerAgent({
        name: 'worker-stale',
        agentId: 'agent-0',
        sessionId: 'session-original',
        kind: 'worker',
        spawnedAt: new Date().toISOString(),
      });

      const ix2 = disposables.add(new TestInstantiationService());
      ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
      registerAppendLogStore(ix2);
      ix2.set(IEventBus, new SyncDescriptor(EventBusService));
      ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
      ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
      ix2.stub(ITelemetryService, { track2: () => {} });
      ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
      ix2.stub(ILogService, stubLog());
      ix2.stub(ISessionManager, {
        get: () => undefined,
      } as unknown as ISessionManager);
      ix2.stub(ISessionContext, {
        cwd: repo,
        sessionId: 'session-fork',
      } as unknown as ISessionContext);
      ix2.stub(IAgentReminderService, createReminderStub());
      ix2.stub(IAgentLoopService, {
        get: () => [],
        getActiveToolNames: () => undefined,
        beforeStart: () => ({ dispose: () => {} }),
      } as unknown as IAgentLoopService);
      Object.assign(ix2.get(IAgentLoopService), {
        data: () => ({ profileName: undefined }),
      });
      registerTowerToolServices(ix2);
      registerTestAgentWire(ix2, testWireScope('wire', 'tower-fork-adopt-fail-restore'), {
        log: ix2.get(IAppendLogStore),
        eventBus: ix2.get(IEventBus),
      });
      stubMainAgentScope(ix2);
      const dispatcher = registerTestEventDispatcher(ix2);
      ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
      const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
      disposables.add(
        ix2.get(IEventBus).subscribe((e) => {
          if (e.type === 'agent.status.updated') {
            events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
          }
        }),
      );
      const restored = ix2.get(IAgentTowerService);

      const adoptSpy = vi
        .spyOn(TowerStore.prototype, 'adopt')
        .mockRejectedValue(new Error('EACCES: permission denied'));
      try {
        await restoreTestEventDispatcher(
          dispatcher,
          ix2.get(IAppendLogStore),
          testWireScope('wire', 'tower-fork-adopt-fail-restore'),
          records,
        );

        expect(restored.isActive).toBe(false);
        expect(registeredTowerToolNames(ix2)).toEqual([]);
        expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: false });
        const state = await new TowerStore(repo).load();
        expect(state.sessionId).toBe('session-original');
      } finally {
        adoptSpy.mockRestore();
      }
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('exits a replayed tower mode on a fork restored while the flag is off when the owner is live', async () => {
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    const repo = await mkdtemp(join(tmpdir(), 'tower-fork-flag-off-'));
    try {
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-original');

      const ix2 = disposables.add(new TestInstantiationService());
      ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
      registerAppendLogStore(ix2);
      ix2.set(IEventBus, new SyncDescriptor(EventBusService));
      ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
      ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
      ix2.stub(ITelemetryService, { track2: () => {} });
      ix2.stub(IFlagService, stubFlag(() => false));
      ix2.stub(ILogService, stubLog());
      ix2.stub(ISessionManager, {
        get: (id: string) => (id === 'session-original' ? {} : undefined),
      } as unknown as ISessionManager);
      ix2.stub(ISessionContext, {
        cwd: repo,
        sessionId: 'session-fork',
      } as unknown as ISessionContext);
      ix2.stub(
        IAgentReminderService,
        createReminderStub(),
      );
      ix2.stub(IAgentLoopService, {
        get: () => [],
        getActiveToolNames: () => undefined,
        beforeStart: () => ({ dispose: () => {} }),
      } as unknown as IAgentLoopService);
      Object.assign(ix2.get(IAgentLoopService), {
        data: () => ({ profileName: undefined }),
      });
      registerTowerToolServices(ix2);
      registerTestAgentWire(ix2, testWireScope('wire', 'tower-fork-flag-off-restore'), {
        log: ix2.get(IAppendLogStore),
        eventBus: ix2.get(IEventBus),
      });
      stubMainAgentScope(ix2);
      const dispatcher = registerTestEventDispatcher(ix2);
      ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
      const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
      disposables.add(
        ix2.get(IEventBus).subscribe((e) => {
          if (e.type === 'agent.status.updated') {
            events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
          }
        }),
      );
      const restored = ix2.get(IAgentTowerService);

      await restoreTestEventDispatcher(
        dispatcher,
        ix2.get(IAppendLogStore),
        testWireScope('wire', 'tower-fork-flag-off-restore'),
        records,
      );

      expect(restored.isActive).toBe(false);
      expect(registeredTowerToolNames(ix2)).toEqual([]);
      expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: false });
      expect(ix2.get(IAgentStateService).get(towerKey)).toBe(false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('exits a replayed tower mode without a store when the enter record belongs to another session', async () => {
    ix.stub(ISessionContext, {
      cwd: '/nonexistent-tower-repo',
      sessionId: 'session-original',
    } as unknown as ISessionContext);
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
    ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
    ix2.stub(ITelemetryService, { track2: () => {} });
    ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
    ix2.stub(ILogService, stubLog());
    ix2.stub(ISessionManager, {
      get: (id: string) => (id === 'session-original' ? {} : undefined),
    } as unknown as ISessionManager);
    ix2.stub(ISessionContext, {
      cwd: '/nonexistent-tower-repo',
      sessionId: 'session-fork',
    } as unknown as ISessionContext);
    ix2.stub(
      IAgentReminderService,
      createReminderStub(),
    );
    ix2.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
    } as unknown as IAgentLoopService);
    Object.assign(ix2.get(IAgentLoopService), {
      data: () => ({ profileName: undefined }),
    });
    registerTowerToolServices(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-fork-noinit'), {
      log: ix2.get(IAppendLogStore),
      eventBus: ix2.get(IEventBus),
    });
    stubMainAgentScope(ix2);
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix2.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );
    const restored = ix2.get(IAgentTowerService);

    await restoreTestEventDispatcher(
      dispatcher,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'tower-fork-noinit'),
      records,
    );

    expect(restored.isActive).toBe(false);
    expect(registeredTowerToolNames(ix2)).toEqual([]);
    expect(events).toContainEqual({ type: 'agent.status.updated', towerMode: false });
  });

  it('restores a pre-init tower mode on the owning session even without a store', async () => {
    ix.stub(ISessionContext, {
      cwd: '/nonexistent-tower-repo',
      sessionId: 'session-owner',
    } as unknown as ISessionContext);
    const tower = ix.get(IAgentTowerService);
    await tower.enter();

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'tower-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }

    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
    ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
    ix2.stub(ITelemetryService, { track2: () => {} });
    ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
    ix2.stub(ILogService, stubLog());
    ix2.stub(ISessionContext, {
      cwd: '/nonexistent-tower-repo',
      sessionId: 'session-owner',
    } as unknown as ISessionContext);
    ix2.stub(
      IAgentReminderService,
      createReminderStub(),
    );
    ix2.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
    } as unknown as IAgentLoopService);
    Object.assign(ix2.get(IAgentLoopService), {
      data: () => ({ profileName: undefined }),
    });
    registerTowerToolServices(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-resume-noinit'), {
      log: ix2.get(IAppendLogStore),
      eventBus: ix2.get(IEventBus),
    });
    stubMainAgentScope(ix2);
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
    const events: { readonly type: string; readonly towerMode?: boolean }[] = [];
    disposables.add(
      ix2.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, towerMode: (e as AgentStatusUpdated).towerMode });
        }
      }),
    );
    const restored = ix2.get(IAgentTowerService);

    await restoreTestEventDispatcher(
      dispatcher,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'tower-resume-noinit'),
      records,
    );

    expect(restored.isActive).toBe(true);
    expect(events).not.toContainEqual({ type: 'agent.status.updated', towerMode: false });
  });

  it('restore does not register tower tools while tower mode is inactive', async () => {
    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.stub(IAgentToolExecutorService, stubToolExecutorEvents().executor);
    ix2.stub(IAgentToolApprovalService, { formatDenyMessage });
    ix2.stub(ITelemetryService, { track2: () => {} });
    ix2.stub(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID));
    ix2.stub(ILogService, stubLog());
    ix2.stub(ISessionContext, { cwd: '/nonexistent-tower-repo' } as unknown as ISessionContext);
    ix2.stub(
      IAgentReminderService,
      createReminderStub(),
    );
    ix2.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      get: () => [],
    } as unknown as IAgentLoopService);
    Object.assign(ix2.get(IAgentLoopService), {
      data: () => ({ profileName: undefined }),
    });
    registerTowerToolServices(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'tower-restore-idle'), {
      log: ix2.get(IAppendLogStore),
      eventBus: ix2.get(IEventBus),
    });
    stubMainAgentScope(ix2);
    const dispatcher = registerTestEventDispatcher(ix2);
    ix2.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
    ix2.get(IAgentTowerService);

    await restoreTestEventDispatcher(
      dispatcher,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'tower-restore-idle'),
      [],
    );

    expect(registeredTowerToolNames(ix2)).toEqual([]);
  });

  describe('tower-worker write guard', () => {
    const WORKER_AGENT_ID = 'agent-worker-1';
    let repo: string;
    let worktree: string;

    async function git(cwd: string, ...args: string[]): Promise<void> {
      await execFileAsync('git', args, { cwd });
    }

    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), 'tower-guard-test-'));
      await git(repo, 'init', '-b', 'main');
      await git(repo, 'config', 'user.email', 'tower-test@example.com');
      await git(repo, 'config', 'user.name', 'Tower Test');
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await git(repo, 'add', 'README.md');
      await git(repo, 'commit', '-m', 'initial');
      const store = new TowerStore(repo);
      await store.init();
      await store.registerAgent({
        name: 'agent-build',
        agentId: WORKER_AGENT_ID,
        kind: 'worker',
        missionId: 'M1',
        worktree: 'wt-1',
        branch: 'feat/build',
        spawnedAt: new Date().toISOString(),
      });
      worktree = join(repo, '.tower/worktrees/wt-1');

      ix.stub(IAgentLoopService, {
        ...ix.get(IAgentLoopService),
        data: () => ({ profileName: 'tower-worker' }),
      } as unknown as IAgentLoopService);
      ix.stub(
        IAgentScopeContext,
        makeAgentScopeContext({ agentId: WORKER_AGENT_ID, agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
      );
      ix.stub(ISessionContext, { cwd: repo } as unknown as ISessionContext);
    });

    afterEach(async () => {
      await rm(repo, { recursive: true, force: true });
    });

    it('allows a worker Write inside its own worktree', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(writeHookContext('Write', [`${worktree}/src/gemm.cpp`]));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it.runIf(process.platform === 'win32')('allows a worker Write inside its own worktree spelled in another case on Windows', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(writeHookContext('Write', [`${worktree.toUpperCase()}/src/gemm.cpp`]));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('denies a worker Write outside its worktree', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(
        writeHookContext('Edit', [`${repo}/src/gemm.cpp`, `${repo}/.tower/worktrees/wt-2/x.ts`]),
      );

      expect(vetoOf(decision)?.isError).toBe(true);
      const output = vetoOf(decision)?.output;
      expect(output).toContain(`tower workers may only write inside their own worktree (${worktree})`);
      expect(output).toContain(`${repo}/src/gemm.cpp`);
      expect(output).toContain(`${repo}/.tower/worktrees/wt-2/x.ts`);
      expect(output).toContain('tower.finding');
      expect(output).toContain('tower.send');
      expect(permissionGateRan).toBe(false);
      expect(formatDenyMessage).toHaveBeenCalledTimes(1);
    });

    it('abstains on non-Write/Edit tools for a worker', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(hookContext([toolCall('Bash', 'call_bash')]));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('guards worker writes even while the tower flag is off — isolation is identity-scoped', async () => {
      towerFlagOn = false;
      ix.get(IAgentTowerService);

      const decision = await fire(writeHookContext('Write', [`${repo}/src/gemm.cpp`]));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain(
        'tower workers may only write inside their own worktree',
      );
      expect(permissionGateRan).toBe(false);
      expect(formatDenyMessage).toHaveBeenCalledTimes(1);
    });

    it('abstains when the agent is not a tower worker', async () => {
      ix.stub(IAgentLoopService, {
        ...ix.get(IAgentLoopService),
        data: () => ({ profileName: 'coder' }),
      } as unknown as IAgentLoopService);
      ix.get(IAgentTowerService);

      const decision = await fire(writeHookContext('Write', [`${repo}/src/gemm.cpp`]));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('abstains when the worker has no roster entry', async () => {
      ix.stub(
        IAgentScopeContext,
        makeAgentScopeContext({ agentId: 'agent-unregistered', agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
      );
      ix.get(IAgentTowerService);

      const decision = await fire(writeHookContext('Write', [`${repo}/src/gemm.cpp`]));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('follows the latest roster entry when the agent id collides with a stale session registration', async () => {
      const file = join(repo, '.tower/comms/state.json');
      const state = JSON.parse(await readFile(file, 'utf8')) as {
        roster: { agents: Record<string, unknown>[] };
      };
      state.roster.agents.unshift({
        name: 'worker-stale',
        agentId: WORKER_AGENT_ID,
        kind: 'worker',
        missionId: 'M29',
        worktree: 'wt-29',
        branch: 'feat/stale',
        spawnedAt: '2026-09-13T08:00:00.000Z',
      });
      await writeFile(file, `${JSON.stringify(state, null, 2)}\n`);
      ix.get(IAgentTowerService);

      const decision = await fire(writeHookContext('Write', [`${worktree}/src/gemm.cpp`]));

      expect(decision).toBeUndefined();
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });
  });

  describe('TowerSendOp inbox wake signal', () => {
    let repo: string;
    let bus: EventBusService;
    let sent: { from: string; to: string; subject: string }[];

    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), 'tower-send-signal-'));
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      await store.plan([{ title: 'Build engine', scope: ['src/engine/**'] }]);
      await execFileAsync('git', ['branch', 'feat/build-engine'], { cwd: repo });
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        missionId: 'M1',
        spawnedAt: new Date().toISOString(),
      });
      await store.updateMission('tower', 'M1', { owner: 'w1' }, { silent: true });
      await store.registerAgent({
        name: 'w2',
        kind: 'worker',
        agentId: 'agent-w2',
        sessionId: 'session-main',
        spawnedAt: new Date().toISOString(),
      });
      bus = new EventBusService();
      disposables.add(bus);
      sent = [];
      disposables.add(
        bus.subscribe(TowerInboxSent, (event) => {
          sent.push({ from: event.from, to: event.to, subject: event.subject });
        }),
      );
    });

    afterEach(async () => {
      await rm(repo, { recursive: true, force: true });
    });

    async function sendAs(
      agentId: string,
      input: { to: string; subject: string; body: string },
    ): Promise<void> {
      const tool = new TowerSendOp(
        { cwd: repo } as unknown as ISessionContext,
        makeAgentScopeContext({ agentId, agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
        bus,
        { handlers: () => [] } as unknown as IAgentToolExecutorService,
        { handleOf: () => undefined } as unknown as IAgentLifecycleService,
      );
      const result = await executeTool(tool, { turnId: 0, toolCallId: 'call_send', args: input, signal });
      expect(result.isError).toBeFalsy();
    }

    it('publishes an inbox event when a worker messages the tower', async () => {
      await sendAs('agent-w1', { to: 'tower', subject: 'need wider scope', body: 'x' });

      expect(sent).toEqual([{ from: 'w1', to: 'tower', subject: 'need wider scope' }]);
    });

    it('includes stored message references and mission metadata in the inbox event', async () => {
      let payload: TowerInboxSent | undefined;
      disposables.add(
        bus.subscribe(TowerInboxSent, (event) => {
          payload = event;
        }),
      );

      await sendAs('agent-w1', { to: 'tower', subject: 'digest me', body: 'x' });

      expect(payload?.messageId).toBeTruthy();
      expect(payload?.file).toBeTruthy();
      expect(payload?.sentAt).toBeTruthy();
      expect(payload?.missionId).toBe('M1');
      const raw = await readFile(join(repo, payload!.file!), 'utf8');
      expect(raw).toContain(payload!.messageId);
      expect(raw).toContain(payload!.sentAt);
    });

    it('publishes an inbox event when a worker broadcasts', async () => {
      await sendAs('agent-w1', { to: 'all', subject: 'fyi fleet', body: 'x' });

      expect(sent).toEqual([{ from: 'w1', to: 'all', subject: 'fyi fleet' }]);
    });

    it('stays silent for a direct agent-to-agent message', async () => {
      await sendAs('agent-w1', { to: 'w2', subject: 'side channel', body: 'x' });

      expect(sent).toEqual([]);
    });

    it('stays silent when the tower itself broadcasts', async () => {
      await sendAs('main', { to: 'all', subject: 'tower broadcast', body: 'x' });

      expect(sent).toEqual([]);
    });

    it('steers a non-clean review to its owner and wakes the tower without duplicate messages', async () => {
      const store = new TowerStore(repo);
      await store.registerAgent({
        name: 'r1',
        kind: 'reviewer',
        agentId: 'agent-r1',
        sessionId: 'session-main',
        reviewTarget: 'feat/build-engine',
        reviewMissionId: 'M1',
        spawnedAt: new Date().toISOString(),
      });
      const submissions: string[] = [];
      const lockStates: boolean[] = [];
      disposables.add(
        bus.subscribe(TowerInboxSent, () => {
          lockStates.push(existsSync(join(repo, `${STATE_FILE}.lock`)));
        }),
      );
      const ownerLoop = {
        snapshot: () => ({ state: 'running' }),
        notify: (entry: unknown) => {
          lockStates.push(existsSync(join(repo, `${STATE_FILE}.lock`)));
          submissions.push(JSON.stringify(entry));
        },
      };
      const tool = new TowerReviewOp(
        { cwd: repo } as unknown as ISessionContext,
        makeAgentScopeContext({ agentId: 'agent-r1', agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
        bus,
        {
          handlers: () => {
            lockStates.push(existsSync(join(repo, `${STATE_FILE}.lock`)));
            return [];
          },
        } as unknown as IAgentToolExecutorService,
        {
          handleOf: (agentId: string) =>
            agentId === 'agent-w1'
              ? {
                  accessor: {
                    get: (token: unknown) => (token === IAgentLoopService ? ownerLoop : undefined),
                  },
                }
              : undefined,
        } as unknown as IAgentLifecycleService,
      );

      const result = await executeTool(tool, {
        turnId: 0,
        toolCallId: 'call_review',
        args: {
          target: 'feat/build-engine',
          status: 'p1-1items',
          merge: 'hold',
          findings: 'problem',
          decision: 'fix it',
        },
        signal,
      });

      expect(result.isError).toBeFalsy();
      expect(result.output).toContain('notified: w1, tower');
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toContain('review-result');
      expect(sent).toEqual([{ from: 'r1', to: 'tower', subject: 'review-result' }]);
      const messages = await store.readInbox('tower', 20);
      expect(messages.filter((item) => item.subject === 'review-result')).toHaveLength(2);
      expect(messages.filter((item) => item.to === 'w1')).toHaveLength(1);
      expect(messages.filter((item) => item.to === 'tower')).toHaveLength(1);
      expect(lockStates.length).toBeGreaterThan(0);
      expect(lockStates).not.toContain(true);
    });

    it('wakes the tower for TowerComplete only after the state lock is released', async () => {
      await execFileAsync('git', ['checkout', 'feat/build-engine'], { cwd: repo });
      await mkdir(join(repo, 'src/engine'), { recursive: true });
      await writeFile(join(repo, 'src/engine/engine.ts'), 'export const engine = 1;\n');
      await execFileAsync('git', ['add', 'src/engine/engine.ts'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'engine work'], { cwd: repo });
      await execFileAsync('git', ['checkout', 'main'], { cwd: repo });
      const lockStates: boolean[] = [];
      disposables.add(
        bus.subscribe(TowerInboxSent, () => {
          lockStates.push(existsSync(join(repo, `${STATE_FILE}.lock`)));
        }),
      );
      const tool = new TowerCompleteOp(
        { cwd: repo } as unknown as ISessionContext,
        makeAgentScopeContext({ agentId: 'agent-w1', agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
        bus,
        { handlers: () => [] } as unknown as IAgentToolExecutorService,
        { handleOf: () => undefined } as unknown as IAgentLifecycleService,
      );

      const result = await executeTool(tool, {
        turnId: 0,
        toolCallId: 'call_complete',
        args: { report: 'completed the engine' },
        signal,
      });

      expect(result.isError).toBeFalsy();
      expect(result.output).toContain('mission M1 persisted as completed');
      expect(sent).toEqual([{ from: 'w1', to: 'tower', subject: 'review-request' }]);
      expect(lockStates).toEqual([false]);
      const store = new TowerStore(repo);
      expect((await store.load()).missions[0]?.status).toBe('completed');
      expect((await store.readInbox('tower', 20)).filter((item) => item.action === 'complete')).toHaveLength(1);
    });

    it('redelivers a reused completion message after an initial publish failure', async () => {
      await execFileAsync('git', ['checkout', 'feat/build-engine'], { cwd: repo });
      await mkdir(join(repo, 'src/engine'), { recursive: true });
      await writeFile(join(repo, 'src/engine/engine.ts'), 'export const engine = 1;\n');
      await execFileAsync('git', ['add', 'src/engine/engine.ts'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'engine work'], { cwd: repo });
      await execFileAsync('git', ['checkout', 'main'], { cwd: repo });
      const tool = new TowerCompleteOp(
        { cwd: repo } as unknown as ISessionContext,
        makeAgentScopeContext({ agentId: 'agent-w1', agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
        bus,
        { handlers: () => [] } as unknown as IAgentToolExecutorService,
        { handleOf: () => undefined } as unknown as IAgentLifecycleService,
      );
      const publish = vi.spyOn(bus, 'publish').mockImplementationOnce(() => {
        throw new Error('forced publish failure');
      });
      try {
        await expect(
          executeTool(tool, {
            turnId: 0,
            toolCallId: 'call_complete_publish',
            args: { report: 'completed after publish failure' },
            signal,
          }),
        ).resolves.toMatchObject({ isError: true, output: expect.stringContaining('forced publish failure') });
        const store = new TowerStore(repo);
        expect((await store.load()).missions[0]?.status).toBe('completed');
        expect((await store.readInbox('tower', 20)).filter((item) => item.action === 'complete')).toHaveLength(1);
        publish.mockRestore();

        const result = await executeTool(tool, {
          turnId: 0,
          toolCallId: 'call_complete_publish_retry',
          args: { report: 'completed after publish failure' },
          signal,
        });

        expect(result.isError).toBeFalsy();
        expect(result.output).toContain('reused the stored message');
        expect(sent).toEqual([{ from: 'w1', to: 'tower', subject: 'review-request' }]);
        expect((await store.readInbox('tower', 20)).filter((item) => item.action === 'complete')).toHaveLength(1);
      } finally {
        publish.mockRestore();
      }
    });
  });

  describe('inbox wake', () => {
    const model = useTestkitModel();
    let loop: StubLoop;

    beforeEach(() => {
      loop = stubLoopWithHooks();
      ix.stub(IAgentLoopService, loop);
      ix.stub(ISessionEventBus, ix.get(IEventBus) as ISessionEventBus);
    });

    function publishInbox(input: TowerInboxSentPayload): void {
      ix.get(IEventBus).publish(new TowerInboxSent(input));
    }

    async function flushWake(): Promise<void> {
      await vi
        .waitFor(
          () => {
            expect(loop.queue.hasPendingRequests()).toBe(true);
          },
          { timeout: 3000, interval: 5 },
        )
        .catch(() => {});
    }

    function drainWakeMessages(): ContextMessage[] {
      const start = loop.history().length;
      loop.drainNextBatch(loop);
      return loop.history().slice(start);
    }

    function wakeText(message: ContextMessage): string {
      return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    }

    async function wakeTextAfterBarrier(): Promise<string> {
      publishInbox({ from: 'w9', to: 'tower', subject: 'barrier' });
      await flushWake();
      const messages = drainWakeMessages();
      expect(messages).toHaveLength(1);
      expect(loop.snapshot().hasPendingRequests).toBe(false);
      return wakeText(messages[0]!);
    }

    it('wakes the main agent once when a worker messages the tower', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      publishInbox({ from: 'w1', to: 'tower', subject: 'need wider scope' });
      await flushWake();
      const messages = drainWakeMessages();

      expect(messages).toHaveLength(1);
      const message = messages[0]!;
      expect(message.role).toBe('user');
      expect(message.origin).toEqual({ kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT });
      const text = wakeText(message);
      expect(text).toContain('1 new tower inbox message');
      expect(text).toContain('w1');
      expect(text).toContain('need wider scope');
      expect(text).toContain('tower.inbox.list()');
    });

    it('pauses only reconcile wakes after consecutive wake turns without progress, delivers real inbox messages immediately, and resumes on a user prompt', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const wakeOrigin = { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT } as const;
      for (let index = 0; index < TOWER_AUTO_WAKE_LIMIT; index += 1) {
        const turn = loop.startTurn();
        publishAsMain(
          ix,
          new CoreLoopEvent({
            agentId: 'main',
            event: {
              type: 'turn.started', promptIds: [],
              turnId: turn.id,
              trigger: 'notify',
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'wake' }],
                attributes: { origin: wakeOrigin },
              },
            },
          }),
        );
        publishAsMain(
          ix,
          new CoreLoopEvent({
            agentId: 'main',
            event: { type: 'step.started', turnId: turn.id, step: 1, stepId: `step-${String(turn.id)}` },
          }),
        );
        publishAsMain(
          ix,
          new CoreLoopEvent({
            agentId: 'main',
            event: { type: 'turn.ended', promptIds: [], turnId: turn.id, outcome: { type: 'done' } },
          }),
        );
      }
      expect(tower.autoWakeState()).toEqual({
        consecutive: TOWER_AUTO_WAKE_LIMIT,
        limit: TOWER_AUTO_WAKE_LIMIT,
        paused: false,
      });

      publishInbox({ from: 'tower-reconcile', to: 'tower', subject: 'reconcile hold', messageId: 'msg-reconcile-hold' });
      await vi.waitFor(() => {
        expect(tower.autoWakeState().paused).toBe(true);
      });
      await Promise.resolve();
      expect(loop.queue.hasPendingRequests()).toBe(false);

      publishAsMain(ix, new PromptSubmitted({
        agentId: 'main',
        promptId: 'cron-hold',
        userMessageId: 'cron-hold',
        status: 'queued',
        content: [{ type: 'text', text: 'cron' }],
        origin: { kind: 'injection', variant: 'cron' },
        createdAt: new Date().toISOString(),
      }));
      expect(tower.autoWakeState().paused).toBe(true);

      publishInbox({ from: 'w1', to: 'tower', subject: 'fresh worker report', messageId: 'msg-real-during-cooldown' });
      await flushWake();
      const immediate = drainWakeMessages();
      expect(immediate).toHaveLength(1);
      expect(wakeText(immediate[0]!)).toContain('msg-real-during-cooldown');
      expect(wakeText(immediate[0]!)).toContain('msg-reconcile-hold');

      publishInbox({ from: 'tower-reconcile', to: 'tower', subject: 'still held', messageId: 'msg-reconcile-hold-2' });
      await vi.waitFor(() => {
        expect(tower.autoWakeState().paused).toBe(true);
      });
      await Promise.resolve();
      expect(loop.queue.hasPendingRequests()).toBe(false);

      publishAsMain(ix, new PromptSubmitted({
        agentId: 'main',
        promptId: 'user-resume',
        userMessageId: 'user-resume',
        status: 'queued',
        content: [{ type: 'text', text: 'continue' }],
        origin: { kind: 'user' },
        createdAt: new Date().toISOString(),
      }));
      await flushWake();
      const resumed = drainWakeMessages();
      expect(resumed).toHaveLength(1);
      expect(wakeText(resumed[0]!)).toContain('msg-reconcile-hold-2');
      expect(tower.autoWakeState().paused).toBe(false);
    });

    it('keeps automatic wakes running past the limit while the tower makes progress', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-progress-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        await store.registerAgent({
          name: 'w1',
          kind: 'worker',
          agentId: 'agent-w1',
          sessionId: 'session-main',
          spawnedAt: new Date().toISOString(),
        });
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();

        const wakeOrigin = { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT } as const;
        for (let index = 0; index < TOWER_AUTO_WAKE_LIMIT + 3; index += 1) {
          publishInbox({ from: 'w1', to: 'tower', subject: `report-${String(index)}`, messageId: `m-${String(index)}` });
          await flushWake();
          const drained = drainWakeMessages();
          expect(drained).toHaveLength(1);

          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: {
              type: 'turn.started', promptIds: [],
              turnId: 100 + index,
              trigger: 'notify',
              message: { role: 'user', content: [{ type: 'text', text: 'wake' }], attributes: { origin: wakeOrigin } },
            },
          }));
          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: { type: 'step.started', turnId: 100 + index, step: 1, stepId: `step-prog-${String(index)}` },
          }));
          tower.noteProgress();
          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: { type: 'turn.ended', promptIds: [], turnId: 100 + index, outcome: { type: 'done' } },
          }));
        }

        expect(tower.autoWakeState()).toMatchObject({ paused: false, consecutive: 0 });
        await store.send('w1', { to: 'tower', subject: 'clean review', body: 'ready' });
        publishInbox({ from: 'w1', to: 'tower', subject: 'clean review', messageId: 'after-limit' });
        await flushWake();
        const messages = drainWakeMessages();
        expect(messages).toHaveLength(1);
        expect(wakeText(messages[0]!)).toContain('clean review');
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('automatically retries paused reconcile wakes after cooldown while reconcile items remain', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-cooldown-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        await store.registerAgent({
          name: 'w1',
          kind: 'worker',
          agentId: 'agent-w1',
          sessionId: 'session-main',
          spawnedAt: new Date().toISOString(),
        });
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();

        const wakeOrigin = { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT } as const;
        for (let index = 0; index < TOWER_AUTO_WAKE_LIMIT; index += 1) {
          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: {
              type: 'turn.started', promptIds: [],
              turnId: 200 + index,
              trigger: 'notify',
              message: { role: 'user', content: [{ type: 'text', text: 'wake' }], attributes: { origin: wakeOrigin } },
            },
          }));
          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: { type: 'step.started', turnId: 200 + index, step: 1, stepId: `step-cool-${String(index)}` },
          }));
          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: { type: 'turn.ended', promptIds: [], turnId: 200 + index, outcome: { type: 'done' } },
          }));
        }

        publishInbox({
          from: 'tower-reconcile',
          to: 'tower',
          subject: 'unread inbox reconcile retry',
          messageId: 'msg-reconcile-cooldown',
        });
        await vi.waitFor(() => {
          expect(tower.autoWakeState().paused).toBe(true);
        });
        expect(tower.autoWakeState().resumeAt).toBeDefined();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        const internals = tower as unknown as { reconcileTick(): Promise<void> };
        await internals.reconcileTick();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          vi.setSystemTime(Date.now() + TOWER_AUTO_WAKE_COOLDOWN_MS + 1_000);
          await internals.reconcileTick();
        } finally {
          vi.useRealTimers();
        }

        await flushWake();
        const messages = drainWakeMessages();
        expect(messages).toHaveLength(1);
        expect(wakeText(messages[0]!)).toContain('msg-reconcile-cooldown');
        expect(tower.autoWakeState().paused).toBe(false);
        expect(loop.queue.hasPendingRequests()).toBe(false);
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    const wakeOrigin = { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT } as const;
    const ackInboxCall = (id: string) => call('TowerExec', {
      code: 'const list = await tower.inbox.list(); await tower.inbox.ack({ message_ids: list.map((m) => m.messageId) }); console.log(list.length);',
    }, { id });

    function atTime(nowMs: number, run: () => void): void {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(nowMs);
        run();
      } finally {
        vi.useRealTimers();
      }
    }

    async function reconcileAt(reconcileTick: () => Promise<void>, nowMs: number): Promise<void> {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(nowMs);
        await reconcileTick();
      } finally {
        vi.useRealTimers();
      }
    }

    function dispatchFailedTowerTurn(turnId: number, payload: Record<string, unknown>): void {
      void ix.get(IEventDispatcher).dispatch(
        new TurnEnded({
          agentId: 'main',
          turnId,
          reason: 'failed',
          error: payload as unknown as KimiErrorPayload,
        }),
      );
    }

    function failWakeTurn(turnId: number, error: Record<string, unknown>): void {
      const payload = { requestId: `req-${String(turnId)}`, retryAfterMs: null, headers: null, retryable: true, ...error };
      publishCoreTurnStarted(turnId, wakeOrigin);
      publishAsMain(ix, new CoreLoopEvent({
        agentId: 'main',
        event: {
          type: 'turn.ended', promptIds: [],
          turnId,
          outcome: {
            type: 'failed',
            error: payload,
          },
        },
      }));
      dispatchFailedTowerTurn(turnId, payload);
    }

    async function expectWakeAfter(
      reconcileTick: () => Promise<void>,
      failedAt: number,
      delayMs: number,
    ): Promise<ContextMessage[]> {
      await reconcileAt(reconcileTick, failedAt + delayMs - 1_000);
      expect(loop.queue.hasPendingRequests()).toBe(false);
      await reconcileAt(reconcileTick, failedAt + delayMs + 1_000);
      await flushWake();
      const messages = drainWakeMessages();
      expect(messages).toHaveLength(1);
      return messages;
    }

    async function withWakeRepo(
      options: { unreadSubject?: string },
      body: (ctx: { tower: IAgentTowerService; reconcileTick: () => Promise<void> }) => Promise<void>,
    ): Promise<void> {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-backoff-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();
        if (options.unreadSubject !== undefined) {
          await store.send('w1', { to: 'tower', subject: options.unreadSubject, body: 'merge me' });
        }
        const internals = tower as unknown as { reconcileTick(): Promise<void> };
        await body({ tower, reconcileTick: () => internals.reconcileTick() });
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    }

    async function withEngineTower(
      context: TestContext,
      options: { unreadSubject: string },
      body: (ctx: {
        agent: TestAgentContext;
        fakeModel: FakeModel;
        tower: IAgentTowerService;
        store: TowerStore;
        reconcileTick: () => Promise<void>;
      }) => Promise<void>,
    ): Promise<void> {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-engine-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const fixtures = testkitAgentFixtures(
          appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
          { cwd: repo, initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 1 } } },
        );
        await fixtures.model(context, async (fakeModel) => {
          await fixtures.agent({ model: fakeModel }, async (agent) => {
            agent.configure({
              modelCapabilities: {
                image_in: false,
                video_in: false,
                audio_in: false,
                thinking: false,
                tool_use: true,
                dynamically_loaded_tools: true,
                maxContextSize: 128_000,
              },
            });
            await agent.restorePersisted();
            await agent.rpc.setPermission({ mode: 'yolo' });
            const tower = agent.get(IAgentTowerService);
            await tower.enter();
            const sessionId = agent.get(ISessionContext).sessionId;
            const store = new TowerStore(repo);
            await store.init(sessionId);
            await store.registerAgent({
              name: 'w1',
              kind: 'worker',
              agentId: 'agent-w1',
              sessionId,
              spawnedAt: new Date().toISOString(),
            });
            fakeModel.script(say('fleet started'));
            await agent.rpc.prompt({ input: [{ type: 'text', text: 'start tower' }] });
            await agent.untilTurnEnd();
            await store.send('w1', { to: 'tower', subject: options.unreadSubject, body: 'merge me' });
            const internals = tower as unknown as { reconcileTick(): Promise<void> };
            await body({ agent, fakeModel, tower, store, reconcileTick: () => internals.reconcileTick() });
          });
        });
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    }

    it('pauses automatic inbox wakes briefly on provider overload or transient 429 without consuming the no-progress limit, and always auto-resumes', async () => {
      await withWakeRepo({ unreadSubject: 'survey-summary ready' }, async ({ tower, reconcileTick }) => {
        const firstAt = Date.parse('2030-01-01T00:00:00.000Z');
        const secondAt = firstAt + 61_000;
        atTime(firstAt, () => failWakeTurn(901, { kind: 'overloaded', message: '529 Overloaded', statusCode: 529 }));
        expect(tower.autoWakeState()).toEqual({ consecutive: 0, limit: TOWER_AUTO_WAKE_LIMIT, paused: false });

        publishInbox({ from: 'w1', to: 'tower', subject: 'survey-summary ready', messageId: 'msg-overload-1' });
        await Promise.resolve();
        await reconcileTick();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        const [firstWake] = await expectWakeAfter(reconcileTick, firstAt, 60_000);
        expect(wakeText(firstWake!)).toContain('survey-summary ready');

        atTime(secondAt, () => failWakeTurn(902, { kind: 'rate_limit', message: '429 Too Many Requests', statusCode: 429 }));
        expect(tower.autoWakeState()).toEqual({ consecutive: 0, limit: TOWER_AUTO_WAKE_LIMIT, paused: false });
        await expectWakeAfter(reconcileTick, secondAt, 120_000);
      });
    });

    it('uses a longer backoff schedule for model quota exhaustion and honors Retry-After when present', async () => {
      await withWakeRepo({ unreadSubject: 'survey-summary ready' }, async ({ tower, reconcileTick }) => {
        const failedAt = Date.parse('2030-01-01T00:00:00.000Z');
        const retryAt = failedAt + 901_000;
        const quotaError = {
          kind: 'quota_exhausted',
          code: 'exceeded_current_quota_error',
          statusCode: 429,
          retryable: false,
        };
        atTime(failedAt, () => failWakeTurn(905, { ...quotaError, message: 'quota exhausted' }));
        expect(tower.autoWakeState()).toEqual({ consecutive: 0, limit: TOWER_AUTO_WAKE_LIMIT, paused: false });

        await reconcileAt(reconcileTick, failedAt + 5 * 60_000);
        expect(loop.queue.hasPendingRequests()).toBe(false);
        await reconcileAt(reconcileTick, failedAt + 899_000);
        expect(loop.queue.hasPendingRequests()).toBe(false);
        await reconcileAt(reconcileTick, retryAt);
        await flushWake();
        expect(drainWakeMessages()).toHaveLength(1);

        atTime(retryAt, () => {
          tower.noteProgress();
          failWakeTurn(906, {
            ...quotaError,
            message: 'quota window exhausted',
            retryAfterMs: 3_600_000,
            headers: { 'retry-after': '3600' },
          });
        });
        await expectWakeAfter(reconcileTick, retryAt, 3_605_000);
      });
    });

    it('retracts a wake queued during an overloaded wake turn and delivers it after backoff', async () => {
      await withWakeRepo({}, async ({ tower, reconcileTick }) => {
        publishInbox({ from: 'w1', to: 'tower', subject: 'first wake', messageId: 'msg-first' });
        await flushWake();
        drainWakeMessages();

        publishCoreTurnStarted(904, wakeOrigin);
        publishInbox({ from: 'w2', to: 'tower', subject: 'arrived mid-turn', messageId: 'msg-mid-turn' });
        await flushWake();
        expect(loop.queue.hasPendingRequests()).toBe(true);

        const failedAt = Date.now();
        publishAsMain(ix, new CoreLoopEvent({
          agentId: 'main',
          event: {
            type: 'turn.ended', promptIds: [],
            turnId: 904,
            outcome: { type: 'failed', error: { kind: 'overloaded', message: '529 Overloaded', statusCode: 529 } },
          },
        }));
        dispatchFailedTowerTurn(904, { kind: 'overloaded', message: '529 Overloaded', statusCode: 529 });
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);
        expect(tower.autoWakeState()).toEqual({ consecutive: 0, limit: TOWER_AUTO_WAKE_LIMIT, paused: false });

        const [requeued] = await expectWakeAfter(reconcileTick, failedAt, 60_000);
        expect(wakeText(requeued!)).toContain('msg-mid-turn');
      });
    });

    it('auto-resumes an unread inbox wake after a transient provider 429 once Retry-After elapses', async (context) => {
      await withEngineTower(context, { unreadSubject: 'survey-summary ready' }, async ({ agent, fakeModel, tower, store, reconcileTick }) => {
        fakeModel.script(httpError(429, { message: 'Rate limited', retryAfterSeconds: 120 }));
        agent.get(IEventBus).publish(new TowerInboxSent({
          from: 'w1',
          to: 'tower',
          subject: 'survey-summary ready',
          messageId: 'msg-engine-429',
        }));
        const failedEvents = await agent.untilTurnEnd();
        const afterFailedAt = Date.now();
        expect(failedEvents).toContainEqual(
          expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'failed' }) }),
        );
        expect(tower.autoWakeState()).toEqual({ consecutive: 0, limit: TOWER_AUTO_WAKE_LIMIT, paused: false });
        expect(fakeModel.requests('main')).toHaveLength(2);

        fakeModel.script(ackInboxCall('ack-after-429'), say('survey merged'));
        await reconcileAt(reconcileTick, afterFailedAt + 60_000);
        expect(fakeModel.requests('main')).toHaveLength(2);
        await reconcileAt(reconcileTick, afterFailedAt + 126_000);

        const completedEvents = await agent.untilTurnEnd();
        expect(completedEvents).toContainEqual(
          expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
        );
        const requests = fakeModel.requests('main');
        expect(requests).toHaveLength(4);
        expect(requests[2]!.view.messages.map((message) => message.text).join('\n')).toContain('survey-summary ready');
        expect(await store.hasIncomingUnread()).toBe(false);
      });
    });

    it('auto-resumes an unread inbox wake after model quota exhaustion once backoff elapses', async (context) => {
      await withEngineTower(context, { unreadSubject: 'build complete' }, async ({ agent, fakeModel, tower, store, reconcileTick }) => {
        fakeModel.script(httpError(429, {
          code: 'exceeded_current_quota_error',
          message: 'membership quota exhausted',
        }));
        agent.get(IEventBus).publish(new TowerInboxSent({
          from: 'w1',
          to: 'tower',
          subject: 'build complete',
          messageId: 'msg-engine-quota',
        }));
        const failedEvents = await agent.untilTurnEnd();
        const afterFailedAt = Date.now();
        expect(failedEvents).toContainEqual(
          expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'failed' }) }),
        );
        expect(tower.autoWakeState()).toEqual({ consecutive: 0, limit: TOWER_AUTO_WAKE_LIMIT, paused: false });
        expect(fakeModel.requests('main')).toHaveLength(2);

        await reconcileAt(reconcileTick, afterFailedAt + 5 * 60_000);
        await reconcileTick();
        expect((tower as unknown as { inboxWakePending: boolean }).inboxWakePending).toBe(false);
        expect(fakeModel.requests('main')).toHaveLength(2);

        fakeModel.script(ackInboxCall('ack-after-quota'), say('review spawned'));
        await reconcileAt(reconcileTick, afterFailedAt + 16 * 60_000);
        const completedEvents = await agent.untilTurnEnd();
        expect(completedEvents).toContainEqual(
          expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
        );

        const requests = fakeModel.requests('main');
        expect(requests).toHaveLength(4);
        expect(requests[2]!.view.messages.map((message) => message.text).join('\n')).toContain('build complete');
        expect(await store.hasIncomingUnread()).toBe(false);
      });
    });

    it('re-arms a missed incoming inbox wake after two idle reconcile scans', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-inbox-backstop-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        await store.registerAgent({
          name: 'w1',
          kind: 'worker',
          agentId: 'agent-w1',
          sessionId: 'session-main',
          spawnedAt: new Date().toISOString(),
        });
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();
        await store.send('w1', { to: 'tower', subject: 'persisted unread review', body: 'clean' });

        const internals = tower as unknown as { reconcileTick(): Promise<void> };
        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await internals.reconcileTick();
        await flushWake();
        const messages = drainWakeMessages();
        expect(messages).toHaveLength(1);
        expect(wakeText(messages[0]!)).toContain('tower-reconcile');
        expect(wakeText(messages[0]!)).toContain('tower.inbox.list()');
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('wakes once for stale unread messages and still surfaces unassigned completed missions without repeating alerts', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-reconcile-stale-unread-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        const [mission] = await store.plan([
          { title: 'finished build', scope: ['src/done/**'] },
        ]);
        await store.addWorktree(mission!.worktree, mission!.branch, 'main');
        const wt = store.abs(join('.tower/worktrees', mission!.worktree));
        await writeFile(join(wt, 'done.txt'), 'done\n');
        await execFileAsync('git', ['add', 'done.txt'], { cwd: wt });
        await execFileAsync('git', ['commit', '-m', 'build done'], { cwd: wt });
        await store.updateMission('tower', mission!.id, { status: 'completed' }, { silent: true });
        await store.registerAgent({
          name: 'w-done',
          kind: 'worker',
          agentId: 'agent-w-done',
          sessionId: 'session-main',
          missionId: mission!.id,
          branch: mission!.branch,
          worktree: mission!.worktree,
          spawnedAt: new Date(Date.now() - 60_000).toISOString(),
        });
        await store.send('w-done', { to: 'tower', subject: 'ancient unacked note', body: 'ignored' });

        ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();
        const internals = tower as unknown as { reconcileTick(): Promise<void> };

        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await internals.reconcileTick();
        await flushWake();
        const unreadWakes = drainWakeMessages();
        expect(unreadWakes).toHaveLength(1);
        expect(wakeText(unreadWakes[0]!)).toContain('tower.inbox.list()');
        expect(await store.hasIncomingUnread()).toBe(true);

        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await internals.reconcileTick();
        await flushWake();
        const gapWakes = drainWakeMessages();
        expect(gapWakes).toHaveLength(1);
        expect(wakeText(gapWakes[0]!)).toContain(mission!.id);
        expect(wakeText(gapWakes[0]!)).toContain('no reviewer assigned');
        expect(wakeText(gapWakes[0]!)).toContain('spawn a reviewer');
        expect(wakeText(gapWakes[0]!)).toContain('tower-reconcile');

        for (let index = 0; index < 6; index += 1) {
          await internals.reconcileTick();
          await Promise.resolve();
        }
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await store.send('w-done', { to: 'tower', subject: 'brand new unread note', body: 'new work' });
        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);
        await internals.reconcileTick();
        await flushWake();
        const newUnreadWakes = drainWakeMessages();
        expect(newUnreadWakes).toHaveLength(1);
        expect(wakeText(newUnreadWakes[0]!)).toContain('tower.inbox.list()');
        await tower.exit();
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('reconciles only quiescent missing-event gaps after two idle scans, never running agents', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-reconcile-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        const [mLong, mIdle, mPaused, mReview, mReviewed] = await store.plan([
          { title: 'long training', scope: ['src/long/**'] },
          { title: 'missing complete', scope: ['src/idle/**'] },
          { title: 'paused work', scope: ['src/paused/**'] },
          { title: 'missing review', scope: ['src/review/**'] },
          { title: 'has review', scope: ['src/reviewed/**'] },
        ]);
        for (const [mission, owner] of [
          [mLong!, 'w-long'],
          [mIdle!, 'w-idle'],
          [mPaused!, 'w-paused'],
        ] as const) {
          await store.registerAgent({
            name: owner,
            kind: 'worker',
            agentId: `agent-${owner}`,
            sessionId: 'session-main',
            missionId: mission.id,
            branch: mission.branch,
            worktree: mission.worktree,
            spawnedAt: new Date().toISOString(),
          });
          await store.updateMission('tower', mission.id, { status: 'active', owner }, { silent: true });
        }
        await store.updateMission('tower', mPaused!.id, { status: 'paused' }, { silent: true });
        for (const mission of [mReview!, mReviewed!]) {
          await store.addWorktree(mission.worktree, mission.branch, 'main');
          const wt = store.abs(join('.tower/worktrees', mission.worktree));
          await writeFile(join(wt, `${mission.id}.txt`), 'work\n');
          await execFileAsync('git', ['add', `${mission.id}.txt`], { cwd: wt });
          await execFileAsync('git', ['commit', '-m', `work ${mission.id}`], { cwd: wt });
          await store.updateMission('tower', mission.id, { status: 'completed' }, { silent: true });
        }
        for (const [mission, reviewer, spawnedAt] of [
          [mReview!, 'r-old', new Date(Date.now() - 120_000).toISOString()],
          [mReview!, 'r-idle', new Date(Date.now() + 120_000).toISOString()],
          [mReviewed!, 'r-ok', new Date(Date.now() - 120_000).toISOString()],
        ] as const) {
          await store.registerAgent({
            name: reviewer,
            kind: 'reviewer',
            agentId: `agent-${reviewer}`,
            sessionId: 'session-main',
            reviewTarget: mission.branch,
            reviewMissionId: mission.id,
            spawnedAt,
          });
        }
        await store.submitReview('r-old', {
          target: mReview!.branch,
          status: 'p1-1items',
          merge: 'hold',
          findings: 'fix x',
          decision: 'needs rework',
        });
        await store.updateMission('tower', mReview!.id, { status: 'completed' }, { silent: true });
        await store.submitReview('r-ok', {
          target: mReviewed!.branch,
          status: 'clean',
          merge: 'merge',
          findings: 'none',
          decision: 'ok',
        });
        await store.ackInbox(
          'tower',
          (await store.readUnreadInbox('tower', 20)).map((item) => item.messageId),
        );
        await store.send('tower', { to: 'w-long', subject: 'keep training', body: 'no rush' });
        await store.send('tower', { to: 'all', subject: 'focus', body: 'stay in scope' });

        let idleRevision = 7;
        const childLoops = new Map<string, { state: 'idle' | 'running'; historyLength: number; revision: number }>([
          ['agent-w-long', { state: 'running', historyLength: 3, revision: 3 }],
          ['agent-w-idle', { state: 'idle', historyLength: 4, revision: idleRevision }],
          ['agent-w-paused', { state: 'idle', historyLength: 2, revision: 2 }],
          ['agent-r-idle', { state: 'idle', historyLength: 2, revision: 5 }],
        ]);
        ix.stub(IAgentLifecycleService, {
          handleOf: (agentId: string) => {
            const record = childLoops.get(agentId);
            if (record === undefined) return undefined;
            return {
              accessor: {
                get: (token: unknown) =>
                  token === IAgentLoopService
                    ? {
                        snapshot: () => ({ state: record.state, queue: [], hasPendingRequests: false }),
                        history: () => Array.from({ length: record.historyLength }),
                        historyRevision: () => record.revision,
                      }
                    : undefined,
              },
            };
          },
        } as unknown as IAgentLifecycleService);
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();
        const internals = tower as unknown as { reconcileTick(): Promise<void> };

        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await internals.reconcileTick();
        await flushWake();
        const first = drainWakeMessages();
        expect(first).toHaveLength(1);
        const text = wakeText(first[0]!);
        expect(text).toContain('tower-reconcile');
        expect(text).toContain('tower.worker.transcript({agent_id:"agent-w-idle"})');
        expect(text).toContain('tower.worker.transcript({agent_id:"agent-r-idle"})');
        expect(text).not.toContain('w-long');
        expect(text).not.toContain('w-paused');
        expect(text).not.toContain('r-ok');
        expect(text).not.toContain('r-old');

        await internals.reconcileTick();
        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        idleRevision += 1;
        childLoops.get('agent-w-idle')!.revision = idleRevision;
        await store.send('w-long', { to: 'tower', subject: 'training progress', body: 'epoch 2' });
        publishInbox({ from: 'w-long', to: 'tower', subject: 'training progress' });
        await flushWake();
        drainWakeMessages();
        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);
        await store.ackInbox('tower', (await store.readUnreadInbox('tower', 5)).map((item) => item.messageId));

        await internals.reconcileTick();
        await internals.reconcileTick();
        await flushWake();
        const advanced = drainWakeMessages();
        expect(advanced).toHaveLength(1);
        expect(wakeText(advanced[0]!)).toContain('tower.worker.transcript({agent_id:"agent-w-idle"})');
        await tower.exit();
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('wakes the idle tower immediately on abnormal worker death, but not on user cancellation', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-death-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        const [mTimeout, mStopped] = await store.plan([
          { title: 'worker times out', scope: ['src/a/**'] },
          { title: 'worker stopped by user', scope: ['src/b/**'] },
        ]);
        for (const [mission, name] of [
          [mTimeout!, 'w-timeout'],
          [mStopped!, 'w-stopped'],
        ] as const) {
          await store.registerAgent({
            name,
            kind: 'worker',
            agentId: `agent-${name}`,
            sessionId: 'session-main',
            missionId: mission.id,
            branch: mission.branch,
            worktree: mission.worktree,
            spawnedAt: new Date().toISOString(),
          });
          await store.updateMission('tower', mission.id, { status: 'active', owner: name }, { silent: true });
        }
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();
        const recorded: string[] = [];
        const originalMarkDied = TowerStore.prototype.markAgentDied;
        const markSpy = vi
          .spyOn(TowerStore.prototype, 'markAgentDied')
          .mockImplementation(async function (this: TowerStore, agentId, status, reason, sessionId) {
            const entry = await originalMarkDied.call(this, agentId, status, reason, sessionId);
            recorded.push(agentId);
            return entry;
          });
        const deathTask = (name: string, status: 'timed_out' | 'killed', stopReason: string) => ({
          taskId: `task-${name}`,
          kind: 'agent' as const,
          description: `tower worker ${name}`,
          status,
          stopReason,
          startedAt: 1,
          endedAt: 2,
          agentId: `agent-${name}`,
          subagentType: 'tower-worker',
        });
        try {
          publishAsMain(ix, new TaskTerminatedNotice({
            agentId: 'main',
            info: deathTask('w-stopped', 'killed', userCancellationReason().message),
          }));
          await vi.waitFor(() => expect(recorded).toContain('agent-w-stopped'));
          for (let round = 0; round < 10; round++) await Promise.resolve();
          expect(loop.queue.hasPendingRequests()).toBe(false);
          expect(drainWakeMessages()).toHaveLength(0);

          publishAsMain(ix, new TaskTerminatedNotice({
            agentId: 'main',
            info: deathTask('w-timeout', 'timed_out', 'Timed out'),
          }));
          await flushWake();
          const messages = drainWakeMessages();
          expect(messages).toHaveLength(1);
          const text = wakeText(messages[0]!);
          expect(text).toContain('tower-reconcile');
          expect(text).toContain(`w-timeout ${mTimeout!.id} died (timed_out)`);
          expect(text).toContain('tower.worker.transcript({agent_id:"agent-w-timeout"})');
          expect(text).not.toContain('w-stopped');
        } finally {
          markSpy.mockRestore();
          await tower.exit();
        }
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('reconciles unannounced abnormal worker and reviewer deaths once, skipping user-stopped agents', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-reconcile-dead-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        const [mWorker, mUser, mReview] = await store.plan([
          { title: 'dead worker', scope: ['src/a/**'] },
          { title: 'user stopped worker', scope: ['src/b/**'] },
          { title: 'dead reviewer', scope: ['src/c/**'] },
        ]);
        for (const [mission, name] of [
          [mWorker!, 'w-dead'],
          [mUser!, 'w-user'],
        ] as const) {
          await store.registerAgent({
            name,
            kind: 'worker',
            agentId: `agent-${name}`,
            sessionId: 'session-main',
            missionId: mission.id,
            branch: mission.branch,
            worktree: mission.worktree,
            spawnedAt: new Date().toISOString(),
          });
          await store.updateMission('tower', mission.id, { status: 'active', owner: name }, { silent: true });
        }
        await store.addWorktree(mReview!.worktree, mReview!.branch, 'main');
        const wt = store.abs(join('.tower/worktrees', mReview!.worktree));
        await writeFile(join(wt, 'review.txt'), 'work\n');
        await execFileAsync('git', ['add', 'review.txt'], { cwd: wt });
        await execFileAsync('git', ['commit', '-m', 'review work'], { cwd: wt });
        await store.updateMission('tower', mReview!.id, { status: 'completed' }, { silent: true });
        await store.registerAgent({
          name: 'r-dead',
          kind: 'reviewer',
          agentId: 'agent-r-dead',
          sessionId: 'session-main',
          reviewTarget: mReview!.branch,
          reviewMissionId: mReview!.id,
          spawnedAt: new Date().toISOString(),
        });
        await store.markAgentDied('agent-w-dead', 'timed_out', 'Timed out', 'session-main');
        await store.markAgentDied('agent-w-user', 'killed', userCancellationReason().message, 'session-main');
        await store.markAgentDied('agent-r-dead', 'failed', 'provider blew up', 'session-main');

        ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();
        const internals = tower as unknown as { reconcileTick(): Promise<void> };

        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await internals.reconcileTick();
        await flushWake();
        const messages = drainWakeMessages();
        expect(messages).toHaveLength(1);
        const text = wakeText(messages[0]!);
        expect(text).toContain('tower-reconcile');
        expect(text).toContain(`w-dead ${mWorker!.id} died (timed_out)`);
        expect(text).toContain(`r-dead ${mReview!.id} died (failed)`);
        expect(text).not.toContain('w-user');

        await internals.reconcileTick();
        await internals.reconcileTick();
        await Promise.resolve();
        expect(loop.queue.hasPendingRequests()).toBe(false);
        await tower.exit();
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('starts the reconcile watcher when restoring an already-active tower session', async () => {
      const tower = ix.get(IAgentTowerService);
      let active = true;
      const activeSpy = vi.spyOn(tower, 'isActive', 'get').mockImplementation(() => active);
      const internals = tower as unknown as {
        reconcileTimer: unknown;
        restoreTowerTools(): void;
        stopReconcileWatch(): void;
      };
      try {
        active = false;
        internals.restoreTowerTools();
        expect(internals.reconcileTimer).toBeUndefined();

        active = true;
        internals.restoreTowerTools();
        expect(internals.reconcileTimer).toBeDefined();
      } finally {
        internals.stopReconcileWatch();
        activeSpy.mockRestore();
      }
      expect(internals.reconcileTimer).toBeUndefined();
    });

    it('warns in the wake text when the tower state was recovered after a loss', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-recovered-'));
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-wake');
        const statePath = join(repo, '.tower/comms/state.json');
        const stored = JSON.parse(await readFile(statePath, 'utf8')) as TowerState;
        await writeFile(
          statePath,
          JSON.stringify({ ...stored, recoveredAt: '2026-10-03T00:00:00.000Z' }),
        );

        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-wake' } as unknown as ISessionContext);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();

        publishInbox({ from: 'w1', to: 'tower', subject: 'after loss' });
        await flushWake();
        const messages = drainWakeMessages();

        expect(messages).toHaveLength(1);
        const text = wakeText(messages[0]!);
        expect(text).toContain('recovered after a loss at 2026-10-03T00:00:00.000Z');
        expect(text).toContain('Report the loss to the user');
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('coalesces a burst of inbox messages into a single wake naming the latest', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      publishInbox({ from: 'w1', to: 'tower', subject: 'one' });
      publishInbox({ from: 'w2', to: 'all', subject: 'two' });
      publishInbox({ from: 'w1', to: 'tower', subject: 'three' });
      await flushWake();
      const messages = drainWakeMessages();

      expect(messages).toHaveLength(1);
      const text = wakeText(messages[0]!);
      expect(text).toContain('3 new tower inbox messages');
      expect(text).toContain('w1');
      expect(text).toContain('three');

      const next = await wakeTextAfterBarrier();
      expect(next).toContain('barrier');
      expect(next).not.toContain('three');
    });

    it('queues consecutive legacy events with the same sender and subject independently', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      publishInbox({ from: 'w1', to: 'tower', subject: 'same legacy subject' });
      publishInbox({ from: 'w1', to: 'tower', subject: 'same legacy subject' });
      await flushWake();
      const messages = drainWakeMessages();

      expect(messages).toHaveLength(1);
      const text = wakeText(messages[0]!);
      expect(text).toContain('2 new tower inbox messages');
      expect(text.match(/- w1: "same legacy subject"/g)).toHaveLength(2);
    });

    it('schedules exactly one follow-up wake for messages arriving while a wake is pending', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      publishInbox({ from: 'w1', to: 'tower', subject: 'first' });
      await flushWake();
      publishInbox({ from: 'w2', to: 'tower', subject: 'second' });
      publishInbox({ from: 'w2', to: 'all', subject: 'third' });

      const first = drainWakeMessages();
      expect(first).toHaveLength(1);
      expect(wakeText(first[0]!)).toContain('1 new tower inbox message');

      await flushWake();
      const second = drainWakeMessages();
      expect(second).toHaveLength(1);
      expect(wakeText(second[0]!)).toContain('2 new tower inbox messages');
      expect(wakeText(second[0]!)).toContain('third');
    });

    it('deduplicates a burst and bounds references while preserving the omitted count', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      for (let index = 1; index <= 8; index += 1) {
        publishInbox({
          from: 'w1',
          to: 'tower',
          subject: `subject-${String(index)}`,
          messageId: `msg-${String(index)}`,
        });
      }
      publishInbox({ from: 'w1', to: 'tower', subject: 'duplicate', messageId: 'msg-1' });
      await flushWake();
      const messages = drainWakeMessages();

      expect(messages).toHaveLength(1);
      const text = wakeText(messages[0]!);
      expect(text).toContain('8 new tower inbox messages');
      expect(text).toContain('omitted=2');
      expect(text).not.toContain('messageId=msg-1\n');
      expect(text).not.toContain('messageId=msg-2\n');
      expect(text).toContain('messageId=msg-3');
      expect(text).toContain('messageId=msg-8');
    });

    it('still wakes with message references when gate observation fails', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      publishInbox({
        from: 'w1',
        to: 'tower',
        subject: 'needs review',
        messageId: 'msg-observation',
        file: '.tower/comms/inbox/needs-review.md',
        missionId: 'M1',
      });
      await flushWake();
      await vi.waitFor(() => {
        expect(loop.snapshot().hasPendingRequests).toBe(true);
      });
      const messages = drainWakeMessages();

      expect(messages).toHaveLength(1);
      const text = wakeText(messages[0]!);
      expect(text).toContain('messageId=msg-observation');
      expect(text).toContain('M1: gate=unavailable');
      expect(text).toContain('tower.inbox.list()');
    });

    it('includes message references and computes each related mission gate once in parallel', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-digest-'));
      const original = TowerStore.prototype.missionGate;
      let active = 0;
      let maximum = 0;
      const gate = vi.spyOn(TowerStore.prototype, 'missionGate').mockImplementation(
        async function (this: TowerStore, state, mission, runtime) {
          active += 1;
          maximum = Math.max(maximum, active);
          try {
            await delay(5);
            return await original.call(this, state, mission, runtime);
          } finally {
            active -= 1;
          }
        },
      );
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        await store.plan([
          { title: 'first mission', scope: ['src/first/**'] },
          { title: 'second mission', scope: ['src/second/**'] },
        ]);
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        ix.stub(IAgentTaskService, { list: () => [] } as unknown as IAgentTaskService);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();

        publishInbox({
          from: 'w1',
          to: 'tower',
          subject: 'first update',
          messageId: 'msg-digest-1',
          file: '.tower/comms/inbox/first.md',
          sentAt: '2026-09-30T00:00:00.000Z',
          missionId: 'M1',
        });
        publishInbox({
          from: 'w1',
          to: 'tower',
          subject: 'second update',
          messageId: 'msg-digest-2',
          file: '.tower/comms/inbox/second.md',
          sentAt: '2026-09-30T00:00:01.000Z',
          missionId: 'M1',
        });
        publishInbox({
          from: 'w2',
          to: 'all',
          subject: 'third update',
          messageId: 'msg-digest-3',
          file: '.tower/comms/inbox/third.md',
          sentAt: '2026-09-30T00:00:02.000Z',
          missionId: 'M2',
        });
        await flushWake();
        await vi.waitFor(() => {
          expect(loop.snapshot().hasPendingRequests).toBe(true);
        });
        const messages = drainWakeMessages();

        expect(messages).toHaveLength(1);
        const text = wakeText(messages[0]!);
        expect(text).toContain('messageId=msg-digest-1');
        expect(text).toContain('file=.tower/comms/inbox/first.md');
        expect(text).toContain('sentAt=2026-09-30T00:00:00.000Z');
        expect(text).toContain('mission=M1');
        expect(text).toContain('M1: gate=BLOCKED reasons=not-completed');
        expect(text).toContain('M2: gate=BLOCKED reasons=not-completed');
        expect(gate.mock.calls.filter(([, mission]) => mission.id === 'M1')).toHaveLength(1);
        expect(gate.mock.calls.filter(([, mission]) => mission.id === 'M2')).toHaveLength(1);
        expect(gate.mock.calls[0]?.[2]?.activeAgentIds).toEqual(new Set());
        expect(maximum).toBe(2);
        expect(text.indexOf('M1: gate=')).toBeLessThan(text.indexOf('M2: gate='));
      } finally {
        gate.mockRestore();
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('does not notify a stale flush after exit and re-entry while gate evaluation is deferred', async () => {
      const repo = await mkdtemp(join(tmpdir(), 'tower-wake-epoch-'));
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const gate = vi.spyOn(TowerStore.prototype, 'missionGate').mockImplementationOnce(async () => {
        await pending;
        return { ready: false, blocks: [], observations: {} } as never;
      });
      try {
        await initGitRepo(repo);
        await writeFile(join(repo, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
        const store = new TowerStore(repo);
        await store.init('session-main');
        await store.plan([{ title: 'deferred mission', scope: ['src/deferred/**'] }]);
        ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
        ix.stub(IAgentTaskService, { list: () => [] } as unknown as IAgentTaskService);
        const tower = ix.get(IAgentTowerService);
        await tower.enter();
        publishInbox({
          from: 'w1',
          to: 'tower',
          subject: 'old flush',
          messageId: 'msg-old-flush',
          missionId: 'M1',
        });
        await vi.waitFor(() => {
          expect(gate).toHaveBeenCalled();
        });

        await tower.exit();
        await tower.enter();
        release();

        publishInbox({ from: 'w1', to: 'tower', subject: 'new flush', messageId: 'msg-new-flush' });
        await flushWake();
        const messages = drainWakeMessages();
        expect(messages).toHaveLength(1);
        expect(wakeText(messages[0]!)).toContain('messageId=msg-new-flush');
        expect(wakeText(messages[0]!)).not.toContain('messageId=msg-old-flush');
        expect(loop.snapshot().hasPendingRequests).toBe(false);
      } finally {
        release();
        gate.mockRestore();
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('ignores messages addressed to a specific agent and messages from the tower itself', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      publishInbox({ from: 'w1', to: 'w2', subject: 'direct' });
      publishInbox({ from: 'tower', to: 'all', subject: 'self broadcast' });

      const text = await wakeTextAfterBarrier();
      expect(text).toContain('barrier');
      expect(text).not.toContain('direct');
      expect(text).not.toContain('self broadcast');
    });

    it('does not wake while tower mode is inactive', async () => {
      const tower = ix.get(IAgentTowerService);

      publishInbox({ from: 'w1', to: 'tower', subject: 'hello' });
      expect(loop.snapshot().hasPendingRequests).toBe(false);
      await tower.enter();

      const text = await wakeTextAfterBarrier();
      expect(text).toContain('barrier');
      expect(text).not.toContain('hello');
    });

    it('does not deliver a pending wake when tower mode exits before rendering completes', async () => {
      const realCtx = await openTestAgent(appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)));
      const realTower = realCtx.get(IAgentTowerService);
      await realTower.enter();
      await realCtx.restorePersisted();
      const realLoop = realCtx.get(IAgentLoopService);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => { release = resolve; });
      const originalLoad = TowerStore.prototype.load;
      const load = vi.spyOn(TowerStore.prototype, 'load');
      try {
        load.mockImplementationOnce(async function (this: TowerStore) {
          await pending;
          return originalLoad.call(this);
        });
        realCtx.get(ISessionEventBus).publish(new TowerInboxSent({ from: 'w1', to: 'tower', subject: 'need wider scope' }));
        await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));

        await realTower.exit();
        release();
        await delay(0);
        await realLoop.settled();

        expect(realLoop.snapshot().hasPendingRequests).toBe(false);
        expect(realLoop.history()).toEqual([]);
        expect(realCtx.allEvents.filter((entry) => entry.type === '[rpc]' && entry.event === 'turn.started')).toEqual([]);
      } finally {
        release();
        load.mockRestore();
        await realCtx.dispose();
      }
    });

    it('keeps a materialized wake when tower mode exits', async () => {
      const realCtx = await openTestAgent({ model: model() }, appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)));
      const realTower = realCtx.get(IAgentTowerService);
      await realTower.enter();
      await realCtx.restorePersisted();
      const realLoop = realCtx.get(IAgentLoopService);
      const wakeTurns = () => realCtx.allEvents.filter((entry) => entry.type === '[wire]' && entry.event === 'turn.prompt');
      try {
        model().script(say('wake done'));
        realCtx.get(ISessionEventBus).publish(new TowerInboxSent({ from: 'w1', to: 'tower', subject: 'need wider scope' }));
        await vi.waitFor(() => {
          expect(realLoop.history().filter((message) =>
            message.origin?.kind === 'injection' && message.origin.variant === TOWER_INBOX_WAKE_VARIANT
          )).toHaveLength(1);
        });
        await realLoop.settled();
        const materialized = [...realLoop.history()];
        expect(wakeTurns()).toHaveLength(1);
        expect(model().request(0).view.tools.map((tool) => tool.name)).toContain('TowerExec');

        await realTower.exit();
        await realLoop.settled();

        expect(realLoop.history()).toEqual(materialized);
        expect(wakeTurns()).toHaveLength(1);
      } finally {
        await realCtx.dispose();
      }
    });

    it('truncates a very long subject in the wake preview', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      publishInbox({ from: 'w1', to: 'tower', subject: 'x'.repeat(500) });
      await flushWake();
      const messages = drainWakeMessages();

      expect(messages).toHaveLength(1);
      const text = wakeText(messages[0]!);
      expect(text).not.toContain('x'.repeat(500));
      expect(text).toContain(`${'x'.repeat(120)}…`);
    });

    it('does not respond on a non-main agent', async () => {
      ix.stub(
        IAgentScopeContext,
        makeAgentScopeContext({ agentId: 'agent-w1', agentScope: testWireScope('wire', 'tower-test'), generation: 0 }),
      );
      const tower = ix.get(IAgentTowerService);
      expect(await tower.enter()).toEqual({ entered: false, reason: 'not-main-agent' });
      expect(tower.isActive).toBe(false);
      const scheduleWake = vi.spyOn(globalThis, 'queueMicrotask');
      try {
        publishInbox({ from: 'w2', to: 'tower', subject: 'hello' });

        expect(scheduleWake).not.toHaveBeenCalled();
        expect(drainWakeMessages()).toEqual([]);
        expect(loop.snapshot().hasPendingRequests).toBe(false);
      } finally {
        scheduleWake.mockRestore();
      }
    });

    function publishPrompt(promptId: string, origin: PromptSubmitted['origin']): void {
      publishAsMain(
        ix,
        new PromptSubmitted({
          agentId: 'main',
          promptId,
          userMessageId: promptId,
          status: 'queued',
          content: [{ type: 'text', text: 'hold on' }],
          origin,
          createdAt: new Date().toISOString(),
        }),
      );
    }

    function publishCoreTurnStarted(turnId: number, origin: PromptSubmitted['origin']): void {
      publishAsMain(
        ix,
        new CoreLoopEvent({
          agentId: 'main',
          event: {
            type: 'turn.started', promptIds: [],
            turnId,
            trigger: 'notify',
            message: {
              role: 'user',
              content: [{ type: 'text', text: 'wake' }],
              attributes: { origin },
            },
          },
        }),
      );
      publishAsMain(
        ix,
        new CoreLoopEvent({
          agentId: 'main',
          event: { type: 'step.started', turnId, step: 1, stepId: `step-${String(turnId)}` },
        }),
      );
    }

    it('cancels the inbox wake turn for user-initiated prompts', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const origins = [
        { kind: 'user' },
        {
          kind: 'skill_activation',
          activationId: 'skill-1',
          skillName: 'example-skill',
          trigger: 'user-slash',
        },
        {
          kind: 'plugin_command',
          activationId: 'plugin-1',
          pluginId: 'example-plugin',
          commandName: 'example-command',
          trigger: 'user-slash',
        },
      ] as const;
      const wakeTurnIds: number[] = [];
      for (const [index, origin] of origins.entries()) {
        const wakeTurn = loop.startTurn();
        wakeTurnIds.push(wakeTurn.id);
        publishCoreTurnStarted(wakeTurn.id, { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT });
        publishPrompt(`p${String(index + 1)}`, origin);
        await vi.waitFor(() => {
          expect(loop.cancels).toHaveLength(index + 1);
        });
      }

      expect(loop.cancels.map((cancel) => cancel.turnId)).toEqual(wakeTurnIds);
      for (const cancel of loop.cancels) expect(isUserCancellation(cancel.reason)).toBe(true);
    });

    it('ignores non-user submissions and turns seeded by other notification origins', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const cronTurn = loop.startTurn();
      publishCoreTurnStarted(cronTurn.id, { kind: 'injection', variant: 'cron' });
      publishPrompt('p1', { kind: 'user' });

      const wakeTurn = loop.startTurn();
      publishCoreTurnStarted(wakeTurn.id, { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT });
      publishPrompt('p2', {
        kind: 'task',
        taskId: 'task-1',
        status: 'completed',
        notificationId: 'task:task-1:completed',
      });
      publishPrompt('p3', { kind: 'injection', variant: 'cron' });
      publishPrompt('p4', {
        kind: 'skill_activation',
        activationId: 'skill-model',
        skillName: 'example-skill',
        trigger: 'model-tool',
      });
      publishPrompt('barrier', { kind: 'user' });
      await vi.waitFor(() => {
        expect(loop.cancels).not.toEqual([]);
      });

      expect(loop.cancels.map((cancel) => cancel.turnId)).toEqual([wakeTurn.id]);
    });

    it('does not cancel after the wake turn has already ended', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const wakeTurn = loop.startTurn();
      publishCoreTurnStarted(wakeTurn.id, { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT });
      publishAsMain(
        ix,
        new CoreLoopEvent({
          agentId: 'main',
          event: { type: 'turn.ended', promptIds: [], turnId: wakeTurn.id, outcome: { type: 'done' } },
        }),
      );
      await dispatchTowerTurnEnded(ix, wakeTurn.id);
      publishPrompt('p1', { kind: 'user' });

      const barrierTurn = loop.startTurn();
      publishCoreTurnStarted(barrierTurn.id, { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT });
      publishPrompt('barrier', { kind: 'user' });
      await vi.waitFor(() => {
        expect(loop.cancels).not.toEqual([]);
      });

      expect(loop.cancels.map((cancel) => cancel.turnId)).toEqual([barrierTurn.id]);
    });

    it('re-arms the inbox wake after the interrupting user turn ends', async () => {
      const realCtx = await openTestAgent({ model: model() }, appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)));
      const realTower = realCtx.get(IAgentTowerService);
      await realTower.enter();
      await realCtx.restorePersisted();
      const realLoop = realCtx.get(IAgentLoopService);
      const quiescence = realLoop.loop.tryAcquireHold('quiescence');
      let release!: () => void;
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let armed = true;
      realLoop.addLoopHook({
        id: 'test-hold-inbox-wake',
        point: 'step.starting',
        hook: async () => {
          if (!armed) return;
          armed = false;
          markStarted();
          await gate;
        },
      });
      try {
        realCtx.get(ISessionEventBus).publish(new TowerInboxSent({
          from: 'w1',
          to: 'tower',
          subject: 'need review',
          messageId: 'msg-rearm',
          file: '.tower/comms/inbox/rearm.md',
        }));
        await vi.waitFor(() => expect(realLoop.snapshot().hasPendingRequests).toBe(true));
        model().script(say('user done'), say('rearmed done'));
        quiescence?.dispose();
        await started;
        const cancel = vi.spyOn(realLoop, 'cancel');
        const user = realCtx.rpc.prompt({ input: [{ type: 'text', text: 'interrupt' }] });
        await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
        expect(cancel.mock.calls[0]?.[0]).toEqual({ turnId: 0 });
        cancel.mockRestore();
        release();
        await user;
        await vi.waitFor(() => {
          const count = realLoop.history().filter((message) =>
            message.origin?.kind === 'injection' && message.origin.variant === TOWER_INBOX_WAKE_VARIANT
          ).length;
          expect(count).toBeGreaterThanOrEqual(2);
        });
        await realLoop.settled();

        const rearmed = realLoop.history().filter((message) =>
          message.origin?.kind === 'injection' && message.origin.variant === TOWER_INBOX_WAKE_VARIANT
        );
        expect(rearmed.length).toBeGreaterThanOrEqual(2);
        expect(wakeText(rearmed.at(-1)!)).toContain('1 new tower inbox message');
        expect(wakeText(rearmed.at(-1)!)).toContain('w1');
        expect(wakeText(rearmed.at(-1)!)).toContain('messageId=msg-rearm');
        expect(wakeText(rearmed.at(-1)!)).toContain('file=.tower/comms/inbox/rearm.md');
      } finally {
        release();
        quiescence?.dispose();
        await realCtx.dispose();
      }
    });
  });

  describe('roster resume veto', () => {
    let repo: string;

    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), 'tower-resume-veto-'));
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        sessionId: 'session-main',
        missionId: 'M1',
        branch: 'feat/leased',
        spawnedAt: new Date().toISOString(),
      });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
    });

    afterEach(async () => {
      await rm(repo, { recursive: true, force: true });
    });

    function agentHookContext(args: Record<string, unknown>): TestToolHookContext {
      const call = toolCall('Agent', 'call_agent');
      return {
        turnId: 0,
        signal,
        toolCall: call,
        toolCalls: [call],
        args,
        execution: { approvalRule: 'Agent' },
      };
    }

    it('vetoes a foreground resume of a roster agent', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const decision = await fire(
        agentHookContext({ resume: 'agent-w1', prompt: 'keep going', description: 'resume w1' }),
      );

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('run_in_background');
      expect(permissionGateRan).toBe(false);
      expect(formatDenyMessage).toHaveBeenCalledTimes(1);
    });

    it('vetoes a foreground resume whose id carries surrounding whitespace', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const decision = await fire(
        agentHookContext({ resume: '  agent-w1\n', prompt: 'keep going', description: 'resume w1' }),
      );

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('run_in_background');
      expect(permissionGateRan).toBe(false);
    });

    it('allows resuming a roster agent with run_in_background=true', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const decision = await fire(
        agentHookContext({
          resume: 'agent-w1',
          run_in_background: true,
          prompt: 'keep going',
          description: 'resume w1',
        }),
      );

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('vetoes even a background resume while its branch is leased', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      await tower.withBranchLease('feat/leased', async () => {
        const decision = await fire(
          agentHookContext({
            resume: 'agent-w1',
            run_in_background: true,
            prompt: 'keep going',
            description: 'resume w1',
          }),
        );
        expect(vetoOf(decision)?.isError).toBe(true);
        expect(vetoOf(decision)?.output).toContain('leased by a merge/rebase');
        expect(vetoOf(decision)?.output).toContain('no agent was started');
      });

      expect(permissionGateRan).toBe(false);
      expect(formatDenyMessage).toHaveBeenCalledTimes(1);
    });

    it('allows a foreground resume of an agent outside the roster', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const decision = await fire(
        agentHookContext({ resume: 'agent-stranger', prompt: 'keep going', description: 'resume stranger' }),
      );

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('allows a fresh foreground subagent without a resume id', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const decision = await fire(
        agentHookContext({ prompt: 'build a thing', description: 'fresh subagent' }),
      );

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('vetoes a foreground roster resume even when background task tools are unavailable', async () => {
      policyInactiveTools = ['TaskStop'];
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const decision = await fire(
        agentHookContext({ resume: 'agent-w1', prompt: 'keep going', description: 'resume w1' }),
      );

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('run_in_background');
      expect(permissionGateRan).toBe(false);
      expect(formatDenyMessage).toHaveBeenCalledTimes(1);
    });

    it('abstains on a foreground roster resume while tower mode is inactive', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(
        agentHookContext({ resume: 'agent-w1', prompt: 'keep going', description: 'resume w1' }),
      );

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });
  });
  describe('bash destructive guard', () => {
    let repo: string;
    let slot: string;

    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), 'tower-bash-guard-'));
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      await new TowerStore(repo).init('session-main');
      slot = join(repo, '.tower', 'worktrees', 'wt-1');
      await mkdir(slot, { recursive: true });
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      ix.stub(IBashParserService, new BashParserService());
    });

    afterEach(async () => {
      await rm(repo, { recursive: true, force: true });
    });

    function bashHookContext(command: string, cwd?: string): TestToolHookContext {
      const call = toolCall('Bash', 'call_bash');
      return {
        turnId: 0,
        signal,
        toolCall: call,
        toolCalls: [call],
        args: cwd === undefined ? { command } : { command, cwd },
        execution: { approvalRule: 'Bash' },
      };
    }

    it.each([
      'git clean -fdx',
      'git clean -ffdx',
      'git clean -fx',
      'git clean -f -d -x',
      'git clean --force -dx',
      'git clean -fdx .',
      'git clean -fdx .tower',
      'git clean -fdx -- .tower/comms',
      'git clean -fdX -- .tower/comms',
      'git clean -fdx .tower/comms/state.json',
    ])('vetoes "%s" at the main checkout without tower mode active (worker shape)', async (command) => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(command));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('.tower/comms');
      expect(vetoOf(decision)?.output).toContain('worktree');
      expect(permissionGateRan).toBe(false);
      expect(formatDenyMessage).toHaveBeenCalledTimes(1);
    });

    it('vetoes git clean at the main checkout while tower mode is active (main agent shape)', async () => {
      const tower = ix.get(IAgentTowerService);
      await tower.enter();

      const decision = await fire(bashHookContext('git clean -fdx'));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('.tower/comms');
      expect(permissionGateRan).toBe(false);
    });

    it('passes dangerous commands once the tower workspace ownership is released', async () => {
      const statePath = join(repo, '.tower/comms/state.json');
      const stored = JSON.parse(await readFile(statePath, 'utf8')) as TowerState;
      await writeFile(statePath, JSON.stringify({ ...stored, sessionId: undefined }));

      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext('git clean -fdx'));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
    });

    it('vetoes git clean targeting the main checkout from outside via git -C', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(`git -C '${slashPathOf(repo)}' clean -fdx`, tmpdir()));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(permissionGateRan).toBe(false);
    });

    it.each([
      'git clean -ndx',
      'git clean -n',
      'git clean --dry-run -fdx',
      'git clean -fdxn',
      'git clean -f',
      'git clean -fd',
      'git clean -ffd',
      'git clean --force -d',
      'git clean -fd .tower',
      'git clean -fd -- .tower/comms',
      'git clean -fd .tower/comms/state.json',
      'git clean -fdx packages',
    ])('allows "%s" (dry-run, no -x/-X, files-only, or out-of-scope pathspec)', async (command) => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(command));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('allows git clean and git reset --hard inside a tower worktree', async () => {
      ix.get(IAgentTowerService);

      for (const command of [
        `cd '${slashPathOf(slot)}' && git clean -fdx`,
        `cd '${slashPathOf(slot)}' && git clean -fdx .`,
        `cd '${slashPathOf(slot)}' && git clean -fdx ./`,
        `cd '${slashPathOf(slot)}' && git clean -fdx -- .`,
        `cd '${slashPathOf(slot)}' && git clean -fdx node_modules`,
        `cd '${slashPathOf(join(slot, 'pkg'))}' && git clean -fdx ..`,
        `git -C '${slashPathOf(slot)}' clean -fdx`,
        `git -C '${slashPathOf(slot)}' clean -fdx .`,
        `cd '${slashPathOf(slot)}' && git reset --hard`,
        `git -C '${slashPathOf(slot)}' reset --hard HEAD~1`,
      ]) {
        const decision = await fire(bashHookContext(command));

        expect(decision, command).toBeUndefined();
      }
      expect(permissionGateRan).toBe(true);
    });

    it('allows git clean with a dot pathspec in a worktree via the Bash cwd argument', async () => {
      ix.get(IAgentTowerService);

      for (const command of ['git clean -fdx', 'git clean -fdx .', 'git clean -fdx -- .']) {
        const decision = await fire(bashHookContext(command, slot));

        expect(decision, command).toBeUndefined();
      }
      expect(permissionGateRan).toBe(true);
    });

    it('still vetoes git clean naming a worktree slot root from the main checkout', async () => {
      ix.get(IAgentTowerService);

      for (const command of [
        'git clean -fdx .tower/worktrees/wt-1',
        'git clean -ffdx .tower/worktrees/wt-1',
        `git clean -fdx '${slashPathOf(slot)}'`,
      ]) {
        const decision = await fire(bashHookContext(command));

        expect(vetoOf(decision)?.isError, command).toBe(true);
      }
    });

    it('still vetoes git clean whose pathspec escapes a worktree slot into tower protocol paths', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(`cd '${slashPathOf(slot)}' && git clean -fdx ../../comms`));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('.tower/comms');
    });

    it.each([
      'git reset --hard',
      'git reset --hard HEAD~1',
      'git reset --hard origin/main',
    ])('vetoes "%s" at the main checkout', async (command) => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(command));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('git reset --hard');
      expect(vetoOf(decision)?.output).toContain('worktree');
      expect(permissionGateRan).toBe(false);
    });

    it.each([
      'git status | tee status.txt; git clean -fdx',
      'git clean -fdx | tee cleaned.txt',
      '(git clean -fdx)',
      'output=$(git reset --hard)',
      'for i in 1 2; do git reset --hard; done',
      'if true; then git reset --hard HEAD~1; fi',
      'git -c core.quotepath=off reset --hard',
      'git --no-pager clean -fdx',
      'git clean --exclude keep.txt -fdx',
      'git clean -fdxe keep.txt',
      'sudo git reset --hard',
      'sudo -u root git reset --hard',
      'env FOO=bar git clean -fdx',
      'nice -n 5 git clean -fdx',
      'busybox rm -rf .tower',
      'bash -c "git reset --hard"',
      'eval "git reset --hard"',
      'cd -P packages/.. && git reset --hard',
      'rm -r -- .tower',
      "rm -rf '.tower/comms'",
    ])('vetoes "%s", in which the dangerous command is not the whole line', async (command) => {
      await mkdir(join(repo, 'packages'));
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(command));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(permissionGateRan).toBe(false);
    });

    it.each([
      'git log | grep -c reset',
      'echo "git clean -fdx"',
      'git clean --interactive -fdx',
      'busybox --help rm',
      'cd ~/somewhere-else && git reset --hard',
      'rm -rf ~/somewhere-else',
      'git -C ~/somewhere-else clean -fdx',
      'rm -- .towers',
    ])('allows "%s", which leaves the tower files alone', async (command) => {
      ix.get(IAgentTowerService);

      await expect(fire(bashHookContext(command))).resolves.toBeUndefined();

      expect(permissionGateRan).toBe(true);
    });

    it.each(['git reset', 'git reset --soft HEAD~1', 'git reset --mixed'])(
      'allows "%s" without --hard',
      async (command) => {
        ix.get(IAgentTowerService);

        const decision = await fire(bashHookContext(command));

        expect(decision).toBeUndefined();
        expect(permissionGateRan).toBe(true);
      },
    );

    it('vetoes git -C reset --hard whose target is the main checkout even from a worktree cwd', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(`git -C '${slashPathOf(repo)}' reset --hard`, slot));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(permissionGateRan).toBe(false);
    });

    it.each([
      'rm -rf .tower',
      'rm -rf .tower/comms',
      'rm -f .tower/comms/state.json',
      'rm --recursive --force .tower',
      'rm -rf .tower/worktrees',
    ])('vetoes "%s" on tower protocol paths', async (command) => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(command));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('.tower/comms');
      expect(permissionGateRan).toBe(false);
    });

    it('vetoes recursive rm of the main checkout root (an ancestor of .tower)', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(`rm -rf '${slashPathOf(repo)}'`));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(permissionGateRan).toBe(false);
    });

    it.each([
      'rm -rf node_modules',
      'rm -f README.md',
      'rm -rf .tmp',
    ])('allows "%s" on ordinary main-checkout paths', async (command) => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(command));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
    });

    it('allows rm -rf inside a worktree slot', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(`rm -rf '${slashPathOf(join(slot, 'node_modules'))}'`));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
    });

    it('tracks cd chains across && lists', async () => {
      ix.get(IAgentTowerService);

      const allowed = await fire(bashHookContext('cd packages && git clean -fdx'));
      const vetoed = await fire(bashHookContext('cd packages && cd .. && git clean -fdx'));

      expect(allowed).toBeUndefined();
      expect(vetoOf(vetoed)?.isError).toBe(true);
    });

    it.each([
      "bash -c 'git clean -fdx'",
      'sudo rm -rf .tower',
      'env FOO=1 git reset --hard',
      'eval "git clean -fdx"',
    ])('vetoes "%s" through wrappers and nested shells', async (command) => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext(command));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(permissionGateRan).toBe(false);
    });

    it('allows a command that only mentions the keywords in string literals', async () => {
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext('echo "git clean -fdx" && printf "rm -rf"'));

      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(formatDenyMessage).not.toHaveBeenCalled();
    });

    it('passes commands without dangerous keywords with zero parse cost', async () => {
      const parse = vi.fn();
      ix.stub(IBashParserService, { parse } as unknown as IBashParserService);
      ix.get(IAgentTowerService);

      const first = await fire(bashHookContext('ls -la && git status'));
      const second = await fire(bashHookContext('echo format armory cleanup resetting'));

      expect(first).toBeUndefined();
      expect(second).toBeUndefined();
      expect(parse).not.toHaveBeenCalled();
    });

    it('allows dangerous-shaped commands when no tower state exists, without parsing', async () => {
      const plain = await mkdtemp(join(tmpdir(), 'tower-bash-guard-plain-'));
      try {
        ix.stub(ISessionContext, { cwd: plain, sessionId: 'session-plain' } as unknown as ISessionContext);
        const parse = vi.fn();
        ix.stub(IBashParserService, { parse } as unknown as IBashParserService);
        ix.get(IAgentTowerService);

        const decision = await fire(bashHookContext('git clean -fdx'));

        expect(decision).toBeUndefined();
        expect(parse).not.toHaveBeenCalled();
      } finally {
        await rm(plain, { recursive: true, force: true });
      }
    });

    it('vetoes conservatively when the command cannot be parsed', async () => {
      const parse = vi.fn(() => ({ ok: false as const, reason: 'aborted' as const }));
      ix.stub(IBashParserService, { parse } as unknown as IBashParserService);
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext('git clean -fdx'));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('could not parse');
      expect(permissionGateRan).toBe(false);
    });

    it('vetoes conservatively when the parsed tree carries errors', async () => {
      const root = {
        type: 'program',
        text: 'git clean -fdx',
        startIndex: 0,
        endIndex: 'git clean -fdx'.length,
        isNamed: true,
        children: [],
      };
      const parse = vi.fn(() => ({ ok: true as const, hasError: true, root }));
      ix.stub(IBashParserService, { parse } as unknown as IBashParserService);
      ix.get(IAgentTowerService);

      const decision = await fire(bashHookContext('git clean -fdx'));

      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('could not parse');
    });
  });

  describe('handover remote side-effect hold', () => {
    let repo: string;
    let store: TowerStore;

    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), 'tower-ext-hold-'));
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      store = new TowerStore(repo);
      await store.init('session-main');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      ix.stub(IBashParserService, new BashParserService());
    });

    afterEach(async () => {
      await rm(repo, { recursive: true, force: true });
    });

    async function startHandover(allowExternalSideEffects?: boolean): Promise<void> {
      await store.startHandover({
        vision: 'v',
        boundaries: '',
        directions: [],
        ...(allowExternalSideEffects === true ? { allowExternalSideEffects: true } : {}),
        startedAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
        permissionModeBefore: 'yolo',
      });
    }

    function extBashContext(command: string): TestToolHookContext {
      ix.get(IAgentTowerService);
      const call = toolCall('Bash', 'call_ext_hold');
      return {
        turnId: 0,
        signal,
        toolCall: call,
        toolCalls: [call],
        args: { command },
        execution: { approvalRule: 'Bash' },
      };
    }

    it('blocks git push, gh writes and package publish during active handover and dedupes deferred commands', async () => {
      await startHandover();

      const first = await fire(extBashContext('git push origin main'));
      expect(vetoOf(first)?.isError).toBe(true);
      expect(vetoOf(first)?.output).toContain('Handover holds remote side effects');
      expect(vetoOf(first)?.output).toContain('.tower/HANDOVER-DEFERRED.md');
      expect(permissionGateRan).toBe(false);

      const spaced = await fire(extBashContext('git   push   origin main'));
      expect(vetoOf(spaced)?.isError).toBe(true);
      const gh = await fire(extBashContext('gh pr create --title demo'));
      expect(vetoOf(gh)?.isError).toBe(true);

      const deferredText = await readFile(join(repo, '.tower', 'HANDOVER-DEFERRED.md'), 'utf8');
      const items = deferredText.split('\n').filter((line) => line.startsWith('- [ ] '));
      expect(items).toHaveLength(2);
      expect(items[0]).toContain('`git push origin main`');
      expect(items[1]).toContain('`gh pr create --title demo`');
    });

    it.each([
      'git -C . push origin main',
      'bash -c "git push origin main"',
      'eval "git push origin main"',
      'env FOO=1 git push origin main',
      'sudo git push origin main',
      'gh issue close 3',
      'gh release upload v1 dist.zip',
      'gh api repos/a/b/issues -f title=x',
      'gh api -X POST repos/a/b',
      'gh api --method=PATCH repos/a/b -F a=1',
      'npm publish',
      'pnpm --filter web publish',
      'yarn npm publish',
      'git push $REMOTE_URL main',
    ])('blocks remote side-effect variant "%s"', async (command) => {
      await startHandover();
      const decision = await fire(extBashContext(command));
      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('.tower/HANDOVER-DEFERRED.md');
      expect(permissionGateRan).toBe(false);
      const deferredCommands = await store.readHandoverDeferredCommands();
      expect(deferredCommands.length).toBeGreaterThan(0);
    });

    it.each([
      'git push --dry-run origin main',
      'git status --short',
      'git commit --allow-empty -m local',
      'gh pr list',
      'gh pr view 12',
      'gh api repos/a/b',
      'gh api -X GET repos/a/b',
      'npm run publish',
      'pnpm test',
      'pnpm build',
    ])('allows local or read-only command "%s" during handover', async (command) => {
      await startHandover();
      const decision = await fire(extBashContext(command));
      expect(decision).toBeUndefined();
      expect(permissionGateRan).toBe(true);
      expect(await store.readHandoverDeferredCommands()).toHaveLength(0);
    });

    it('does not block when allowExternalSideEffects is true, handover ended, or state belongs to another session', async () => {
      await startHandover(true);
      expect(await fire(extBashContext('git push origin main'))).toBeUndefined();

      await store.stopHandover('done', { byUser: true });
      await startHandover();
      await store.stopHandover('done again', { byUser: true });
      expect(await fire(extBashContext('git push origin main'))).toBeUndefined();

      await startHandover();
      const stateFile = join(repo, '.tower', 'comms', 'state.json');
      const stored = JSON.parse(await readFile(stateFile, 'utf8')) as Record<string, unknown>;
      await writeFile(stateFile, JSON.stringify({ ...stored, sessionId: 'other-session' }), 'utf8');
      expect(await fire(extBashContext('git push origin main'))).toBeUndefined();
    });

    it('vetoes an unparseable external-looking command conservatively and still records it once', async () => {
      await startHandover();
      ix.stub(IBashParserService, {
        parse: () => ({ ok: false as const, reason: 'aborted' as const }),
      } as unknown as IBashParserService);
      const decision = await fire(extBashContext('git push origin main && ('));
      expect(vetoOf(decision)?.isError).toBe(true);
      expect(vetoOf(decision)?.output).toContain('blocked conservatively');
      expect(await store.readHandoverDeferredCommands()).toHaveLength(1);
    });
  });

  describe('handover lifecycle', () => {
    let loop: StubLoop;
    let mode: 'manual' | 'yolo' | 'auto';
    const baseTime = Date.parse('2031-01-01T00:00:00.000Z');

    beforeEach(() => {
      loop = stubLoopWithHooks();
      ix.stub(IAgentLoopService, loop);
      ix.stub(ISessionEventBus, ix.get(IEventBus) as ISessionEventBus);
      mode = 'yolo';
      ix.stub(IAgentPermissionModeService, {
        _serviceBrand: undefined,
        get mode() {
          return mode;
        },
        applyStartupDefault: () => {},
        setMode: (next: 'manual' | 'yolo' | 'auto') => {
          mode = next;
        },
        setModeAndBroadcast: (next: 'manual' | 'yolo' | 'auto') => {
          mode = next;
        },
        onDidChangeMode: Event.None,
      } as unknown as IAgentPermissionModeService);
    });

    async function setupHandover(
      hours = 2,
      startedAtMs = baseTime,
    ): Promise<{ repo: string; store: TowerStore; tower: IAgentTowerService; reconcileTick: () => Promise<void> }> {
      const repo = await mkdtemp(join(tmpdir(), 'tower-handover-lifecycle-'));
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
      const tower = ix.get(IAgentTowerService);
      await tower.enter();
      const handover = await store.startHandover({
        vision: 'Make world exploration compelling',
        boundaries: 'Never push',
        directions: ['Explore economy balance'],
        verifyCommands: ['pnpm run lint', 'pnpm run test'],
        startedAt: new Date(startedAtMs).toISOString(),
        deadlineAt: new Date(startedAtMs + hours * 3_600_000).toISOString(),
        permissionModeBefore: 'yolo',
      });
      tower.syncHandoverState?.(handover);
      mode = 'auto';
      const internals = tower as unknown as { reconcileTick(): Promise<void> };
      return { repo, store, tower, reconcileTick: () => internals.reconcileTick() };
    }

    async function tickAt(reconcileTick: () => Promise<void>, nowMs: number): Promise<void> {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(nowMs);
        await reconcileTick();
      } finally {
        vi.useRealTimers();
      }
    }

    function drainTexts(): ContextMessage[] {
      const start = loop.history().length;
      loop.drainNextBatch(loop);
      return loop.history().slice(start);
    }

    function textOf(message: ContextMessage): string {
      return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    }

    async function publishHandoverTurnStart(
      turnId: number,
      trigger: 'normal' | 'notify',
      origin: PromptSubmitted['origin'],
    ): Promise<void> {
      publishAsMain(ix, new CoreLoopEvent({
        agentId: 'main',
        event: {
          type: 'turn.started', promptIds: [],
          turnId,
          trigger,
          message: { role: 'user', content: [{ type: 'text', text: 'prompt' }], attributes: { origin } },
        },
      }));
      publishAsMain(ix, new CoreLoopEvent({
        agentId: 'main',
        event: { type: 'step.started', turnId, step: 1, stepId: `step-ho-${String(turnId)}` },
      }));
      await Promise.resolve();
    }

    it('wakes an idle handover main agent after the idle threshold via a system_trigger origin and respects provider wake backoff', async () => {
      const { repo, reconcileTick } = await setupHandover(2, baseTime);
      try {
        await tickAt(reconcileTick, baseTime + 1_000);
        expect(loop.queue.hasPendingRequests()).toBe(false);
        await tickAt(reconcileTick, baseTime + 30_000);
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await tickAt(reconcileTick, baseTime + 62_000);
        const messages = drainTexts();
        expect(messages).toHaveLength(1);
        expect(textOf(messages[0]!)).toContain('Handover continuation tick');
        expect(messages[0]?.origin).toEqual({ kind: 'system_trigger', name: TOWER_HANDOVER_ORIGIN_NAME });

        await publishHandoverTurnStart(501, 'notify', { kind: 'system_trigger', name: TOWER_HANDOVER_ORIGIN_NAME } as PromptSubmitted['origin']);
        await ix.get(IEventDispatcher).dispatch(new TurnEnded({
          agentId: 'main',
          turnId: 501,
          reason: 'failed',
          error: { statusCode: 529, kind: 'overloaded', message: 'overloaded', retryAfterMs: 120_000, headers: null, retryable: true, requestId: 'req-ho-1' } as never,
        }));
        await tickAt(reconcileTick, baseTime + 64_000);
        await tickAt(reconcileTick, baseTime + 65_000);
        expect(loop.queue.hasPendingRequests()).toBe(false);
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('backs off idle nudges after repeated completed turns without mission or journal progress', async () => {
      const { repo, reconcileTick } = await setupHandover(2, baseTime);
      try {
        let now = baseTime + 1_000;
        await tickAt(reconcileTick, now);
        for (let round = 0; round < 3; round += 1) {
          now += 61_000;
          await tickAt(reconcileTick, now);
          expect(loop.queue.hasPendingRequests()).toBe(true);
          drainTexts();
          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: {
              type: 'turn.started', promptIds: [],
              turnId: 600 + round,
              trigger: 'notify',
              message: { role: 'user', content: [{ type: 'text', text: 'wake' }], attributes: { origin: { kind: 'system_trigger', name: TOWER_HANDOVER_ORIGIN_NAME } as unknown as PromptOrigin } },
            },
          }));
          publishAsMain(ix, new CoreLoopEvent({
            agentId: 'main',
            event: { type: 'step.started', turnId: 600 + round, step: 1, stepId: `step-${String(round)}` },
          }));
          await ix.get(IEventDispatcher).dispatch(new TurnEnded({ agentId: 'main', turnId: 600 + round, reason: 'completed' }));
        }

        await tickAt(reconcileTick, now + 1_000);
        await tickAt(reconcileTick, now + 70_000);
        expect(loop.queue.hasPendingRequests()).toBe(false);

        await tickAt(reconcileTick, now + 16 * 60_000);
        await tickAt(reconcileTick, now + 16 * 60_000 + 61_000);
        expect(loop.queue.hasPendingRequests()).toBe(true);
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('enters closing phase after deadline and auto-exits after closing grace with permission restored', async () => {
      const startedAt = baseTime - 2 * 3_600_000;
      const { repo, store, tower, reconcileTick } = await setupHandover(2, startedAt);
      const handover = (await store.load()).handover!;
      try {
        await tickAt(reconcileTick, baseTime + 1_000);
        expect((await store.load()).handover).toBeDefined();
        await tickAt(reconcileTick, baseTime + 62_000);
        const closingMessages = drainTexts();
        expect(closingMessages).toHaveLength(1);
        expect(textOf(closingMessages[0]!)).toContain('Handover closing tick');

        const dispatchSpy = vi.spyOn(ix.get(IEventDispatcher), 'dispatch');
        await tickAt(reconcileTick, handoverAutoStopAtMs(handover) + 1_000);
        expect((await store.load()).handover).toBeUndefined();
        expect(tower.handoverState?.()).toBeUndefined();
        expect(mode).toBe('yolo');
        expect(loop.queue.hasPendingRequests()).toBe(false);
        expect(drainTexts()).toHaveLength(0);

        const reportPushes = dispatchSpy.mock.calls
          .map((call) => call[0])
          .filter((event): event is WarningIssued => event instanceof WarningIssued && event.code === 'tower.handover_report');
        expect(reportPushes).toHaveLength(1);
        expect(reportPushes[0]!.message).toContain('交接班报告（摘要）');
        expect(reportPushes[0]!.message).toContain('时间预算与收官宽限耗尽');
        expect(reportPushes[0]!.message).toContain('.tower/handover-reports/');
        expect(reportPushes[0]!.message).not.toContain('`pnpm run test`');
        const fullReport = await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8');
        expect(fullReport).toContain('代码生成');
        expect(fullReport).toContain('`pnpm run test`');

        await tickAt(reconcileTick, handoverAutoStopAtMs(handover) + 5 * 60_000);
        expect(loop.queue.hasPendingRequests()).toBe(false);
        expect(dispatchSpy.mock.calls.filter((call) => call[0] instanceof WarningIssued && (call[0] as WarningIssued).code === 'tower.handover_report')).toHaveLength(1);
        dispatchSpy.mockRestore();
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('auto-exits an expired handover after grace even while the main agent is running without cancelling the turn', async () => {
      const startedAt = baseTime - 2 * 3_600_000;
      const { repo, store, tower, reconcileTick } = await setupHandover(2, startedAt);
      const handover = (await store.load()).handover!;
      const idleSnapshot = loop.snapshot();
      const snapshotSpy = vi.spyOn(loop, 'snapshot').mockReturnValue({
        ...idleSnapshot,
        state: 'running',
        hasPendingRequests: false,
      });
      const cancelSpy = vi.spyOn(loop, 'cancel');
      try {
        await tickAt(reconcileTick, handoverAutoStopAtMs(handover) + 1_000);
        expect((await store.load()).handover).toBeUndefined();
        expect(tower.handoverState?.()).toBeUndefined();
        expect(mode).toBe('yolo');
        expect(cancelSpy).not.toHaveBeenCalled();
        expect(await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8')).toContain('时间预算与收官宽限耗尽');
      } finally {
        snapshotSpy.mockRestore();
        cancelSpy.mockRestore();
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('does not stop persisted handover on human input when tower is inactive or workspace belongs to another session', async () => {
      const { repo, store, tower } = await setupHandover(2, baseTime);
      const activeSpy = vi.spyOn(tower, 'isActive', 'get');
      try {
        mode = 'manual';
        activeSpy.mockReturnValue(false);
        await publishHandoverTurnStart(88, 'normal', { kind: 'user' });
        await tower.prepareHandoverTurn?.();
        expect((await store.load()).handover).toBeDefined();
        expect(mode).toBe('manual');
        expect(tower.takeHandoverExitNotice?.()).toBeUndefined();

        activeSpy.mockReturnValue(true);
        tower.syncHandoverState?.(undefined);
        const current = await store.load();
        const foreignState = { ...current, sessionId: 'session-other-owner' };
        await writeFile(store.abs(STATE_FILE), JSON.stringify(foreignState, null, 2), 'utf8');
        await publishHandoverTurnStart(89, 'normal', { kind: 'user' });
        await tower.prepareHandoverTurn?.();
        expect((await store.load()).handover).toBeDefined();
        expect((await store.load()).sessionId).toBe('session-other-owner');
        expect(mode).toBe('manual');
      } finally {
        activeSpy.mockRestore();
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('exits handover in prepareHandoverTurn on a human turn origin and exposes a one-time handoff notice', async () => {
      const { repo, store, tower } = await setupHandover(2, baseTime);
      try {
        await publishHandoverTurnStart(1, 'notify', { kind: 'system_trigger', name: TOWER_HANDOVER_ORIGIN_NAME } as PromptSubmitted['origin']);
        await tower.prepareHandoverTurn?.();
        expect((await store.load()).handover).toBeDefined();
        expect(mode).toBe('auto');

        await publishHandoverTurnStart(2, 'normal', { kind: 'user' });
        await tower.prepareHandoverTurn?.();

        expect((await store.load()).handover).toBeUndefined();
        expect(mode).toBe('yolo');
        expect(tower.handoverState?.()).toBeUndefined();
        const notice = tower.takeHandoverExitNotice?.();
        expect(notice).toContain('Handover mode (交接状态) ended');
        expect(notice).toContain('"yolo"');
        expect(tower.takeHandoverExitNotice?.()).toBeUndefined();

        publishAsMain(ix, new PromptSubmitted({
          agentId: 'main',
          promptId: 'after-exit',
          userMessageId: 'after-exit',
          status: 'queued',
          content: [{ type: 'text', text: 'second message' }],
          origin: { kind: 'user' },
          createdAt: new Date().toISOString(),
        }));
        expect(tower.takeHandoverExitNotice?.()).toBeUndefined();

        const restarted = await store.startHandover({
          vision: 'Second run',
          boundaries: 'Bounds',
          directions: [],
          startedAt: new Date(baseTime + 60_000).toISOString(),
          deadlineAt: new Date(baseTime + 120_000).toISOString(),
          permissionModeBefore: 'yolo',
        });
        tower.syncHandoverState?.(restarted);
        mode = 'auto';
        await tower.prepareHandoverTurn?.();
        expect((await store.load()).handover?.vision).toBe('Second run');

        await publishHandoverTurnStart(3, 'normal', { kind: 'user' });
        await tower.prepareHandoverTurn?.();
        expect((await store.load()).handover).toBeUndefined();
        expect(mode).toBe('yolo');
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    async function setupTowerWithoutHandover(): Promise<{
      repo: string;
      store: TowerStore;
      tower: IAgentTowerService;
      reconcileTick: () => Promise<void>;
    }> {
      const repo = await mkdtemp(join(tmpdir(), 'tower-handover-sched-'));
      await initGitRepo(repo);
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
      const store = new TowerStore(repo);
      await store.init('session-main');
      ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-main' } as unknown as ISessionContext);
      ix.stub(IAgentLifecycleService, { handleOf: () => undefined } as unknown as IAgentLifecycleService);
      const tower = ix.get(IAgentTowerService);
      await tower.enter();
      const internals = tower as unknown as { reconcileTick(): Promise<void> };
      return { repo, store, tower, reconcileTick: () => internals.reconcileTick() };
    }

    it('activates a due scheduled handover with full duration, activation-time board snapshot, and auto permission', async () => {
      const { repo, store, tower, reconcileTick } = await setupTowerWithoutHandover();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(baseTime);
        const startAt = new Date(baseTime + 60 * 60_000).toISOString();
        await store.scheduleHandover({
          vision: '深夜错峰推进守恒闭环',
          deliveryLevel: 'commercial',
          boundaries: '不 push',
          directions: [],
          verifyCommands: ['pnpm run test'],
          startAt,
          hours: 2,
          permissionModeBefore: 'yolo',
          scheduledAt: new Date(baseTime).toISOString(),
        });

        await reconcileTick();
        expect((await store.load()).handover).toBeUndefined();
        expect(mode).toBe('yolo');

        await store.plan([{ title: 'Added during waiting window', scope: ['src/wait/**'] }]);
        const actualStartMs = baseTime + 60 * 60_000 + 2_000;
        vi.setSystemTime(actualStartMs);
        await reconcileTick();

        const state = await store.load();
        expect(state.scheduledHandover).toBeUndefined();
        expect(state.handover?.deliveryLevel).toBe('commercial');
        expect(state.handover?.inheritedMissionIds).toEqual([state.missions[0]!.id]);
        expect(state.handover?.startedAt).toBe(new Date(actualStartMs).toISOString());
        expect(Date.parse(state.handover!.deadlineAt) - Date.parse(state.handover!.startedAt)).toBe(2 * 3_600_000);
        expect(mode).toBe('auto');
        expect(tower.handoverState?.()?.vision).toBe('深夜错峰推进守恒闭环');
        const journal = await readFile(join(repo, '.tower', 'HANDOVER.md'), 'utf8');
        expect(journal).toContain('深夜错峰推进守恒闭环');
        expect(loop.queue.hasPendingRequests()).toBe(true);
      } finally {
        vi.useRealTimers();
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('cancels a pending scheduled handover on human message and skips schedules late past the allowed window', async () => {
      const { repo, store, tower, reconcileTick } = await setupTowerWithoutHandover();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(baseTime);
        await store.scheduleHandover({
          vision: 'Should be cancelled by human message',
          boundaries: '',
          directions: [],
          startAt: new Date(baseTime + 30 * 60_000).toISOString(),
          hours: 2,
          permissionModeBefore: 'yolo',
          scheduledAt: new Date(baseTime).toISOString(),
        });

        publishAsMain(ix, new PromptSubmitted({
          agentId: 'main',
          promptId: 'cancel-sched-msg',
          userMessageId: 'cancel-sched-msg',
          status: 'queued',
          content: [{ type: 'text', text: '我回来了，先别自动交接' }],
          origin: { kind: 'user' },
          createdAt: new Date().toISOString(),
        }));
        await tower.prepareHandoverTurn?.();
        const afterCancel = await store.load();
        expect(afterCancel.scheduledHandover).toBeUndefined();
        expect(afterCancel.handover).toBeUndefined();
        expect(mode).toBe('yolo');

        await store.scheduleHandover({
          vision: 'Too late to start now',
          boundaries: '',
          directions: [],
          startAt: new Date(baseTime + 60 * 60_000).toISOString(),
          hours: 2,
          permissionModeBefore: 'yolo',
          scheduledAt: new Date(baseTime + 30 * 60_000).toISOString(),
        });
        vi.setSystemTime(baseTime + 60 * 60_000 + 40 * 60_000);
        await reconcileTick();
        const afterLate = await store.load();
        expect(afterLate.scheduledHandover).toBeUndefined();
        expect(afterLate.handover).toBeUndefined();
        expect(mode).toBe('yolo');
      } finally {
        vi.useRealTimers();
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('vetoes AskUserQuestion by tower hook during active handover even when permission is not auto', async () => {
      const { repo, tower } = await setupHandover(2, baseTime);
      try {
        mode = 'yolo';
        const during = await fire(hookContext([toolCall('AskUserQuestion', 'call_ask_during')]));
        expect(during).toEqual({
          kind: 'deny',
          result: {
            output: expect.stringContaining('AskUserQuestion is disabled during handover'),
            isError: true,
          },
        });

        tower.syncHandoverState?.(undefined);
        expect(await fire(hookContext([toolCall('AskUserQuestion', 'call_ask_after')]))).toBeUndefined();
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('reports and announces the target restored mode when setMode applies asynchronously', async () => {
      const { repo, tower } = await setupHandover(2, baseTime);
      try {
        const perm = ix.get(IAgentPermissionModeService);
        const spy = vi.spyOn(perm, 'setMode').mockImplementation((next) => {
          queueMicrotask(() => {
            mode = next;
          });
        });
        await publishHandoverTurnStart(2, 'normal', { kind: 'user' });
        await tower.prepareHandoverTurn?.();
        spy.mockRestore();

        expect(mode).toBe('yolo');
        const reportMd = await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8');
        expect(reportMd).toContain('已恢复为 `yolo`');
        expect(reportMd).toContain('Ask When Needed');
        expect(reportMd).not.toContain('当前为 `auto`');
        const notice = tower.takeHandoverExitNotice?.() ?? '';
        expect(notice).toContain('to "yolo"');
        expect(notice).not.toContain('to "auto"');
        expect(notice).toContain('Ask When Needed');
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });

    it('clears the agent self-restart lock when a human speaks even if handover was already stopped', async () => {
      const { repo, store, tower } = await setupHandover(2, baseTime);
      try {
        await store.stopHandover('agent chose to stop early');
        tower.syncHandoverState?.(undefined);
        expect((await store.load()).handoverNeedsUserRestart).toBe(true);

        await publishHandoverTurnStart(77, 'normal', { kind: 'user' });
        await tower.prepareHandoverTurn?.();

        expect((await store.load()).handoverNeedsUserRestart).toBeUndefined();
        expect(tower.takeHandoverExitNotice?.()).toBeUndefined();

        const restarted = await store.startHandover({
          vision: 'Human-requested next handover',
          boundaries: 'Bounds',
          directions: [],
          startedAt: new Date(baseTime + 120_000).toISOString(),
          deadlineAt: new Date(baseTime + 480_000).toISOString(),
          permissionModeBefore: 'yolo',
        });
        expect(restarted.vision).toBe('Human-requested next handover');
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    });
  });
});

async function injectDynamic(ctx: TestAgentContext): Promise<void> {
  await runWillBeginStepHooks(ctx.get(IAgentLoopService) as StubLoop, false);
}

function appendAssistantTurn(
  ctx: TestAgentContext,
  context: IAgentLoopService,
  text: string,
): void {
  ctx.appendAssistantTurn(context.history().length, text);
}

function towerReminderMessages(context: IAgentLoopService): readonly ContextMessage[] {
  return context.history().filter((message) => {
    return message.origin?.kind === 'injection' && message.origin.variant === 'tower_mode';
  });
}

function lastTowerReminder(context: IAgentLoopService): string {
  const message = towerReminderMessages(context).at(-1);
  if (message === undefined) return '';
  return message.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
}

describe('TowerModeInjection', () => {
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let tower: IAgentTowerService;
  let towerFlagOn: boolean;
  let cwd: string;

  beforeEach(async () => {
    towerFlagOn = true;
    cwd = await mkdtemp(join(tmpdir(), 'tower-injection-'));
    ctx = createTestAgent(
      { cwd },
      appService(IFlagService, stubFlag((id) => towerFlagOn && id === TOWER_FLAG_ID)),
    );
    await ctx.open();
    context = ctx.get(IAgentLoopService);
    tower = ctx.get(IAgentTowerService);
    await tower.enter();
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('injects the full reminder when tower mode turns on', async () => {
    expect(tower.isActive).toBe(true);

    await injectDynamic(ctx);
    const text = lastTowerReminder(context);

    expect(text).toContain('Tower mode is active');
    expect(text).toContain('tower.spawn');
    expect(text).toContain('tower.merge');
    expect(text).toContain('message references and a compact gate digest');
    expect(text).toContain('with `tower.inbox.list()` only when needed');
    expect(text).toContain('structured reason and recovery details');
    expect(text).toContain('per reviewer');
    expect(text).toContain('independent reviewer');
    expect(text).toContain('Surveys close with `tower.merge`');
    expect(text).toContain('tower-recorded acceptance');
    expect(text).toContain('acceptance-request');
    expect(text).toContain('When the user has asked for the merge or approved the presented artifacts');
    expect(text).toContain('ask for it in interactive mode');
    expect(text).toContain('in a noninteractive run leave the mission completed and waiting instead of merging');
    expect(text).toContain('never substitute an independent review');
    expect(text).toContain('merged or abandoned');
    expect(text).not.toContain('background execution is unavailable');
    expect(text).toContain('break-glass');
    expect(text).toContain('.tower/comms/');
    expect(text).not.toContain('External entropy');
    expect(text).not.toContain('external reference');
    expect(text).not.toContain('This supersedes any other instructions');
    expect(text).not.toContain('never create or edit files under `.tower/` by hand');
  });

  it('injects external entropy guidance in handover full and sparse reminders', async () => {
    const now = Date.now();
    const handover: NonNullable<TowerState['handover']> = {
      vision: 'Make exploration rewarding',
      deliveryLevel: 'commercial',
      boundaries: 'Never push',
      directions: [],
      startedAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + 8 * 3_600_000).toISOString(),
      permissionModeBefore: 'yolo',
    };
    tower.syncHandoverState?.(handover);

    await injectDynamic(ctx);
    const full = lastTowerReminder(context);
    expect(full).toContain('Handover mode is active');
    expect(full).toContain('Take over the live board first');
    expect(full).toContain('first-principles supplement goals');
    expect(full).toContain('## External entropy: break the self-referential loop');
    expect(full).toContain('`WebSearch` only when it is in your available tools');
    expect(full).toContain('`FetchURL`');
    expect(full).toContain('ReadMediaFile');
    expect(full).toContain('reference only, not a spec or a verdict');
    expect(full).not.toContain('Pull external entropy between bets');
    expect(full).toContain('产物交付级');
    expect(full).toContain('商业产品级');

    appendAssistantTurn(ctx, context, 'assistant one');
    appendAssistantTurn(ctx, context, 'assistant two');
    await injectDynamic(ctx);
    const sparse = lastTowerReminder(context);
    expect(sparse).toContain('Handover mode is still active');
    expect(sparse).toContain('Delivery bar');
    expect(sparse).toContain('商业产品级');
    expect(sparse).toContain('Pull external entropy between bets');
    expect(sparse).toContain('Reference only, never a spec to copy');
  });

  it('injects the handover collection playbook once as a hidden injection for /tower handover', async () => {
    ctx.appendUserMessage([{ type: 'text', text: '/tower handover 重点做联机体验' }]);
    await injectDynamic(ctx);

    const first = towerReminderMessages(context);
    expect(first).toHaveLength(1);
    expect(first[0]!.origin).toMatchObject({ kind: 'injection', variant: 'tower_mode' });
    const text = lastTowerReminder(context);
    expect(text).toContain('Q1 header');
    expect(text).toContain('接着当前目标和在跑任务推进（默认）');
    expect(text).toContain('NEVER generic unrelated feature ideas when tasks are already running');
    expect(text).toContain('Domain first-principles yardsticks for the default vision supplements');
    expect(text).toContain('do not string-concatenate');
    expect(text).toContain('at the end of vision');
    expect(text).toContain('lore dumps');
    expect(text).toContain('next-turn board state');
    expect(text).toContain('Tower mode is active');

    appendAssistantTurn(ctx, context, 'assistant thinking');
    await injectDynamic(ctx);
    expect(towerReminderMessages(context)).toHaveLength(1);

    ctx.appendUserMessage([{ type: 'text', text: '先等一下' }]);
    await injectDynamic(ctx);
    expect(lastTowerReminder(context)).not.toContain('Q1 header');
  });

  it('does not inject the handover collection playbook for non-command text or active handover', async () => {
    ctx.appendUserMessage([{ type: 'text', text: '聊聊 handover 怎么做' }]);
    await injectDynamic(ctx);
    expect(lastTowerReminder(context)).toContain('Tower mode is active');
    expect(lastTowerReminder(context)).not.toContain('Q1 header');

    const now = Date.now();
    tower.syncHandoverState?.({
      vision: 'v',
      boundaries: '',
      directions: [],
      startedAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + 3_600_000).toISOString(),
      permissionModeBefore: 'yolo',
    });
    ctx.appendUserMessage([{ type: 'text', text: '/tower handover' }]);
    await injectDynamic(ctx);
    expect(lastTowerReminder(context)).toContain('Handover mode is active');
    expect(lastTowerReminder(context)).not.toContain('Q1 header');
  });

  it('injects the exit reminder when tower mode turns off after being active', async () => {
    await injectDynamic(ctx);
    await tower.exit();
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(2);
    expect(lastTowerReminder(context)).toContain('Tower mode is no longer active');
  });

  it('emits the exit reminder once when the tower flag is turned off with an active reminder in context', async () => {
    await injectDynamic(ctx);
    expect(towerReminderMessages(context)).toHaveLength(1);

    towerFlagOn = false;
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(2);
    expect(lastTowerReminder(context)).toContain('Tower mode is no longer active');

    appendAssistantTurn(ctx, context, 'assistant one');
    await injectDynamic(ctx);
    ctx.appendUserMessage([{ type: 'text', text: 'next task' }]);
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(2);
  });

  it('does not inject anything when tower mode is inactive from the start', async () => {
    await tower.exit();
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(0);
    expect(context.history()).toHaveLength(0);
  });

  it('skips reinjection before the assistant-turn threshold', async () => {
    await injectDynamic(ctx);
    appendAssistantTurn(ctx, context, 'assistant one');
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(1);
  });

  it('injects the sparse reminder after the short assistant-turn threshold', async () => {
    await injectDynamic(ctx);
    appendAssistantTurn(ctx, context, 'assistant one');
    appendAssistantTurn(ctx, context, 'assistant two');
    await injectDynamic(ctx);

    const text = lastTowerReminder(context);
    expect(text).toContain('Tower mode still active');
    expect(text).toContain('TodoList is code-denied');
    expect(text).not.toContain('external entropy');
    expect(text).not.toContain('see full instructions earlier');
  });

  it('refreshes the full reminder after the long assistant-turn threshold', async () => {
    await injectDynamic(ctx);
    for (let i = 0; i < 5; i += 1) {
      appendAssistantTurn(ctx, context, `assistant ${String(i)}`);
    }
    await injectDynamic(ctx);

    const text = lastTowerReminder(context);
    expect(text).toContain('Tower mode is active');
    expect(text).not.toContain('Tower mode still active');
  });

  it('does not refresh the full reminder for an internal injection user-role message', async () => {
    await injectDynamic(ctx);
    appendAssistantTurn(ctx, context, 'assistant one');
    ctx.appendSystemReminder('inbox wake', { kind: 'injection', variant: 'tower_inbox' });
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(1);
  });

  it('refreshes the full reminder when a user message follows at least one assistant turn', async () => {
    await injectDynamic(ctx);
    appendAssistantTurn(ctx, context, 'assistant one');
    ctx.appendUserMessage([{ type: 'text', text: 'next task' }]);
    await injectDynamic(ctx);

    const text = lastTowerReminder(context);
    expect(text).toContain('Tower mode is active');
    expect(text).not.toContain('Tower mode still active');
  });

  it('does not duplicate the full reminder when the first objective follows activation directly', async () => {
    await injectDynamic(ctx);
    ctx.appendUserMessage([{ type: 'text', text: 'first objective' }]);
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(1);
  });

  it('emits the exit reminder once and re-enters with the full reminder after the loop has started', async () => {
    await injectDynamic(ctx);
    await tower.exit();
    await injectDynamic(ctx);
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(2);

    await expect(tower.enter()).resolves.toEqual({ entered: true });
    const towerTools = ctx
      .get(IAgentToolRegistryService)
      .list()
      .filter((tool) => TOWER_MODE_TOOLS.includes(tool.name));
    expect(towerTools.map((tool) => tool.name).toSorted()).toEqual([...SORTED_TOWER_MODE_TOOLS]);
    expect(towerTools.every((tool) => tool.disclosure === undefined)).toBe(true);
    await injectDynamic(ctx);

    expect(towerReminderMessages(context)).toHaveLength(3);
    expect(lastTowerReminder(context)).toContain('Tower mode is active');
  });

});

describe('tower tools — static baseline', () => {
  it('keeps TowerExec inline in request tools across enter and exit without dynamic announcements', async (context) => {
    const cwd = await mkdtemp(join(tmpdir(), 'tower-static-'));
    try {
      const fixtures = testkitAgentFixtures(
        appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
        { cwd },
      );
      await fixtures.model(context, async (model) => {
        await fixtures.agent({ model }, async (agent) => {
          agent.configure({
            modelCapabilities: {
              image_in: false,
              video_in: false,
              audio_in: false,
              thinking: false,
              tool_use: true,
              dynamically_loaded_tools: true,
              maxContextSize: 128_000,
            },
          });
          await agent.restorePersisted();
          await agent.rpc.setPermission({ mode: 'yolo' });
          const viewText = (index: number): string =>
            model.requests('main')[index]!.view.messages.map((message) => message.text).join('\n');
          const requestToolNames = (index: number): string[] =>
            model.requests('main')[index]!.view.tools.map((tool) => tool.name);

          model.script(say('before tower'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
          await agent.untilTurnEnd();
          const beforeTools = requestToolNames(0);
          expect(beforeTools).toContain('TowerExec');

          const tower = agent.get(IAgentTowerService);
          await tower.enter();

          model.script(say('with tower'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'start the fleet' }] });
          await agent.untilTurnEnd();

          expect(viewText(1)).not.toContain('<tools_added>');
          expect(requestToolNames(1)).toEqual(beforeTools);

          await tower.exit();

          model.script(say('after tower'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'back to normal' }] });
          await agent.untilTurnEnd();

          expect(viewText(2)).not.toContain('<tools_removed>');
          expect(requestToolNames(2)).toEqual(beforeTools);
        });
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

describe('towerEnterFailureMessage', () => {
  it.each([
    [
      { entered: false, reason: 'not-main-agent' },
      'tower mode is only supported by the main agent',
    ],
    [
      { entered: false, reason: 'experiment-off' },
      'the tower experiment is disabled; enable it with KIMI_CODE_EXPERIMENTAL_TOWER=1 or `[experimental] tower = true` in config.toml',
    ],
    [
      { entered: false, reason: 'feature-not-assembled' },
      'the tower feature is not assembled in this process; a restart is required',
    ],
    [
      { entered: false, reason: 'tool-unavailable' },
      'TowerExec is not available in this session (its tool allowlist predates TowerExec or disables it); start a new session to use Tower mode, or enable TowerExec in the tool policy',
    ],
    [
      { entered: false, reason: 'owned-by-live-session', owner: 'session-original' },
      'another live session owns the workspace tower (session session-original)',
    ],
    [
      {
        entered: false,
        reason: 'owned-by-live-session',
        owner: 'session-original',
        ownerTitle: 'Tower docs polish',
      },
      'another live session owns the workspace tower (session Tower docs polish (session-original))',
    ],
  ] as [TowerEnterFailure, string][])('maps %o to its message', (failure, message) => {
    expect(towerEnterFailureMessage(failure)).toBe(message);
  });
});
