import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { dirname, join } from 'pathe';

import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IDraftReviewService } from '#/features/draftReview/draftReview';
import { IAgentPlanService, type PlanData } from '#/features/plan/plan';
import { bootstrapSeed } from '#/index';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IHostProcessService } from '#/os/interface/hostProcess';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ToolCall } from '#human/llm/message';

import { runWillBeginStepHooks, type StubLoop } from '../../agent/loop/stubs';
import { stubClientIdentity } from '../../app/bootstrap/stubs';
import {
  agentServices,
  appServices,
  createCommandRunner,
  createTestAgent,
  execEnvServices,
  renderSnapshot,
  type TestAgentContext,
} from '../../harness';
import { createFakeHostFs, createFakeProcessRunner } from '../../tools/fixtures/fake-exec';
import { draftReviewStub } from './stubs';

interface PlanFakes {
  readonly fs: IHostFileSystem;
  readonly runner: IHostProcessService;
}

function isolatedHomeServices(homeDir: string) {
  return appServices((reg) => {
    for (const [id, value] of bootstrapSeed({
      homeDir,
      cwd: process.cwd(),
      env: process.env,
      clientIdentity: stubClientIdentity,
    })) {
      reg.defineInstance(id, value);
    }
  });
}

function createPlanFakes(overrides: Partial<IHostFileSystem> = {}): PlanFakes {
  const fs = createFakeHostFs({
    mkdir: jest.fn().mockResolvedValue(undefined),
    readText: jest.fn().mockResolvedValue(''),
    ...overrides,
  });
  const runner = createFakeProcessRunner();
  return { fs, runner };
}

function createPlanCommandFakes(stdout: string): PlanFakes {
  return {
    fs: createPlanFakes().fs,
    runner: createCommandRunner(stdout),
  };
}

function createPlanFileFakes(
  files = new Map<string, string>(),
  overrides: Partial<IHostFileSystem> = {},
): {
  readonly files: Map<string, string>;
  readonly readText: ReturnType<typeof jest.fn>;
  readonly writeText: ReturnType<typeof jest.fn>;
  readonly fakes: PlanFakes;
} {
  const readText = jest.fn(async (path: string) => files.get(path) ?? '');
  const writeText = jest.fn(async (path: string, content: string) => {
    files.set(path, content);
  });
  return {
    files,
    readText,
    writeText,
    fakes: createPlanFakes({
      readText,
      writeText,
      ...overrides,
    }),
  };
}

describe('Plan service', () => {
  let activeFakes: PlanFakes;
  let context: IAgentContextMemoryService;
  let ctx: TestAgentContext;
  let permissionRules: IAgentPermissionRulesService;
  let plan: IAgentPlanService;
  let profile: IAgentProfileService;
  let tempDirs: string[];

  beforeEach(async () => {
    activeFakes = createPlanFakes();
    tempDirs = [];
    const home = await mkdtemp(join(tmpdir(), 'kimi-plan-home-'));
    tempDirs.push(home);
    ctx = createTestAgent(
      execEnvServices({
        hostFs: delegatingFs(),
        processRunner: delegatingRunner(),
      }),
      isolatedHomeServices(home),
      agentServices((reg) => {
        reg.defineInstance(IDraftReviewService, draftReviewStub());
      }),
    );
    context = ctx.get(IAgentContextMemoryService);
    permissionRules = ctx.get(IAgentPermissionRulesService);
    plan = ctx.get(IAgentPlanService);
    profile = ctx.get(IAgentProfileService);
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
      await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    }
  });

  function delegatingFs(): IHostFileSystem {
    return new Proxy(createPlanFakes().fs, {
      get(_target, prop, receiver) {
        const value = Reflect.get(activeFakes.fs, prop, receiver);
        return typeof value === 'function' ? value.bind(activeFakes.fs) : value;
      },
    }) as IHostFileSystem;
  }

  function delegatingRunner(): IHostProcessService {
    return new Proxy(createPlanFakes().runner, {
      get(_target, prop, receiver) {
        const value = Reflect.get(activeFakes.runner, prop, receiver);
        return typeof value === 'function' ? value.bind(activeFakes.runner) : value;
      },
    }) as IHostProcessService;
  }

  function useFakes(fakes: PlanFakes): void {
    activeFakes = fakes;
  }

  function useTools(tools: readonly string[]): void {
    profile.update({ activeToolNames: [...tools] });
    ctx.newEvents();
  }

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function planStatus(): Promise<PlanData> {
    return plan.status();
  }

  async function expectActivePlan(): Promise<NonNullable<PlanData>> {
    const status = await planStatus();
    if (status === null) throw new Error('expected active plan');
    return status;
  }

  async function expectActivePlanPath(): Promise<string> {
    const path = (await expectActivePlan()).path;
    if (path === null) throw new Error('expected active plan file');
    return path;
  }

  function expectedPlanPath(id: string): string {
    const session = ctx.get(ISessionContext);
    const agent = ctx.get(IAgentScopeContext);
    return join(session.sessionDir, 'agents', agent.agentId, 'plans', `${id}.md`);
  }

  async function expectPlanActive(active: boolean): Promise<void> {
    expect((await planStatus()) !== null).toBe(active);
  }

  describe('manual plan entry', () => {
    it('rejects entry when ExitPlanMode is unavailable', async () => {
      useTools([]);

      await expect(plan.enter()).rejects.toThrow('Plan mode requires the ExitPlanMode tool');
      await expectPlanActive(false);
    });

    it('keeps permission gating out of the PlanMode state object', () => {
      expect('beforeToolCall' in plan).toBe(false);
    });

    it('enters plan mode without starting a model turn and prepares the plan directory', async () => {
      const mkdir = jest.fn().mockResolvedValue(undefined);
      const writeText = jest.fn().mockResolvedValue(0);
      useFakes(createPlanFakes({ mkdir, writeText }));

      await ctx.rpc.enterPlan({});
      await delay(10);

      const status = await expectActivePlan();
      const expectedPath = expectedPlanPath(status.id);
      expect(status.path).toBe(expectedPath);
      expect(mkdir).toHaveBeenCalledWith(dirname(expectedPath), { recursive: true });
      expect(writeText).not.toHaveBeenCalled();
      expect(ctx.allEvents.some((event) => event.event === 'turn.started')).toBe(false);
      expect(ctx.llmCalls).toHaveLength(0);
    });

    it('derives the plan path from the agent homedir on enter and restore', async () => {
      useFakes(
        createPlanFakes({
          writeText: jest.fn(async (_path: string, _content: string): Promise<void> => {}),
        }),
      );
      await plan.enter('stable-plan');

      const livePath = await expectActivePlanPath();
      expect(livePath).toBe(expectedPlanPath('stable-plan'));

      const enterRecord = ctx.allEvents.find(
        (event) => event.type === '[wire]' && event.event === 'plan_mode.enter',
      );
      expect(enterRecord?.args).toEqual({
        agentId: 'main',
        id: 'stable-plan',
        time: expect.any(Number),
      });

      plan.exit();
      await ctx.dispatch({
        type: 'plan_mode.enter',
        id: 'stable-plan',
      });

      expect(await expectActivePlanPath()).toBe(livePath);
    });

    it('keeps plan mode off when the model calls EnterPlanMode', async () => {
      const { fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'yolo' });

      const enterPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_enter_plan',
        name: 'EnterPlanMode',
        arguments: '{}',
      };
      ctx.mockNextResponse({ type: 'text', text: 'I will enter plan mode.' }, enterPlanModeCall);
      ctx.mockNextResponse({ type: 'text', text: 'Turn on plan mode with Shift-Tab or /plan.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Plan first' }] });

      await ctx.untilTurnEnd();
      await delay(10);
      await expectPlanActive(false);
      expect(ctx.llmCalls).toHaveLength(2);
      expect(ctx.llmCalls[0]!.tools.map((tool) => tool.name)).not.toContain('EnterPlanMode');
      expect(toolResultText(ctx.llmCalls[1]!.history)).not.toContain('Plan mode is now active');
    });
  });

  describe('plan clear', () => {
    it('empties the current plan file without leaving plan mode', async () => {
      const { files, writeText, fakes } = createPlanFileFakes();
      useFakes(fakes);
      await plan.enter('test-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Step 1');

      await ctx.rpc.clearPlan({});

      expect(writeText).toHaveBeenCalledWith(planPath, '');
      expect(files.get(planPath)).toBe('');
      expect(await expectActivePlanPath()).toBe(planPath);
      await expect(ctx.rpc.getPlan({})).resolves.toMatchObject({
        id: 'test-plan',
        content: '',
        path: planPath,
      });
    });
  });

  describe('plan revisions', () => {
    function revisionRecords(): Record<string, unknown>[] {
      return ctx.allEvents
        .filter((event) => event.type === '[wire]' && event.event === 'plan.revision')
        .map((event) => event.args as Record<string, unknown>);
    }

    function revisionKey(id: string, version: number): string {
      return `plan/${id}/v${version}.md`;
    }

    async function readRevisionBlob(id: string, version: number): Promise<string | undefined> {
      const blobs = ctx.get(IBlobStore);
      const agent = ctx.get(IAgentScopeContext);
      const data = await blobs.get(agent.scope(), `plan/${id}/v${version}.md`);
      return data === undefined ? undefined : Buffer.from(data).toString('utf8');
    }

    it('is a no-op while plan mode is inactive', async () => {
      await plan.recordRevision();
      expect(revisionRecords()).toEqual([]);
    });

    it('snapshots the current plan file into a versioned blob with a reference record', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      await plan.enter('rev-plan', false);

      const planPath = await expectActivePlanPath();
      const content = '# Plan\n\n- Inspect\n- Verify';
      files.set(planPath, content);

      await plan.recordRevision();

      expect(await readRevisionBlob('rev-plan', 1)).toBe(content);
      expect(revisionRecords()).toEqual([
        {
          agentId: 'main',
          id: 'rev-plan',
          version: 1,
          key: revisionKey('rev-plan', 1),
          sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
          bytes: Buffer.byteLength(content),
          time: expect.any(Number),
        },
      ]);
    });

    it('increments the version on every recording and keeps earlier blobs', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      await plan.enter('rev-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Draft');
      await plan.recordRevision();
      files.set(planPath, '# Plan\n\n- Final');
      await plan.recordRevision();

      expect(revisionRecords().map((record) => record['version'])).toEqual([1, 2]);
      expect(await readRevisionBlob('rev-plan', 1)).toBe('# Plan\n\n- Draft');
      expect(await readRevisionBlob('rev-plan', 2)).toBe('# Plan\n\n- Final');
    });

    it('mints the next version from the replayed counter', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      await plan.enter('rev-plan', false);

      const planPath = await expectActivePlanPath();
      const content = '# Plan\n\n- After restore';
      files.set(planPath, content);

      await ctx.dispatch({
        type: 'plan.revision',
        id: 'rev-plan',
        version: 1,
        key: revisionKey('rev-plan', 1),
        sha256: 'restored-sha',
        bytes: 5,
      });

      await plan.recordRevision();

      expect(revisionRecords().map((record) => record['version'])).toEqual([2]);
      expect(await readRevisionBlob('rev-plan', 2)).toBe(content);
    });

    it('records a revision when ExitPlanMode submits the plan', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'auto' });
      await plan.enter('submit-plan', false);

      const planPath = await expectActivePlanPath();
      const content = '# Plan\n\n- Inspect\n- Change\n- Verify';
      files.set(planPath, content);

      const exitPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_exit_revision',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      ctx.mockNextResponse({ type: 'text', text: 'I will present the plan.' }, exitPlanModeCall);
      ctx.mockNextResponse({ type: 'text', text: 'I can execute after approval.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show the plan' }] });

      const approval = await ctx.takeApprovalRequest();
      approval.respond({ decision: 'approved' });

      await ctx.untilTurnEnd();
      await expectPlanActive(false);
      expect(revisionRecords().map((record) => record['version'])).toEqual([1]);
      expect(await readRevisionBlob('submit-plan', 1)).toBe(content);
    });

    it('records the next version when a revised plan is resubmitted', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'manual' });
      await plan.enter('revise-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Draft');

      const firstCall: ToolCall = {
        type: 'function',
        id: 'call_exit_first',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      const secondCall: ToolCall = {
        type: 'function',
        id: 'call_exit_second',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      ctx.mockNextResponse({ type: 'text', text: 'I will present the plan.' }, firstCall);
      ctx.mockNextResponse({ type: 'text', text: 'I tightened the plan.' }, secondCall);
      ctx.mockNextResponse({ type: 'text', text: 'I can execute after approval.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show the plan' }] });

      const first = await ctx.takeApprovalRequest();
      first.respond({ decision: 'rejected', selectedLabel: 'Revise', feedback: 'Tighten it.' });
      files.set(planPath, '# Plan\n\n- Tightened');

      const second = await ctx.takeApprovalRequest();
      second.respond({ decision: 'approved' });

      await ctx.untilTurnEnd();
      await expectPlanActive(false);
      expect(revisionRecords().map((record) => record['version'])).toEqual([1, 2]);
      expect(await readRevisionBlob('revise-plan', 1)).toBe('# Plan\n\n- Draft');
      expect(await readRevisionBlob('revise-plan', 2)).toBe('# Plan\n\n- Tightened');
    });

    it('does not record a revision on clear or on plan file writes', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      await plan.enter('quiet-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Step 1');

      await plan.clear();
      files.set(planPath, '# Plan\n\n- Step 2');

      expect(revisionRecords()).toEqual([]);
    });
  });

  describe('plan exit tool', () => {
    it('asks the user to review the plan in auto mode before exiting plan mode', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'auto' });
      await plan.enter('test-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Inspect\n- Change\n- Verify');

      const exitPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_exit_plan',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      ctx.mockNextResponse({ type: 'text', text: 'I will present the plan.' }, exitPlanModeCall);
      ctx.mockNextResponse({ type: 'text', text: 'I can execute after approval.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show the plan' }] });

      const approval = await ctx.takeApprovalRequest();
      await expectPlanActive(true);
      approval.respond({ decision: 'approved' });

      await ctx.untilTurnEnd();
      await expectPlanActive(false);
      const llmInput = ctx.llmCalls[1]!;
      expect(toolResultText(llmInput.history)).toContain('Plan mode deactivated');
      expect(toolResultText(llmInput.history)).toContain('## Approved Plan:\n# Plan');
      expect(toolResultText(llmInput.history)).not.toContain('auto-approved');
    });

    it.each([
      ['in yolo mode', 'yolo', false],
      ['with an allow rule in auto mode', 'auto', true],
      ['with an allow rule in manual mode', 'manual', true],
    ] as const)('asks the user to review the plan %s', async (_condition, mode, allowRule) => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      if (allowRule) {
        await permissionRules.addRules([{ decision: 'allow', scope: 'user', pattern: 'ExitPlanMode' }]);
      }
      await ctx.rpc.setPermission({ mode });
      await plan.enter('test-plan', false);
      files.set(await expectActivePlanPath(), '# Plan\n\n- Inspect');

      const exitPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_exit_plan',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      ctx.mockNextResponse({ type: 'text', text: 'I will present the plan.' }, exitPlanModeCall);
      ctx.mockNextResponse({ type: 'text', text: 'I can execute after approval.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show the plan' }] });

      const approval = await ctx.takeApprovalRequest();
      await expectPlanActive(true);
      approval.respond({ decision: 'approved' });

      await ctx.untilTurnEnd();
      await expectPlanActive(false);
    });

    it('asks again for the next plan after the user approved one for the whole session', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'auto' });

      for (const id of ['first-plan', 'second-plan']) {
        await plan.enter(id, false);
        files.set(await expectActivePlanPath(), `# Plan ${id}`);
        const exitPlanModeCall: ToolCall = {
          type: 'function',
          id: `call_exit_${id}`,
          name: 'ExitPlanMode',
          arguments: '{}',
        };
        ctx.mockNextResponse({ type: 'text', text: 'I will present the plan.' }, exitPlanModeCall);
        ctx.mockNextResponse({ type: 'text', text: 'I can execute after approval.' });
        await ctx.rpc.prompt({ input: [{ type: 'text', text: `Show ${id}` }] });

        const approval = await ctx.takeApprovalRequest();
        await expectPlanActive(true);
        approval.respond({ decision: 'approved', scope: 'session' });

        await ctx.untilTurnEnd();
        await expectPlanActive(false);
      }
    });

    it('stops the turn and stays in plan mode when the user rejects the plan', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'manual' });
      await plan.enter('reject-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Inspect\n- Change\n- Verify');

      const exitPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_exit_reject',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      ctx.mockNextResponse({ type: 'text', text: 'I will present the plan.' }, exitPlanModeCall);
      ctx.mockNextResponse({ type: 'text', text: 'This response must not be requested.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show the plan' }] });

      const approval = await ctx.takeApprovalRequest();
      approval.respond({ decision: 'rejected', selectedLabel: 'Reject' });

      await ctx.untilTurnEnd();
      await expectPlanActive(true);
      expect(ctx.llmCalls).toHaveLength(1);
      expect(toolResultText(context.get())).toContain('Plan rejected by user');
    });

    it('does not execute later tool calls in the same batch after plan rejection', async () => {
      const exec = jest.fn(() => {
        throw new Error('Bash should not execute after plan rejection');
      });
      const { files, fakes: baseFakes } = createPlanFileFakes(undefined);
      const fakes: PlanFakes = {
        fs: baseFakes.fs,
        runner: createFakeProcessRunner({ spawn: exec }),
      };
      useFakes(fakes);
      useTools(['ExitPlanMode', 'Bash']);
      await ctx.rpc.setPermission({ mode: 'yolo' });
      await plan.enter('reject-and-exit-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Inspect\n- Change\n- Verify');

      const exitPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_exit_reject_and_exit',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      const bashCall: ToolCall = {
        type: 'function',
        id: 'call_bash_after_reject',
        name: 'Bash',
        arguments: '{"command":"touch should-not-run","timeout":60}',
      };
      ctx.mockNextResponse(
        { type: 'text', text: 'I will present the plan and then run a command.' },
        exitPlanModeCall,
        bashCall,
      );
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show the plan' }] });

      const approval = await ctx.takeApprovalRequest();
      approval.respond({ decision: 'rejected', selectedLabel: 'Reject' });

      await ctx.untilTurnEnd();
      await expectPlanActive(true);
      expect(exec).not.toHaveBeenCalled();
      expect(ctx.llmCalls).toHaveLength(1);
      expect(toolResultText(context.get())).toContain('Plan rejected by user');
      expect(toolResultText(context.get())).toContain(
        'Tool skipped because a previous tool call stopped the turn.',
      );
    });

    it('refuses to exit when the current plan file is empty', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'yolo' });
      await plan.enter('empty-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '');

      const exitPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_exit_empty_plan',
        name: 'ExitPlanMode',
        arguments: '{}',
      };
      ctx.mockNextResponse(
        { type: 'text', text: 'I will present the empty plan.' },
        exitPlanModeCall,
      );
      ctx.mockNextResponse({ type: 'text', text: 'I need to write the plan first.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show an empty plan' }] });

      await ctx.untilTurnEnd();
      await expectPlanActive(true);
      expect(toolResultText(ctx.llmCalls[1]!.history)).toContain('No plan file found');
    });
  });

  describe('plan exit tool options', () => {
    it('keeps options for approval when an option omits the optional description', async () => {
      const { files, fakes } = createPlanFileFakes();
      useFakes(fakes);
      useTools(['ExitPlanMode']);
      await ctx.rpc.setPermission({ mode: 'manual' });
      await plan.enter('options-plan', false);

      const planPath = await expectActivePlanPath();
      files.set(planPath, '# Plan\n\n- Inspect\n- Change\n- Verify');

      const exitPlanModeCall: ToolCall = {
        type: 'function',
        id: 'call_exit_options',
        name: 'ExitPlanMode',
        arguments: JSON.stringify({
          options: [
            { label: 'Approach A', description: 'Smaller refactor.' },
            { label: 'Approach B' },
          ],
        }),
      };
      ctx.mockNextResponse({ type: 'text', text: 'I will present the plan.' }, exitPlanModeCall);
      ctx.mockNextResponse({ type: 'text', text: 'I can execute after approval.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Show the plan' }] });

      const approval = await ctx.takeApprovalRequest();
      const rpcArgs = (
        ctx.allEvents.find(
          (event) => event.type === '[rpc]' && event.event === 'requestApproval',
        ) as { args: { action?: string; display?: { options?: readonly unknown[] } } } | undefined
      )?.args;

      expect(rpcArgs?.action).toBe('Presenting plan and exiting plan mode');
      expect(rpcArgs?.display?.options).toHaveLength(2);

      approval.respond({ decision: 'approved', selectedLabel: 'Approach A' });
      await ctx.untilTurnEnd();
    });
  });

  describe('plan allows safe tool flow', () => {
    it.each(['Write', 'Edit'] as const)(
      'runs %s on the active plan file without approval in manual mode',
      async (toolName) => {
        const files = new Map<string, string>();
        const readText = jest.fn(async (path: string) => files.get(path) ?? '');
        const writeText = jest.fn(async (path: string, content: string): Promise<void> => {
          files.set(path, content);
        });
        useFakes(createPlanFakes({ readText, writeText }));
        useTools(['ExitPlanMode', toolName]);
        await plan.enter('test-plan', false);

        const planPath = await expectActivePlanPath();
        files.set(planPath, '# Plan\n\n- Draft');

        const expectedContent =
          toolName === 'Write' ? '# Plan\n\n- Inspect\n- Verify' : '# Plan\n\n- Draft\n- Verify';
        const args =
          toolName === 'Write'
            ? { path: planPath, content: expectedContent }
            : { path: planPath, old_string: '- Draft', new_string: '- Draft\n- Verify' };
        const writePlanCall: ToolCall = {
          type: 'function',
          id: `call_${toolName.toLowerCase()}_plan`,
          name: toolName,
          arguments: JSON.stringify(args),
        };

        ctx.mockNextResponse({ type: 'text', text: 'I will update the plan file.' }, writePlanCall);
        ctx.mockNextResponse({ type: 'text', text: 'Plan file updated.' });
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Update the plan file' }] });

        await ctx.untilTurnEnd();

        expect(files.get(planPath)).toBe(expectedContent);
        expect(writeText).toHaveBeenCalledWith(planPath, expectedContent);
        expect(
          ctx.allEvents.some(
            (event) => event.type === '[rpc]' && event.event === 'requestApproval',
          ),
        ).toBe(false);
      },
    );

    it('short-circuits active plan file writes ahead of explicit deny rules', async () => {
      const files = new Map<string, string>();
      const writeText = jest.fn(async (path: string, content: string): Promise<void> => {
        files.set(path, content);
      });
      useFakes(createPlanFakes({ writeText }));
      useTools(['ExitPlanMode', 'Write']);
      await permissionRules.addRules([
        {
          decision: 'deny',
          scope: 'user',
          pattern: 'Write',
          reason: 'blocked by test',
        },
      ]);
      await plan.enter('test-plan', false);

      const planPath = await expectActivePlanPath();
      const content = '# Plan\n\n- Inspect\n- Verify';
      const writePlanCall: ToolCall = {
        type: 'function',
        id: 'call_write_plan_with_deny',
        name: 'Write',
        arguments: JSON.stringify({ path: planPath, content }),
      };

      ctx.mockNextResponse({ type: 'text', text: 'I will update the plan file.' }, writePlanCall);
      ctx.mockNextResponse({ type: 'text', text: 'Plan file updated.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Update the plan file' }] });

      await ctx.untilTurnEnd();

      expect(files.get(planPath)).toBe(content);
      expect(writeText).toHaveBeenCalledWith(planPath, content);
      expect(toolResultText(context.get())).not.toContain('denied by permission rule');
      expect(
        ctx.allEvents.some((event) => event.type === '[rpc]' && event.event === 'requestApproval'),
      ).toBe(false);
    });

    it('allows read-only Bash to continue through permission and execution', async () => {
      const bashCall: ToolCall = {
        type: 'function',
        id: 'call_bash',
        name: 'Bash',
        arguments: '{"command":"printf plan-safe","timeout":60}',
      };
      useFakes(createPlanCommandFakes('plan-safe'));
      useTools(['ExitPlanMode', 'Bash']);
      await ctx.rpc.setPermission({ mode: 'yolo' });
      await plan.enter('test-plan', false);
      profile.update({ activeToolNames: ['Bash'] });

      ctx.mockNextResponse({ type: 'text', text: 'I will inspect safely.' }, bashCall);
      ctx.mockNextResponse({ type: 'text', text: 'The safe command printed plan-safe.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Inspect without mutating files' }] });

      expect(renderSnapshot(await ctx.untilTurnEnd())).toMatchInlineSnapshot(`
        "[wire] permission.set_mode         { "agentId": "main", "mode": "yolo", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "permission": "yolo" }
        [wire] plan_mode.enter             { "agentId": "main", "id": "test-plan", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "planMode": true }
        [wire] tools.set_active_tools      { "agentId": "main", "names": [ "Bash" ], "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "system_prompt.settled", "systemPrompt": "You are a deterministic test agent." } }
        [emit] prompt.submitted            { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "userMessageId": "<msg-1>", "status": "running", "content": [ { "type": "text", "text": "Inspect without mutating files" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Inspect without mutating files" } ], "attributes": { "origin": { "kind": "user" }, "tracked": true, "promptId": "<msg-1>", "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 0, "trigger": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Inspect without mutating files" } ], "attributes": { "origin": { "kind": "user" }, "tracked": true, "promptId": "<msg-1>", "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [wire] turn.prompt                 { "agentId": "main", "input": [ { "type": "text", "text": "Inspect without mutating files" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal", "time": "<time>" }
        [emit] turn.prompt                 { "time": "<time>", "agentId": "main", "input": [ { "type": "text", "text": "Inspect without mutating files" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 0, "source": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Inspect without mutating files" } ], "attributes": { "origin": { "kind": "user" }, "tracked": true, "promptId": "<msg-1>", "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 0, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "Inspect without mutating files" } ], "id": "<msg-1>", "origin": { "kind": "user" } } ] }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 1, "stepId": "<uuid-1>" } }
        [emit] turn.started                { "time": "<time>", "agentId": "main", "turnId": 0, "promptId": "<msg-1>", "origin": { "kind": "user" }, "prompt": "Inspect without mutating files" }
        [emit] prompt.started              { "time": "<time>", "agentId": "main", "promptId": "<msg-1>" }
        [emit] turn.step.started           { "time": "<time>", "agentId": "main", "turnId": 0, "step": 1, "stepId": "<uuid-1>" }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Inspect without mutating files" } ], "id": "<msg-1>", "origin": { "kind": "user" } }, "time": "<time>" }
        [wire] tool_select.initialized     { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "Read", "run_code", "select_tools", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ], "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.reminded", "message": { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "attributes": { "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } } } } }
        [wire] plugin.session_start        { "agentId": "main", "content": null, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.reminded", "message": { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "attributes": { "origin": { "kind": "injection", "variant": "plan_mode" } } } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "remind", "message": { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "attributes": { "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 1, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } } ] }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "remind", "message": { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "attributes": { "origin": { "kind": "injection", "variant": "plan_mode" } } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 2, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "origin": { "kind": "injection", "variant": "plan_mode" } } ] }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "PowerShell", "Read", "run_code", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ] } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 3, "turnId": 0, "step": 1 } }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } }, "time": "<time>" }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "origin": { "kind": "injection", "variant": "plan_mode" } }, "time": "<time>" }
        [wire] tools.settled               { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "Read", "run_code", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ], "time": "<time>" }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-1>", "turnId": "0", "step": 1 }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 2, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.1", "attempt": "1", "turnId": 0, "step": 1 } }
        [wire] llm.tools_snapshot          { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "Read", "run_code", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ], "time": "<time>" }
        [wire] llm.request                 { "agentId": "main", "kind": "loop", "provider": "openai", "model": "mock-model", "modelAlias": "mock-model", "thinkingEffort": "off", "toolSelect": false, "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 2, "turnStep": "0.1", "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "content-type": "text/event-stream" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "mock-1", "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "I will inspect safely." }, "block": 0, "turnId": 0, "step": 1 } }
        [emit] assistant.delta             { "time": "<time>", "agentId": "main", "turnId": 0, "delta": "I will inspect safely.", "block": 0 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}", "extras": null, "_streamIndex": 0 }, "turnId": 0, "step": 1 } }
        [emit] tool.call.delta             { "time": "<time>", "agentId": "main", "turnId": 0, "toolCallId": "call_bash", "name": "Bash", "argumentsPart": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}", "block": 0 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0, "raw": { "prompt_tokens": 758, "completion_tokens": 23, "total_tokens": 781, "prompt_tokens_details": { "cached_tokens": 0 }, "completion_tokens_details": { "reasoning_tokens": 0 } } }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.tool_call_end", "index": 0, "toolCall": { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 1 } }
        [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "usageScope": "turn", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 } }, "total": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "currentTurn": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 } } }
        [wire] token_counting.measured     { "agentId": "main", "length": 4, "tokens": 781, "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "contextTokens": 781 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 1, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will inspect safely." } ], "toolCalls": [ { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "mock-1" } }, "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "mock-1", "timing": {} } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will inspect safely." } ], "toolCalls": [ { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "mock-1" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 3, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "I will inspect safely." } ], "toolCalls": [ { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}" } ], "providerMessageId": "mock-1", "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 } } ] }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-2>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 0, "part": { "type": "text", "text": "I will inspect safely." }, "startedAt": "<time>" }, "time": "<time>" }
        [emit] tool.call.started           { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "name": "Bash", "args": { "command": "printf plan-safe", "timeout": 60 }, "description": "Running: printf plan-safe", "display": { "kind": "command", "command": "printf plan-safe", "cwd": "<cwd>", "language": "bash" } }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "running", "detached": false, "fields": {} }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tool.started", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCall": { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}" }, "args": { "command": "printf plan-safe", "timeout": 60 }, "display": { "kind": "command", "command": "printf plan-safe", "cwd": "<cwd>", "language": "bash" } } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "tool.call", "uuid": "<uuid-3>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "toolCallId": "call_bash", "callIndex": 0, "name": "Bash", "args": { "command": "printf plan-safe", "timeout": 60 }, "argsRaw": "{\\"command\\":\\"printf plan-safe\\",\\"timeout\\":60}", "display": { "kind": "command", "command": "printf plan-safe", "cwd": "<cwd>", "language": "bash" } }, "time": "<time>" }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "running", "detached": false, "fields": {}, "output": { "offset": 0, "text": "plan-safe" } }
        [emit] tool.progress               { "time": "<time>", "agentId": "main", "turnId": 0, "toolCallId": "call_bash", "update": { "kind": "stdout", "text": "plan-safe" } }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "running", "detached": false, "fields": {} }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "success", "detached": false, "fields": {} }
        [emit] tool.result                 { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "output": "plan-safe" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tool.ended", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCallId": "call_bash", "outcome": { "type": "succeeded", "message": { "role": "tool", "content": [ { "type": "text", "text": "plan-safe" } ], "toolCallId": "call_bash", "attributes": { "source": "tool" } } }, "detached": false, "result": { "output": "plan-safe", "isError": false } } }
        [emit] turn.step.completed         { "time": "<time>", "agentId": "main", "turnId": 0, "step": 1, "stepId": "<uuid-1>", "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "cache": { "modelAlias": "mock-model", "protocol": "openai", "providerType": "kimi", "messageCount": 2, "historyHash": "<fingerprint>", "thinkingEffort": "off", "inputTokens": 758, "cacheRead": 0, "cacheCreation": 0, "outputTokens": 23 }, "finishReason": "tool_use", "providerFinishReason": "tool_calls", "rawFinishReason": "tool_calls" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "tool", "message": { "role": "tool", "content": [ { "type": "text", "text": "plan-safe" } ], "toolCallId": "call_bash", "attributes": { "source": "tool" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 4, "deleteCount": 0, "messages": [ { "role": "tool", "content": [ { "type": "text", "text": "plan-safe" } ], "toolCallId": "call_bash" } ] }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "tool.result", "parentUuid": "<uuid-3>", "toolCallId": "call_bash", "result": { "isError": false, "output": "plan-safe" } }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 1, "outcome": { "type": "continue" }, "timing": {}, "llmTiming": {} } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 2, "stepId": "<uuid-4>" } }
        [emit] turn.step.started           { "time": "<time>", "agentId": "main", "turnId": 0, "step": 2, "stepId": "<uuid-4>" }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-1>", "turnId": "0", "step": 1, "finishReason": "tool_use", "usage": { "inputOther": 758, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "messageId": "mock-1", "providerFinishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 5, "turnId": 0, "step": 2 } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-4>", "turnId": "0", "step": 2 }, "time": "<time>" }
        [wire] llm.request                 { "agentId": "main", "kind": "loop", "provider": "openai", "model": "mock-model", "modelAlias": "mock-model", "thinkingEffort": "off", "toolSelect": false, "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "turnStep": "0.2", "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.2", "attempt": "1", "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "content-type": "text/event-stream" }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "mock-2", "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "The safe command printed plan-safe." }, "block": 0, "turnId": 0, "step": 2 } }
        [emit] assistant.delta             { "time": "<time>", "agentId": "main", "turnId": 0, "delta": "The safe command printed plan-safe.", "block": 0 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": 785, "output": 12, "inputCacheRead": 0, "inputCacheCreation": 0, "raw": { "prompt_tokens": 785, "completion_tokens": 12, "total_tokens": 797, "prompt_tokens_details": { "cached_tokens": 0 }, "completion_tokens_details": { "reasoning_tokens": 0 } } }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 2 } }
        [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": 785, "output": 12, "inputCacheRead": 0, "inputCacheCreation": 0 }, "usageScope": "turn", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": 1543, "output": 35, "inputCacheRead": 0, "inputCacheCreation": 0 } }, "total": { "inputOther": 1543, "output": 35, "inputCacheRead": 0, "inputCacheCreation": 0 }, "currentTurn": { "inputOther": 1543, "output": 35, "inputCacheRead": 0, "inputCacheCreation": 0 } } }
        [wire] token_counting.measured     { "agentId": "main", "length": 6, "tokens": 797, "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "contextTokens": 797 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 2, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The safe command printed plan-safe." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 785, "output": 12, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "mock-2" } }, "usage": { "inputOther": 785, "output": 12, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "mock-2", "timing": {} } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 2, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The safe command printed plan-safe." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 785, "output": 12, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "mock-2" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 5, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "The safe command printed plan-safe." } ], "toolCalls": [], "providerMessageId": "mock-2", "usage": { "inputOther": 785, "output": 12, "inputCacheRead": 0, "inputCacheCreation": 0 } } ] }
        [emit] turn.step.completed         { "time": "<time>", "agentId": "main", "turnId": 0, "step": 2, "stepId": "<uuid-4>", "usage": { "inputOther": 785, "output": 12, "inputCacheRead": 0, "inputCacheCreation": 0 }, "cache": { "modelAlias": "mock-model", "protocol": "openai", "providerType": "kimi", "messageCount": 4, "historyHash": "<fingerprint>", "thinkingEffort": "off", "inputTokens": 785, "cacheRead": 0, "cacheCreation": 0, "outputTokens": 12 }, "finishReason": "end_turn", "providerFinishReason": "completed", "rawFinishReason": "stop" }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-5>", "turnId": "0", "step": 2, "stepUuid": "<uuid-4>", "block": 0, "part": { "type": "text", "text": "The safe command printed plan-safe." }, "startedAt": "<time>" }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 2, "outcome": { "type": "done" }, "timing": {}, "llmTiming": {} } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 0, "outcome": { "type": "done" }, "continuation": "none", "stopReason": "completed" } }
        [emit] turn.ended                  { "time": "<time>", "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" }, { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 2, "role": "step" } ], "continuation": "none" }"
      `);

      expect(ctx.llmCalls).toHaveLength(2);
      expect(toolResultText(context.get())).toContain('plan-safe');
      await expectPlanActive(true);
      expect(
        ctx.allEvents.some((event) => event.type === '[rpc]' && event.event === 'requestApproval'),
      ).toBe(false);
    });
  });

  describe('plan mode Bash ordinary permission behavior', () => {
    it('allows Bash through ordinary yolo permission behavior', async () => {
      const bashCall: ToolCall = {
        type: 'function',
        id: 'call_bash',
        name: 'Bash',
        arguments: '{"command":"rm forbidden.txt","timeout":60}',
      };
      useFakes(createPlanCommandFakes('removed'));
      useTools(['ExitPlanMode', 'Bash']);
      await ctx.rpc.setPermission({ mode: 'yolo' });
      await plan.enter('test-plan', false);
      profile.update({ activeToolNames: ['Bash'] });

      ctx.mockNextResponse({ type: 'text', text: 'I will mutate a file.' }, bashCall);
      ctx.mockNextResponse({ type: 'text', text: 'The command completed.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Remove forbidden.txt' }] });

      expect(renderSnapshot(await ctx.untilTurnEnd())).toMatchInlineSnapshot(`
        "[wire] permission.set_mode         { "agentId": "main", "mode": "yolo", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "permission": "yolo" }
        [wire] plan_mode.enter             { "agentId": "main", "id": "test-plan", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "planMode": true }
        [wire] tools.set_active_tools      { "agentId": "main", "names": [ "Bash" ], "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "system_prompt.settled", "systemPrompt": "You are a deterministic test agent." } }
        [emit] prompt.submitted            { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "userMessageId": "<msg-1>", "status": "running", "content": [ { "type": "text", "text": "Remove forbidden.txt" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Remove forbidden.txt" } ], "attributes": { "origin": { "kind": "user" }, "tracked": true, "promptId": "<msg-1>", "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 0, "trigger": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Remove forbidden.txt" } ], "attributes": { "origin": { "kind": "user" }, "tracked": true, "promptId": "<msg-1>", "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [wire] turn.prompt                 { "agentId": "main", "input": [ { "type": "text", "text": "Remove forbidden.txt" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal", "time": "<time>" }
        [emit] turn.prompt                 { "time": "<time>", "agentId": "main", "input": [ { "type": "text", "text": "Remove forbidden.txt" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 0, "source": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Remove forbidden.txt" } ], "attributes": { "origin": { "kind": "user" }, "tracked": true, "promptId": "<msg-1>", "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 0, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "Remove forbidden.txt" } ], "id": "<msg-1>", "origin": { "kind": "user" } } ] }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 1, "stepId": "<uuid-1>" } }
        [emit] turn.started                { "time": "<time>", "agentId": "main", "turnId": 0, "promptId": "<msg-1>", "origin": { "kind": "user" }, "prompt": "Remove forbidden.txt" }
        [emit] prompt.started              { "time": "<time>", "agentId": "main", "promptId": "<msg-1>" }
        [emit] turn.step.started           { "time": "<time>", "agentId": "main", "turnId": 0, "step": 1, "stepId": "<uuid-1>" }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Remove forbidden.txt" } ], "id": "<msg-1>", "origin": { "kind": "user" } }, "time": "<time>" }
        [wire] tool_select.initialized     { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "Read", "run_code", "select_tools", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ], "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.reminded", "message": { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "attributes": { "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } } } } }
        [wire] plugin.session_start        { "agentId": "main", "content": null, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.reminded", "message": { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "attributes": { "origin": { "kind": "injection", "variant": "plan_mode" } } } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "remind", "message": { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "attributes": { "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 1, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } } ] }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "remind", "message": { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "attributes": { "origin": { "kind": "injection", "variant": "plan_mode" } } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 2, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "origin": { "kind": "injection", "variant": "plan_mode" } } ] }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "PowerShell", "Read", "run_code", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ] } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 3, "turnId": 0, "step": 1 } }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "No tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable." } ], "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "snapshot", "revision": 0, "tools": [] } } }, "time": "<time>" }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "<plan-mode-reminder>" } ], "origin": { "kind": "injection", "variant": "plan_mode" } }, "time": "<time>" }
        [wire] tools.settled               { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "Read", "run_code", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ], "time": "<time>" }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-1>", "turnId": "0", "step": 1 }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 2, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.1", "attempt": "1", "turnId": 0, "step": 1 } }
        [wire] llm.tools_snapshot          { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "EnterSpecMode", "ExitPlanMode", "ExitSpecMode", "FetchURL", "GetGoal", "Glob", "Grep", "Knowledge", "Memory", "Read", "run_code", "session_query", "SetGoalBudget", "Skill", "SnapshotList", "SpecSubmitForReview", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "WaitFor", "WebSearch", "Workflow", "Write" ], "time": "<time>" }
        [wire] llm.request                 { "agentId": "main", "kind": "loop", "provider": "openai", "model": "mock-model", "modelAlias": "mock-model", "thinkingEffort": "off", "toolSelect": false, "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 2, "turnStep": "0.1", "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "content-type": "text/event-stream" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "mock-1", "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "I will mutate a file." }, "block": 0, "turnId": 0, "step": 1 } }
        [emit] assistant.delta             { "time": "<time>", "agentId": "main", "turnId": 0, "delta": "I will mutate a file.", "block": 0 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}", "extras": null, "_streamIndex": 0 }, "turnId": 0, "step": 1 } }
        [emit] tool.call.delta             { "time": "<time>", "agentId": "main", "turnId": 0, "toolCallId": "call_bash", "name": "Bash", "argumentsPart": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}", "block": 0 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0, "raw": { "prompt_tokens": 755, "completion_tokens": 23, "total_tokens": 778, "prompt_tokens_details": { "cached_tokens": 0 }, "completion_tokens_details": { "reasoning_tokens": 0 } } }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.tool_call_end", "index": 0, "toolCall": { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 1 } }
        [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "usageScope": "turn", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 } }, "total": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "currentTurn": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 } } }
        [wire] token_counting.measured     { "agentId": "main", "length": 4, "tokens": 778, "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "contextTokens": 778 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 1, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will mutate a file." } ], "toolCalls": [ { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "mock-1" } }, "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "mock-1", "timing": {} } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will mutate a file." } ], "toolCalls": [ { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "mock-1" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 3, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "I will mutate a file." } ], "toolCalls": [ { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}" } ], "providerMessageId": "mock-1", "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 } } ] }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-2>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 0, "part": { "type": "text", "text": "I will mutate a file." }, "startedAt": "<time>" }, "time": "<time>" }
        [emit] tool.call.started           { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "name": "Bash", "args": { "command": "rm forbidden.txt", "timeout": 60 }, "description": "Running: rm forbidden.txt", "display": { "kind": "command", "command": "rm forbidden.txt", "cwd": "<cwd>", "language": "bash" } }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "running", "detached": false, "fields": {} }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tool.started", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCall": { "type": "function", "id": "call_bash", "name": "Bash", "arguments": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}" }, "args": { "command": "rm forbidden.txt", "timeout": 60 }, "display": { "kind": "command", "command": "rm forbidden.txt", "cwd": "<cwd>", "language": "bash" } } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "tool.call", "uuid": "<uuid-3>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "toolCallId": "call_bash", "callIndex": 0, "name": "Bash", "args": { "command": "rm forbidden.txt", "timeout": 60 }, "argsRaw": "{\\"command\\":\\"rm forbidden.txt\\",\\"timeout\\":60}", "display": { "kind": "command", "command": "rm forbidden.txt", "cwd": "<cwd>", "language": "bash" } }, "time": "<time>" }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "running", "detached": false, "fields": {}, "output": { "offset": 0, "text": "removed" } }
        [emit] tool.progress               { "time": "<time>", "agentId": "main", "turnId": 0, "toolCallId": "call_bash", "update": { "kind": "stdout", "text": "removed" } }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "running", "detached": false, "fields": {} }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "taskId": "<task-1>", "status": "success", "detached": false, "fields": {} }
        [emit] tool.result                 { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_bash", "output": "removed" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tool.ended", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCallId": "call_bash", "outcome": { "type": "succeeded", "message": { "role": "tool", "content": [ { "type": "text", "text": "removed" } ], "toolCallId": "call_bash", "attributes": { "source": "tool" } } }, "detached": false, "result": { "output": "removed", "isError": false } } }
        [emit] turn.step.completed         { "time": "<time>", "agentId": "main", "turnId": 0, "step": 1, "stepId": "<uuid-1>", "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "cache": { "modelAlias": "mock-model", "protocol": "openai", "providerType": "kimi", "messageCount": 2, "historyHash": "<fingerprint>", "thinkingEffort": "off", "inputTokens": 755, "cacheRead": 0, "cacheCreation": 0, "outputTokens": 23 }, "finishReason": "tool_use", "providerFinishReason": "tool_calls", "rawFinishReason": "tool_calls" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "tool", "message": { "role": "tool", "content": [ { "type": "text", "text": "removed" } ], "toolCallId": "call_bash", "attributes": { "source": "tool" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 4, "deleteCount": 0, "messages": [ { "role": "tool", "content": [ { "type": "text", "text": "removed" } ], "toolCallId": "call_bash" } ] }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "tool.result", "parentUuid": "<uuid-3>", "toolCallId": "call_bash", "result": { "isError": false, "output": "removed" } }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 1, "outcome": { "type": "continue" }, "timing": {}, "llmTiming": {} } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 2, "stepId": "<uuid-4>" } }
        [emit] turn.step.started           { "time": "<time>", "agentId": "main", "turnId": 0, "step": 2, "stepId": "<uuid-4>" }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-1>", "turnId": "0", "step": 1, "finishReason": "tool_use", "usage": { "inputOther": 755, "output": 23, "inputCacheRead": 0, "inputCacheCreation": 0 }, "messageId": "mock-1", "providerFinishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 5, "turnId": 0, "step": 2 } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-4>", "turnId": "0", "step": 2 }, "time": "<time>" }
        [wire] llm.request                 { "agentId": "main", "kind": "loop", "provider": "openai", "model": "mock-model", "modelAlias": "mock-model", "thinkingEffort": "off", "toolSelect": false, "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "turnStep": "0.2", "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.2", "attempt": "1", "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "content-type": "text/event-stream" }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "mock-2", "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "The command completed." }, "block": 0, "turnId": 0, "step": 2 } }
        [emit] assistant.delta             { "time": "<time>", "agentId": "main", "turnId": 0, "delta": "The command completed.", "block": 0 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": 781, "output": 9, "inputCacheRead": 0, "inputCacheCreation": 0, "raw": { "prompt_tokens": 781, "completion_tokens": 9, "total_tokens": 790, "prompt_tokens_details": { "cached_tokens": 0 }, "completion_tokens_details": { "reasoning_tokens": 0 } } }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 2 } }
        [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": 781, "output": 9, "inputCacheRead": 0, "inputCacheCreation": 0 }, "usageScope": "turn", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": 1536, "output": 32, "inputCacheRead": 0, "inputCacheCreation": 0 } }, "total": { "inputOther": 1536, "output": 32, "inputCacheRead": 0, "inputCacheCreation": 0 }, "currentTurn": { "inputOther": 1536, "output": 32, "inputCacheRead": 0, "inputCacheCreation": 0 } } }
        [wire] token_counting.measured     { "agentId": "main", "length": 6, "tokens": 790, "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "contextTokens": 790 }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 2, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The command completed." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 781, "output": 9, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "mock-2" } }, "usage": { "inputOther": 781, "output": 9, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "mock-2", "timing": {} } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 2, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The command completed." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": 781, "output": 9, "inputCacheRead": 0, "inputCacheCreation": 0 }, "headers": { "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "mock-2" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 5, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "The command completed." } ], "toolCalls": [], "providerMessageId": "mock-2", "usage": { "inputOther": 781, "output": 9, "inputCacheRead": 0, "inputCacheCreation": 0 } } ] }
        [emit] turn.step.completed         { "time": "<time>", "agentId": "main", "turnId": 0, "step": 2, "stepId": "<uuid-4>", "usage": { "inputOther": 781, "output": 9, "inputCacheRead": 0, "inputCacheCreation": 0 }, "cache": { "modelAlias": "mock-model", "protocol": "openai", "providerType": "kimi", "messageCount": 4, "historyHash": "<fingerprint>", "thinkingEffort": "off", "inputTokens": 781, "cacheRead": 0, "cacheCreation": 0, "outputTokens": 9 }, "finishReason": "end_turn", "providerFinishReason": "completed", "rawFinishReason": "stop" }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-5>", "turnId": "0", "step": 2, "stepUuid": "<uuid-4>", "block": 0, "part": { "type": "text", "text": "The command completed." }, "startedAt": "<time>" }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 2, "outcome": { "type": "done" }, "timing": {}, "llmTiming": {} } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 0, "outcome": { "type": "done" }, "continuation": "none", "stopReason": "completed" } }
        [emit] turn.ended                  { "time": "<time>", "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" }, { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 2, "role": "step" } ], "continuation": "none" }"
      `);
      expect(toolResultText(context.get())).toContain('removed');
    });
  });

  describe('plan mode injection cadence', () => {
    it('dedupes immediate repeats and emits sparse reminders after assistant turns', async () => {
      await plan.enter('test-plan', false);

      await injectDynamic();
      const afterFull = context.get().length;
      expect(lastUserText(context.get())).toContain('Plan mode is active');
      expect(lastUserText(context.get())).toContain('Plan file:');

      await injectDynamic();
      expect(context.get()).toHaveLength(afterFull);

      ctx.appendAssistantTurn(1, 'assistant one');
      ctx.appendAssistantTurn(2, 'assistant two');
      await injectDynamic();

      expect(lastUserText(context.get())).toContain('Plan mode still active');
      expect(lastUserText(context.get())).toContain('Plan file:');
    });

    it('emits a reentry reminder when restored plan mode already has plan content', async () => {
      useFakes(
        createPlanFakes({
          readText: jest.fn(async () => '# Existing Plan\n\n- Keep this context'),
        }),
      );
      await ctx.dispatch({
        type: 'plan_mode.enter',
        id: 'restored-plan',
      });

      await injectDynamic();

      expect(lastUserText(context.get())).toContain('Re-entering Plan Mode');
      expect(lastUserText(context.get())).toContain('Read the existing plan file');
    });

    it('emits one exit reminder after leaving plan mode', async () => {
      await plan.enter('test-plan', false);
      await injectDynamic();

      plan.exit();
      await injectDynamic();
      const afterExit = context.get().length;
      expect(lastUserText(context.get())).toContain('Plan mode is no longer active');

      await injectDynamic();
      expect(context.get()).toHaveLength(afterExit);
    });

    it('keeps the preserved injection index aligned after undo removes earlier messages', async () => {
      await plan.enter('test-plan', false);

      ctx.appendUserTurn('draft the plan');
      await injectDynamic();
      ctx.appendAssistantTurn(1, 'Plan drafted.');

      await ctx.undoHistory(1);
      ctx.appendUserMessage([{ type: 'text', text: 'new plan request' }]);
      await injectDynamic();

      expect(lastUserText(context.get())).toContain('Plan mode is active');
    });
  });

  describe('plan exit failures', () => {
    it('does not leak an unhandled rejection when seeding todos from the plan fails', async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        useFakes(createPlanFakes({ readText: jest.fn().mockRejectedValue(new Error('EIO')) }));
        await plan.enter('exit-plan', false);

        plan.exit();
        await delay(20);

        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });
  });

  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function injectDynamic(): Promise<void> {
    await runWillBeginStepHooks(ctx.get(IAgentLoopService) as StubLoop, false);
  }
});

function lastUserText(history: readonly { role: string; content: readonly unknown[] }[]): string {
  const message = history.findLast((item) => item.role === 'user');
  if (message === undefined) return '';
  return message.content
    .map((part) => {
      if (
        part !== null &&
        typeof part === 'object' &&
        (part as { type?: unknown }).type === 'text'
      ) {
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .join('');
}

function toolResultText(history: readonly { role: string; content: readonly unknown[] }[]): string {
  return history
    .filter((message) => message.role === 'tool')
    .flatMap((message) => message.content)
    .map((part) => {
      if (
        part !== null &&
        typeof part === 'object' &&
        (part as { type?: unknown }).type === 'text'
      ) {
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .join('\n');
}
