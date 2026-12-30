import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { STATE_FILE, TowerProtocolError, TowerStore } from '#/features/tower/protocol/index';
import type { TowerState } from '#/features/tower/protocol/index';
import { IAgentTowerService } from '#/features/tower/tower';
import { ITowerRateLimitService } from '#/features/tower/towerRateLimit';
import type { ProfileUpdateData } from '#/agent/profile/profile';
import { IAgentToolExecutorService, type AgentToolContext, type AgentToolExecutionHandler } from '#/agent/toolExecutor/toolExecutor';
import {
  ToolExecutor as HandlerToolExecutor,
  isToolDetachAck,
} from '@moonshot-ai/core/tool/tool-executor';
import type { ToolExecutionResponse } from '@moonshot-ai/core/tool/types';
import { runNativeTool } from '../../../tools/fixtures/execute-tool';
import type { TowerSpawnInput } from '#/features/tower/sandbox/schemas';
import { TowerSpawnOp } from '#/features/tower/sandbox/ops/spawn';
import { TOWER_WORKER_PROFILE_DEF } from '#/features/tower/workerProfile';
import { TOWER_MODE_USER_ENABLED_ONLY } from '#/features/tower/sandbox/ops/support';
import { IConfigService } from '#/app/config/config';
import { IEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import {
  DEFAULT_SUBAGENT_TIMEOUT_MS,
  SECONDARY_MODEL_SECTION,
  SUBAGENT_SECTION,
  type SecondaryModelConfig,
} from '#/features/subagent/session/configSection';
import {
  ISessionSubagentService,
  type AgentRunHandle,
} from '#/features/subagent/session/subagent';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';

import { stubAgentContext } from '../../../agent/agentContext/stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const execFileAsync = promisify(execFile);

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}

describe('TowerSpawnOp', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let repo: string;
  let store: TowerStore;

  let towerActive: boolean;
  let branchLeaseError: string | undefined;
  let gate: { readonly ok: true } | { readonly ok: false; readonly reason: string };
  let acquire: Mock<() => typeof gate>;
  let release: Mock<() => void>;
  let createAgent: Mock<IAgentLifecycleService['create']>;
  let removeAgent: Mock<IAgentLifecycleService['remove']>;
  let runAgent: Mock<ISessionSubagentService['run']>;
  let executor: HandlerToolExecutor<AgentToolContext>;
  let lastHandler: AgentToolExecutionHandler | undefined;
  let completion: Deferred<{ readonly summary: string }>;
  let callerModelAlias: string | undefined;
  let secondaryModel: SecondaryModelConfig | undefined;
  let subagentTimeoutMs: number | undefined;
  let thinkingEnabled: boolean | undefined;
  let modelMeta: Record<string, Partial<Model>>;
  let createdSetMode: Mock<(mode: PermissionMode) => void>;
  let createdLoopUpdate: Mock<(changed: ProfileUpdateData) => void>;
  let callerActiveToolNames: readonly string[] | undefined;
  let callerDisallowedTools: readonly string[];
  let createdThinkingEffort: string;
  let createdLoopStub: unknown;
  let liveRunningAgentIds: string[];

  async function git(cwd: string, ...args: string[]): Promise<void> {
    await execFileAsync('git', args, { cwd });
  }

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'tower-spawn-test-'));
    await git(repo, 'init', '-b', 'main');
    await git(repo, 'config', 'user.email', 'tower-test@example.com');
    await git(repo, 'config', 'user.name', 'Tower Test');
    await writeFile(join(repo, 'README.md'), '# fixture\n');
    await git(repo, 'add', 'README.md');
    await git(repo, 'commit', '-m', 'initial');
    store = new TowerStore(repo);
    await store.init();
    await store.plan([{ title: 'Build gemm', scope: ['src/**'] }]);

    towerActive = true;
    branchLeaseError = undefined;
    gate = { ok: true };
    acquire = vi.fn(() => gate);
    release = vi.fn();
    completion = deferred();
    callerModelAlias = 'kimi-code';
    secondaryModel = undefined;
    subagentTimeoutMs = undefined;
    thinkingEnabled = undefined;
    modelMeta = {};
    createdSetMode = vi.fn();
    createdLoopUpdate = vi.fn();
    callerActiveToolNames = undefined;
    callerDisallowedTools = [];
    createdThinkingEffort = 'off';
    liveRunningAgentIds = [];
    createdLoopStub = {
      data: () => ({
        profileName: 'tower-worker',
        modelAlias: callerModelAlias,
        thinkingLevel: 'off',
        activeToolNames: TOWER_WORKER_PROFILE_DEF.tools,
        disallowedTools: [],
      }),
      update: createdLoopUpdate,
      settledTools: () => undefined,
      getEffectiveThinkingLevel: () => createdThinkingEffort,
      snapshot: () => ({ state: 'idle', queue: [] }),
      cancel: () => false,
    };
    createAgent = vi.fn(async () => stubAgentContext('agent-7', 1));
    removeAgent = vi.fn(async () => {});
    runAgent = vi.fn(
      async (agent: AgentContext) =>
        ({
          agentId: agent.agentId,
          turn: undefined,
          completion: completion.promise,
        }) as unknown as AgentRunHandle,
    );
    lastHandler = undefined;

    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    ix.set(IEventBus, new SyncDescriptor(EventBusService));
    const leasedBranches = new Set<string>();
    ix.stub(IAgentTowerService, {
      get isActive() {
        return towerActive;
      },
      enter: () => Promise.resolve({ entered: true as const }),
      exit: () => {},
      isBranchLeased: (branch: string) => branchLeaseError !== undefined || leasedBranches.has(branch),
      withBranchLease: async <T>(branch: string, execute: () => Promise<T>) => {
        if (branchLeaseError !== undefined || leasedBranches.has(branch)) {
          throw new TowerProtocolError(branchLeaseError ?? `branch ${branch} is leased`);
        }
        leasedBranches.add(branch);
        try {
          return await execute();
        } finally {
          leasedBranches.delete(branch);
        }
      },
    } as unknown as IAgentTowerService);
    ix.stub(ITowerRateLimitService, {
      acquire,
      release,
    } as unknown as ITowerRateLimitService);
    ix.stub(ISessionContext, { cwd: repo, sessionId: 'session-spawn-test' } as unknown as ISessionContext);
    ix.stub(IAgentScopeContext, { agentId: 'main', scope: (subKey?: string) => subKey ?? '' });
    const createdHandle = {
      id: 'agent-7',
      accessor: {
        get: (id: unknown) => {
          if (id === (IAgentPermissionModeService as unknown)) {
            return { setMode: createdSetMode };
          }
          if (id === (IAgentLoopService as unknown)) {
            return createdLoopStub;
          }
          if (id === (IAgentScopeContext as unknown)) {
            return {
              agentId: 'agent-7',
              agentContext: stubAgentContext('agent-7', 1),
            };
          }
          return undefined;
        },
      },
    } as never;
    const mainHandle = {
      id: 'main',
      accessor: {
        get: (id: unknown) =>
          id === (IEventBus as unknown)
            ? ix.get(IEventBus)
            : id === (IAgentLifecycleService as unknown)
              ? { list: () => [], handleOf: () => undefined }
              : undefined,
      },
    } as never;
    ix.stub(IAgentLifecycleService, {
      handleOf: (agentId: string) => {
        if (agentId === 'main') return mainHandle;
        if (agentId === 'agent-7') return createdHandle;
        return undefined;
      },
      create: createAgent,
      remove: removeAgent,
    } as unknown as IAgentLifecycleService);
    ix.stub(ISessionSubagentService, { run: runAgent } as unknown as ISessionSubagentService);
    ix.stub(IAgentToolExecutorService, {
      _serviceBrand: undefined,
      handlers: () =>
        liveRunningAgentIds.map((agentId) => ({
          snapshot: () => ({
            taskId: `task-${agentId}`,
            detached: true,
            status: 'running',
            timing: { execute: { startedAt: 0, endedAt: null }, total: { startedAt: 0, endedAt: null } },
            fields: { task: { kind: 'agent', agentId, description: agentId } },
          }),
        })),
    } as unknown as IAgentToolExecutorService);
    ix.stub(IAgentLoopService, {
      data: () => ({
        profileName: 'agent',
        modelAlias: callerModelAlias,
        thinkingLevel: 'off',
        activeToolNames: callerActiveToolNames,
        disallowedTools: callerDisallowedTools,
      }),
    } as unknown as IAgentLoopService);
    ix.stub(IConfigService, {
      get: ((domain: string) =>
        domain === SECONDARY_MODEL_SECTION
          ? secondaryModel
          : domain === SUBAGENT_SECTION && subagentTimeoutMs !== undefined
            ? { timeoutMs: subagentTimeoutMs }
            : domain === 'thinking' && thinkingEnabled !== undefined
              ? { enabled: thinkingEnabled }
              : undefined) as IConfigService['get'],
    });
    ix.stub(IProviderCatalogService, {
      aliases: () => [],
      get: (alias: string) =>
        ({ id: alias, spec: { provider: 'test', name: alias }, ...modelMeta[alias] }) as Model,
    } as unknown as IProviderCatalogService);
    executor = new HandlerToolExecutor<AgentToolContext>([]);
    executor.addExecute(ix.createInstance(TowerSpawnOp));
  });

  afterEach(async () => {
    vi.useRealTimers();
    completion.resolve({ summary: 'test cleanup' });
    await lastHandler?.wait();
    disposables.dispose();
    await rm(repo, { recursive: true, force: true });
  });

  async function execute(args: TowerSpawnInput): Promise<AgentToolResultData> {
    lastHandler = executor.execute({
      type: 'function',
      id: 'call_spawn',
      name: 'TowerSpawn',
      arguments: JSON.stringify(args),
    }, { origin: 'loop', turnId: 0 });
    const response: ToolExecutionResponse = await lastHandler;
    return {
      output: response.content.every((part) => part.type === 'text')
        ? response.content.map((part) => part.type === 'text' ? part.text : '').join('\n')
        : response.content,
      isError: 'outcome' in response && response.outcome.type !== 'success' ? true : undefined,
    };
  }

  function lastPrompt(): string {
    const last = runAgent.mock.calls.at(-1);
    expect(last, 'spawn invoked the subagent runner').toBeDefined();
    return (last![1] as { prompt: string }).prompt;
  }

  const WORKER_ARGS: TowerSpawnInput = {
    name: 'agent-build',
    kind: 'worker',
    mission_id: 'M1',
  };

  function argsFor(kind: 'worker' | 'reviewer', model?: string): TowerSpawnInput {
    return kind === 'worker'
      ? { ...WORKER_ARGS, model }
      : { name: 'reviewer-a', kind, review_target: 'feat/build-gemm', model };
  }

  async function expectNoWorkerSpawnSideEffects(): Promise<void> {
    expect(acquire).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(createAgent).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
    expect(lastHandler?.snapshot().fields.task).toBeUndefined();
    const state = await store.load();
    expect(state.roster.agents).toEqual([]);
    const mission = state.missions.find((candidate) => candidate.id === 'M1');
    expect(mission?.status).toBe('planned');
    expect(mission?.owner).toBeUndefined();
    await expect(git(repo, 'rev-parse', '--verify', 'refs/heads/feat/build-gemm')).rejects.toThrow();
  }

  it('keeps model in the schema and omits Available models from the description across pool configs', () => {
    const tool = ix.createInstance(TowerSpawnOp);
    const properties = () =>
      tool.parameters['properties'] as Record<string, { type?: string; enum?: unknown }>;

    expect(properties()['model']?.type).toBe('string');
    expect(properties()['model']?.enum).toBeUndefined();
    expect(tool.description).not.toContain('Available models');

    secondaryModel = {
      models: { 'cheap/fast': 'fast and cheap', 'smart/slow': 'careful and thorough' },
    };

    expect(properties()['model']?.type).toBe('string');
    expect(properties()['model']?.enum).toBeUndefined();
    expect(tool.description).not.toContain('Available models');

    secondaryModel = { models: { 'cheap/fast': '' } };
    expect(properties()['model']?.type).toBe('string');
    expect(properties()['model']?.enum).toBeUndefined();
    expect(tool.description).not.toContain('Available models');
  });

  it('refuses when tower mode is not active', async () => {
    towerActive = false;

    const result = await execute(WORKER_ARGS);

    expect(result).toEqual({
      output: TOWER_MODE_USER_ENABLED_ONLY,
      isError: true,
    });
    expect(createAgent).not.toHaveBeenCalled();
  });

  it('respects a branch lease before worktree or agent side effects', async () => {
    branchLeaseError = 'branch feat/build-gemm is leased by a merge';

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('leased by a merge');
    expect(createAgent).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
    expect(lastHandler?.snapshot().fields.task).toBeUndefined();
    await expect(git(repo, 'rev-parse', '--verify', 'refs/heads/feat/build-gemm')).rejects.toThrow();
  });

  it.each(['merged', 'abandoned'] as const)(
    'refuses a %s mission before any worktree, agent, task, or roster side effect',
    async (status) => {
      const state = await store.load();
      state.missions.find((mission) => mission.id === 'M1')!.status = status;
      await writeFile(store.abs(STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);

      const result = await execute(WORKER_ARGS);

      expect(result.isError).toBe(true);
      expect(result.output).toContain(`mission M1 is ${status}`);
      expect(result.output).toContain('terminal missions cannot spawn workers');
      expect(createAgent).not.toHaveBeenCalled();
      expect(runAgent).not.toHaveBeenCalled();
      expect(lastHandler?.snapshot().fields.task).toBeUndefined();
      expect(release).not.toHaveBeenCalled();
      const after = await store.load();
      expect(after.roster.agents).toHaveLength(0);
      const mission = after.missions.find((candidate) => candidate.id === 'M1');
      expect(mission?.status).toBe(status);
      expect(mission?.owner).toBeUndefined();
      await expect(git(repo, 'rev-parse', '--verify', 'refs/heads/feat/build-gemm')).rejects.toThrow();
    },
  );

  it('records the death of a worker whose task settles right after its turn starts', async () => {
    const running = execute(WORKER_ARGS);
    completion.reject(new Error('provider blew up'));

    const result = await running;
    await lastHandler!.wait();

    expect(result.isError).toBeFalsy();
    const state = await store.load();
    const entry = state.roster.agents.find((agent) => agent.agentId === 'agent-7');
    expect(entry?.deathStatus).toBe('failed');
    expect(entry?.deathReason).toBe('provider blew up');
  });

  it('rejects non-main callers with the main-agent-only error before any work', async () => {
    ix.stub(IAgentScopeContext, { agentId: 'agent-w1', scope: (subKey?: string) => subKey ?? '' });

    const result = await runNativeTool(ix.createInstance(TowerSpawnOp), {
      turnId: 0,
      toolCallId: 'call_spawn',
      args: WORKER_ARGS,
    });

    expect(result).toMatchObject({
      output: 'Tower orchestration tools are only supported by the main agent.',
      isError: true,
    });
    expect(createAgent).not.toHaveBeenCalled();
    expect(lastHandler?.snapshot().fields.task).toBeUndefined();
  });

  it('surfaces the rate-limit reason as an error result', async () => {
    gate = { ok: false, reason: 'tower spawn paused: provider is rate-limiting' };

    const result = await execute(WORKER_ARGS);

    expect(result).toEqual({ output: !gate.ok ? gate.reason : '', isError: true });
    expect(createAgent).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();

    const mission = (await store.load()).missions.find((m) => m.id === 'M1');
    expect(mission?.status).toBe('planned');
    expect(mission?.owner).toBeUndefined();
  });

  it('blocks new worker spawns after the handover deadline while leaving reviewer spawns and normal mode alone', async () => {
    const now = Date.now();
    await store.startHandover({
      vision: 'Vision',
      boundaries: 'Bounds',
      directions: [],
      startedAt: new Date(now - 2 * 3_600_000).toISOString(),
      deadlineAt: new Date(now - 1_000).toISOString(),
      permissionModeBefore: 'auto',
    });
    const spawnCallsBefore = createAgent.mock.calls.length;

    const closingWorker = await execute(WORKER_ARGS);

    expect(closingWorker.output).toContain('closing phase');
    expect(createAgent.mock.calls.length).toBe(spawnCallsBefore);

    await store.stopHandover('test done');
    expect(await execute(WORKER_ARGS).then((r) => r.output)).not.toContain('closing phase');
  });

  it('briefs reviewers with the handover P2 merge rule only during handover', async () => {
    await execute(argsFor('reviewer'));
    expect(lastPrompt()).not.toContain('In handover mode, merge approval comes');

    const now = Date.now();
    await store.startHandover({
      vision: 'Vision',
      boundaries: 'Bounds',
      directions: [],
      startedAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + 3_600_000).toISOString(),
      permissionModeBefore: 'auto',
    });
    await execute({ ...argsFor('reviewer'), name: 'reviewer-handover' });
    expect(lastPrompt()).toContain('In handover mode, merge approval comes');
  });

  it('leaves the mission untouched when the launch fails', async () => {
    createAgent.mockRejectedValue(new Error('provider unavailable'));

    const result = await execute(WORKER_ARGS);

    expect(result).toEqual({ output: 'tower spawn failed: provider unavailable', isError: true });
    const state = await store.load();
    const mission = state.missions.find((m) => m.id === 'M1');
    expect(mission?.status).toBe('planned');
    expect(mission?.owner).toBeUndefined();
    expect(state.roster.agents).toHaveLength(0);
  });

  it('does not start a turn and tears down the created agent scope when roster persistence fails before launch', async () => {
    const forced = vi
      .spyOn(TowerStore.prototype, 'registerSpawnedAgent')
      .mockRejectedValueOnce(new TowerProtocolError('forced pre-launch failure'));
    try {
      const result = await execute(WORKER_ARGS);

      expect(result.isError).toBe(true);
      expect(result.output).toContain('forced pre-launch failure');
      expect(runAgent).not.toHaveBeenCalled();
      expect(removeAgent).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: 'agent-7' }),
      );
      const state = await store.load();
      expect(state.roster.agents.some((agent) => agent.agentId === 'agent-7')).toBe(false);
      expect(state.missions[0]?.status).toBe('planned');
      expect(state.missions[0]?.owner).toBeUndefined();
    } finally {
      forced.mockRestore();
    }
  });

  it('persists the worker roster entry before its first turn so an immediate inbox read succeeds', async () => {
    runAgent.mockImplementationOnce(async (agent: AgentContext) => {
      const state = await store.load();
      expect(store.resolveCallerName(state, agent.agentId)).toBe('agent-build');
      expect(state.missions[0]?.owner).toBe('agent-build');
      await expect(store.readUnreadInbox('agent-build', 5)).resolves.toEqual([]);
      return {
        agentId: agent.agentId,
        turn: undefined,
        completion: completion.promise,
      } as unknown as AgentRunHandle;
    });

    const result = await execute(WORKER_ARGS);
    expect(result.isError).toBeUndefined();
  });

  it('releases the branch lease after worktree setup so a running worker does not hold it', async () => {
    const tower = ix.get(IAgentTowerService);
    let leasedDuringWorktreeAdd: boolean | undefined;
    let leasedDuringTurn: boolean | undefined;
    let concurrentReviewerBranchAvailable = false;
    const addWorktree = TowerStore.prototype.addWorktree;
    const addSpy = vi.spyOn(TowerStore.prototype, 'addWorktree').mockImplementation(function (this: TowerStore, ...args) {
      leasedDuringWorktreeAdd = tower.isBranchLeased('feat/build-gemm');
      return addWorktree.apply(this, args);
    });
    runAgent.mockImplementationOnce(async (agent: AgentContext) => {
      leasedDuringTurn = tower.isBranchLeased('feat/build-gemm');
      await tower.withBranchLease('feat/build-gemm', async () => {
        concurrentReviewerBranchAvailable = true;
      });
      return {
        agentId: agent.agentId,
        turn: undefined,
        completion: completion.promise,
      } as unknown as AgentRunHandle;
    });
    try {
      const result = await execute(WORKER_ARGS);
      expect(result.isError).toBeUndefined();
      expect(leasedDuringWorktreeAdd).toBe(true);
      expect(leasedDuringTurn).toBe(false);
      expect(concurrentReviewerBranchAvailable).toBe(true);
    } finally {
      addSpy.mockRestore();
    }
  });

  it('refuses a second worker while another live worker runs on the same mission, then allows reassignment after it dies', async () => {
    await store.registerSpawnedAgent(
      {
        name: 'w-first',
        kind: 'worker',
        agentId: 'agent-7',
        sessionId: 'session-spawn-test',
        missionId: 'M1',
        worktree: 'wt-1',
        branch: 'feat/build-gemm',
        spawnedAt: new Date().toISOString(),
      },
      { id: 'M1', owner: 'w-first' },
    );
    liveRunningAgentIds.push('agent-7');

    const refused = await execute({ name: 'w-second', kind: 'worker', mission_id: 'M1' });
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain('already has live worker "w-first"');
    expect(refused.output).toContain('same worktree');
    expect(createAgent).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
    expect((await store.load()).missions[0]?.owner).toBe('w-first');

    await store.markAgentDied('agent-7', 'failed', 'worker crashed');
    liveRunningAgentIds = [];
    const reassigned = await execute({ name: 'w-second', kind: 'worker', mission_id: 'M1' });
    expect(reassigned.isError, JSON.stringify(reassigned)).toBeUndefined();
  });

  it('persists the reviewer roster entry before its first turn so an immediate tower.review succeeds', async () => {
    await git(repo, 'checkout', '-b', 'feat/build-gemm');
    await writeFile(join(repo, 'gemm.ts'), 'export const gemm = 1;\n');
    await git(repo, 'add', 'gemm.ts');
    await git(repo, 'commit', '-m', 'gemm');
    await git(repo, 'checkout', 'main');

    runAgent.mockImplementationOnce(async (agent: AgentContext) => {
      const state = await store.load();
      const caller = store.resolveCallerName(state, agent.agentId);
      expect(caller).toBe('reviewer-a');
      const submitted = await store.submitReview(caller, {
        target: 'feat/build-gemm',
        status: 'clean',
        merge: 'merge',
        findings: 'none',
        decision: 'fast first-turn review',
      });
      expect(submitted.review.file).toContain('review');
      return {
        agentId: agent.agentId,
        turn: undefined,
        completion: completion.promise,
      } as unknown as AgentRunHandle;
    });

    const result = await execute(argsFor('reviewer'));
    expect(result.isError, JSON.stringify(result)).toBeUndefined();
  });

  it('refuses to stamp a moved target tip when the reviewer audited its spawn tip', async () => {
    await git(repo, 'checkout', '-b', 'feat/build-gemm');
    await writeFile(join(repo, 'gemm.ts'), 'export const gemm = 1;\n');
    await git(repo, 'add', 'gemm.ts');
    await git(repo, 'commit', '-m', 'gemm v1');
    const spawnTip = (await execFileAsync('git', ['rev-parse', 'feat/build-gemm'], { cwd: repo })).stdout.trim();
    await git(repo, 'checkout', 'main');

    runAgent.mockImplementationOnce(async (agent: AgentContext) => {
      const entry = store.resolveAgent(await store.load(), agent.agentId);
      expect(entry?.reviewTargetTip).toBe(spawnTip);

      await git(repo, 'checkout', 'feat/build-gemm');
      await git(repo, 'commit', '--allow-empty', '-m', 'advanced during review');
      const movedTip = (await execFileAsync('git', ['rev-parse', 'feat/build-gemm'], { cwd: repo })).stdout.trim();
      await git(repo, 'checkout', 'main');

      const baseInput = {
        target: 'feat/build-gemm',
        status: 'clean',
        merge: 'merge',
        findings: 'none',
        decision: 'audited spawn tip',
      };
      await expect(store.submitReview('reviewer-a', baseInput)).rejects.toThrow(
        /advanced since this review started/,
      );
      await expect(
        store.submitReview('reviewer-a', { ...baseInput, reviewedTip: spawnTip }),
      ).rejects.toThrow(/advanced since this review started/);
      expect(await store.reviewsFor('feat/build-gemm')).toHaveLength(0);

      const submitted = await store.submitReview('reviewer-a', {
        ...baseInput,
        reviewedTip: movedTip,
        decision: 'also audited the delta up to the moved tip',
      });
      expect(submitted.review.reviewedCommit).toBe(movedTip);
      return {
        agentId: agent.agentId,
        turn: undefined,
        completion: completion.promise,
      } as unknown as AgentRunHandle;
    });

    const result = await execute(argsFor('reviewer'));
    expect(result.isError, JSON.stringify(result)).toBeUndefined();
    expect(result.output).toContain(`review_tip: ${spawnTip}`);
  });

  it('marks the roster entry died when activity logging fails after registration', async () => {
    const forced = vi
      .spyOn(TowerStore.prototype, 'appendLog')
      .mockImplementation(async (_actor, event) => {
        if (event === 'spawn') throw new Error('log unwritable');
        return Promise.resolve();
      });
    try {
      const result = await execute(WORKER_ARGS);

      expect(result.isError).toBe(true);
      expect(result.output).toContain('log unwritable');
      expect(runAgent).not.toHaveBeenCalled();
      const entry = (await store.load()).roster.agents.find((agent) => agent.agentId === 'agent-7');
      expect(entry).toMatchObject({
        name: 'agent-build',
        deathStatus: 'failed',
        deathReason: 'log unwritable',
      });
      expect(entry?.diedAt).toBeTruthy();
    } finally {
      forced.mockRestore();
    }
  });

  it('marks the roster entry died when the first turn fails to start after registration', async () => {
    runAgent.mockRejectedValueOnce(new Error('turn rejected'));

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('tower spawn failed: turn rejected');
    const entry = (await store.load()).roster.agents.find((agent) => agent.agentId === 'agent-7');
    expect(entry).toMatchObject({
      name: 'agent-build',
      deathStatus: 'failed',
      deathReason: 'turn rejected',
    });
  });

  it('spawns a detached tower-worker, registers the roster entry, and releases the slot on settle', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    const worktreeAbs = join(repo, '.tower/worktrees/wt-1');
    expect(result.output).toContain('agent_id: agent-7');
    expect(result.output).toContain(`task_id: ${lastHandler!.taskId}`);
    expect(result.output).toContain('status: running');
    expect(result.output).toContain(`worktree: ${worktreeAbs}`);
    expect(result.output).toContain('diagnose first: check why it died');
    expect(result.output).toContain('lost contact, timeout, OOM');
    expect(result.output).toContain('fixed or escalated to the human before any revive');
    expect(result.output).toMatch(
      /diagnose first[\s\S]*Agent\(resume="agent-7", run_in_background=true/,
    );

    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'kimi-code', thinking: 'off' },
      labels: { parentAgentId: 'main' },
    });
    expect(runAgent).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-7' }),
      { kind: 'prompt', prompt: expect.stringContaining(worktreeAbs) },
      { signal: expect.any(AbortSignal) },
    );
    expect(lastHandler?.snapshot()).toMatchObject({
      detached: true,
      fields: { task: { timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS } },
    });

    const state = await store.load();
    const entry = state.roster.agents.find((agent) => agent.name === 'agent-build');
    expect(entry).toMatchObject({
      agentId: 'agent-7',
      sessionId: 'session-spawn-test',
      kind: 'worker',
      missionId: 'M1',
      worktree: 'wt-1',
      branch: 'feat/build-gemm',
    });
    const mission = state.missions.find((m) => m.id === 'M1');
    expect(mission?.status).toBe('active');
    expect(mission?.owner).toBe('agent-build');

    expect(release).not.toHaveBeenCalled();
    completion.resolve({ summary: 'worker done' });
    await vi.waitFor(() => {
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  it('describes the worker task with the mission id, name, and title', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(lastHandler?.snapshot().fields.task).toMatchObject({
      description: 'M1 agent-build: Build gemm',
    });
  });

  it('honors the configured [subagent].timeout_ms for the registered task', async () => {
    subagentTimeoutMs = 30 * 60 * 1000;

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(lastHandler?.snapshot()).toMatchObject({
      detached: true,
      fields: { task: { timeoutMs: 30 * 60 * 1000 } },
    });
  });

  it('falls back to the 2h default timeout when no subagent timeout is configured', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(lastHandler?.snapshot()).toMatchObject({
      detached: true,
      fields: { task: { timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS } },
    });
  });

  it('treats [subagent].timeout_ms = 0 as no deadline and preserves the metadata', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    subagentTimeoutMs = 0;
    runAgent = vi.fn(
      async (agent: AgentContext, _request: unknown, options: { signal: AbortSignal }) =>
        ({
          agentId: agent.agentId,
          turn: undefined,
          completion: new Promise<{ summary: string }>((resolve, reject) => {
            options.signal.addEventListener(
              'abort',
              () => {
                reject(
                  options.signal.reason instanceof Error
                    ? options.signal.reason
                    : new Error(String(options.signal.reason)),
                );
              },
              { once: true },
            );
            void completion.promise.then(resolve, reject);
          }),
        }) as unknown as AgentRunHandle,
    );

    const result = await execute(WORKER_ARGS);
    await vi.advanceTimersByTimeAsync(DEFAULT_SUBAGENT_TIMEOUT_MS + 1_000);

    expect(result.isError).toBeUndefined();
    expect(lastHandler?.snapshot()).toMatchObject({
      detached: true,
      fields: { task: { timeoutMs: 0, timedOut: undefined } },
    });

    completion.resolve({ summary: 'worker done' });
    const settled = await lastHandler?.wait();
    expect(settled).toMatchObject({ outcome: { type: 'success' } });
    expect(lastHandler?.snapshot().fields.task).toMatchObject({
      timeoutMs: 0,
      timedOut: undefined,
    });
  });

  describe('a worker that ends before its work is done', () => {
    beforeEach(() => {
      runAgent.mockImplementation(
        async (agent: AgentContext, _request: unknown, options: { signal: AbortSignal }) =>
          ({
            agentId: agent.agentId,
            turn: undefined,
            completion: new Promise((resolve, reject) => {
              options.signal.addEventListener('abort', () => { reject(options.signal.reason as Error); }, { once: true });
              void completion.promise.then(resolve, reject);
            }),
          }) as unknown as AgentRunHandle,
      );
    });

    it('is stopped and marked as timed out once it used up its time', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      subagentTimeoutMs = 60_000;
      await execute(WORKER_ARGS);

      await vi.advanceTimersByTimeAsync(59_999);
      expect(lastHandler?.snapshot().status).toBe('running');
      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();

      await expect(lastHandler?.wait()).resolves.toMatchObject({ content: [{ type: 'text', text: 'Timed out' }], outcome: { type: 'failed' } });
      expect(lastHandler?.snapshot().fields.task).toMatchObject({ timedOut: true, stopReason: 'Timed out' });
      const [entry] = (await store.load()).roster.agents;
      expect(entry).toMatchObject({ name: 'agent-build', deathStatus: 'timed_out', deathReason: 'Timed out' });
      expect(release).toHaveBeenCalledTimes(1);
    });

    it.each([
      { reason: 'The user stopped this worker.', shown: 'The user stopped this worker.' },
      { reason: new Error('Stopped from the task list'), shown: 'Stopped from the task list' },
      { reason: { code: 'user' }, shown: '{"code":"user"}' },
    ])('frees its place and tells the roster why the user stopped it: $shown', async ({ reason, shown }) => {
      await execute(WORKER_ARGS);
      const cancel = vi.fn(() => true);
      createdLoopStub = { snapshot: () => ({ queue: [] }), cancel };

      void lastHandler?.stop(reason);
      await lastHandler?.wait();

      expect(lastHandler?.snapshot().fields.task).toMatchObject({ stopReason: shown });
      expect(cancel).toHaveBeenCalledWith(undefined, shown);
      const [entry] = (await store.load()).roster.agents;
      expect(entry).toMatchObject({ name: 'agent-build', deathReason: shown });
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  it('pins the spawned agent to the auto permission mode', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(createdSetMode).toHaveBeenCalledWith('auto');
  });

  it('leaves worker tools untouched when the caller has no profile tool restrictions', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(createdLoopUpdate).not.toHaveBeenCalled();
  });

  it('applies caller disallowedTools to spawned workers and reviewers', async () => {
    callerDisallowedTools = ['Bash', 'Write', 'Edit'];

    for (const kind of ['worker', 'reviewer'] as const) {
      createdLoopUpdate.mockClear();
      const args = kind === 'worker' ? WORKER_ARGS : argsFor('reviewer');
      const result = await execute(args);
      expect(result.isError).toBeUndefined();
      expect(createdLoopUpdate).toHaveBeenCalledTimes(1);
      expect(createdLoopUpdate).toHaveBeenCalledWith({
        disallowedTools: ['Bash', 'Write', 'Edit'],
      });
    }
  });

  it('intersects caller tools allowlist with worker tools while keeping tower protocol tools', async () => {
    callerActiveToolNames = ['Read', 'Grep', 'TowerExec', 'mcp__github__*'];

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(createdLoopUpdate).toHaveBeenCalledTimes(1);
    const update = createdLoopUpdate.mock.calls[0]![0];
    expect(update.disallowedTools).toBeUndefined();
    for (const name of ['Read', 'Grep', 'TowerExec', 'TowerComplete', 'TowerSend', 'mcp__github__*']) {
      expect(update.activeToolNames, name).toContain(name);
    }
    for (const name of ['Bash', 'Write', 'Edit', 'mcp__*']) {
      expect(update.activeToolNames, name).not.toContain(name);
    }
  });

  it('carries the bound model and the spawned agent thinking effort into the registered task info', async () => {
    createdThinkingEffort = 'high';

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(lastHandler?.snapshot().fields.task).toMatchObject({
      kind: 'agent',
      agentId: 'agent-7',
      subagentType: 'tower-worker',
      model: 'kimi-code',
      thinkingEffort: 'high',
    });
  });

  it.each(['worker', 'reviewer'] as const)(
    'binds a %s to an explicitly selected pool alias and reports the actual model',
    async (kind) => {
      secondaryModel = {
        models: {
          'cheap/fast': 'fast and cheap',
          'smart/slow': { description: 'careful and thorough', effort: 'low' },
        },
      };
      modelMeta['smart/slow'] = {
        spec: {
          provider: 'test',
          name: 'smart/slow',
          capability: { thinking: true },
          thinking: { supportEfforts: ['low', 'high'] },
        },
      };

      const result = await execute(argsFor(kind, 'smart/slow'));

      expect(result.isError).toBeUndefined();
      expect(result.output).toContain('model: smart/slow');
      expect(createAgent).toHaveBeenCalledWith({
        binding: { profile: 'tower-worker', model: 'smart/slow', thinking: 'low' },
        labels: { parentAgentId: 'main' },
      });
      const task = lastHandler?.snapshot().fields.task;
      expect(task && 'model' in task ? task.model : undefined).toBe('smart/slow');
      const activityLog = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
      expect(activityLog).toMatch(/spawn .*model=smart\/slow/);
    },
  );

  it.each(['worker', 'reviewer'] as const)(
    'binds a %s to the caller model when no secondary pool is configured',
    async (kind) => {
      const result = await execute(argsFor(kind));

      expect(result.isError).toBeUndefined();
      expect(result.output).toContain('model: kimi-code');
      expect(createAgent).toHaveBeenCalledWith({
        binding: { profile: 'tower-worker', model: 'kimi-code', thinking: 'off' },
        labels: { parentAgentId: 'main' },
      });
      const task = lastHandler?.snapshot().fields.task;
      expect(task && 'model' in task ? task.model : undefined).toBe('kimi-code');
      const activityLog = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
      expect(activityLog).toMatch(/spawn .*model=kimi-code/);
    },
  );

  it('carries the configured secondary model into the registered task info', async () => {
    secondaryModel = { models: { 'cheap/fast': '' } };

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    const task = lastHandler?.snapshot().fields.task;
    expect(task && 'model' in task ? task.model : undefined).toBe('cheap/fast');
  });

  it('binds the configured secondary model and reports it in the output and activity log', async () => {
    secondaryModel = { models: { 'cheap/fast': '' } };

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('model: cheap/fast');
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'cheap/fast', thinking: 'off' },
      labels: { parentAgentId: 'main' },
    });
    const activityLog = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
    expect(activityLog).toMatch(/spawn .*model=cheap\/fast/);
  });

  it('passes the pool entry effort to the spawned worker', async () => {
    secondaryModel = { models: { 'cheap/fast': { effort: 'low' } } };
    modelMeta['cheap/fast'] = {
      spec: {
        provider: 'test',
        name: 'cheap/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high'] },
      },
    };

    const result = await execute(argsFor('worker', 'cheap/fast'));

    expect(result.isError).toBeUndefined();
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'cheap/fast', thinking: 'low' },
      labels: { parentAgentId: 'main' },
    });
  });

  it('falls back to the bound model default_effort when the section declares none', async () => {
    secondaryModel = { models: { 'cheap/fast': '' } };
    modelMeta['cheap/fast'] = {
      spec: {
        provider: 'test',
        name: 'cheap/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'], defaultEffort: 'max' },
      },
    };

    const result = await execute(argsFor('worker', 'cheap/fast'));

    expect(result.isError).toBeUndefined();
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'cheap/fast', thinking: 'max' },
      labels: { parentAgentId: 'main' },
    });
  });

  it('keeps a pool worker on its model default when thinking is disabled globally', async () => {
    secondaryModel = { models: { 'cheap/fast': '' } };
    thinkingEnabled = false;
    modelMeta['cheap/fast'] = {
      spec: {
        provider: 'test',
        name: 'cheap/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'], defaultEffort: 'max' },
      },
    };

    const result = await execute(argsFor('worker', 'cheap/fast'));

    expect(result.isError).toBeUndefined();
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'cheap/fast', thinking: 'max' },
      labels: { parentAgentId: 'main' },
    });
  });

  it('inherits the tower model when no secondary model is configured', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('model: kimi-code');
    const activityLog = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
    expect(activityLog).toMatch(/spawn .*model=kimi-code/);
  });

  it('binds reviewers to the tower model when a pool is configured', async () => {
    secondaryModel = {
      models: { 'cheap/fast': 'fast and cheap', 'smart/slow': 'careful and thorough' },
    };

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('model: kimi-code');
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'kimi-code', thinking: 'off' },
      labels: { parentAgentId: 'main' },
    });
    const activityLog = await readFile(join(repo, '.tower/comms/log/activity.log'), 'utf8');
    expect(activityLog).toMatch(/spawn .*model=kimi-code/);
  });

  it('binds reviewers to the tower model by default with a single-model pool', async () => {
    secondaryModel = { models: { 'cheap/fast': '' } };

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('model: kimi-code');
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'kimi-code', thinking: 'off' },
      labels: { parentAgentId: 'main' },
    });
  });

  it('lets a reviewer keep a single-model pool via an explicit alias', async () => {
    secondaryModel = { models: { 'cheap/fast': '' } };

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
      model: 'cheap/fast',
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('model: cheap/fast');
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'cheap/fast', thinking: 'off' },
      labels: { parentAgentId: 'main' },
    });
  });

  it('requires a worker to pass model when multiple pool candidates are configured, before any spawn side effect', async () => {
    secondaryModel = {
      models: { 'cheap/fast': 'fast and cheap', 'smart/slow': 'careful and thorough' },
    };

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBe(true);
    expect(result.output).toContain(
      'The model parameter is required because multiple subagent models are configured. Available models: cheap/fast, smart/slow.',
    );
    await expectNoWorkerSpawnSideEffects();
  });

  it('rejects a catalog-resolvable alias outside the secondary pool before any spawn side effect', async () => {
    secondaryModel = {
      models: { 'cheap/fast': 'fast and cheap', 'smart/slow': 'careful and thorough' },
    };
    modelMeta['other/valid'] = { displayName: 'Other valid model' };

    const result = await execute({ ...WORKER_ARGS, model: 'other/valid' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain(
      'Invalid model "other/valid". Available models: cheap/fast, smart/slow.',
    );
    await expectNoWorkerSpawnSideEffects();
  });

  it('rejects an unsupported pool entry effort before any spawn side effect', async () => {
    secondaryModel = { models: { 'cheap/fast': { effort: 'max' } } };
    modelMeta['cheap/fast'] = {
      spec: {
        provider: 'test',
        name: 'cheap/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high'] },
      },
    };

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBe(true);
    expect(result.output).toContain(
      '[secondary_model.models]."cheap/fast".effort "max" is not supported by model "cheap/fast". Supported efforts: low, high.',
    );
    await expectNoWorkerSpawnSideEffects();
  });

  it.each(['cheap/fast', 'kimi-code'])(
    'rejects explicit model %s without a secondary pool before any spawn side effect',
    async (model) => {
      const result = await execute({ ...WORKER_ARGS, model });

      expect(result.isError).toBe(true);
      expect(result.output).toContain(
        `Invalid model "${model}": no [secondary_model] pool is configured`,
      );
      await expectNoWorkerSpawnSideEffects();
    },
  );

  it('rejects an alias outside the pool before any spawn side effect', async () => {
    secondaryModel = {
      models: { 'cheap/fast': 'fast and cheap', 'smart/slow': 'careful and thorough' },
    };

    const result = await execute({ ...WORKER_ARGS, model: 'primary' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain(
      'Invalid model "primary". Available models: cheap/fast, smart/slow.',
    );
    await expectNoWorkerSpawnSideEffects();
  });

  it('rejects an explicit model when the caller has no model alias instead of ignoring it', async () => {
    callerModelAlias = undefined;
    secondaryModel = {
      models: { 'cheap/fast': 'fast and cheap', 'smart/slow': 'careful and thorough' },
    };

    const result = await execute({ ...WORKER_ARGS, model: 'smart/slow' });

    expect(result).toEqual({ output: 'Caller agent has no model bound', isError: true });
    await expectNoWorkerSpawnSideEffects();
  });

  it('keeps the legacy unbound-caller path when model is omitted', async () => {
    callerModelAlias = undefined;

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: undefined, thinking: undefined },
      labels: { parentAgentId: 'main' },
    });
  });

  it('formats object death reasons and cancels untracked queued turns when a spawned worker dies', async () => {
    const cancellations: unknown[] = [];
    createdLoopStub = {
      ...(createdLoopStub as Record<string, unknown>),
      getEffectiveThinkingLevel: () => createdThinkingEffort,
      snapshot: () => ({
        state: 'running',
        queue: [{ role: 'user', content: [], attributes: { promptId: 'queued-steer' } }],
      }),
      promptSnapshot: () => ({ state: 'queued' }),
      cancel: (target?: unknown) => {
        cancellations.push(target);
        return true;
      },
    };

    const handler = executor.execute(
      {
        type: 'function',
        id: 'call_spawn',
        name: 'TowerSpawn',
        arguments: JSON.stringify(WORKER_ARGS),
      },
      { origin: 'loop', turnId: 0 },
    );
    lastHandler = handler;
    const detached = await handler;
    expect(isToolDetachAck(detached)).toBe(true);

    completion.reject({ message: 'worker lost' });
    const terminal = await handler.wait();

    expect(terminal.outcome.type).toBe('failed');
    expect(JSON.stringify(terminal)).not.toContain('[object Object]');
    const task = handler.snapshot().fields['task'];
    expect(task?.kind === 'agent' ? task.stopReason : undefined).toBe('worker lost');
    expect(cancellations).toContainEqual({ promptId: 'queued-steer' });
    expect(cancellations).toContain(undefined);
  });

  it('registers a reviewer without a worktree', async () => {
    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('review_target: feat/build-gemm');
    expect(createAgent).toHaveBeenCalledWith({
      binding: { profile: 'tower-worker', model: 'kimi-code', thinking: 'off' },
      labels: { parentAgentId: 'main' },
    });
    expect(result.output).toContain('A reviewer is one-shot');
    expect(result.output).toContain('spawn a fresh reviewer only if the mission still needs one');
    expect(result.output).not.toContain('Agent(resume=');
    const state = await store.load();
    const entry = state.roster.agents.find((agent) => agent.name === 'reviewer-a');
    expect(entry).toMatchObject({
      agentId: 'agent-7',
      kind: 'reviewer',
      reviewTarget: 'feat/build-gemm',
      reviewMissionId: 'M1',
    });
    expect(entry?.worktree).toBeUndefined();
  });

  it('describes the reviewer task with the review mission id when the branch resolves to a mission', async () => {
    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBeUndefined();
    const task = lastHandler?.snapshot().fields.task;
    expect(task?.description).toBe('M1 review: feat/build-gemm');
  });

  it('describes the reviewer task with the reviewer name when the branch owns no mission', async () => {
    const result = await execute({
      name: 'reviewer-b',
      kind: 'reviewer',
      review_target: 'feat/orphan-branch',
    });

    expect(result.isError).toBeUndefined();
    const task = lastHandler?.snapshot().fields.task;
    expect(task?.description).toBe('review reviewer-b: feat/orphan-branch');
  });

  it('refuses a duplicate name and points at a background resume', async () => {
    await store.registerAgent({
      name: 'agent-build',
      agentId: 'agent-old',
      kind: 'worker',
      missionId: 'M1',
      worktree: 'wt-1',
      branch: 'feat/build-gemm',
      spawnedAt: new Date().toISOString(),
    });

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('already registered');
    expect(result.output).toContain('Agent(resume="agent-old", run_in_background=true');
    expect(createAgent).not.toHaveBeenCalled();
  });

  it('does not recommend resuming a duplicate reviewer', async () => {
    await store.registerAgent({
      name: 'reviewer-a',
      agentId: 'agent-reviewer-old',
      kind: 'reviewer',
      reviewTarget: 'feat/build-gemm',
      reviewMissionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('a reviewer is one-shot');
    expect(result.output).toContain('spawn a fresh reviewer with a new name');
    expect(result.output).not.toContain('Agent(resume=');
    expect(createAgent).not.toHaveBeenCalled();
  });

  it('refuses a reserved protocol name before any side effects', async () => {
    const result = await execute({ ...WORKER_ARGS, name: 'tower' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('reserved');
    expect(createAgent).not.toHaveBeenCalled();
    expect(lastHandler?.snapshot().fields.task).toBeUndefined();
    expect((await store.load()).roster.agents).toEqual([]);
    const { stdout } = await execFileAsync('git', ['branch', '--list', 'feat/build-gemm'], {
      cwd: repo,
    });
    expect(stdout.trim()).toBe('');
  });

  it.each([
    { args: { kind: 'worker' as const, name: 'w1' }, reason: 'worker spawns require mission_id' },
    { args: { kind: 'worker' as const, name: 'w1', mission_id: 'M9' }, reason: 'unknown mission "M9" — known missions: ' },
    { args: { kind: 'reviewer' as const, name: 'r1' }, reason: 'reviewer spawns require review_target' },
  ])('tells the model what is wrong with the spawn, before any side effects: $reason', async ({ args, reason }) => {
    const result = await execute(args);

    expect(result.isError).toBe(true);
    expect(result.output).toContain(reason);
    expect(createAgent).not.toHaveBeenCalled();
    expect((await store.load()).roster.agents).toEqual([]);
  });

  it('refuses a whitespace-padded name before any side effects', async () => {
    const result = await execute({ ...WORKER_ARGS, name: ' tower ' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('whitespace');
    expect(createAgent).not.toHaveBeenCalled();
    expect(lastHandler?.snapshot().fields.task).toBeUndefined();
    expect((await store.load()).roster.agents).toEqual([]);
  });

  it('aborts the spawn when the mission branch appeared in git after planning', async () => {
    await execFileAsync('git', ['branch', 'feat/build-gemm'], { cwd: repo });

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('not owned by any tower mission');
    expect(result.output).not.toContain('worktree setup warning');
    expect(createAgent).not.toHaveBeenCalled();
    expect(lastHandler?.snapshot().fields.task).toBeUndefined();
    const state = await store.load();
    expect(state.roster.agents).toEqual([]);
    expect(state.missions.find((m) => m.id === 'M1')?.owner).toBeUndefined();
  });

  it('snapshots base WIP into the worker branch and records the spawn base', async () => {
    await writeFile(join(repo, 'wip.ts'), 'export const wip = 1;\n');

    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('base snapshot:');
    const worktreeAbs = join(repo, '.tower/worktrees/wt-1');
    expect(await readFile(join(worktreeAbs, 'wip.ts'), 'utf8')).toBe('export const wip = 1;\n');
    expect(runAgent).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-7' }),
      { kind: 'prompt', prompt: expect.stringContaining('snapshot commit') },
      { signal: expect.any(AbortSignal) },
    );
    const mission = (await store.load()).missions.find((m) => m.id === 'M1');
    expect(mission?.spawnBase).toBeDefined();
  });

  it('bases the reviewer prompt on the base branch once a rebase drops the snapshot', async () => {
    await writeFile(join(repo, 'wip.ts'), 'export const wip = 1;\n');
    const workerResult = await execute(WORKER_ARGS);
    expect(workerResult.isError).toBeUndefined();
    const snapshot = (await store.load()).missions.find((m) => m.id === 'M1')?.spawnBase;
    expect(snapshot).toBeDefined();
    const worktreeAbs = join(repo, '.tower/worktrees/wt-1');

    await git(repo, 'add', 'wip.ts');
    await git(repo, 'commit', '-m', 'commit my wip');
    await git(worktreeAbs, 'rebase', 'main');
    await expect(
      git(worktreeAbs, 'merge-base', '--is-ancestor', snapshot!, 'feat/build-gemm'),
    ).rejects.toThrow();

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBeUndefined();
    expect(runAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: 'agent-7' }),
      { kind: 'prompt', prompt: expect.stringContaining('against base "main"') },
      { signal: expect.any(AbortSignal) },
    );
  });

  it('records no spawn base when the base checkout is clean', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    expect(result.output).not.toContain('base snapshot:');
    const mission = (await store.load()).missions.find((m) => m.id === 'M1');
    expect(mission?.spawnBase).toBeUndefined();
  });

  it('briefs the worker with the mission context and the clarify-first discipline', async () => {
    const [docs] = await store.plan([
      {
        title: 'Docs polish',
        scope: ['docs/**'],
        tasks: ['rewrite the intro'],
        context: 'Keep the tone friendly. Do not document internals.',
      },
    ]);

    const result = await execute({ name: 'agent-docs', kind: 'worker', mission_id: docs!.id });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain("## Context — the user's own words, verbatim");
    expect(prompt).toContain('Keep the tone friendly. Do not document internals.');
    expect(prompt).toContain('Ambiguity is escalated, not guessed');
    expect(prompt).toContain('subject: "clarify-request"');
  });

  it('briefs the worker to read the inbox and re-read its mission before completing', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# When the mission is done');
    expect(prompt).toContain(
      'call tower.inbox.list() once and incorporate anything new into the delivery',
    );
    expect(prompt).toContain(
      'tower.complete refuses while unread messages wait in your inbox',
    );
    expect(prompt).toContain('Re-read your mission too (tower.mission({ id: "M1" }) with no patch fields)');
    expect(prompt).toContain('Call tower.complete({ report: what you changed and why');
    expect(prompt).not.toContain('Mark the mission completed: TowerMission');
  });

  it('briefs the survey worker to read the inbox before completing', async () => {
    const [survey] = await store.plan([
      { title: 'Scan apis', scope: ['src/**'], kind: 'survey' },
    ]);

    const result = await execute({ name: 'agent-scan', kind: 'worker', mission_id: survey!.id });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# When the survey is done');
    expect(prompt).toContain('Call tower.inbox.list() once and fold anything new into your summary');
    expect(prompt).toContain('Call tower.complete({ report: the full survey result })');
    expect(prompt).not.toContain('subject="survey-summary"');
  });

  it('briefs the artifact worker to commit deliverables and name key artifacts for whole-tip acceptance', async () => {
    const [artifact] = await store.plan([
      { title: 'Render report', scope: ['artifacts/**'], kind: 'artifact' },
    ]);

    const result = await execute({ name: 'agent-artifact', kind: 'worker', mission_id: artifact!.id });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('git commit` every artifact needed for acceptance');
    expect(prompt).toContain('Uncommitted files are excluded from acceptance and merge');
    expect(prompt).toContain('key_artifacts: [the committed paths of the key deliverables');
    expect(prompt).toContain('does not need to cover the whole diff');
    expect(prompt).toContain('stores acceptance-request to the tower');
    expect(prompt).toContain('approval authorizes the entire tip');
    expect(prompt).toContain('no independent reviewer is required');
    expect(prompt).toContain('acceptance is bound to the last completion tip');
    expect(prompt).not.toContain('source files only — no build outputs');
    expect(prompt).not.toContain('READ-ONLY survey mission');
    expect(prompt).not.toContain('zero commits');
  });

  it('briefs an artifact respawn with the previous acceptance-request and human feedback', async () => {
    const [artifact] = await store.plan([
      { title: 'Render report', scope: ['artifacts/**'], kind: 'artifact' },
    ]);
    const first = await execute({ name: 'agent-artifact', kind: 'worker', mission_id: artifact!.id });
    expect(first.isError).toBeUndefined();
    await store.send('agent-artifact', {
      to: 'tower',
      subject: 'acceptance-request',
      body: 'Committed artifacts for acceptance:\n- artifacts/report.html',
    });
    await store.submitReview('tower', {
      target: artifact!.branch,
      status: 'p1-1items',
      merge: 'hold',
      findings: 'the summary needs a correction',
      decision: 'human requested changes',
    });

    const result = await execute({ name: 'agent-artifact-2', kind: 'worker', mission_id: artifact!.id });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# Previous work on this branch');
    expect(prompt).toContain('Latest feedback — round 1 by tower: p1-1items');
    expect(prompt).toContain('the summary needs a correction');
    expect(prompt).toContain('human requested changes');
    expect(prompt).toContain("The previous worker's acceptance-request to the tower");
    expect(prompt).toContain('artifacts/report.html');
    expect(prompt).not.toContain("The previous worker's review-request to the tower");
  });

  it('briefs the reviewer with the mission text and the worker self-report', async () => {
    const [docs] = await store.plan([
      {
        title: 'Docs polish',
        scope: ['docs/**'],
        tasks: ['rewrite the intro'],
        context: 'Keep the tone friendly. Do not document internals.',
      },
    ]);
    const workerResult = await execute({ name: 'agent-docs', kind: 'worker', mission_id: docs!.id });
    expect(workerResult.isError).toBeUndefined();
    await store.send('agent-docs', {
      to: 'tower',
      subject: 'review-request',
      body: 'Rewrote the intro; tone kept friendly, internals left out.',
    });

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: docs!.branch,
    });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# Mission under review');
    expect(prompt).toContain('# Mission M2: Docs polish');
    expect(prompt).toContain('- [ ] rewrite the intro');
    expect(prompt).toContain('Keep the tone friendly. Do not document internals.');
    expect(prompt).toContain("# The author's own account");
    expect(prompt).toContain('Rewrote the intro; tone kept friendly, internals left out.');
    expect(prompt).toContain('1. Intent');
    expect(prompt).toContain('findings (string — Markdown body of ## Findings, NOT an array');
    expect(prompt).toContain('checks (optional string[]');
    expect(prompt).toContain('decision (string — Markdown body of ## Decision');
    expect(prompt).toContain('Standard review-result notifications are stored automatically');
    expect(prompt).not.toContain('Notify the author with TowerSend');
  });

  it('falls back to the generic checklist when the review target owns no mission', async () => {
    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/orphan-branch',
    });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).not.toContain('# Mission under review');
    expect(prompt).toContain('1. Security\n2. Data integrity');
  });

  it('briefs the reviewer with the live mission when a closed mission shares the branch', async () => {
    const stale = (await store.load()).missions.find((m) => m.id === 'M1')!;
    await store.updateMission('tower', 'M1', { status: 'abandoned' });
    const file = store.abs(STATE_FILE);
    const state = JSON.parse(await readFile(file, 'utf8')) as TowerState;
    state.missions.push({
      ...stale,
      id: 'M2',
      title: 'Build gemm respin',
      slug: 'build-gemm-respin',
      worktree: 'wt-2',
      status: 'completed',
      owner: 'agent-build',
      tasks: [{ text: 'redo the kernel', done: false }],
      notes: [],
      blockers: [],
    });
    await writeFile(file, `${JSON.stringify(state, null, 2)}\n`);
    await store.updateMission('tower', 'M2', { note: 'replanned after M1 was abandoned' });

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: stale.branch,
    });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# Mission M2: Build gemm respin');
    expect(prompt).toContain('- [ ] redo the kernel');
    expect(prompt).not.toContain('# Mission M1: Build gemm');
  });

  it('briefs a respawned worker with the latest review round and the predecessor review-request', async () => {
    const first = await execute(WORKER_ARGS);
    expect(first.isError).toBeUndefined();
    await store.send('agent-build', {
      to: 'tower',
      subject: 'review-request',
      body: 'Built the kernel; all tasks ticked.',
    });
    await store.registerAgent({
      name: 'rev',
      kind: 'reviewer',
      agentId: 'agent-rev',
      reviewTarget: 'feat/build-gemm',
      reviewMissionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.submitReview('rev', {
      target: 'feat/build-gemm',
      status: 'p1-2items',
      merge: 'fix-then-merge',
      findings: 'the kernel leaks memory',
      decision: 'fix the leak first',
    });

    const result = await execute({ name: 'agent-build-2', kind: 'worker', mission_id: 'M1' });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# Previous work on this branch');
    expect(prompt).toContain('Latest review — round 1 by rev: p1-2items, merge verdict "fix-then-merge"');
    expect(prompt).toContain('the kernel leaks memory');
    expect(prompt).toContain('fix the leak first');
    expect(prompt).toContain("The previous worker's review-request to the tower");
    expect(prompt).toContain('Built the kernel; all tasks ticked.');
  });

  it('briefs a respawned worker with the predecessor review-request even before any review landed', async () => {
    const first = await execute(WORKER_ARGS);
    expect(first.isError).toBeUndefined();
    await store.send('agent-build', {
      to: 'tower',
      subject: 'review-request',
      body: 'Built the kernel; all tasks ticked.',
    });

    const result = await execute({ name: 'agent-build-2', kind: 'worker', mission_id: 'M1' });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# Previous work on this branch');
    expect(prompt).toContain('Built the kernel; all tasks ticked.');
    expect(prompt).not.toContain('Latest review');
  });

  it('omits the history section for a first-time worker spawn', async () => {
    const result = await execute(WORKER_ARGS);

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).not.toContain('# Previous work on this branch');
  });

  it('briefs the reviewer with the branch review history', async () => {
    const worker = await execute(WORKER_ARGS);
    expect(worker.isError).toBeUndefined();
    await store.registerAgent({
      name: 'rev-1',
      kind: 'reviewer',
      agentId: 'agent-rev-1',
      reviewTarget: 'feat/build-gemm',
      reviewMissionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.submitReview('rev-1', {
      target: 'feat/build-gemm',
      status: 'p2-1items',
      merge: 'fix-then-merge',
      findings: 'rename the helper',
      decision: 'small fix needed',
    });

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain('# Review history on this branch');
    expect(prompt).toContain('Round 1 by rev-1: p2-1items, merge verdict "fix-then-merge"');
    expect(prompt).toContain('rename the helper');
    expect(prompt).toContain('small fix needed');
  });

  it('omits the review history section for the first review round', async () => {
    const worker = await execute(WORKER_ARGS);
    expect(worker.isError).toBeUndefined();

    const result = await execute({
      name: 'reviewer-a',
      kind: 'reviewer',
      review_target: 'feat/build-gemm',
    });

    expect(result.isError).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).not.toContain('# Review history on this branch');
  });
});
