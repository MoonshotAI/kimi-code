import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { call, say } from '@moonshot-ai/testkit/model';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { PermissionApprovalRequested } from '#/features/permission/agent/toolApproval/toolApprovalService';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { TowerStore, WORKTREES_DIR } from '#/features/tower/protocol/index';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import { TaskTerminatedNotice } from '#/features/task/agent/taskOps';
import type { AgentTaskInfo } from '#/features/task/agent/types';
import { createAgentAwaitingClose } from '#/session/agentLifecycle/createAwaitingClose';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { stubFlag } from '../../app/flag/stubs';
import {
  MOCK_PROVIDER,
  appService,
  permissionRulesServices,
  realHostServices,
  testkitAgentFixtures,
  type TestAgentContext,
  type TestkitAgentFixtures,
} from '../../harness';

const execFileAsync = promisify(execFile);
const DISABLED_BASH = 'Tool "Bash" is disabled by the active tool policy';
const DISABLED_WRITE = 'Tool "Write" is disabled by the active tool policy';
const DISABLED_EDIT = 'Tool "Edit" is disabled by the active tool policy';

type TowerRules = Parameters<typeof permissionRulesServices>[0];
const TOWER_ALLOW_RULES: TowerRules = [
  { decision: 'allow', pattern: 'TowerExec', scope: 'user' },
  { decision: 'allow', pattern: 'TowerSpawn', scope: 'user' },
];

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function runMainTool(
  agent: TestAgentContext,
  name: string,
  args: Record<string, unknown>,
  id: string,
): Promise<string> {
  const executor = agent.get(IAgentToolExecutorService);
  const handler = executor.executor.execute(
    { type: 'function', id, name, arguments: JSON.stringify(args) },
    { origin: 'loop', turnId: 1 },
  );
  try {
    const response = await handler.wait();
    return response.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  } finally {
    executor.release(handler.taskId);
  }
}

interface TowerSession {
  readonly agent: TestAgentContext;
  readonly model: TestkitAgentFixtures['model'];
  readonly repo: string;
  readonly store: TowerStore;
  readonly missionId: string;
  readonly worktree: string;
  readonly approvals: { readonly agentId: string; readonly toolName: string }[];
  readonly terminated: AgentTaskInfo[];
}

async function withTowerSession(
  context: TestContext,
  body: (session: TowerSession) => Promise<void>,
): Promise<void> {
  const repo = await mkdtemp(join(tmpdir(), 'tower-tool-policy-'));
  try {
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.email', 'tower-test@example.com'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.name', 'Tower Test'], { cwd: repo });
    await writeFile(join(repo, 'README.md'), '# fixture\n');
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });

    const fixtures = testkitAgentFixtures(
      appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
      permissionRulesServices(TOWER_ALLOW_RULES),
      await realHostServices(),
      { cwd: repo },
    );
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await agent.restorePersisted();
        await agent.get(IAgentLoopService).bindProfile({ profile: 'agent', model: MOCK_PROVIDER.model });
        await agent.rpc.setPermission({ mode: 'manual' });
        const tower = agent.get(IAgentTowerService);
        expect(await tower.enter()).toEqual({ entered: true });

        const store = new TowerStore(repo);
        await store.init(agent.get(ISessionContext).sessionId);
        const [mission] = await store.plan([{ title: 'Marker mission', scope: ['src/**'] }]);
        const state = await store.load();
        const planned = state.missions.find((m) => m.id === mission!.id)!;
        const worktree = store.abs(join(WORKTREES_DIR, planned.worktree));

        const approvals: { agentId: string; toolName: string }[] = [];
        const terminated: AgentTaskInfo[] = [];
        const bus = agent.get(IEventBus);
        const subApprovals = bus.subscribe(PermissionApprovalRequested, (event) => {
          approvals.push({ agentId: event.agentId, toolName: event.toolName });
        });
        const subTerminated = bus.subscribe(TaskTerminatedNotice, (event) => {
          terminated.push(event.info);
        });
        try {
          await body({
            agent,
            model,
            repo,
            store,
            missionId: planned.id,
            worktree,
            approvals,
            terminated,
          });
        } finally {
          subApprovals.dispose();
          subTerminated.dispose();
        }
      });
    });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

async function spawnWorker(session: TowerSession, name: string): Promise<string> {
  const output = await runMainTool(
    session.agent,
    'TowerExec',
    {
      code: `const r = await tower.spawn({ name: ${JSON.stringify(name)}, kind: 'worker', mission_id: ${JSON.stringify(session.missionId)} }); if (!r.detached) throw new Error(JSON.stringify(r)); console.log('detached=true');`,
    },
    `spawn-${name}`,
  );
  expect(output, output).toContain('detached=true');
  const state = await session.store.load();
  const entry = state.roster.agents.find((candidate) => candidate.name === name);
  expect(entry, 'worker registered in tower roster').toBeDefined();
  return entry!.agentId;
}

async function waitForWorkerDone(session: TowerSession, agentId: string): Promise<void> {
  await vi.waitFor(
    () => {
      expect(
        session.terminated.some(
          (info) => info.kind === 'agent' && info.agentId === agentId && info.status === 'completed',
        ),
        JSON.stringify(
          session.terminated.map((t) => ({ kind: t.kind, status: t.status, reason: t.stopReason })),
        ),
      ).toBe(true);
    },
    { timeout: 30_000, interval: 50 },
  );
}

describe('tower worker tool policy inheritance', () => {
  beforeAll(() => {
    _setTowerFeatureAssembledForTests(true);
  });

  afterAll(() => {
    _setTowerFeatureAssembledForTests(undefined);
  });

  it('blocks parent disallowedTools on spawned workers (tools hidden, calls refused, no approvals), even in a manual session, and survives rebuild', async (context) => {
    await withTowerSession(context, async (session) => {
      const { agent, model, worktree, approvals } = session;
      const loop = agent.get(IAgentLoopService);
      loop.update({ disallowedTools: ['Bash', 'Write', 'Edit'] });

      const parentBash = await runMainTool(
        agent,
        'Bash',
        { command: 'touch parent-denied.txt' },
        'parent-bash',
      );
      expect(parentBash).toContain(DISABLED_BASH);
      expect(await pathExists(join(session.repo, 'parent-denied.txt'))).toBe(false);

      const bashMarker = join(worktree, 'poc-bash-marker.txt');
      const writeMarker = join(worktree, 'poc-write-marker.txt');
      model.lane('subagent').script(
        call('Bash', { command: `touch ${JSON.stringify(bashMarker)}` }, { id: 'w-bash', invalid: true }),
        call('Write', { path: writeMarker, content: 'poc' }, { id: 'w-write', invalid: true }),
        call('Edit', { path: writeMarker, old_string: 'a', new_string: 'b' }, { id: 'w-edit', invalid: true }),
        say('worker finished'),
      );

      const workerAgentId = await spawnWorker(session, 'w1');
      const workerHandle = agent.get(IAgentLifecycleService).handleOf(workerAgentId)!;
      expect(workerHandle.accessor.get(IAgentPermissionModeService).mode).toBe('auto');
      expect(agent.get(IAgentPermissionModeService).mode).toBe('manual');

      await waitForWorkerDone(session, workerAgentId);

      const workerRequests = model.requests('subagent');
      expect(workerRequests.length).toBe(4);
      const offered = workerRequests[0]!.view.tools.map((tool) => tool.name);
      for (const name of ['Bash', 'Write', 'Edit']) {
        expect(offered, name).not.toContain(name);
      }
      for (const name of ['Read', 'Grep', 'TowerExec']) {
        expect(offered, name).toContain(name);
      }

      const toolResults = workerRequests.flatMap((request) => request.texts('tool')).join('\n');
      expect(toolResults).toContain(DISABLED_BASH);
      expect(toolResults).toContain(DISABLED_WRITE);
      expect(toolResults).toContain(DISABLED_EDIT);

      expect(await pathExists(bashMarker)).toBe(false);
      expect(await pathExists(writeMarker)).toBe(false);
      expect(await pathExists(join(session.repo, 'parent-denied.txt'))).toBe(false);

      expect(approvals.filter((a) => ['Bash', 'Write', 'Edit'].includes(a.toolName))).toEqual([]);
      expect(approvals.filter((a) => a.agentId === workerAgentId)).toEqual([]);

      const lifecycle = agent.get(IAgentLifecycleService);
      const meta = (await agent.get(ISessionMetadata).read()).agents?.[workerAgentId];
      await lifecycle.removeById!(workerAgentId);
      const rebuiltContext = await createAgentAwaitingClose(lifecycle, {
        agentId: workerAgentId,
        labels: meta?.labels,
      });
      const rebuilt = lifecycle.handleOf(workerAgentId)!;
      expect(rebuiltContext.agentId).toBe(workerAgentId);

      const rebuiltLoop = rebuilt.accessor.get(IAgentLoopService);
      const rebuiltPolicy = rebuilt.accessor.get(IAgentToolPolicyService);
      for (const name of ['Bash', 'Write', 'Edit']) {
        expect(rebuiltPolicy.isToolActive(name), name).toBe(false);
      }
      expect(rebuiltPolicy.isToolActive('Read')).toBe(true);
      expect(rebuiltPolicy.isToolActive('TowerExec')).toBe(true);
      expect(rebuiltLoop.data().disallowedTools).toEqual(
        expect.arrayContaining(['Bash', 'Write', 'Edit']),
      );
      const baselineNames = rebuiltLoop.baselineTools().map((tool) => tool.name);
      for (const name of ['Bash', 'Write', 'Edit']) {
        expect(baselineNames, name).not.toContain(name);
      }
      expect(baselineNames).toContain('Read');
    });
  }, 90_000);

  it('intersects a parent tools allowlist so workers only get the allowed non-protocol tools', async (context) => {
    await withTowerSession(context, async (session) => {
      const { agent, model, worktree } = session;
      agent.get(IAgentLoopService).update({
        activeToolNames: ['Read', 'Grep', 'Glob', 'TowerExec', 'TowerSpawn'],
      });

      const bashMarker = join(worktree, 'allowlist-bash.txt');
      const writeMarker = join(worktree, 'allowlist-write.txt');
      model.lane('subagent').script(
        call('Bash', { command: `touch ${JSON.stringify(bashMarker)}` }, { id: 'allow-bash', invalid: true }),
        call('Write', { path: writeMarker, content: 'x' }, { id: 'allow-write', invalid: true }),
        say('done'),
      );

      const workerAgentId = await spawnWorker(session, 'w-allow');
      await waitForWorkerDone(session, workerAgentId);

      const workerRequests = model.requests('subagent');
      expect(workerRequests.length).toBe(3);
      const offered = workerRequests[0]!.view.tools.map((tool) => tool.name);
      for (const name of ['Bash', 'Write', 'Edit']) {
        expect(offered, name).not.toContain(name);
      }
      for (const name of ['Read', 'Grep', 'Glob', 'TowerExec']) {
        expect(offered, name).toContain(name);
      }
      const toolResults = workerRequests.flatMap((r) => r.texts('tool')).join('\n');
      expect(toolResults).toContain(DISABLED_BASH);
      expect(toolResults).toContain(DISABLED_WRITE);
      expect(await pathExists(bashMarker)).toBe(false);
      expect(await pathExists(writeMarker)).toBe(false);
    });
  }, 90_000);

  it('keeps full worker tools and Bash execution when the parent has no tool restrictions', async (context) => {
    await withTowerSession(context, async (session) => {
      const { model, worktree } = session;
      const bashMarker = join(worktree, 'worker-bash-allowed.txt');
      model.lane('subagent').script(
        call('Bash', { command: `touch ${JSON.stringify(bashMarker)}` }, { id: 'free-bash' }),
        say('done'),
      );

      const workerAgentId = await spawnWorker(session, 'w-free');
      await waitForWorkerDone(session, workerAgentId);

      const workerRequests = model.requests('subagent');
      expect(workerRequests.length).toBe(2);
      const offered = workerRequests[0]!.view.tools.map((tool) => tool.name);
      for (const name of ['Bash', 'Write', 'Edit']) {
        expect(offered, name).toContain(name);
      }
      const toolResults = workerRequests.flatMap((r) => r.texts('tool')).join('\n');
      expect(toolResults).not.toContain(DISABLED_BASH);
      expect(await pathExists(bashMarker), toolResults).toBe(true);
    });
  }, 90_000);
});
