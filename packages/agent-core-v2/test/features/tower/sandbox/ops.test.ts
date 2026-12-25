import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { userCancellationReason } from '#/_base/utils/abort';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentTaskService, type AgentTaskInfo } from '#/features/task/agent/task';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { WarningIssued } from '#/agent/profile/profileOps';
import { EventBusService } from '#/app/event/eventBusService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { TOWER_TOOL_CONTRIBUTIONS } from '#/features/tower/towerFeature';
import { IAgentTowerService } from '#/features/tower/tower';
import { TowerHandoverStartOp, TowerHandoverStopOp } from '#/features/tower/sandbox/ops/handover';
import { ITowerRateLimitService } from '#/features/tower/towerRateLimit';
import {
  STATE_FILE,
  TOWER_GIT_CONCURRENCY,
  TowerProtocolError,
  TowerStore,
  type TowerState,
} from '#/features/tower/protocol/index';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';

import { TowerMergeOp, TowerRebaseOp } from '#/features/tower/sandbox/ops/integration';
import { TowerCompleteOp, TowerReviewOp, TowerSendOp } from '#/features/tower/sandbox/ops/messaging';
import { TowerMissionOp } from '#/features/tower/sandbox/ops/tracking';
import { TowerInitOp, TowerPlanOp, TowerTeardownOp } from '#/features/tower/sandbox/ops/workspace';
import { readTowerMissions, readTowerStatus, readTowerStatusSummary } from '#/features/tower/sandbox/ops/statusReader';
import { readTowerWorkerTranscript } from '#/features/tower/sandbox/ops/transcript';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { callerName, TOWER_MODE_USER_ENABLED_ONLY } from '#/features/tower/sandbox/ops/support';

import { runNativeTool } from '../../../tools/fixtures/execute-tool';
import { stubAgentContext } from '../../../agent/agentContext/stubs';
import type { AgentContext } from '#/agent/agentContext/agentContext';

const execFileAsync = promisify(execFile);
const signal = new AbortController().signal;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function commitFile(
  cwd: string,
  rel: string,
  content: string,
  message: string,
): Promise<void> {
  const abs = join(cwd, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content);
  await git(cwd, 'add', rel);
  await git(cwd, 'commit', '-m', message);
}

let repo: string;
let disposables: DisposableStore;
let ix: TestInstantiationService;
let towerActive: boolean;
let currentAgentId: string;
let currentSessionId: string;
let liveSessionIds: string[];
let liveAgentTaskIds: string[];
const liveAgentTaskStatuses = new Map<string, 'running' | 'stopping' | 'success' | 'failed' | 'aborted'>();
let towerBudget: number;
let currentPermissionMode: PermissionMode;
let nonInteractive: boolean;
let dispatchedWarnings: WarningIssued[];
const agentContexts = new Map<string, AgentContext>();
const agentLoops = new Map<string, { state: 'idle' | 'running'; submitted: string[] }>();

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'tower-tools-test-'));
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.email', 'tower-test@example.com');
  await git(repo, 'config', 'user.name', 'Tower Test');
  await commitFile(repo, 'README.md', '# fixture\n', 'initial');

  towerActive = false;
  currentAgentId = 'main';
  liveSessionIds = [];
  liveAgentTaskIds = [];
  towerBudget = 2;
  currentPermissionMode = 'manual';
  nonInteractive = false;
  dispatchedWarnings = [];
  currentSessionId = 'session-test';
  agentContexts.clear();
  agentLoops.clear();
  liveAgentTaskStatuses.clear();

  disposables = new DisposableStore();
  ix = createServices(disposables, {
    additionalServices: (reg) => {
      const eventBus = disposables.add(new EventBusService());
      reg.defineInstance(ISessionEventBus, eventBus);
      reg.defineInstance(IEventBus, eventBus);
      reg.defineInstance(IEventDispatcher, {
        dispatch: async (event: unknown) => {
          if (event instanceof WarningIssued) dispatchedWarnings.push(event);
        },
      } as unknown as IEventDispatcher);
      reg.defineInstance(ISessionContext, {
        _serviceBrand: undefined,
        get sessionId() {
          return currentSessionId;
        },
        workspaceId: 'workspace-test',
        sessionDir: join(repo, '.session'),
        metaScope: 'sessions/test',
        cwd: repo,
        scope: (subKey?: string) =>
          subKey === undefined || subKey === '' ? 'sessions/test' : `sessions/test/${subKey}`,
      });
      reg.defineInstance(IAgentScopeContext, {
        _serviceBrand: undefined,
        get agentId() {
          return currentAgentId;
        },
        get agentContext() {
          let context = agentContexts.get(currentAgentId);
          if (context === undefined) {
            context = stubAgentContext(currentAgentId, 0);
            agentContexts.set(currentAgentId, context);
          }
          return context;
        },
        scope: (subKey?: string) => subKey ?? '',
      });
      reg.definePartialInstance(IAgentPermissionModeService, {
        get mode() {
          return currentPermissionMode;
        },
        setMode: (mode: PermissionMode) => {
          currentPermissionMode = mode;
        },
      });
      reg.definePartialInstance(IBootstrapService, {
        args: {
          requestHeaders: {},
          get nonInteractive() {
            return nonInteractive;
          },
        },
      });
      reg.defineInstance(IAgentTowerService, {
        _serviceBrand: undefined,
        get isActive() {
          return towerActive;
        },
        enter: () => {
          towerActive = true;
          return Promise.resolve({ entered: true as const });
        },
        exit: () => {
          towerActive = false;
          return Promise.resolve();
        },
        isBranchLeased: () => false,
        withBranchLease: <T>(_branch: string, execute: () => Promise<T>) => execute(),
        autoWakeState: () => ({ consecutive: 0, limit: 8, paused: false }),
        noteProgress: () => {},
      });
      reg.defineInstance(ISessionManager, {
        get: (id: string) => (liveSessionIds.includes(id) ? {} : undefined),
      } as unknown as ISessionManager);
      reg.definePartialInstance(ITowerRateLimitService, {
        snapshot: () => ({ budget: towerBudget, inflight: 0, blockedUntil: null }),
      });
      reg.definePartialInstance(IAgentTaskService, {
        list: () =>
          liveAgentTaskIds.map(
            (agentId) => ({ kind: 'agent', agentId }) as unknown as AgentTaskInfo,
          ),
      });
      reg.defineInstance(IAgentToolExecutorService, statusToolExecutor());
      reg.definePartialInstance(IAgentLifecycleService, {
        handleOf: ((agentId: string) => {
          const loop = agentLoops.get(agentId);
          if (loop === undefined) return undefined;
          return {
            accessor: {
              get: (token: unknown) =>
                token === IAgentLoopService
                  ? {
                      snapshot: () => ({ state: loop.state }),
                      notify: (entry: unknown) => {
                        const text = (entry as { message: { content: { text: string }[] } })
                          .message.content[0]!.text;
                        loop.submitted.push(text);
                        return { id: 'prompt-1' };
                      },
                    }
                  : undefined,
            },
          };
        }) as unknown as IAgentLifecycleService['handleOf'],
      });
    },
  });
});

afterEach(async () => {
  disposables.dispose();
  await rm(repo, { recursive: true, force: true });
});

async function run<Input, TPrepared = AgentToolPrepared>(tool: AgentCoreTool<Input, TPrepared>, args: Input) {
  return runNativeTool(tool, { turnId: 0, toolCallId: 'call_1', args, signal });
}

async function initViaTool() {
  towerActive = true;
  const result = await run(ix.createInstance(TowerInitOp), {});
  expect(result.isError).toBeFalsy();
  return result;
}

function statusToolExecutor(): IAgentToolExecutorService {
  return {
    handlers: () => liveAgentTaskIds.map((agentId) => ({
      snapshot: () => ({
        taskId: `task-${agentId}`,
        detached: true,
        status: liveAgentTaskStatuses.get(agentId) ?? 'running',
        stopReason: undefined,
        timing: { execute: { startedAt: 0, endedAt: null }, total: { startedAt: 0, endedAt: null } },
        fields: {
          task: {
            kind: 'agent',
            agentId,
            description: agentId,
          },
        },
      }),
    })),
  } as unknown as IAgentToolExecutorService;
}

function backgroundProcessHandler(taskId: string, command: string, status = 'running') {
  return {
    snapshot: () => ({
      taskId,
      detached: true,
      status,
      timing: { execute: { startedAt: 0, endedAt: null }, total: { startedAt: 0, endedAt: null } },
      fields: {
        task: { kind: 'process', description: command, command, pid: 4242, exitCode: null },
      },
    }),
  };
}

function readStatus() {
  return readTowerStatus({
    active: towerActive,
    cwd: repo,
    agentId: currentAgentId,
    toolExecutor: statusToolExecutor(),
    concurrency: () => ix.get(ITowerRateLimitService).snapshot(),
  });
}

function readStatusSummary() {
  return readTowerStatusSummary({
    active: towerActive,
    cwd: repo,
    agentId: currentAgentId,
    toolExecutor: statusToolExecutor(),
    concurrency: () => ix.get(ITowerRateLimitService).snapshot(),
  });
}

async function readInboxAndAck(args: { limit?: number; include_read?: boolean } = {}) {
  const store = new TowerStore(repo);
  const state = await store.load();
  const caller = callerName(currentAgentId, store, state);
  const items =
    args.include_read === true
      ? await store.readInbox(caller, args.limit ?? 20)
      : await store.readUnreadInbox(caller, args.limit ?? 20);
  const remaining =
    items.length === 0
      ? (await store.readUnreadInbox(caller, 1000)).length
      : await store.ackInbox(caller, items.map((item) => item.messageId));
  return { caller, items, remaining };
}

describe('TowerInitOp', () => {
  it('refuses when tower mode is inactive — only the user can enable it', async () => {
    const result = await run(ix.createInstance(TowerInitOp), {});

    expect(result.isError).toBe(true);
    expect(result.output).toBe(TOWER_MODE_USER_ENABLED_ONLY);
    expect(towerActive).toBe(false);
    expect((await stat(join(repo, '.tower')).catch(() => undefined))).toBeUndefined();
  });

  it('creates .tower when tower mode is active', async () => {
    towerActive = true;

    const result = await run(ix.createInstance(TowerInitOp), {});

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('tower workspace initialized');
    expect(result.output).toContain('base branch: main');
    expect((await stat(join(repo, '.tower/comms'))).isDirectory()).toBe(true);
    expect(towerActive).toBe(true);
  });

  it('accepts an explicit base branch and notes the checkout mismatch', async () => {
    await git(repo, 'branch', 'develop');
    towerActive = true;

    const result = await run(ix.createInstance(TowerInitOp), { base: 'develop' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('base branch: develop');
    expect(result.output).toContain('the main checkout is on "main", not base "develop"');
    const state = await new TowerStore(repo).load();
    expect(state.base).toBe('develop');
  });

  it('re-anchors the base when re-initializing with a different one', async () => {
    await git(repo, 'branch', 'develop');
    await initViaTool();

    const second = await run(ix.createInstance(TowerInitOp), { base: 'develop' });

    expect(second.isError).toBeFalsy();
    expect(second.output).toContain('base re-anchored from "main" to "develop"');
    const state = await new TowerStore(repo).load();
    expect(state.base).toBe('develop');
  });

  it('prints the real re-anchor relation for every open mission', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    const [current, stale, planned] = await store.plan([
      { title: 'current work', scope: ['src/current/**'] },
      { title: 'stale work', scope: ['src/stale/**'] },
      { title: 'planned work', scope: ['src/planned/**'] },
    ]);
    const state = await store.load();
    await store.addWorktree(current!.worktree, current!.branch, state.base);
    await store.addWorktree(stale!.worktree, stale!.branch, state.base);
    await commitFile(
      join(repo, '.tower/worktrees', current!.worktree),
      'src/current/current.ts',
      'current\n',
      'current work',
    );
    await commitFile(
      join(repo, '.tower/worktrees', stale!.worktree),
      'src/stale/stale.ts',
      'stale\n',
      'stale work',
    );
    await git(repo, 'branch', '-f', 'develop', current!.branch);

    const result = await run(ix.createInstance(TowerInitOp), { base: 'develop' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain(`mission ${current!.id} (${current!.branch}): up-to-date`);
    expect(result.output).toContain(`mission ${stale!.id} (${stale!.branch}): stale`);
    expect(result.output).toContain(`mission ${planned!.id} (${planned!.branch}): no-branch`);
    expect(result.output).not.toContain('their branches are behind');
  });

  it('rejects a base that is not a local branch', async () => {
    towerActive = true;

    const result = await run(ix.createInstance(TowerInitOp), { base: 'origin/main' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('does not exist as a local branch');
  });

  it('is idempotent — a second run reports already-initialized and keeps state', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'kept mission', scope: ['src/kept/**'] }],
    });

    const second = await run(ix.createInstance(TowerInitOp), {});
    expect(second.isError).toBeFalsy();
    expect(second.output).toContain('tower workspace already initialized');
    const state = await new TowerStore(repo).load();
    expect(state.missions).toHaveLength(1);
  });

  it('adopting from a previous session retires its roster and says so', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'agent-build',
      agentId: 'agent-0',
      sessionId: 'session-test',
      kind: 'worker',
      spawnedAt: new Date().toISOString(),
    });
    currentSessionId = 'session-next';

    const second = await run(ix.createInstance(TowerInitOp), {});

    expect(second.isError).toBeFalsy();
    expect(second.output).toContain('retired its stale roster entries: agent-build');
    const state = await store.load();
    expect(state.sessionId).toBe('session-next');
    expect(state.roster.agents).toEqual([]);
  });

  it('refuses to adopt while the owning session is live in this process', async () => {
    await initViaTool();
    liveSessionIds = ['session-test'];
    currentSessionId = 'session-next';

    const result = await run(ix.createInstance(TowerInitOp), {});

    expect(result.isError).toBe(true);
    expect(result.output).toContain('owned by a live session (session-test)');
    const state = await new TowerStore(repo).load();
    expect(state.sessionId).toBe('session-test');
  });

  it('adopts once the owning session released ownership, even while it is still live', async () => {
    await initViaTool();
    liveSessionIds = ['session-test'];
    currentSessionId = 'session-next';

    const blocked = await run(ix.createInstance(TowerInitOp), {});
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toContain('owned by a live session (session-test)');

    await new TowerStore(repo).release('session-test');

    const adopted = await run(ix.createInstance(TowerInitOp), {});
    expect(adopted.isError).toBeFalsy();
    expect(adopted.output).toContain('tower workspace already initialized');
    const state = await new TowerStore(repo).load();
    expect(state.sessionId).toBe('session-next');
  });
});

describe('TowerPlanOp', () => {
  it('refuses when tower mode is inactive', async () => {
    const result = await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'engine', scope: ['src/engine/**'] }],
    });

    expect(result.isError).toBe(true);
    expect(result.output).toBe(TOWER_MODE_USER_ENABLED_ONLY);
  });

  it('plans missions on a real repo once tower mode is active', async () => {
    await initViaTool();

    const result = await run(ix.createInstance(TowerPlanOp), {
      missions: [
        { title: 'Build engine', scope: ['src/engine/**'], tasks: ['scaffold'] },
        { title: 'Build UI', scope: ['src/ui/**'], deps: ['M1'] },
      ],
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('planned 2 mission(s):');
    expect(result.output).toContain('| M1 | Build engine | build | feat/build-engine | wt-1 | src/engine/** |');
    expect(result.output).toContain('| M2 | Build UI | build | feat/build-ui | wt-2 | src/ui/** |');
  });

  it('passes mission context through to the stored mission', async () => {
    await initViaTool();

    const result = await run(ix.createInstance(TowerPlanOp), {
      missions: [
        {
          title: 'Build engine',
          scope: ['src/engine/**'],
          tasks: ['scaffold'],
          context: 'Ship it as a single binary.',
        },
      ],
    });

    expect(result.isError).toBeFalsy();
    const state = await new TowerStore(repo).load();
    expect(state.missions[0]?.context).toBe('Ship it as a single binary.');
  });

  it('rejects a re-planned title whose slugged branch is already taken, guiding a title change', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });

    const result = await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'build engine', scope: ['src/engine-v2/**'] }],
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('feat/build-engine');
    expect(result.output).toContain('already used by M1');
    expect(result.output).toContain('change the title');
    expect((await new TowerStore(repo).load()).missions).toHaveLength(1);
  });

  it('rejects the slug of an abandoned mission too — reuse would corrupt branch-to-mission resolution', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    await new TowerStore(repo).updateMission('tower', 'M1', { status: 'abandoned' });

    const result = await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/web/**'] }],
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('already used by M1 (abandoned)');
    expect((await new TowerStore(repo).load()).missions).toHaveLength(1);
  });

  it('rejects a non-ASCII mission title and tells the tower to re-plan in English', async () => {
    await initViaTool();

    const result = await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Исправить ошибку входа', scope: ['src/x/**'] }],
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('contains non-ASCII characters');
    expect((await new TowerStore(repo).load()).missions).toHaveLength(0);
  });
});

describe('TowerTeardownOp', () => {
  it('tears down the workspace and keeps tower mode active', async () => {
    await initViaTool();

    const result = await run(ix.createInstance(TowerTeardownOp), {});

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('tower teardown:');
    expect(result.output).toContain('Tower mode stays active');
    expect(towerActive).toBe(true);
  });

  it('refuses to tear down while the owning session is live in this process', async () => {
    await initViaTool();
    liveSessionIds = ['session-test'];
    currentSessionId = 'session-next';

    const result = await run(ix.createInstance(TowerTeardownOp), {});

    expect(result.isError).toBe(true);
    expect(result.output).toContain('dismantle that session');
    expect((await new TowerStore(repo).load()).sessionId).toBe('session-test');
  });

  it('tears down once the owning session released ownership, even while it is still live', async () => {
    await initViaTool();
    liveSessionIds = ['session-test'];
    currentSessionId = 'session-next';

    const blocked = await run(ix.createInstance(TowerTeardownOp), {});
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toContain('dismantle that session');

    await new TowerStore(repo).release('session-test');

    const result = await run(ix.createInstance(TowerTeardownOp), {});
    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('tower teardown:');
  });

  it('keeps worktrees whose roster agent has a running task, even with force', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    const state = await store.load();
    const mission = state.missions[0]!;
    await store.addWorktree(mission.worktree, mission.branch, state.base);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      worktree: mission.worktree,
      spawnedAt: new Date().toISOString(),
    });
    liveAgentTaskIds.push('agent-w1');

    const result = await run(ix.createInstance(TowerTeardownOp), { force: true });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain(
      `kept ${join('.tower', 'worktrees', mission.worktree)} (live agent: w1)`,
    );
    expect(
      (await stat(join(repo, '.tower/worktrees', mission.worktree))).isDirectory(),
    ).toBe(true);

    liveAgentTaskIds.length = 0;
    const settled = await run(ix.createInstance(TowerTeardownOp), {});
    expect(settled.output).toContain(`removed ${join('.tower', 'worktrees', mission.worktree)}`);
  });

  it('dry run reports the decisions and changes nothing', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    const state = await store.load();
    const mission = state.missions[0]!;
    await store.addWorktree(mission.worktree, mission.branch, state.base);

    const result = await run(ix.createInstance(TowerTeardownOp), { dry_run: true });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('tower teardown (dry run');
    expect(result.output).toContain(`would remove ${join('.tower', 'worktrees', mission.worktree)}`);
    expect(
      (await stat(join(repo, '.tower/worktrees', mission.worktree))).isDirectory(),
    ).toBe(true);
  });

  it('keeps worktrees named in exclude', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    const state = await store.load();
    const mission = state.missions[0]!;
    await store.addWorktree(mission.worktree, mission.branch, state.base);

    const result = await run(ix.createInstance(TowerTeardownOp), { exclude: [mission.worktree] });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain(`kept ${join('.tower', 'worktrees', mission.worktree)} (excluded)`);
    expect(
      (await stat(join(repo, '.tower/worktrees', mission.worktree))).isDirectory(),
    ).toBe(true);
  });
});

describe('TowerSendOp + inbox', () => {
  beforeEach(async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      spawnedAt: '2026-09-20T00:00:00.000Z',
    });
    await store.registerAgent({
      name: 'w2',
      kind: 'worker',
      agentId: 'agent-w2',
      spawnedAt: '2026-09-20T00:00:00.000Z',
    });
  });

  it('worker inbox shows only own and broadcast messages; the tower sees everything', async () => {
    await run(ix.createInstance(TowerSendOp), { to: 'w1', subject: 'for w1', body: 'a' });
    await run(ix.createInstance(TowerSendOp), { to: 'w2', subject: 'for w2', body: 'b' });
    await run(ix.createInstance(TowerSendOp), { to: 'all', subject: 'broadcast', body: 'c' });

    currentAgentId = 'agent-w1';
    const w1Inbox = await readInboxAndAck();
    expect(w1Inbox.caller).toBe('w1');
    expect(w1Inbox.items).toHaveLength(2);
    const w1Subjects = w1Inbox.items.map((item) => item.subject);
    expect(w1Subjects).toContain('for w1');
    expect(w1Subjects).toContain('broadcast');
    expect(w1Subjects).not.toContain('for w2');
    expect(w1Inbox.remaining).toBe(0);

    currentAgentId = 'agent-w2';
    const w2Inbox = await readInboxAndAck();
    expect(w2Inbox.items).toHaveLength(2);
    expect(w2Inbox.items.map((item) => item.subject)).toContain('broadcast');

    currentAgentId = 'agent-w1';
    await run(ix.createInstance(TowerSendOp), { to: 'tower', subject: 'report', body: 'd' });

    currentAgentId = 'main';
    const towerInbox = await readInboxAndAck();
    expect(towerInbox.items).toHaveLength(4);
    const towerSubjects = towerInbox.items.map((item) => item.subject);
    for (const subject of ['for w1', 'for w2', 'broadcast', 'report']) {
      expect(towerSubjects).toContain(subject);
    }
  });

  it('reads and stamps the mailbox of the latest registration when the agent id collides with a stale roster entry', async () => {
    const file = join(repo, '.tower/comms/state.json');
    const state = JSON.parse(await readFile(file, 'utf8')) as {
      roster: { agents: Record<string, unknown>[] };
    };
    state.roster.agents.unshift({
      name: 'w-stale',
      kind: 'worker',
      agentId: 'agent-w1',
      sessionId: 'session-old',
      spawnedAt: '2026-09-13T08:00:00.000Z',
    });
    await writeFile(file, `${JSON.stringify(state, null, 2)}\n`);

    await run(ix.createInstance(TowerSendOp), { to: 'w1', subject: 'for current w1', body: 'a' });
    await run(ix.createInstance(TowerSendOp), { to: 'w-stale', subject: 'for stale identity', body: 'b' });

    currentAgentId = 'agent-w1';
    const inbox = await readInboxAndAck();
    expect(inbox.caller).toBe('w1');
    expect(inbox.items.map((item) => item.subject)).toEqual(['for current w1']);

    const sent = await run(ix.createInstance(TowerSendOp), { to: 'tower', subject: 'report', body: 'c' });
    expect(sent.isError).toBeFalsy();
    currentAgentId = 'main';
    const towerInbox = await readInboxAndAck();
    expect(towerInbox.items.map((item) => item.from)).toContain('w1');
  });

  it('maps a TowerProtocolError (unknown recipient) to an isError result', async () => {
    const result = await run(ix.createInstance(TowerSendOp), {
      to: 'ghost',
      subject: 'hi',
      body: 'x',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('unknown recipient "ghost"');
    expect(result.output).toContain('known: tower, all, w1, w2');
  });

  it('notes when the tower messages a roster agent that has no running task to deliver it', async () => {
    const idle = await run(ix.createInstance(TowerSendOp), { to: 'w1', subject: 'wake', body: 'x' });
    expect(idle.isError).toBeFalsy();
    expect(idle.output).toContain('w1 has no running task');
    expect(idle.output).toContain('Agent(resume="agent-w1", run_in_background=true');

    liveAgentTaskIds.push('agent-w1');
    const busy = await run(ix.createInstance(TowerSendOp), { to: 'w1', subject: 'wake', body: 'x' });
    expect(busy.output).not.toContain('has no running task');
  });

  it('skips the delivery note for broadcasts and for sends from workers', async () => {
    const broadcast = await run(ix.createInstance(TowerSendOp), { to: 'all', subject: 'b', body: 'x' });
    expect(broadcast.output).not.toContain('has no running task');

    currentAgentId = 'agent-w1';
    const fromWorker = await run(ix.createInstance(TowerSendOp), { to: 'w2', subject: 'b', body: 'x' });
    expect(fromWorker.output).not.toContain('has no running task');
  });

  it('acks only returned unread pages, so completion waits for every page even with identical timestamps', async () => {
    const store = new TowerStore(repo);
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    await git(repo, 'checkout', '-b', 'feat/build-engine');
    await commitFile(repo, 'src/engine/engine.ts', 'export const engine = 1;\n', 'engine work');
    await git(repo, 'checkout', 'main');
    await store.registerAgent({
      name: 'w3',
      kind: 'worker',
      agentId: 'agent-w3',
      missionId: 'M1',
      branch: 'feat/build-engine',
      spawnedAt: '2026-09-20T00:00:00.000Z',
    });
    await store.updateMission('tower', 'M1', { status: 'active', owner: 'w3' }, { silent: true });
    for (const subject of ['requirement change', 'test update', 'final note']) {
      const sent = await run(ix.createInstance(TowerSendOp), { to: 'w3', subject, body: 'incorporate this' });
      expect(sent.isError).toBeFalsy();
    }
    const inboxDir = join(repo, '.tower/comms/inbox');
    for (const file of await readdir(inboxDir)) {
      const path = join(inboxDir, file);
      const text = await readFile(path, 'utf8');
      await writeFile(path, text.replace(/^sent_at:.*$/m, 'sent_at: 2026-09-21T00:00:00.000Z'));
    }

    currentAgentId = 'agent-w3';
    const refused = await run(ix.createInstance(TowerMissionOp), { id: 'M1', status: 'completed' });
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain('3 unread inbox message(s) for w3');
    expect(refused.output).toContain('call tower.inbox.list() and tower.inbox.ack()');

    const firstPage = await readInboxAndAck({ limit: 2 });
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.remaining).toBe(1);
    let entry = (await store.load()).roster.agents.find((agent) => agent.name === 'w3');
    expect(entry?.inboxAckIds).toHaveLength(2);

    const stillRefused = await run(ix.createInstance(TowerMissionOp), { id: 'M1', status: 'completed' });
    expect(stillRefused.isError).toBe(true);
    expect(stillRefused.output).toContain('1 unread inbox message(s) for w3');

    const lastPage = await readInboxAndAck({ limit: 2 });
    expect(lastPage.items).toHaveLength(1);
    expect(lastPage.remaining).toBe(0);
    entry = (await store.load()).roster.agents.find((agent) => agent.name === 'w3');
    expect(entry?.inboxAckIds).toHaveLength(3);
    expect(entry?.lastInboxReadAt).toBe('2026-09-20T00:00:00.000Z');

    const accepted = await run(ix.createInstance(TowerMissionOp), { id: 'M1', status: 'completed' });
    expect(accepted.isError).toBeFalsy();
    expect(accepted.output).toContain('status: completed');
  });

  it('include_read returns history without acknowledging items outside the returned page', async () => {
    const store = new TowerStore(repo);
    for (const subject of ['one', 'two', 'three']) {
      await run(ix.createInstance(TowerSendOp), { to: 'w1', subject, body: subject });
    }
    currentAgentId = 'agent-w1';

    const firstPage = await readInboxAndAck({ limit: 2 });
    expect(firstPage.remaining).toBe(1);
    const history = await readInboxAndAck({ limit: 2, include_read: true });
    expect(history.items).toHaveLength(2);
    expect(history.remaining).toBe(1);
    expect(
      (await store.load()).roster.agents.find((agent) => agent.name === 'w1')?.inboxAckIds,
    ).toHaveLength(2);

    const lastPage = await readInboxAndAck();
    expect(lastPage.items).toHaveLength(1);
    expect(lastPage.remaining).toBe(0);
    const stateFile = join(repo, '.tower/comms/state.json');
    const beforeEmptyPage = await readFile(stateFile, 'utf8');
    const emptyPage = await readInboxAndAck();
    expect(emptyPage.items).toHaveLength(0);
    expect(emptyPage.remaining).toBe(0);
    expect(await readFile(stateFile, 'utf8')).toBe(beforeEmptyPage);

    const fullHistory = await readInboxAndAck({ limit: 3, include_read: true });
    expect(fullHistory.items).toHaveLength(3);
    expect(fullHistory.remaining).toBe(0);
  });

  it('steers a message into a running agent loop so it lands at the next step boundary', async () => {
    agentLoops.set('agent-w1', { state: 'running', submitted: [] });

    const result = await run(ix.createInstance(TowerSendOp), {
      to: 'w1',
      subject: 'rebase now',
      body: 'rebase onto latest main',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('steered into its running turn');
    const loop = agentLoops.get('agent-w1')!;
    expect(loop.submitted).toHaveLength(1);
    expect(loop.submitted[0]).toContain('new message from tower: "rebase now"');
    expect(loop.submitted[0]).toContain('tower.inbox.list()');
  });

  it('does not steer into an idle loop — the message waits in the inbox', async () => {
    agentLoops.set('agent-w1', { state: 'idle', submitted: [] });

    const result = await run(ix.createInstance(TowerSendOp), { to: 'w1', subject: 'later', body: 'x' });

    expect(agentLoops.get('agent-w1')!.submitted).toHaveLength(0);
    expect(result.output).not.toContain('steered into its running turn');
  });

  it('steers worker-to-worker sends into the sibling loop', async () => {
    agentLoops.set('agent-w2', { state: 'running', submitted: [] });
    currentAgentId = 'agent-w1';

    const result = await run(ix.createInstance(TowerSendOp), { to: 'w2', subject: 'contract', body: 'x' });

    expect(result.output).toContain('steered into its running turn');
    expect(agentLoops.get('agent-w2')!.submitted[0]).toContain('new message from w1');
  });
});

describe('tower status', () => {
  it('keeps active independent from the initialized dashboard data', async () => {
    expect(await readStatus()).toEqual({ active: false, initialized: false, stateLost: false });

    towerActive = true;
    expect(await readStatus()).toEqual({ active: true, initialized: false, stateLost: false });

    await run(ix.createInstance(TowerInitOp), {});
    const activeStatus = await readStatus();
    expect(activeStatus).toMatchObject({ active: true, initialized: true });

    towerActive = false;
    const inactiveStatus = await readStatus();
    expect(inactiveStatus).toEqual({ ...activeStatus, active: false });
    expect(inactiveStatus).toMatchObject({
      initialized: true,
      base: 'main',
      mode: 'branch',
      missions: [],
      roster: { agents: [] },
      caller: 'tower',
      gate: [],
      inbox: { unread: 0, total: 0 },
      concurrency: { budget: 2, inflight: 0, blockedUntil: null },
    });
  });

  it('renders the dashboard including the rate-limiter concurrency section', async () => {
    await initViaTool();

    const summary = await readStatusSummary();
    const status = await readStatus();

    expect(summary).toContain('Base: main (mode: branch) · You are: tower');
    expect(summary).toContain('Missions:\n  (none)');
    expect(summary).toContain('budget: 2 agent(s) · inflight: 0 · spawns open');
    expect(status).toMatchObject({
      active: true,
      initialized: true,
      base: 'main',
      mode: 'branch',
      missions: [],
      roster: { agents: [] },
      caller: 'tower',
      gate: [],
      inbox: { unread: 0, total: 0 },
      concurrency: { budget: 2, inflight: 0, blockedUntil: null },
      recentActivity: expect.arrayContaining([expect.stringContaining(' tower init')]),
    });
  });

  it('shares one top-level state view across status and missions and separates unread from total inbox counts', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      worktree: 'wt-1',
      branch: 'feat/build-engine',
      spawnedAt: new Date().toISOString(),
    });
    await store.send('w1', { to: 'tower', subject: 'progress', body: 'hello' });

    const before = await readStatus();
    if (!before.initialized) throw new Error('expected initialized status');
    const missions = await readTowerMissions({ cwd: repo, agentId: currentAgentId });
    expect({
      base: before.base,
      mode: before.mode,
      missions: before.missions,
      roster: before.roster,
    }).toEqual({
      base: missions.base,
      mode: missions.mode,
      missions: missions.missions,
      roster: missions.roster,
    });
    expect('state' in before).toBe(false);
    expect(before.roster.agents[0]?.name).toBe('w1');
    const unread = await store.readUnreadInbox('tower', 10);
    expect(before.inbox).toEqual({ unread: unread.length, total: 1 });
    expect(before.inbox.unread).toBe(1);

    await store.ackInbox('tower', unread.map((item) => item.messageId));
    const after = await readStatus();
    if (!after.initialized) throw new Error('expected initialized status');
    expect(after.inbox).toEqual({ unread: 0, total: 1 });
    expect(await store.readUnreadInbox('tower', 10)).toEqual([]);
    expect(await readStatusSummary()).toContain('Inbox: 0 unread / 1 total message(s)');
  });

  it('surfaces the artifact kind in the dashboard, summary, and mission view', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Artifact engine', scope: ['artifacts/**'], kind: 'artifact' }],
    });

    const status = await readStatus();
    expect(status.initialized && status.missions[0]?.kind).toBe('artifact');

    const summary = await readStatusSummary();
    expect(summary).toContain(
      'M1 Artifact engine — planned · owner — · feat/artifact-engine · kind artifact',
    );

    const mission = await run(ix.createInstance(TowerMissionOp), { id: 'M1' });
    expect(mission.output).toContain('| Branch | Worktree | Status | Scope | Owner | Kind |');
    expect(mission.output).toContain(
      '| feat/artifact-engine | wt-1 | 🟡 | artifacts/** | — | artifact |',
    );
  });

  it('renders a non-finite budget as unlimited in the dashboard and summary', async () => {
    await initViaTool();
    towerBudget = Number.POSITIVE_INFINITY;

    const summary = await readStatusSummary();

    expect(summary).toContain('Concurrency: budget: unlimited agent(s) · inflight: 0 · spawns open');
    expect(summary).not.toContain('Infinity agent(s)');
  });

  it('keeps structured status available to tower workers when tower mode is inactive', async () => {
    await initViaTool();
    await new TowerStore(repo).registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      spawnedAt: new Date().toISOString(),
    });
    towerActive = false;
    currentAgentId = 'agent-w1';

    const status = await readStatus();
    expect(status).toMatchObject({
      active: false,
      initialized: true,
      caller: 'w1',
      base: 'main',
      mode: 'branch',
    });
  });

  it('marks dead roster agents and warns about the missions they own', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.updateMission('tower', 'M1', { status: 'active', owner: 'w1' }, { silent: true });
    await store.markAgentDied('agent-w1', 'failed', 'provider blew up');

    const status = await readStatus();
    if (!status.initialized) throw new Error('expected initialized status');
    expect(status.roster.agents[0]).toMatchObject({
      name: 'w1',
      agentId: 'agent-w1',
      missionId: 'M1',
      deathStatus: 'failed',
    });
    expect(status.deathWarnings).toHaveLength(1);
    const warning = status.deathWarnings[0]!;
    expect(warning).toMatchObject({
      missionId: 'M1',
      agentId: 'agent-w1',
      agentName: 'w1',
      deathStatus: 'failed',
      stoppedByUser: false,
    });
    expect(warning.message).toContain('M1 owner w1 died (failed)');
    expect(warning.message).toContain('diagnose first: check why it died');
    expect(warning.message).toContain('lost contact, timeout, OOM');
    expect(warning.message).toContain('Agent(resume="agent-w1", run_in_background=true');
    expect(await readStatusSummary()).toContain('Dead workers (1):');
  });

  it('returns open missions and live or relevant roster by default, with include_closed exposing full history', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    const [openMission] = await store.plan([{ title: 'Open engine', scope: ['src/open/**'] }]);
    const [closedMission] = await store.plan([{ title: 'Closed engine', scope: ['src/closed/**'] }]);
    await store.registerAgent({
      name: 'live-w1',
      kind: 'worker',
      agentId: 'agent-live-w1',
      missionId: openMission!.id,
      worktree: openMission!.worktree,
      branch: openMission!.branch,
      spawnedAt: new Date().toISOString(),
    });
    await store.registerAgent({
      name: 'old-w1',
      kind: 'worker',
      agentId: 'agent-old-w1',
      missionId: closedMission!.id,
      worktree: closedMission!.worktree,
      branch: closedMission!.branch,
      spawnedAt: new Date().toISOString(),
    });
    await store.markAgentDied('agent-old-w1', 'failed', 'done long ago');
    await store.updateMission('tower', closedMission!.id, { status: 'abandoned' }, { silent: true });

    const defaultStatus = await readStatus();
    if (!defaultStatus.initialized) throw new Error('expected initialized status');
    expect(defaultStatus.missions.map((m) => m.id)).toEqual([openMission!.id]);
    expect(defaultStatus.roster.agents.map((a) => a.name)).toEqual(['live-w1']);
    expect(defaultStatus.missionCounts).toEqual({ total: 2, open: 1, closed: 1 });
    expect(defaultStatus.rosterCounts).toEqual({ total: 2, shown: 1 });
    expect(defaultStatus.deathWarnings).toEqual([]);

    const defaultMissions = await readTowerMissions({ cwd: repo, agentId: currentAgentId });
    expect(defaultMissions.missions.map((m) => m.id)).toEqual([openMission!.id]);

    const fullStatus = await readTowerStatus({
      active: towerActive,
      cwd: repo,
      agentId: currentAgentId,
      toolExecutor: statusToolExecutor(),
      concurrency: () => ix.get(ITowerRateLimitService).snapshot(),
      includeClosed: true,
    });
    if (!fullStatus.initialized) throw new Error('expected initialized status');
    expect(fullStatus.missions.map((m) => m.id)).toEqual([openMission!.id, closedMission!.id]);
    expect(fullStatus.roster.agents.map((a) => a.name)).toEqual(['live-w1', 'old-w1']);

    const summary = await readStatusSummary();
    expect(summary).toContain('1 closed mission(s) omitted');
    expect(summary).toContain('1 historical dead roster entr(ies) omitted');
  });

  it('warns when a reviewer on an open mission dies instead of only checking mission owners', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'r1',
      kind: 'reviewer',
      agentId: 'agent-r1',
      reviewTarget: 'feat/build-engine',
      reviewMissionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.markAgentDied('agent-r1', 'failed', 'provider blew up');

    const status = await readStatus();
    if (!status.initialized) throw new Error('expected initialized status');
    expect(status.deathWarnings).toHaveLength(1);
    expect(status.deathWarnings[0]).toMatchObject({
      missionId: 'M1',
      agentName: 'r1',
      kind: 'reviewer',
      stoppedByUser: false,
    });
    expect(status.deathWarnings[0]?.message).toContain('reviewer r1 died');
    expect(status.deathWarnings[0]?.message).toContain('one-shot');
  });

  it('orders death warnings by death time before applying the detail limit', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    const missions = await store.plan(
      Array.from({ length: 21 }, (_, index) => ({
        title: `Mission ${String(index + 1)}`,
        scope: [`src/m${String(index + 1)}/**`],
      })),
    );
    for (const mission of missions) {
      const name = `w-${mission.id.toLowerCase()}`;
      await store.registerAgent({
        name,
        kind: 'worker',
        agentId: `agent-${mission.id}`,
        missionId: mission.id,
        spawnedAt: new Date(Date.UTC(2026, 0, 1)).toISOString(),
      });
      await store.updateMission('tower', mission.id, { status: 'active', owner: name }, { silent: true });
    }
    const stateFile = store.abs(STATE_FILE);
    const state = JSON.parse(await readFile(stateFile, 'utf8')) as TowerState;
    state.roster = {
      ...state.roster,
      agents: state.roster.agents.map((agent, index) => {
        const seconds = index === 0 ? 100 : index === 20 ? 0 : index;
        return { ...agent, diedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString() };
      }),
    };
    await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`);

    const status = await readStatus();
    if (!status.initialized) throw new Error('expected initialized status');
    expect(status.deathWarnings).toHaveLength(21);
    expect(status.deathWarnings[0]!.missionId).toBe('M1');
    expect(status.deathWarnings[20]!.missionId).toBe('M21');

    const summary = await readStatusSummary();
    expect(summary).toContain('Dead workers (21):');
    expect(summary).toContain('M1 owner w-m1 died');
    expect(summary).toContain('(11 more death warning(s))');
  });

  it('advises fixing or escalating a systematic death cause before any revive', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.updateMission('tower', 'M1', { status: 'active', owner: 'w1' }, { silent: true });
    await store.markAgentDied('agent-w1', 'failed', 'TS2304: Cannot find name');

    const status = await readStatus();
    if (!status.initialized) throw new Error('expected initialized status');
    const [warning] = status.deathWarnings;
    expect(warning?.message).toContain('M1 owner w1 died (failed)');
    expect(warning?.message).toContain('systematic cause');
    expect(warning?.message).toContain('fixed or escalated to the human before any revive');
  });

  it('shows a user-stopped roster agent without the recovery hint', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.updateMission('tower', 'M1', { status: 'active', owner: 'w1' }, { silent: true });
    await store.markAgentDied('agent-w1', 'killed', userCancellationReason().message);

    const status = await readStatus();
    if (!status.initialized) throw new Error('expected initialized status');
    expect(status.roster.agents[0]).toMatchObject({ name: 'w1', deathStatus: 'killed' });
    const [warning] = status.deathWarnings;
    expect(warning?.stoppedByUser).toBe(true);
    expect(warning?.message).toContain('M1 owner w1 was stopped by the user (killed)');
    expect(warning?.message).toContain('dead by intent');
    expect(warning?.message).not.toContain('diagnose first');
    expect(warning?.message).not.toContain('Agent(resume=');
    expect(await readStatusSummary()).toContain('🛑 M1 owner w1 was stopped by the user');
  });

  it('flags planned missions without a spawned worker in an Awaiting spawn section', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [
        { title: 'Build engine', scope: ['src/engine/**'] },
        { title: 'Build UI', scope: ['src/ui/**'] },
      ],
    });
    const store = new TowerStore(repo);
    await store.updateMission('tower', 'M2', { status: 'active', owner: 'w-ui' }, { silent: true });

    const summary = await readStatusSummary();
    expect(summary).toContain('Awaiting spawn:');
    expect(summary).toContain('M1 [build] (feat/build-engine) — planned, no worker yet');
    expect(summary).not.toContain('M2 [build] (feat/build-ui) — planned, no worker yet');

    await store.updateMission('tower', 'M1', { status: 'active', owner: 'w-engine' }, { silent: true });
    const settled = await readStatusSummary();
    expect(settled).not.toContain('Awaiting spawn:');
  });

  it('uses the merge evaluator for clean-rebase waivers and marks worker runtime unknown off-main', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    const state = await store.load();
    const mission = state.missions[0]!;
    await store.addWorktree(mission.worktree, mission.branch, state.base);
    const worktree = join(repo, '.tower/worktrees', mission.worktree);
    await commitFile(worktree, 'src/engine/engine.ts', 'export const engine = 1;\n', 'engine work');
    await store.updateMission('tower', mission.id, { status: 'completed' }, { silent: true });
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: mission.id,
      worktree: mission.worktree,
      branch: mission.branch,
      spawnedAt: new Date().toISOString(),
    });
    await store.registerAgent({
      name: 'r1',
      kind: 'reviewer',
      agentId: 'agent-r1',
      reviewTarget: mission.branch,
      reviewMissionId: mission.id,
      spawnedAt: new Date().toISOString(),
    });
    await store.submitReview('r1', {
      target: mission.branch,
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'ok',
    });
    await commitFile(repo, 'docs/readme.md', 'docs\n', 'base moves on');
    await store.rebaseMission('tower', mission.id, { activeAgentIds: new Set() });

    const mainStatus = await readStatus();
    if (!mainStatus.initialized) throw new Error('expected initialized status');
    expect(mainStatus.gate[0]).toMatchObject({ ready: true, blocks: [], reviewBinding: 'clean-rebase-waived' });

    liveAgentTaskIds.push('agent-w1');
    const busyStatus = await readStatus();
    if (!busyStatus.initialized) throw new Error('expected initialized status');
    expect(busyStatus.gate[0]?.blocks.map((block) => block.reason)).toEqual(['worker-busy']);
    liveAgentTaskIds.length = 0;

    currentAgentId = 'agent-w1';
    const workerStatus = await readStatus();
    if (!workerStatus.initialized) throw new Error('expected initialized status');
    expect(workerStatus.gate[0]?.blocks.map((block) => block.reason)).toEqual(['worker-unknown']);
    expect(workerStatus.gate[0]?.blocks[0]?.message).toContain('unknown is not idle');
  });

  it('ignores terminal agent handlers in the merge gate, tower.merge, and teardown live-agent protection', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    const state = await store.load();
    const mission = state.missions[0]!;
    await store.addWorktree(mission.worktree, mission.branch, state.base);
    const worktree = join(repo, '.tower/worktrees', mission.worktree);
    await commitFile(worktree, 'src/engine/engine.ts', 'export const engine = 1;\n', 'engine work');
    await store.updateMission('tower', mission.id, { status: 'completed' }, { silent: true });
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: mission.id,
      worktree: mission.worktree,
      branch: mission.branch,
      spawnedAt: new Date().toISOString(),
    });
    await store.registerAgent({
      name: 'r1',
      kind: 'reviewer',
      agentId: 'agent-r1',
      reviewTarget: mission.branch,
      reviewMissionId: mission.id,
      spawnedAt: new Date().toISOString(),
    });
    await store.submitReview('r1', {
      target: mission.branch,
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'ok',
    });

    liveAgentTaskIds.push('agent-w1', 'agent-r1');
    for (const status of ['running', 'stopping'] as const) {
      liveAgentTaskStatuses.set('agent-w1', status);
      const busyStatus = await readStatus();
      if (!busyStatus.initialized) throw new Error('expected initialized status');
      expect(busyStatus.gate[0]?.blocks.map((block) => block.reason)).toEqual(['worker-busy']);
      const refused = await run(ix.createInstance(TowerMergeOp), { branch: mission.branch });
      expect(refused.isError).toBe(true);
      expect(refused.output).toContain('mid-turn');
    }
    const kept = await run(ix.createInstance(TowerTeardownOp), { force: true });
    expect(kept.output).toContain(`kept ${join('.tower', 'worktrees', mission.worktree)} (live agent: w1)`);

    for (const status of ['success', 'failed', 'aborted'] as const) {
      liveAgentTaskStatuses.set('agent-w1', status);
      liveAgentTaskStatuses.set('agent-r1', status);
      const readyStatus = await readStatus();
      if (!readyStatus.initialized) throw new Error('expected initialized status');
      expect(readyStatus.gate[0]).toMatchObject({ ready: true, blocks: [] });
    }

    const merged = await run(ix.createInstance(TowerMergeOp), { branch: mission.branch });
    expect(
      merged.isError,
      typeof merged.output === 'string' ? merged.output : JSON.stringify(merged.output),
    ).toBeFalsy();
    expect(merged.output).toContain(`merged ${mission.branch}`);

    const tornDown = await run(ix.createInstance(TowerTeardownOp), {});
    expect(tornDown.output).toContain(`removed ${join('.tower', 'worktrees', mission.worktree)}`);
  });

  it('computes independent mission gates with bounded parallelism and stable mission order', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: Array.from({ length: 6 }, (_, index) => ({
        title: `Mission ${String(index)}`,
        scope: [`src/m${String(index)}/**`],
      })),
    });
    let active = 0;
    let maximum = 0;
    const gate = vi.spyOn(TowerStore.prototype, 'missionGate').mockImplementation(async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await delay(5);
      active -= 1;
      return {
        ready: false,
        noop: false,
        blocks: [{ reason: 'not-completed', message: 'blocked' }],
        observations: {},
      } as never;
    });
    try {
      const status = await readStatus();
      if (!status.initialized) throw new Error('expected initialized status');
      expect(status.gate.map((mission) => mission.missionId)).toEqual([
        'M1',
        'M2',
        'M3',
        'M4',
        'M5',
        'M6',
      ]);
      expect(maximum).toBe(TOWER_GIT_CONCURRENCY);
    } finally {
      gate.mockRestore();
    }
  });

  it('returns structured list data in mission order for the caller to slice, while summary keeps every entry', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    const missions = await store.plan(
      Array.from({ length: 22 }, (_, index) => ({
        title: `Mission ${String(index + 1)}`,
        scope: [`src/m${String(index + 1)}/**`],
      })),
    );
    for (const [index, mission] of missions.entries()) {
      const kind = index % 2 === 0 ? 'worker' : 'reviewer';
      const suffix = String(index + 1).padStart(2, '0');
      await store.registerAgent({
        name: `${kind}-${suffix}`,
        kind,
        agentId: `agent-${suffix}`,
        missionId: kind === 'worker' ? mission.id : undefined,
        branch: kind === 'worker' ? mission.branch : undefined,
        worktree: kind === 'worker' ? mission.worktree : undefined,
        reviewTarget: kind === 'reviewer' ? mission.branch : undefined,
        reviewMissionId: kind === 'reviewer' ? mission.id : undefined,
        spawnedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      });
    }

    const status = await readStatus();
    if (!status.initialized) throw new Error('expected initialized status');
    expect(status.missions.map((mission) => mission.id)).toEqual(
      missions.map((mission) => mission.id),
    );
    expect(status.roster.agents).toHaveLength(22);
    expect(status.gate.map((entry) => entry.missionId)).toEqual(
      missions.map((mission) => mission.id),
    );

    const summary = await readStatusSummary();
    expect(
      summary.split('\n').filter((line) => /^ {2}M\d+ Mission \d+ — planned · owner /.test(line)),
    ).toHaveLength(22);
    expect(summary).toContain('worker-01 (worker)');
    expect(summary).toContain('Awaiting spawn:');
  });
});

describe('readTowerWorkerTranscript', () => {
  it('pages folded turns read-only for live agents and returns recorded death info for cold agents', async () => {
    const store = new TowerStore(repo);
    await store.init(currentSessionId);
    const [mission] = await store.plan([{ title: 'transcript probe', scope: ['src/probe/**'] }]);
    await store.registerAgent({
      name: 'w-live',
      kind: 'worker',
      agentId: 'agent-live',
      sessionId: currentSessionId,
      missionId: mission!.id,
      branch: mission!.branch,
      worktree: mission!.worktree,
      spawnedAt: new Date().toISOString(),
    });
    await store.registerAgent({
      name: 'r-dead',
      kind: 'reviewer',
      agentId: 'agent-dead',
      sessionId: currentSessionId,
      reviewTarget: mission!.branch,
      reviewMissionId: mission!.id,
      spawnedAt: new Date().toISOString(),
    });
    await store.markAgentDied('agent-dead', 'failed', 'provider blew up', currentSessionId);

    const history: ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'build M1' }], origin: { kind: 'user' } },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'starting' }],
        toolCalls: [{ type: 'function', id: 'c1', name: 'Read', arguments: '{}' }],
      },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'file body' }] },
      { role: 'user', content: [{ type: 'text', text: 'second turn task' }], origin: { kind: 'user' } },
      {
        role: 'user',
        content: [{ type: 'text', text: 'mid-turn steer' }],
        origin: { kind: 'injection', variant: 'tower_inbox_steer' },
      },
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'c2', name: 'Bash', arguments: '{}' }],
      },
      { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'exit code 2' }], isError: true },
    ];
    const submit = vi.fn();
    const notify = vi.fn();
    const liveLoop = {
      history: () => history,
      snapshot: () => ({ state: 'running', queue: [] }),
      submit,
      notify,
    };
    const handleOf = vi.spyOn(ix.get(IAgentLifecycleService), 'handleOf').mockImplementation((id: string) =>
      id === 'agent-live'
        ? ({ accessor: { get: (token: unknown) => (token === IAgentLoopService ? liveLoop : undefined) } } as never)
        : undefined,
    );
    const lifecycle = ix.get(IAgentLifecycleService);
    try {
      const first = await readTowerWorkerTranscript({
        store,
        agentLifecycle: lifecycle,
        agentId: 'agent-live',
        turns: 1,
        offset: 0,
      });
      expect(first).toMatchObject({
        name: 'w-live',
        live: true,
        running: true,
        totalTurns: 2,
        offset: 0,
        nextOffset: 1,
      });
      const newest = first.turns[0]!;
      expect(newest.index).toBe(2);
      expect(newest.running).toBe(true);
      expect(newest.entries).toEqual([
        'task: second turn task',
        'steer: mid-turn steer',
        'tool Bash ERROR: exit code 2',
      ]);

      const older = await readTowerWorkerTranscript({
        store,
        agentLifecycle: lifecycle,
        agentId: 'agent-live',
        turns: 1,
        offset: 1,
      });
      expect(older.nextOffset).toBeUndefined();
      expect(older.turns[0]).toMatchObject({ index: 1, running: false });
      expect(older.turns[0]!.entries).toEqual([
        'task: build M1',
        'assistant: starting',
        'tool Read: ok',
      ]);
      await expect(
        readTowerWorkerTranscript({ store, agentLifecycle: lifecycle, agentId: 'agent-live', turns: 2, offset: 2 }),
      ).rejects.toThrow(/exceeds total turns/);
      await expect(
        readTowerWorkerTranscript({ store, agentLifecycle: lifecycle, agentId: 'agent-outside', turns: 2, offset: 0 }),
      ).rejects.toThrow(/not a tower participant/);

      const cold = await readTowerWorkerTranscript({
        store,
        agentLifecycle: lifecycle,
        agentId: 'agent-dead',
        turns: 2,
        offset: 0,
      });
      expect(cold).toMatchObject({
        name: 'r-dead',
        kind: 'reviewer',
        live: false,
        running: false,
        deathStatus: 'failed',
        deathReason: 'provider blew up',
        totalTurns: 0,
        turns: [],
      });
      await expect(
        readTowerWorkerTranscript({ store, agentLifecycle: lifecycle, agentId: 'agent-dead', turns: 2, offset: 2 }),
      ).rejects.toThrow(/exceeds total turns \(0\)/);
      expect(submit).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    } finally {
      handleOf.mockRestore();
    }
  });
});

describe('readTowerStatusSummary', () => {
  it('renders the uninitialized states as one- and two-line text', async () => {
    expect(await readStatusSummary()).toBe('Tower mode: OFF');

    towerActive = true;
    expect(await readStatusSummary()).toBe('Tower mode: ON\nTower is not initialized.');
  });

  it('renders the initialized dashboard as compact text with a state headline', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      branch: 'feat/build-engine',
      worktree: 'build-engine',
      spawnedAt: new Date().toISOString(),
    });
    await store.updateMission('tower', 'M1', { status: 'active', owner: 'w1' }, { silent: true });

    const summary = await readStatusSummary();

    const [headline, ...bodyLines] = summary.split('\n');
    expect(headline).toBe('Tower status — ON');
    const body = bodyLines.join('\n');
    expect(body).toContain('Base: main (mode: branch) · You are: tower');
    expect(body).toContain('Missions:\n  M1 Build engine — active · owner w1 · feat/build-engine');
    expect(body).toContain('Roster:\n  w1 (worker) — mission M1 · agent-w1');
    expect(body).toContain('Review gate:\n  M1 feat/build-engine — BLOCKED: not-completed');
    expect(body).toContain('Inbox: 0 unread / 0 total message(s)');
    expect(body).toContain('Concurrency: budget: 2 agent(s) · inflight: 0 · spawns open');
    expect(body).toContain('Recent activity:');
    expect(body).toContain(' tower init');

    towerActive = false;
    const inactiveSummary = await readStatusSummary();
    const [inactiveHeadline, ...inactiveBodyLines] = inactiveSummary.split('\n');
    expect(inactiveHeadline).toBe('Tower mode: OFF');
    expect(inactiveBodyLines.join('\n')).toBe(body);
  });
});

describe('TowerCompleteOp', () => {
  async function setupCompletable(kind: 'build' | 'survey' | 'artifact' = 'build') {
    await initViaTool();
    const store = new TowerStore(repo);
    const [mission] = await store.plan([
      {
        title:
          kind === 'survey' ? 'Survey engine' : kind === 'artifact' ? 'Artifact engine' : 'Build engine',
        scope: ['src/engine/**'],
        kind,
      },
    ]);
    const state = await store.load();
    await store.addWorktree(mission!.worktree, mission!.branch, state.base);
    if (kind !== 'survey') {
      await commitFile(
        join(repo, '.tower/worktrees', mission!.worktree),
        kind === 'artifact' ? 'src/engine/report.html' : 'src/engine/engine.ts',
        kind === 'artifact' ? '<h1>Engine report</h1>\n' : 'export const engine = 1;\n',
        'engine work',
      );
    }
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: mission!.id,
      worktree: mission!.worktree,
      branch: mission!.branch,
      spawnedAt: new Date().toISOString(),
    });
    await store.updateMission(
      'tower',
      mission!.id,
      { status: 'active', owner: 'w1' },
      { silent: true },
    );
    currentAgentId = 'agent-w1';
    return { store, mission: mission! };
  }

  it('allows a worker to complete while a dev server runs in the background', async () => {
    await setupCompletable();
    ix.stub(IAgentToolExecutorService, {
      handlers: () => [backgroundProcessHandler('task-dev', 'npm run dev')],
    } as unknown as IAgentToolExecutorService);

    const result = await run(ix.createInstance(TowerCompleteOp), {
      report: 'implemented the engine; dev server left running on port 3000',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('mission M1 persisted as completed');
  });

  it('completes a build mission and stores one review-request with mission metadata', async () => {
    const { store } = await setupCompletable();

    const result = await run(ix.createInstance(TowerCompleteOp), { report: 'implemented the engine' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('mission M1 persisted as completed');
    expect(result.output).toContain('review-request notification:');
    expect(result.output).toContain('notification: stored once');
    expect((await store.load()).missions[0]?.status).toBe('completed');
    const messages = await store.readInbox('tower', 20);
    const notification = messages.find((item) => item.subject === 'review-request');
    expect(notification).toMatchObject({
      from: 'w1',
      to: 'tower',
      body: 'implemented the engine',
      scope: 'M1',
      action: 'complete',
    });
  });

  it('rejects key_artifacts for a non-artifact mission', async () => {
    await setupCompletable();

    const result = await run(ix.createInstance(TowerCompleteOp), {
      report: 'implemented the engine',
      key_artifacts: ['src/engine/engine.ts'],
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('key_artifacts is only supported for artifact missions');
  });

  it('completes an artifact with key artifacts and stores a whole-tip acceptance-request', async () => {
    const { store, mission } = await setupCompletable('artifact');
    const report = 'Rendered the quarterly report for acceptance.';

    const result = await run(ix.createInstance(TowerCompleteOp), {
      report,
      key_artifacts: ['src/engine/report.html'],
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('mission M1 persisted as completed');
    expect(result.output).toContain('acceptance-request notification:');
    expect(result.output).not.toContain('review-request notification:');
    const messages = await store.readInbox('tower', 20);
    const notification = messages.find((item) => item.subject === 'acceptance-request');
    expect(notification).toMatchObject({
      from: 'w1',
      to: 'tower',
      scope: 'M1',
      action: 'complete',
    });
    expect(notification?.body).toContain('- src/engine/report.html');
    expect(notification?.body).toContain('Approval authorizes the entire current mission tip presented for acceptance');
    expect(notification?.body).toContain('Additional committed files included in this approval: 0.');
    expect(notification?.body).toContain(report);
    const completed = (await store.load()).missions[0]!;
    expect(completed.completionTip).toBe(await git(repo, 'rev-parse', mission.branch));
    expect(completed.keyArtifacts).toEqual(['src/engine/report.html']);
  });

  it('completes a zero-diff survey with survey-summary', async () => {
    const { store } = await setupCompletable('survey');

    const result = await run(ix.createInstance(TowerCompleteOp), { report: 'survey findings' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('survey-summary notification:');
    const messages = await store.readInbox('tower', 20);
    expect(messages.find((item) => item.subject === 'survey-summary')).toMatchObject({
      body: 'survey findings',
      scope: 'M1',
      action: 'complete',
    });
  });

  it('rejects the tower and reviewers without writing a completion notification', async () => {
    const { store } = await setupCompletable();
    currentAgentId = 'main';
    const towerResult = await run(ix.createInstance(TowerCompleteOp), { report: 'not mine' });
    expect(towerResult.isError).toBe(true);
    expect(towerResult.output).toContain('only the worker');

    await store.registerAgent({
      name: 'r1',
      kind: 'reviewer',
      agentId: 'agent-r1',
      reviewTarget: 'feat/build-engine',
      reviewMissionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    currentAgentId = 'agent-r1';
    const reviewerResult = await run(ix.createInstance(TowerCompleteOp), { report: 'not mine either' });
    expect(reviewerResult.isError).toBe(true);
    expect(reviewerResult.output).toContain('only the worker');
    expect((await store.readInbox('tower', 20)).some((item) => item.action === 'complete')).toBe(false);
  });

  it('fails unread completion checks before writing a notification', async () => {
    const { store } = await setupCompletable();
    await store.send('tower', { to: 'w1', subject: 'requirement change', body: 'read me' });

    const result = await run(ix.createInstance(TowerCompleteOp), { report: 'premature completion' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('unread inbox message');
    expect((await store.load()).missions[0]?.status).toBe('active');
    expect((await store.readInbox('tower', 20)).some((item) => item.action === 'complete')).toBe(false);
  });

  it('refuses to complete while blockers remain', async () => {
    const { store } = await setupCompletable();
    await store.updateMission('tower', 'M1', { blocker: 'still blocked' });

    const result = await run(ix.createInstance(TowerCompleteOp), { report: 'blocked completion' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('blocker(s) remain');
    expect((await store.load()).missions[0]?.status).toBe('blocked');
    expect((await store.readInbox('tower', 20)).some((item) => item.action === 'complete')).toBe(false);
  });

  it('rechecks unread messages before creating a different notification for a completed mission', async () => {
    const { store } = await setupCompletable();
    const first = await run(ix.createInstance(TowerCompleteOp), { report: 'original report' });
    expect(first.isError).toBeFalsy();
    await store.send('tower', { to: 'w1', subject: 'late requirement change', body: 'read before new report' });

    const result = await run(ix.createInstance(TowerCompleteOp), { report: 'different report' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('unread inbox message');
    expect((await store.load()).missions[0]?.status).toBe('completed');
    const messages = await store.readInbox('tower', 20);
    expect(messages.filter((item) => item.action === 'complete')).toHaveLength(1);
    expect(messages.find((item) => item.action === 'complete')?.body).toBe('original report');
  });

  it('rejects a non-zero survey branch during completion without a summary', async () => {
    const { store, mission } = await setupCompletable('survey');
    await commitFile(
      join(repo, '.tower/worktrees', mission.worktree),
      'src/engine/notes.ts',
      'not allowed\n',
      'survey edit',
    );

    const result = await run(ix.createInstance(TowerCompleteOp), { report: 'survey with edits' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('read-only survey');
    expect((await store.load()).missions[0]?.status).toBe('active');
    expect((await store.readInbox('tower', 20)).some((item) => item.action === 'complete')).toBe(false);
  });

  it('reports persisted completion on notification failure and reuses the message on retry', async () => {
    const { store } = await setupCompletable();
    const failure = vi
      .spyOn(TowerStore.prototype, 'appendLog')
      .mockImplementationOnce(async () => {})
      .mockRejectedValueOnce(new Error('forced notification write failure'));
    try {
      const first = await run(ix.createInstance(TowerCompleteOp), { report: 'retry report' });

      expect(first.isError).toBe(true);
      expect(first.output).toContain('mission M1 persisted as completed');
      expect(first.output).toContain('activity log error');
      expect(first.output).toContain('forced notification write failure');
      const before = await store.readInbox('tower', 20);
      expect(before.filter((item) => item.action === 'complete')).toHaveLength(1);
      failure.mockRestore();

      const second = await run(ix.createInstance(TowerCompleteOp), { report: 'retry report' });

      expect(second.isError).toBeFalsy();
      expect(second.output).toContain('reused the stored message');
      const after = await store.readInbox('tower', 20);
      expect(after.filter((item) => item.action === 'complete')).toHaveLength(1);
      expect(after.find((item) => item.action === 'complete')?.file).toBe(
        before.find((item) => item.action === 'complete')?.file,
      );
    } finally {
      failure.mockRestore();
    }
  });
});

describe('TowerReviewOp', () => {
  async function setupReviewableBranch(options: { readonly withOwner?: boolean } = {}) {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    await git(repo, 'branch', 'feat/build-engine');
    const store = new TowerStore(repo);
    if (options.withOwner !== false) {
      await store.registerAgent({
        name: 'w1',
        kind: 'worker',
        agentId: 'agent-w1',
        missionId: 'M1',
        spawnedAt: new Date().toISOString(),
      });
      await store.updateMission('tower', 'M1', { status: 'active', owner: 'w1' }, { silent: true });
    }
    await store.registerAgent({
      name: 'r1',
      kind: 'reviewer',
      agentId: 'agent-r1',
      reviewTarget: 'feat/build-engine',
      reviewMissionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    currentAgentId = 'agent-r1';
    return store;
  }

  async function setupArtifactMission(): Promise<TowerStore> {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Artifact engine', scope: ['src/engine/**'], kind: 'artifact' }],
    });
    await git(repo, 'checkout', '-b', 'feat/artifact-engine');
    await commitFile(repo, 'src/engine/report.html', '<h1>Engine report</h1>\n', 'render report');
    await git(repo, 'checkout', 'main');
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.complete('w1', 'Key artifact: src/engine/report.html', ['src/engine/report.html']);
    return store;
  }

  it('routes a non-clean verdict at the owning worker with the review file', async () => {
    const store = await setupReviewableBranch();

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'p1-2items',
      merge: 'hold',
      findings: 'broken error handling',
      decision: 'needs rework',
    });

    expect(result.isError).toBeFalsy();
    const review = await store.latestReview('feat/build-engine');
    expect(review).toBeDefined();
    expect(result.output).toContain(`review submitted: ${review!.file}`);
    expect(result.output).toContain('notified: w1, tower');
    expect(result.output).toContain('the author must fix and re-review');
    expect(result.output).not.toContain('Agent(resume=');
    expect(result.output).not.toContain('TowerSend');
    expect(result.output).not.toContain('is merge-ready');
  });

  it('reports a clean verdict as merge-ready for TowerMerge', async () => {
    await setupReviewableBranch();

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'looks good',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('next: feat/build-engine is merge-ready');
    expect(result.output).toContain('tower.merge');
    expect(result.output).toContain('notified: tower');
    expect(result.output).not.toContain('resume w1');
  });

  it('refuses a clean review while the reviewer still has background tasks running', async () => {
    const store = await setupReviewableBranch();
    let testStatus = 'running';
    ix.stub(IAgentToolExecutorService, {
      handlers: () => [
        backgroundProcessHandler('task-test-04', 'pytest -k test_04', testStatus),
        { snapshot: () => ({ status: 'running', fields: {} }) },
      ],
    } as unknown as IAgentToolExecutorService);

    const refused = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'test_04 still running in background',
    });
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain('cannot submit a clean review');
    expect(refused.output).toContain('1 background task(s) are still running');
    expect(refused.output).toContain('task-test-04: pytest -k test_04');
    expect(await store.latestReview('feat/build-engine')).toBeUndefined();

    const earlyHold = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'p1-1items',
      merge: 'hold',
      findings: 'missing guard',
      decision: 'reporting defect without waiting',
    });
    expect(earlyHold.isError).toBeFalsy();

    testStatus = 'success';
    const accepted = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'test_04 exited 0',
    });
    expect(accepted.isError).toBeFalsy();
    expect(accepted.output).toContain('next: feat/build-engine is merge-ready');
  });

  it('refuses a merge-approved P2 review while reviewer background tasks are running and accepts after they finish', async () => {
    const store = await setupReviewableBranch();
    let testStatus = 'running';
    ix.stub(IAgentToolExecutorService, {
      handlers: () => [backgroundProcessHandler('task-test-p2', 'pnpm test', testStatus)],
    } as unknown as IAgentToolExecutorService);

    const refused = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'p2-1items',
      merge: 'merge',
      findings: 'minor naming nit',
      decision: 'merge once tests pass',
    });
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain('cannot submit a merge-approved review');
    expect(refused.output).toContain('1 background task(s) are still running');
    expect(await store.latestReview('feat/build-engine')).toBeUndefined();

    const nonMerge = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'p2-1items',
      merge: 'fix-then-merge',
      findings: 'minor naming nit',
      decision: 'report while tests run without merge verdict',
    });
    expect(nonMerge.isError).toBeFalsy();

    testStatus = 'success';
    const accepted = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'p2-1items',
      merge: 'merge',
      findings: 'minor naming nit',
      decision: 'tests exited 0',
    });
    expect(accepted.isError).toBeFalsy();
  });

  it('checks an explicit reviewed_tip against the target tip at submission', async () => {
    const store = await setupReviewableBranch();
    const tip = await git(repo, 'rev-parse', 'feat/build-engine');
    const base = {
      target: 'feat/build-engine',
      status: 'clean' as const,
      merge: 'merge' as const,
      findings: 'none',
      decision: 'ok',
    };

    const stale = await run(ix.createInstance(TowerReviewOp), {
      ...base,
      reviewed_tip: '0'.repeat(40),
    });
    expect(stale.isError).toBe(true);
    expect(stale.output).toContain('advanced since this review started');

    const accepted = await run(ix.createInstance(TowerReviewOp), {
      ...base,
      reviewed_tip: tip,
    });
    expect(accepted.isError).toBeFalsy();
    expect((await store.latestReview('feat/build-engine'))?.reviewedCommit).toBe(tip);
  });

  it('distinguishes advisory artifact review from tower-recorded human acceptance', async () => {
    const store = await setupArtifactMission();
    await store.registerAgent({
      name: 'r1',
      kind: 'reviewer',
      agentId: 'agent-r1',
      reviewTarget: 'feat/artifact-engine',
      reviewMissionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    currentAgentId = 'agent-r1';

    const advisory = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/artifact-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'advisory review only',
    });
    expect(advisory.output).toContain('still waiting for mission-matching artifact acceptance');
    expect(advisory.output).not.toContain('is merge-ready —');

    liveAgentTaskIds.push('agent-w-busy');
    currentAgentId = 'main';
    const accepted = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/artifact-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'the user explicitly approved the entire committed tip',
      acceptance_tip: await git(repo, 'rev-parse', 'feat/artifact-engine'),
    });
    expect(accepted.isError).toBeFalsy();
    expect(accepted.output).toContain('artifact acceptance for feat/artifact-engine');
    expect(accepted.output).toContain('recorded on the exact tip');
  });

  it('records artifact acceptance in auto permission mode', async () => {
    const store = await setupArtifactMission();
    currentAgentId = 'main';
    currentPermissionMode = 'auto';
    const tip = await git(repo, 'rev-parse', 'feat/artifact-engine');

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/artifact-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'auto mode presents the artifacts and records acceptance',
      acceptance_tip: tip,
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('artifact acceptance for feat/artifact-engine');
    expect(result.output).toContain('recorded on the exact tip');
    expect(await store.latestReview('feat/artifact-engine')).toBeDefined();
  });

  it('records artifact acceptance in a noninteractive run when the user asked for the merge', async () => {
    const store = await setupArtifactMission();
    currentAgentId = 'main';
    nonInteractive = true;
    const tip = await git(repo, 'rev-parse', 'feat/artifact-engine');

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/artifact-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'the user asked for the merge in the objective',
      acceptance_tip: tip,
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('artifact acceptance for feat/artifact-engine');
    expect(result.output).toContain('recorded on the exact tip');
    expect(await store.latestReview('feat/artifact-engine')).toBeDefined();
  });

  it('still records rework feedback in auto permission mode', async () => {
    const store = await setupArtifactMission();
    currentAgentId = 'main';
    currentPermissionMode = 'auto';

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/artifact-engine',
      status: 'p1-1items',
      merge: 'hold',
      findings: 'missing data source',
      decision: 'needs rework',
    });

    expect(result.isError).toBeFalsy();
    expect(await store.latestReview('feat/artifact-engine')).toBeDefined();
  });

  it('preserves the review and recovers without a new round or duplicate after review.write log failure', async () => {
    const store = await setupReviewableBranch();
    const failure = vi
      .spyOn(TowerStore.prototype, 'appendLog')
      .mockRejectedValueOnce(new Error('forced review.write activity log failure'));
    const input = {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'looks good',
    } as const;
    try {
      const first = await run(ix.createInstance(TowerReviewOp), input);

      expect(first.isError).toBe(true);
      expect(first.output).toContain('review submitted:');
      expect(first.output).toContain('activity log error');
      expect(first.output).toContain('was stored');
      expect(first.output).toContain('forced review.write activity log failure');
      const firstReview = await store.latestReview('feat/build-engine');
      expect(firstReview?.round).toBe(1);
      expect((await store.readInbox('tower', 20)).filter((item) => item.action === 'review-result')).toHaveLength(1);
      failure.mockRestore();

      const second = await run(ix.createInstance(TowerReviewOp), input);

      expect(second.isError).toBeFalsy();
      const secondReview = await store.latestReview('feat/build-engine');
      expect(secondReview?.round).toBe(1);
      expect(secondReview?.file).toBe(firstReview?.file);
      expect(await store.reviewsFor('feat/build-engine')).toHaveLength(1);
      expect((await store.readInbox('tower', 20)).filter((item) => item.action === 'review-result')).toHaveLength(1);
    } finally {
      failure.mockRestore();
    }
  });

  it('recovers an inbox.send log failure without a new review round or duplicate message', async () => {
    const store = await setupReviewableBranch();
    const failure = vi
      .spyOn(TowerStore.prototype, 'appendLog')
      .mockImplementationOnce(async () => {})
      .mockRejectedValueOnce(new Error('forced inbox.send activity log failure'));
    const input = {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'looks good',
    } as const;
    try {
      const first = await run(ix.createInstance(TowerReviewOp), input);

      expect(first.isError).toBe(true);
      expect(first.output).toContain('activity log error');
      expect(first.output).toContain('inbox.send activity log failed');
      const firstReview = await store.latestReview('feat/build-engine');
      expect(firstReview?.round).toBe(1);
      expect((await store.readInbox('tower', 20)).filter((item) => item.action === 'review-result')).toHaveLength(1);
      failure.mockRestore();

      const second = await run(ix.createInstance(TowerReviewOp), input);

      expect(second.isError).toBeFalsy();
      expect((await store.latestReview('feat/build-engine'))?.file).toBe(firstReview?.file);
      expect(await store.reviewsFor('feat/build-engine')).toHaveLength(1);
      expect((await store.readInbox('tower', 20)).filter((item) => item.action === 'review-result')).toHaveLength(1);
    } finally {
      failure.mockRestore();
    }
  });

  it('does not call a clean hold review merge-ready', async () => {
    await setupReviewableBranch();

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'hold',
      findings: 'none',
      decision: 'wait for coordination',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).not.toContain('merge-ready');
    expect(result.output).toContain('blocked by the latest review\'s "hold" verdict');
    expect(result.output).toContain('merge gate rejects it');
  });

  it('does not call a clean fix-then-merge review merge-ready', async () => {
    await setupReviewableBranch();

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'fix-then-merge',
      findings: 'none',
      decision: 'approval only after fixes',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).not.toContain('merge-ready');
    expect(result.output).toContain('"fix-then-merge" is not approval');
    expect(result.output).toContain('merge gate requires a clean review with merge verdict "merge"');
  });

  it('routes a non-clean verdict through the tower when no worker owns the branch', async () => {
    await setupReviewableBranch({ withOwner: false });

    const result = await run(ix.createInstance(TowerReviewOp), {
      target: 'feat/build-engine',
      status: 'p2-1items',
      merge: 'fix-then-merge',
      findings: 'minor cleanup',
      decision: 'rework needed',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('notified: tower');
    expect(result.output).toContain('the author must fix and re-review');
    expect(result.output).not.toContain('Agent(resume=');
  });
});

describe('TowerMergeOp', () => {
  async function setupMergeableBranch() {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    await git(repo, 'checkout', '-b', 'feat/build-engine');
    await commitFile(repo, 'src/engine/engine.ts', 'export const engine = 1;\n', 'engine work');
    await git(repo, 'checkout', 'main');
    const store = new TowerStore(repo);
    await store.updateMission('tower', 'M1', { status: 'completed' }, { silent: true });
    await store.submitReview('tower', {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'ok',
    });
    return store;
  }

  it('refuses a merge fast while another merge holds the base checkout lease', async () => {
    const store = await setupMergeableBranch();
    ix.stub(IAgentTowerService, {
      get isActive() {
        return true;
      },
      withBranchLease: async <T>(branch: string, execute: () => Promise<T>) => {
        if (branch === 'main') {
          throw new TowerProtocolError(
            'branch "main" is leased by another tower merge/rebase — not waiting; retry after that operation finishes',
          );
        }
        return execute();
      },
    } as unknown as IAgentTowerService);

    const result = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/build-engine' });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('branch "main" is leased by another tower merge/rebase');
    expect((await store.load()).missions[0]?.status).toBe('completed');
  });

  it('points at TowerTeardown when the merge closes the last open mission', async () => {
    await setupMergeableBranch();

    const result = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/build-engine' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('merged feat/build-engine');
    expect(result.output).toContain('ready for tower.teardown()');
    expect(result.output).not.toContain('Continue with the remaining missions');
  });

  it('points at the remaining missions while others are still open', async () => {
    await setupMergeableBranch();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build UI', scope: ['src/ui/**'] }],
    });

    const result = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/build-engine' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('Continue with the remaining missions in Dependency Flow order');
    expect(result.output).not.toContain('ready for tower.teardown()');
  });

  it('waits for artifact acceptance and reacceptance before reporting a real merge', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Artifact engine', scope: ['src/engine/**'], kind: 'artifact' }],
    });
    await git(repo, 'checkout', '-b', 'feat/artifact-engine');
    await commitFile(repo, 'src/engine/report.html', '<h1>Engine report</h1>\n', 'render report');
    await git(repo, 'checkout', 'main');
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await store.complete('w1', 'Key artifact: src/engine/report.html', [
      'src/engine/report.html',
    ]);
    const baseTip = await git(repo, 'rev-parse', 'HEAD');

    const waiting = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/artifact-engine' });
    expect(waiting.isError).toBe(true);
    expect(waiting.output).toContain('waiting for artifact acceptance');
    expect(await git(repo, 'rev-parse', 'HEAD')).toBe(baseTip);

    await store.submitReview('tower', {
      target: 'feat/artifact-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'user approved the initial artifact paths',
      acceptanceTip: await git(repo, 'rev-parse', 'feat/artifact-engine'),
    });
    await git(repo, 'checkout', 'feat/artifact-engine');
    await commitFile(repo, 'src/engine/data.csv', 'name,value\na,1\n', 'add report data');
    await git(repo, 'checkout', 'main');

    const moved = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/artifact-engine' });
    expect(moved.isError).toBe(true);
    expect(moved.output).toContain('fresh artifact acceptance');
    expect(moved.output).toContain('rebase never waives artifact acceptance');

    const freshAcceptance = {
      target: 'feat/artifact-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'user approved the entire current tip',
      acceptanceTip: await git(repo, 'rev-parse', 'feat/artifact-engine'),
    } as const;
    await expect(store.submitReview('tower', freshAcceptance)).rejects.toThrow(
      /latest acceptance-request/,
    );
    await store.complete('w1', 'Updated key artifact: src/engine/report.html', [
      'src/engine/report.html',
    ]);
    await store.submitReview('tower', freshAcceptance);
    const merged = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/artifact-engine' });

    expect(merged.isError).toBeFalsy();
    expect(merged.output).toContain('merged feat/artifact-engine (merge commit');
    expect(merged.output).toContain('full commit:');
    expect(merged.output).not.toContain('no git merge needed');
    expect(await readFile(join(repo, 'src/engine/report.html'), 'utf8')).toBe(
      '<h1>Engine report</h1>\n',
    );
    expect(await readFile(join(repo, 'src/engine/data.csv'), 'utf8')).toBe('name,value\na,1\n');
  });

  it('points at TowerTeardown when a survey noop-merge closes the last mission', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Survey engine', scope: ['src/engine/**'], kind: 'survey' }],
    });
    await git(repo, 'branch', 'feat/survey-engine');
    await new TowerStore(repo).updateMission(
      'tower',
      'M1',
      { status: 'completed' },
      { silent: true },
    );

    const result = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/survey-engine' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('read-only survey');
    expect(result.output).toContain('ready for tower.teardown()');
  });
});

describe('TowerRebaseOp', () => {
  async function setupRebasableMission() {
    await initViaTool();
    const store = new TowerStore(repo);
    const [mission] = await store.plan([
      { title: 'Build engine', scope: ['src/engine/**'] },
    ]);
    const state = await store.load();
    await store.addWorktree(mission!.worktree, mission!.branch, state.base);
    const worktree = join(repo, '.tower/worktrees', mission!.worktree);
    await commitFile(worktree, 'src/engine/engine.ts', 'export const engine = 1;\n', 'engine work');
    return { store, mission: mission! };
  }

  it('rebases a stale branch and preserves review binding without changing merge approval', async () => {
    const { mission } = await setupRebasableMission();
    await commitFile(repo, 'docs/readme.md', 'docs\n', 'base moves on');

    const result = await run(ix.createInstance(TowerRebaseOp), { mission: mission.id });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain(`rebased mission ${mission.id}`);
    expect(result.output).toContain('keeps its approval through the clean-rebase waiver, including chained conflict-free rebases');
    expect(result.output).toContain('merge verdict "merge"');
  });

  it('reports up-to-date branches without touching them', async () => {
    const { mission } = await setupRebasableMission();

    const result = await run(ix.createInstance(TowerRebaseOp), { mission: mission.id });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('already up to date');
  });

  it('refuses while the worker is mid-turn', async () => {
    const { store, mission } = await setupRebasableMission();
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: mission.id,
      spawnedAt: new Date().toISOString(),
    });
    liveAgentTaskIds.push('agent-w1');
    await commitFile(repo, 'docs/readme.md', 'docs\n', 'base moves on');

    const result = await run(ix.createInstance(TowerRebaseOp), { mission: mission.id });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('mid-turn');
  });

  it('reports a conflicting rebase and marks the mission blocked', async () => {
    const { store, mission } = await setupRebasableMission();
    await commitFile(repo, 'src/engine/engine.ts', 'export const engine = 2;\n', 'base conflicts');

    const result = await run(ix.createInstance(TowerRebaseOp), { mission: mission.id });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('conflicted and was aborted');
    expect(result.output).toContain('src/engine/engine.ts');
    expect((await store.load()).missions[0]?.status).toBe('blocked');
  });
});

describe('tower state loss degradation', () => {
  async function destroyComms(): Promise<void> {
    await rm(join(repo, '.tower/comms'), { recursive: true, force: true });
  }

  it('reports state loss through tower.status and the summary without hard-failing, and keeps not-initialized for a fresh repo', async () => {
    towerActive = true;
    expect(await readStatus()).toEqual({ active: true, initialized: false, stateLost: false });

    await initViaTool();
    await destroyComms();

    expect(await readStatus()).toEqual({ active: true, initialized: false, stateLost: true });

    const summary = await readStatusSummary();
    expect(summary).toContain('Tower mode: ON');
    expect(summary).toContain('Tower state was lost');
    expect(summary).toContain('Report this history loss to the user');
  });

  it('TowerSend recovers a minimal state stamped recoveredAt and delivers normally', async () => {
    await initViaTool();
    await destroyComms();

    const result = await run(ix.createInstance(TowerSendOp), {
      to: 'all',
      subject: 'state check',
      body: 'x',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('message sent to all');
    const state = await new TowerStore(repo).load();
    expect(state.base).toBe('main');
    expect(state.recoveredAt).toBeTruthy();
    expect(state.missions).toEqual([]);
    expect(state.roster.agents).toEqual([]);
  });

  it('a worker whose roster entry was lost is re-registered as a placeholder and its report reaches the tower', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      spawnedAt: '2026-09-20T00:00:00.000Z',
    });
    await destroyComms();

    currentAgentId = 'agent-w1';
    const result = await run(ix.createInstance(TowerSendOp), {
      to: 'tower',
      subject: 'accident report',
      body: 'comms was deleted',
    });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('message sent to tower');
    expect(result.output).toContain('placeholder "agent-w1"');
    expect((await store.load()).roster.agents).toEqual([
      expect.objectContaining({ name: 'agent-w1', agentId: 'agent-w1', kind: 'worker' }),
    ]);

    currentAgentId = 'main';
    const inbox = await readInboxAndAck();
    expect(inbox.items.map((item) => item.subject)).toContain('accident report');
    expect(inbox.items.map((item) => item.from)).toContain('agent-w1');
  });

  it('TowerComplete degrades explicitly: the report reaches the tower and no mission is marked completed', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    await store.plan([{ title: 'Build engine', scope: ['src/engine/**'] }]);
    await store.registerAgent({
      name: 'w1',
      kind: 'worker',
      agentId: 'agent-w1',
      missionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    await destroyComms();

    currentAgentId = 'agent-w1';
    const result = await run(ix.createInstance(TowerCompleteOp), { report: 'done: implemented engine' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('no mission was marked completed');
    expect(result.output).toContain('completion-report-state-lost');
    expect((await store.load()).missions).toEqual([]);

    currentAgentId = 'main';
    const inbox = await readInboxAndAck();
    expect(inbox.items.map((item) => item.body)).toContain('done: implemented engine');

    currentAgentId = 'agent-w1';
    const retry = await run(ix.createInstance(TowerCompleteOp), { report: 'done: implemented engine' });
    expect(retry.output).toContain('reused the stored message');
  });

  it('TowerStatus and the status summary flag a recovered state with its recoveredAt marker', async () => {
    await initViaTool();
    await destroyComms();
    await run(ix.createInstance(TowerSendOp), { to: 'all', subject: 'trigger recovery', body: 'x' });

    const status = await readStatus();
    if (!status.initialized) throw new Error('expected initialized status');
    expect(status.recoveredAt).toBeTruthy();

    const summary = await readStatusSummary();
    expect(summary).toContain('⚠️ State recovered at');
    expect(summary).toContain('report this history loss to the user');
  });

  it('TowerMerge and TowerRebase fail with an explicit state-lost error instead of a not-initialized one', async () => {
    await initViaTool();
    await destroyComms();

    const merge = await run(ix.createInstance(TowerMergeOp), { branch: 'feat/x' });
    expect(merge.isError).toBe(true);
    expect(merge.output).toContain('tower state was lost');
    expect(merge.output).not.toContain('tower is not initialized');

    const rebase = await run(ix.createInstance(TowerRebaseOp), { mission: 'M1' });
    expect(rebase.isError).toBe(true);
    expect(rebase.output).toContain('tower state was lost');
    expect(rebase.output).not.toContain('tower is not initialized');

    expect(await new TowerStore(repo).isInitialized()).toBe(false);
  });
});

describe('tool registration', () => {
  it('exposes only TowerExec as a model-facing tower tool', () => {
    expect(TOWER_TOOL_CONTRIBUTIONS.map((contribution) => contribution.name)).toEqual([
      'TowerExec',
    ]);
  });

  it('rejects orchestration ops at execution time for non-main agents', async () => {
    currentAgentId = 'agent-w1';
    const cases: readonly (readonly [AgentCoreTool<never>, unknown])[] = [
      [ix.createInstance(TowerInitOp), {}],
      [ix.createInstance(TowerPlanOp), { missions: [{ title: 'M1', scope: ['src/**'] }] }],
      [ix.createInstance(TowerMergeOp), { branch: 'tower/x' }],
      [ix.createInstance(TowerRebaseOp), { mission: 'M1' }],
      [ix.createInstance(TowerTeardownOp), {}],
    ];
    for (const [op, args] of cases) {
      const result = await run(op, args as never);
      expect(result.isError).toBe(true);
      expect(result.output).toBe('Tower orchestration tools are only supported by the main agent.');
    }
    expect(towerActive).toBe(false);
    expect((await stat(join(repo, '.tower')).catch(() => undefined))).toBeUndefined();
  });
});

describe('handover ops and review gates', () => {
  async function setupBuildBranch(): Promise<TowerStore> {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    await git(repo, 'checkout', '-b', 'feat/build-engine');
    await commitFile(repo, 'src/engine/engine.ts', 'export const engine = 1;\n', 'engine work');
    await git(repo, 'checkout', 'main');
    const store = new TowerStore(repo);
    await store.updateMission('tower', 'M1', { status: 'completed' }, { silent: true });
    return store;
  }

  async function addReviewer(store: TowerStore, name: string, branch: string): Promise<void> {
    await store.registerAgent({
      name,
      kind: 'reviewer',
      agentId: `agent-${name}`,
      reviewTarget: branch,
      spawnedAt: new Date().toISOString(),
    });
  }

  it('starts handover with default 8h, switches main to auto, writes HANDOVER.md, and restores permission on stop', async () => {
    const store = new TowerStore(repo);
    await initViaTool();
    currentPermissionMode = 'yolo';

    const started = await run(ix.createInstance(TowerHandoverStartOp), {
      vision: 'Make co-op combat readable',
      boundaries: 'No push or deploy',
      verifyCommands: ['pnpm run lint', 'pnpm run test'],
    });

    expect(started.isError).toBeFalsy();
    expect(currentPermissionMode).toBe('auto');
    const state = await store.load();
    expect(state.handover?.vision).toBe('Make co-op combat readable');
    expect(state.handover?.boundaries).toBe('No push or deploy');
    expect(state.handover?.permissionModeBefore).toBe('yolo');
    expect(state.handover?.verifyCommands).toEqual(['pnpm run lint', 'pnpm run test']);
    expect(Date.parse(state.handover!.deadlineAt) - Date.parse(state.handover!.startedAt)).toBe(8 * 3_600_000);
    expect(await readFile(join(repo, '.tower', 'HANDOVER.md'), 'utf8')).toContain('Make co-op combat readable');

    const duplicate = await run(ix.createInstance(TowerHandoverStartOp), { vision: 'Overwrite' });
    expect(duplicate.isError).toBe(true);
    expect(duplicate.output).toContain('already active');
    expect((await store.load()).handover?.vision).toBe('Make co-op combat readable');
    expect(currentPermissionMode).toBe('auto');

    const stopped = await run(ix.createInstance(TowerHandoverStopOp), { reason: 'converged' });
    expect(stopped.isError).toBeFalsy();
    expect(currentPermissionMode).toBe('yolo');
    expect((await store.load()).handover).toBeUndefined();
    expect(stopped.output).toContain('交接班报告（摘要）');
    expect(stopped.output).toContain('Do NOT repeat');
    expect(stopped.output).toContain('.tower/handover-reports/');
    expect(stopped.output).not.toContain('禁改路径红线（merge gate 强制）');
    const reportFile = await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8');
    expect(reportFile).toContain('代码生成');
    expect(reportFile).toContain('`pnpm run lint`');
    expect(reportFile).toContain('`pnpm run test`');
    expect(reportFile).toContain('主控主动调用 handover.stop 收工');
    const reportWarnings = dispatchedWarnings.filter((w) => w.code === 'tower.handover_report');
    expect(reportWarnings).toHaveLength(1);
    expect(reportWarnings[0]!.message).toContain('交接班报告（摘要）');
    expect(reportWarnings[0]!.message).toContain('.tower/handover-reports/');
    expect(reportWarnings[0]!.message).not.toContain('`pnpm run test`');
  });

  it('refuses handover start when tower mode is not active without touching permission', async () => {
    const store = new TowerStore(repo);
    await initViaTool();
    currentPermissionMode = 'manual';
    towerActive = false;
    const noTower = await run(ix.createInstance(TowerHandoverStartOp), { vision: 'Vision' });
    expect(noTower.isError).toBe(true);
    expect(noTower.output).toContain('/tower on');
    expect(currentPermissionMode).toBe('manual');
    expect((await store.load()).handover).toBeUndefined();
  });

  it('supports scheduling a future handover without switching permission now, rejects past startAt, and cancels via stop', async () => {
    const store = await setupBuildBranch();
    currentPermissionMode = 'yolo';
    towerActive = true;

    const past = await run(ix.createInstance(TowerHandoverStartOp), {
      vision: 'Too late start',
      startAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(past.isError).toBe(true);
    expect(past.output).toContain('startAt must be a future ISO 8601 timestamp');
    expect((await store.load()).scheduledHandover).toBeUndefined();

    const startAt = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await run(ix.createInstance(TowerHandoverStartOp), {
      vision: 'Run after late-night 429 peak subsides',
      deliveryLevel: 'commercial',
      startAt,
      hours: 4,
    });
    expect(scheduled.isError).toBeFalsy();
    expect(scheduled.output).toContain('Handover is SCHEDULED (not started yet)');
    expect(currentPermissionMode).toBe('yolo');
    const state = (await store.load());
    expect(state.handover).toBeUndefined();
    expect(state.scheduledHandover?.startAt).toBe(startAt);
    expect(state.scheduledHandover?.hours).toBe(4);
    expect(state.scheduledHandover?.deliveryLevel).toBe('commercial');
    expect(state.scheduledHandover?.permissionModeBefore).toBe('yolo');
    expect(await readFile(join(repo, '.tower', 'HANDOVER.md'), 'utf8').catch(() => '')).toBe('');
    expect(dispatchedWarnings.some((w) => w.code === 'tower.handover_scheduled')).toBe(true);

    const cancelled = await run(ix.createInstance(TowerHandoverStopOp), { reason: '改主意了' });
    expect(cancelled.isError).toBeFalsy();
    expect(cancelled.output).toContain('Scheduled handover');
    expect((await store.load()).scheduledHandover).toBeUndefined();
    expect(currentPermissionMode).toBe('yolo');
    expect(dispatchedWarnings.some((w) => w.code === 'tower.handover_schedule_cancelled')).toBe(true);
  });

  it('records inherited live board at handover start and splits inherited vs new missions in the exit report', async () => {
    const store = await setupBuildBranch();
    await store.registerAgent({
      name: 'w-engine',
      kind: 'worker',
      agentId: 'agent-w-engine',
      missionId: 'M1',
      spawnedAt: new Date().toISOString(),
    });
    currentPermissionMode = 'yolo';

    const started = await run(ix.createInstance(TowerHandoverStartOp), {
      vision: 'Continue co-op engine work and converge in-flight branches',
      boundaries: 'Never push',
    });

    expect(started.isError).toBeFalsy();
    expect(started.output).toContain('1 open mission(s) inherited');
    expect(started.output).toContain('Take over the live board FIRST');

    const activeState = await store.load();
    expect(activeState.handover?.inheritedMissionIds).toEqual(['M1']);
    expect(activeState.handover?.preexistingMissionIds).toEqual(['M1']);
    const journal = await readFile(join(repo, '.tower', 'HANDOVER.md'), 'utf8');
    expect(journal).toContain('## Inherited Live Board');
    expect(journal).toContain('M1 [completed/build] Build engine');
    expect(journal).toContain('w-engine (worker) mission M1');
    expect(journal).toContain('## Final Handoff Summary');
    expect(journal).toContain('### 交付结论');

    const planned = await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Follow-up handover bet', scope: ['src/ui/**'] }],
    });
    expect(planned.isError).toBeFalsy();

    const stopped = await run(ix.createInstance(TowerHandoverStopOp), { reason: 'shift done' });
    expect(stopped.isError).toBeFalsy();
    const stopOutput = typeof stopped.output === 'string' ? stopped.output : JSON.stringify(stopped.output);
    expect(stopOutput).toContain('交接班报告（摘要）');
    const reportText = await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8');
    expect(stopOutput).toContain('.tower/handover-reports/');
    const createdHeaderIdx = reportText.indexOf('交接期间新建的 mission（共 1 个');
    const inheritedHeaderIdx = reportText.indexOf('接班时未完结的遗留 mission（共 1 个');
    expect(createdHeaderIdx).toBeGreaterThan(0);
    expect(inheritedHeaderIdx).toBeGreaterThan(createdHeaderIdx);
    const newIdx = reportText.indexOf('`M2`', createdHeaderIdx);
    const inheritedIdx = reportText.indexOf('`M1`', inheritedHeaderIdx);
    expect(newIdx).toBeGreaterThan(createdHeaderIdx);
    expect(newIdx).toBeLessThan(inheritedHeaderIdx);
    expect(inheritedIdx).toBeGreaterThan(inheritedHeaderIdx);
    expect(currentPermissionMode).toBe('yolo');

    const mainStatus = await readStatus();
    expect(mainStatus.initialized && mainStatus.lastHandover?.vision).toBe(
      'Continue co-op engine work and converge in-flight branches',
    );
    const workerStatus = await readTowerStatus({
      active: towerActive,
      cwd: repo,
      agentId: 'agent-w-engine',
      toolExecutor: statusToolExecutor(),
      concurrency: () => ix.get(ITowerRateLimitService).snapshot(),
    });
    expect(workerStatus.initialized && workerStatus.lastHandover).toBeUndefined();
  });

  it('does not switch permission to auto when handover prerequisites fail to load', async () => {
    currentPermissionMode = 'manual';
    towerActive = true;

    const result = await run(ix.createInstance(TowerHandoverStartOp), { vision: 'Uninitialized tower' });

    expect(result.isError).toBe(true);
    expect(currentPermissionMode).toBe('manual');
    expect(await stat(join(repo, '.tower', 'HANDOVER.md')).catch(() => undefined)).toBeUndefined();
    expect(dispatchedWarnings.some((w) => w.code === 'tower.handover_started')).toBe(false);
  });

  it('does not persist handover state when switching to Never Ask fails', async () => {
    const store = new TowerStore(repo);
    await initViaTool();
    currentPermissionMode = 'yolo';
    ix.stub(IAgentPermissionModeService, {
      get mode() {
        return currentPermissionMode;
      },
      setMode: () => {
        throw new Error('managed policy forbids auto');
      },
    } as unknown as IAgentPermissionModeService);

    const result = await run(ix.createInstance(TowerHandoverStartOp), { vision: 'Vision' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('cannot switch main permission mode');
    expect(currentPermissionMode).toBe('yolo');
    expect((await store.load()).handover).toBeUndefined();
  });

  it('leaves non-auto modes unchanged on stop and refuses non-main callers', async () => {
    await initViaTool();
    currentPermissionMode = 'manual';
    await run(ix.createInstance(TowerHandoverStartOp), { vision: 'Vision' });
    currentPermissionMode = 'yolo';

    const stopped = await run(ix.createInstance(TowerHandoverStopOp), {});
    expect(stopped.isError).toBeFalsy();
    expect(currentPermissionMode).toBe('yolo');

    currentAgentId = 'agent-w1';
    const startResult = await run(ix.createInstance(TowerHandoverStartOp), { vision: 'V' });
    const stopResult = await run(ix.createInstance(TowerHandoverStopOp), {});
    for (const result of [startResult, stopResult]) {
      expect(result.isError).toBe(true);
      expect(result.output).toBe('Tower orchestration tools are only supported by the main agent.');
    }
  });

  it('allows only merge-approved P2 notes on build missions in handover while normal tower stays strict', async () => {
    const store = await setupBuildBranch();
    const branch = 'feat/build-engine';

    await addReviewer(store, 'normal-rev', branch);
    await store.submitReview('normal-rev', {
      target: branch,
      status: 'p2-1items',
      merge: 'merge',
      findings: 'minor wording',
      decision: 'minor notes',
    });
    expect((await store.load()).missions[0]?.status).toBe('active');

    await store.updateMission('tower', 'M1', { status: 'completed' }, { silent: true });
    const now = Date.now();
    await store.startHandover({
      vision: 'Vision',
      boundaries: 'Bounds',
      directions: [],
      startedAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + 8 * 3_600_000).toISOString(),
      permissionModeBefore: 'auto',
    });

    await addReviewer(store, 'handover-p2-merge', branch);
    await store.submitReview('handover-p2-merge', {
      target: branch,
      status: 'p2-1items',
      merge: 'merge',
      findings: 'minor font note',
      decision: 'merge with notes',
    });
    let state = await store.load();
    expect(state.missions[0]?.status).toBe('completed');
    const passGate = await store.missionGate(state, state.missions[0]!);
    expect(passGate.ready).toBe(true);

    await addReviewer(store, 'handover-p2-hold', branch);
    await store.submitReview('handover-p2-hold', {
      target: branch,
      status: 'p2-1items',
      merge: 'fix-then-merge',
      findings: 'needs fix first',
      decision: 'fix then merge',
    });
    expect((await store.load()).missions[0]?.status).toBe('active');

    await store.updateMission('tower', 'M1', { status: 'completed' }, { silent: true });
    await addReviewer(store, 'handover-p1', branch);
    await store.submitReview('handover-p1', {
      target: branch,
      status: 'p1-1items',
      merge: 'merge',
      findings: 'contract broken',
      decision: 'must fix',
    });
    state = await store.load();
    expect(state.missions[0]?.status).toBe('active');
  });

  it('caps handover branch review rounds across fresh reviewer names while normal tower keeps per-reviewer rounds', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Normal review branch', scope: ['src/normal/**'] }],
    });
    await git(repo, 'checkout', '-b', 'feat/normal-review-branch');
    await commitFile(repo, 'src/normal/a.ts', 'export const a = 1;\n', 'a');
    await git(repo, 'checkout', 'main');
    const store = new TowerStore(repo);

    for (let i = 1; i <= 6; i += 1) {
      const name = `normal-reviewer-${String(i)}`;
      await addReviewer(store, name, 'feat/normal-review-branch');
      await store.submitReview(name, {
        target: 'feat/normal-review-branch',
        status: 'clean',
        merge: 'merge',
        findings: 'none',
        decision: 'ok',
      });
    }

    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Handover review branch', scope: ['src/handover/**'] }],
    });
    await git(repo, 'checkout', '-b', 'feat/handover-review-branch');
    await commitFile(repo, 'src/handover/b.ts', 'export const b = 2;\n', 'b');
    await git(repo, 'checkout', 'main');
    const now = Date.now();
    await store.startHandover({
      vision: 'Vision',
      boundaries: 'Bounds',
      directions: [],
      startedAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + 3_600_000).toISOString(),
      permissionModeBefore: 'auto',
    });

    for (let i = 1; i <= 5; i += 1) {
      const name = `handover-reviewer-${String(i)}`;
      await addReviewer(store, name, 'feat/handover-review-branch');
      await store.submitReview(name, {
        target: 'feat/handover-review-branch',
        status: 'clean',
        merge: 'merge',
        findings: 'none',
        decision: 'ok',
      });
    }
    await addReviewer(store, 'handover-reviewer-6', 'feat/handover-review-branch');
    await expect(
      store.submitReview('handover-reviewer-6', {
        target: 'feat/handover-review-branch',
        status: 'clean',
        merge: 'merge',
        findings: 'none',
        decision: 'ok',
      }),
    ).rejects.toThrow('handover review budget');
  });
});

describe('handover hard guardrails', () => {
  async function startViaOp(forbiddenScopes?: string[]) {
    await initViaTool();
    currentPermissionMode = 'yolo';
    const result = await run(ix.createInstance(TowerHandoverStartOp), {
      vision: 'Vision',
      boundaries: 'Bounds',
      ...(forbiddenScopes === undefined ? {} : { forbiddenScopes }),
      hours: 4,
    });
    expect(result.isError).toBeFalsy();
    return result;
  }

  it('locks handover against self-restart after agent stop until a human clears the lock', async () => {
    const store = new TowerStore(repo);
    await startViaOp();

    await run(ix.createInstance(TowerHandoverStopOp), { reason: 'agent finished early' });
    expect((await store.load()).handover).toBeUndefined();
    expect((await store.load()).handoverNeedsUserRestart).toBe(true);
    expect(currentPermissionMode).toBe('yolo');

    const selfRestart = await run(ix.createInstance(TowerHandoverStartOp), {
      vision: 'Rewrite charter and extend deadline',
      hours: 72,
    });
    expect(selfRestart.isError).toBe(true);
    expect(selfRestart.output).toContain('human');
    expect((await store.load()).handover).toBeUndefined();
    expect((await store.load()).handoverNeedsUserRestart).toBe(true);
    expect(currentPermissionMode).toBe('yolo');

    await store.stopHandover('human message', { byUser: true });
    expect((await store.load()).handoverNeedsUserRestart).toBeUndefined();

    const afterHuman = await run(ix.createInstance(TowerHandoverStartOp), { vision: 'Next run' });
    expect(afterHuman.isError).toBeFalsy();
    expect((await store.load()).handover?.vision).toBe('Next run');
  });

  it('blocks new mission planning in handover closing phase', async () => {
    await initViaTool();
    const store = new TowerStore(repo);
    const now = Date.now();
    await store.startHandover({
      vision: 'Vision',
      boundaries: 'Bounds',
      directions: [],
      startedAt: new Date(now - 3_600_000).toISOString(),
      deadlineAt: new Date(now - 1_000).toISOString(),
      permissionModeBefore: 'yolo',
    });

    const refused = await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Late mission', scope: ['src/**'] }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain('closing phase');
    expect((await store.load()).missions).toHaveLength(0);
  });

  it('rejects tower self-review on build in handover at write and gate while allowing normal tower self-review', async () => {
    await initViaTool();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build engine', scope: ['src/engine/**'] }],
    });
    await git(repo, 'checkout', '-b', 'feat/build-engine');
    await commitFile(repo, 'src/engine/engine.ts', 'export const engine = 1;\n', 'engine work');
    await git(repo, 'checkout', 'main');
    const store = new TowerStore(repo);
    await store.updateMission('tower', 'M1', { status: 'completed' }, { silent: true });

    await store.submitReview('tower', {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'pre-handover tower review',
    });

    const now = Date.now();
    await store.startHandover({
      vision: 'Vision',
      boundaries: 'Bounds',
      directions: [],
      startedAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + 3_600_000).toISOString(),
      permissionModeBefore: 'auto',
    });

    await expect(
      store.submitReview('tower', {
        target: 'feat/build-engine',
        status: 'clean',
        merge: 'merge',
        findings: 'none',
        decision: 'try self approve',
      }),
    ).rejects.toThrow('self-review');

    let state = await store.load();
    const gate = await store.missionGate(state, state.missions[0]!);
    expect(gate.ready).toBe(false);
    expect(gate.blocks.map((b) => b.reason)).toContain('review-not-approved');

    await addReviewerForTest(store, 'independent-rev', 'feat/build-engine');
    await store.submitReview('independent-rev', {
      target: 'feat/build-engine',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'independent review',
    });
    state = await store.load();
    expect((await store.missionGate(state, state.missions[0]!)).ready).toBe(true);
  });

  it('enforces charter forbiddenScopes at merge gate even if mission scope is widened, and persists them in charter and journal', async () => {
    const store = new TowerStore(repo);
    await startViaOp(['drizzle/**', 'src/db/**']);
    expect((await store.load()).handover?.forbiddenScopes).toEqual(['drizzle/**', 'src/db/**']);
    expect(await readFile(join(repo, '.tower', 'HANDOVER.md'), 'utf8')).toContain('src/db/**');

    await run(ix.createInstance(TowerPlanOp), {
      missions: [{ title: 'Build scoped feature', scope: ['src/engine/**'] }],
    });
    await git(repo, 'checkout', '-b', 'feat/build-scoped-feature');
    await commitFile(repo, 'src/engine/engine.ts', 'export const e = 1;\n', 'clean feature');
    await git(repo, 'checkout', 'main');
    await store.updateMission('tower', 'M1', { status: 'completed' }, { silent: true });
    await addReviewerForTest(store, 'rev-clean-base', 'feat/build-scoped-feature');
    await store.submitReview('rev-clean-base', {
      target: 'feat/build-scoped-feature',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'clean',
    });
    let state = await store.load();
    expect((await store.missionGate(state, state.missions[0]!)).ready).toBe(true);

    await git(repo, 'checkout', 'feat/build-scoped-feature');
    await commitFile(repo, 'src/db/schema.ts', 'export const t = 1;\n', 'forbidden db change');
    await git(repo, 'checkout', 'main');
    await addReviewerForTest(store, 'rev-clean-forbidden', 'feat/build-scoped-feature');
    await store.submitReview('rev-clean-forbidden', {
      target: 'feat/build-scoped-feature',
      status: 'clean',
      merge: 'merge',
      findings: 'none',
      decision: 'clean at new tip',
    });
    await store.updateMission('tower', 'M1', { scope: ['src/**'] }, { silent: true });
    state = await store.load();
    expect(state.missions[0]!.scope).toEqual(['src/**']);
    const blocked = await store.missionGate(state, state.missions[0]!);
    expect(blocked.ready).toBe(false);
    expect(blocked.blocks.map((b) => b.reason)).toContain('out-of-scope');
    expect(blocked.blocks.some((b) => b.message.includes('forbiddenScopes'))).toBe(true);
  });

  async function addReviewerForTest(store: TowerStore, name: string, branch: string): Promise<void> {
    await store.registerAgent({
      name,
      kind: 'reviewer',
      agentId: `agent-${name}`,
      reviewTarget: branch,
      spawnedAt: new Date().toISOString(),
    });
  }

  it('forbids dropping acceptance tasks during handover while allowing ordinary task drops and whole abandon', async () => {
    await startViaOp();
    await run(ix.createInstance(TowerPlanOp), {
      missions: [
        {
          title: 'Build acceptance tasks',
          scope: ['src/**'],
          tasks: ['ordinary polish', { text: 'acceptance: feature test passes', acceptance: true }],
        },
      ],
    });
    const store = new TowerStore(repo);

    await expect(
      store.updateMission('tower', 'M1', {
        taskDrop: { text: 'acceptance: feature test', reason: 'skip it' },
      }),
    ).rejects.toThrow('acceptance task');
    const unchanged = (await store.load()).missions[0]!;
    expect(unchanged.tasks.find((t) => t.acceptance === true)?.dropped).toBeUndefined();

    const droppedOrdinary = await store.updateMission('tower', 'M1', {
      taskDrop: { text: 'ordinary polish', reason: 'not needed this round' },
    });
    expect(droppedOrdinary.tasks.find((t) => t.text === 'ordinary polish')?.dropped).toBe(true);

    const abandoned = await store.updateMission('tower', 'M1', { status: 'abandoned' });
    expect(abandoned.status).toBe('abandoned');

    await store.stopHandover('human reset', { byUser: true });
    await run(ix.createInstance(TowerPlanOp), {
      missions: [
        {
          title: 'Normal mode tasks',
          scope: ['docs/**'],
          tasks: [{ text: 'normal acceptance task', acceptance: true }],
        },
      ],
    });
    const normalDrop = await store.updateMission('tower', 'M2', {
      taskDrop: { text: 'normal acceptance task', reason: 'normal tower descope allowed outside handover' },
    });
    expect(normalDrop.tasks[0]?.dropped).toBe(true);
  });
});
