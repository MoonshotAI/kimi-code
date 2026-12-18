import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, type Writable } from 'node:stream';

import { call, reply, say, withUsage, write } from '@moonshot-ai/testkit/model';
import { verifyModelOnce, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { afterEach, describe, expect, test as base, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentShellCommandService } from '#/agent/shellCommand/shellCommand';
import { PermissionApprovalRequested } from '#/agent/toolApproval/toolApprovalService';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { TOOL_CALL_DISABLED_MESSAGE } from '#/features/btw/btw';
import { GoalUpdated } from '#/features/goal/goalOps';
import { IAgentGoalService } from '#/features/goal/goalService';
import { TowerStore } from '#/features/tower/protocol/index';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import { HostEnvironmentService } from '#/os/backends/node-local/hostEnvironmentService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { stubFlag } from '../../app/flag/stubs';
import {
  appService,
  createTestAgent,
  execEnvServices,
  type AgentTestContext,
  type TestAgentInput,
} from '../../harness/agent';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness/testkit';
import { createFakeProcessRunner } from '../../tools/fixtures/fake-exec';
import { waitForPrompt } from '../../agent/loop/stubs';

interface ConflictFixtures extends TestkitAgentFixtures {
  agent: AgentTestContext & { readonly workDir: string; readonly spawned: readonly string[] };
}

function initGitRepo(cwd: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd });
  execFileSync('git', ['config', 'user.email', 'conflict-test@example.com'], { cwd });
  execFileSync('git', ['config', 'user.name', 'Conflict Test'], { cwd });
  writeFileSync(join(cwd, 'README.md'), '# fixture\n');
  execFileSync('git', ['add', 'README.md'], { cwd });
  execFileSync('git', ['commit', '-m', 'initial'], { cwd });
}

function recordingShellRunner(spawned: string[]): IHostProcessService {
  return createFakeProcessRunner({
    spawn: (async (command: string, args?: readonly string[]) => {
      spawned.push([command, ...(args ?? [])].join(' '));
      return {
        _serviceBrand: undefined,
        stdin: { write: vi.fn(), end: vi.fn() } as unknown as Writable,
        stdout: Readable.from(['shell-ran']),
        stderr: Readable.from(['']),
        pid: 42,
        exitCode: 0,
        wait: () => Promise.resolve(0),
        kill: () => Promise.resolve(undefined),
        dispose: () => Promise.resolve(undefined),
      } as unknown as IHostProcess;
    }) as unknown as IHostProcessService['spawn'],
  });
}

function conflictFixtures(options: { readonly tower?: boolean } = {}) {
  const { agent: _baseAgent, ...fixtures } = testkitAgentFixtures();
  return {
    ...fixtures,
    agent: async ({ model }: ModelFixtures, use: (agent: ConflictFixtures['agent']) => Promise<void>) => {
      const workDir = mkdtempSync(join(tmpdir(), 'tool-runtime-conflicts-'));
      const spawned: string[] = [];
      const host = new HostEnvironmentService();
      await host.ready;
      const overrides: TestAgentInput[] = [
        appService(IHostEnvironment, host),
        execEnvServices({ processRunner: recordingShellRunner(spawned) }),
      ];
      if (options.tower) {
        initGitRepo(workDir);
        overrides.push(appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)));
      }
      const agent = Object.assign(createTestAgent({ cwd: workDir, model }, ...overrides), { workDir, spawned });
      try {
        agent.configure({
          modelCapabilities: {
            image_in: false,
            video_in: false,
            tool_use: true,
            thinking: false,
            maxContextSize: 1_000_000,
          },
        });
        await agent.open();
        await use(agent);
        verifyModelOnce(model);
      } finally {
        await agent.dispose();
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  };
}

function toolTextsAt(model: TestkitAgentFixtures['model'], requestIndex: number, lane = 'main'): string[] {
  return model
    .requests(lane)
    .at(requestIndex)!
    .view.messages.filter((message) => message.role === 'tool')
    .map((message) => message.text);
}

afterEach(() => {
  _setTowerFeatureAssembledForTests(undefined);
});

describe('tool admission vetoes x authorization bypass', () => {
  const test = base.extend<ConflictFixtures>(conflictFixtures());

  test('plan write guard rejects non-plan writes before approval while plan-file writes and ! shell commands skip approval', async ({ agent, model }) => {
    const approvals: PermissionApprovalRequested[] = [];
    agent.get(IEventBus).subscribe(PermissionApprovalRequested, (event) => approvals.push(event));
    agent.get(IAgentLoopService).update({ activeToolNames: ['Write', 'Bash'] });
    await agent.rpc.setPermission({ mode: 'manual' });
    await agent.rpc.enterPlan({});
    const plan = await agent.rpc.getPlan({});
    expect(plan?.path).toBeDefined();
    const planPath = plan!.path!;
    const forbiddenPath = join(agent.workDir, 'forbidden.txt');

    const shell = await agent.rpc.runShellCommand({ command: 'printf shell-command-no-approval' });
    expect(shell.isError).toBe(false);
    expect(approvals).toHaveLength(0);
    expect(agent.spawned.some((entry) => entry.includes('shell-command-no-approval'))).toBe(true);

    model.script(
      reply(
        write({ path: planPath, content: '# Plan\n- step 1' }, { id: 'call_plan_write' }),
        write({ path: forbiddenPath, content: 'forbidden' }, { id: 'call_forbidden_write' }),
      ),
      say('done'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'write plan and code' }] });
    await agent.untilTurnEnd();

    expect(approvals).toHaveLength(0);
    expect(readFileSync(planPath, 'utf8')).toContain('# Plan');
    expect(existsSync(forbiddenPath)).toBe(false);
    const texts = toolTextsAt(model, 1);
    expect(texts.some((text) => text.includes('Plan mode is active. You may only write to the current plan file'))).toBe(true);
  });

  test('goal budget-grace veto rejects a plan-file write that plan mode would otherwise skip approval for', async ({ agent, model }) => {
    const approvals: PermissionApprovalRequested[] = [];
    agent.get(IEventBus).subscribe(PermissionApprovalRequested, (event) => approvals.push(event));
    agent.get(IAgentLoopService).update({ activeToolNames: ['GetGoal', 'Write'] });
    await agent.rpc.setPermission({ mode: 'manual' });
    const goals = agent.get(IAgentGoalService);
    await agent.rpc.createGoal({ objective: 'finish the task' });
    await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 1 } }, 'model');
    await agent.rpc.enterPlan({});
    const plan = await agent.rpc.getPlan({});
    const planPath = plan!.path!;

    model.script(
      withUsage({ input: 50, output: 10 }, call('GetGoal', {}, { id: 'call_get_goal' })),
      write({ path: planPath, content: '# Plan after budget' }, { id: 'call_plan_after_budget' }),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'work on the goal' }] });
    await agent.untilTurnEnd();

    expect(approvals).toHaveLength(0);
    expect(model.requests('main')).toHaveLength(2);
    const historyText = JSON.stringify(agent.get(IAgentLoopService).history());
    expect(historyText).toContain('Goal budget exhausted; tool calls are rejected. Write your final message.');
    expect(existsSync(planPath)).toBe(false);
  });
});

describe('tower admission veto x ! shell-command final approval', () => {
  _setTowerFeatureAssembledForTests(true);
  const test = base.extend<ConflictFixtures>(conflictFixtures({ tower: true }));

  test('tower bash guard vetoes a ! shell command before authorization bypasses policy approval', async ({ agent }) => {
    await agent.rpc.setPermission({ mode: 'manual' });
    const sessionId = agent.get(ISessionContext).sessionId;
    await new TowerStore(agent.workDir).init(sessionId);
    const tower = agent.get(IAgentTowerService);
    const entered = await tower.enter();
    expect(entered.entered).toBe(true);

    const allowed = await agent.rpc.runShellCommand({ command: 'printf safe-shell' });
    expect(allowed.isError).toBe(false);

    const beforeDenied = agent.spawned.length;
    const denied = await agent.rpc.runShellCommand({ command: 'git reset --hard HEAD' });
    expect(denied.isError).toBe(true);
    expect(denied.stderr).toContain('tower');
    expect(agent.spawned.length).toBe(beforeDenied);
  });
});

describe('btw read-only veto x ! shell-command approval and writes', () => {
  const test = base.extend<ConflictFixtures>(conflictFixtures());

  test('btw side agent vetoes ! shell commands and Write before permitting', async ({ agent, model }) => {
    await agent.rpc.setPermission({ mode: 'manual' });
    const btwId = await agent.rpc.startBtw({});
    const handle = agent.get(IAgentLifecycleService).handleOf(btwId);
    expect(handle).toBeDefined();
    const shell = handle!.accessor.get(IAgentShellCommandService);
    const beforeShell = agent.spawned.length;
    const deniedShell = await shell.run({ command: 'printf btw-shell' });
    expect(deniedShell.isError).toBe(true);
    expect(agent.spawned.length).toBe(beforeShell);

    const btwLoop = handle!.accessor.get(IAgentLoopService);
    btwLoop.update({ activeToolNames: ['Write', 'Read'] });
    const target = join(agent.workDir, 'btw-forbidden.txt');
    model.lane('subagent').script(
      write({ path: target, content: 'nope' }, { id: 'call_btw_write' }),
      say('read-only answer'),
    );
    const prompt = btwLoop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'answer a side question by writing a file' }],
    });
    expect((await waitForPrompt(btwLoop, prompt.id, 'settled')).state).toBe('completed');
    expect(existsSync(target)).toBe(false);
    expect(toolTextsAt(model, 1, 'subagent').some((text) => text.includes(TOOL_CALL_DISABLED_MESSAGE))).toBe(true);
  });
});

describe('UpdateGoal stopTurn x ExitPlanMode rejection in the same batch', () => {
  const test = base.extend<ConflictFixtures>(conflictFixtures());

  test('ends the tool-calling turn when UpdateGoal completes and ExitPlanMode is rejected in the same step', async ({ agent, model }) => {
    const goalUpdates: GoalUpdated[] = [];
    agent.get(IEventBus).subscribe(GoalUpdated, (event) => goalUpdates.push(event));
    agent.get(IAgentLoopService).update({ activeToolNames: ['UpdateGoal', 'ExitPlanMode', 'Write'] });
    await agent.rpc.setPermission({ mode: 'manual' });
    await agent.rpc.createGoal({ objective: 'ship the plan' });
    await agent.rpc.enterPlan({});
    const plan = await agent.rpc.getPlan({});
    const planPath = plan!.path!;
    mkdirSync(dirname(planPath), { recursive: true });
    writeFileSync(planPath, '# Plan\n- inspect\n- execute');

    model.script(
      reply(
        call('UpdateGoal', { status: 'complete' }, { id: 'call_complete_goal' }),
        call('ExitPlanMode', {}, { id: 'call_exit_plan' }),
      ),
      say('goal summary'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'finish the goal and present the plan' }] });
    const approval = await agent.takeApprovalRequest();
    approval.respond({ decision: 'rejected', selectedLabel: 'Reject' });

    const firstTurn = await agent.untilTurnEnd();
    expect(firstTurn).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
    const secondTurn = await agent.untilTurnEnd();
    expect(secondTurn).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
    expect((await agent.rpc.getPlan({}))?.id).toBe(plan!.id);
    expect(agent.get(IAgentGoalService).getGoal().goal).toBeNull();
    expect(
      goalUpdates.some((event) => event.change?.kind === 'completion' && event.change.status === 'complete'),
    ).toBe(true);
    expect(model.requests('main')).toHaveLength(2);
    expect(
      toolTextsAt(model, 1).some((text) => text.includes('Plan rejected by user. Plan mode remains active.')),
    ).toBe(true);
  });
});
