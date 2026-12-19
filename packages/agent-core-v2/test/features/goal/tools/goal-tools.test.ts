import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ToolCall } from '#human/message';
import {
  compileToolArgsValidator,
  validateToolArgs,
} from '#/tool/args-validator';
import { USER_PROMPT_ORIGIN } from '#/agent/contextMemory/types';
import { IAgentGoalService } from '#/features/goal/goalService';
import { CreateGoalTool } from '#/features/goal/tools/create-goal/createGoalTool';
import { GetGoalTool } from '#/features/goal/tools/get-goal/getGoalTool';
import { SetGoalBudgetTool } from '#/features/goal/tools/set-goal-budget/setGoalBudgetTool';
import { UpdateGoalToolInputSchema } from '#/features/goal/tools/update-goal/update-goal';
import { UpdateGoalTool } from '#/features/goal/tools/update-goal/updateGoalTool';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IEventBus } from '#/app/event/eventBus';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';

import {
  agentService,
  createTestAgent,
  permissionModeServices,
  type TestAgentContext,
} from '../../../harness';
import { stubLoopHookRegistry, stubLoopWithHooks } from '../../../agent/loop/stubs';
import { runStepStarting } from '@moonshot-ai/core/hook/loop/run';
import { stubAgentSwarm } from '../stubs';
import { stubAgentContext } from '../../../agent/agentContext/stubs';
import { executeAgentTool, type ExecutedAgentToolResult } from '../../../agent/toolExecutor/execute';
import {
  executePreparedTool,
  executeTool,
  prepareNativeTool,
  toolResultText,
} from '../../../tools/fixtures/execute-tool';

const signal = new AbortController().signal;

function publishCoreTurnStarted(eventBus: IEventBus, turnId: number): void {
  eventBus.publish(
    new CoreLoopEvent({
      agentId: 'main',
      event: {
        type: 'turn.started', promptIds: [],
        turnId,
        trigger: 'normal',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'goal tool turn' }],
          attributes: { origin: USER_PROMPT_ORIGIN },
        },
      },
    }),
  );
  eventBus.publish(
    new CoreLoopEvent({
      agentId: 'main',
      event: { type: 'step.started', turnId, step: 1, stepId: `step-${String(turnId)}` },
    }),
  );
}

describe('goal tools', () => {
  let ctx: TestAgentContext;
  let goals: IAgentGoalService;
  let loopService: IAgentLoopService;
  let eventBus: IEventBus;
  let toolExecutor: IAgentToolExecutorService;
  let setGoalBudgetTool: SetGoalBudgetTool;
  let updateGoalTool: UpdateGoalTool;

  beforeEach(async () => {
    loopService = stubLoopWithHooks({ hasActiveTurn: true });
    const modelCapabilities = loopService.data().modelCapabilities;
    loopService.resolveModelContext = () => ({
      modelAlias: 'mock-model',
      model: { provider: 'mock', name: 'mock-model', capability: modelCapabilities },
      maxOutputSize: undefined,
      alwaysThinking: undefined,
      thinkingLevel: 'off',
      reservedContextSize: undefined,
      compactionTriggerRatio: undefined,
      compactionMaxAttempts: undefined,
    });
    ctx = createTestAgent(
      agentService(IAgentLoopService, loopService),
      agentService(IAgentSwarmService, stubAgentSwarm()),
      permissionModeServices('auto'),
    );
    goals = ctx.get(IAgentGoalService);
    await ctx.restorePersisted();
    eventBus = ctx.get(IEventBus);
    toolExecutor = ctx.get(IAgentToolExecutorService);
    const scope = ctx.get(IAgentScopeContext);
    setGoalBudgetTool = new SetGoalBudgetTool(goals, scope);
    updateGoalTool = new UpdateGoalTool(goals, scope);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it('CreateGoal does not apply a delayed execution to a replacement goal', async () => {
    await goals.createGoal({ objective: 'old task' });
    publishCoreTurnStarted(eventBus, 6);
    const tool = ctx.get(IAgentToolRegistryService).resolve('CreateGoal');
    if (tool === undefined) throw new Error('CreateGoal should be registered');
    const args = { objective: 'stale task', replace: true };
    const preparation = await prepareNativeTool(tool, args);
    if (preparation?.type !== 'execute') throw new Error('preparation should be executable');
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });

    const result = await executePreparedTool(tool, preparation, {
      turnId: 6,
      toolCallId: 'call_old_create',
      args,
      signal,
    });

    expect(toolResultText(result)).toBe('Goal not created: the current goal changed.');
    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      objective: 'new task',
    });
  });

  it('CreateGoal does not apply a no-goal execution to an externally created goal', async () => {
    publishCoreTurnStarted(eventBus, 7);
    const tool = ctx.get(IAgentToolRegistryService).resolve('CreateGoal');
    if (tool === undefined) throw new Error('CreateGoal should be registered');
    const args = { objective: 'stale task', replace: true };
    const preparation = await prepareNativeTool(tool, args);
    if (preparation?.type !== 'execute') throw new Error('preparation should be executable');
    const created = await goals.createGoal({ objective: 'external task' });

    const result = await executePreparedTool(tool, preparation, {
      turnId: 7,
      toolCallId: 'call_old_create',
      args,
      signal,
    });

    expect(toolResultText(result)).toBe('Goal not created: the current goal changed.');
    expect(goals.getGoal().goal).toMatchObject({
      goalId: created.goalId,
      objective: 'external task',
    });
  });

  it('SetGoalBudget reports no current goal without failing', async () => {
    const result = await executeTool(setGoalBudgetTool, {
      turnId: 0,
      toolCallId: 'call_1',
      args: { value: 20, unit: 'turns' },
      signal,
    });

    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toBe('Goal budget not set: no current goal.');
  });

  it('SetGoalBudget blocks the goal when the requested limit is already exhausted', async () => {
    await goals.createGoal({ objective: 'work' });
    await countGoalTurn(1);

    const result = await executeTool(setGoalBudgetTool, {
      turnId: 0,
      toolCallId: 'call_1',
      args: { value: 1, unit: 'turns' },
      signal,
    });

    expect(toolResultText(result)).toContain('will stop now');
    expect(goals.getGoal().goal).toMatchObject({
      status: 'blocked',
      budget: { overBudget: true },
    });
  });

  it('SetGoalBudget leaves the goal active when the requested limit has room', async () => {
    await goals.createGoal({ objective: 'work' });
    await countGoalTurn(2);

    const result = await executeTool(setGoalBudgetTool, {
      turnId: 0,
      toolCallId: 'call_1',
      args: { value: 5, unit: 'turns' },
      signal,
    });

    expect(toolResultText(result)).toBe('Goal budget set: 5 turns.');
    expect(goals.getGoal().goal).toMatchObject({
      status: 'active',
      budget: { turnBudget: 5, overBudget: false },
    });
  });

  it('SetGoalBudget does not apply a delayed execution to a replacement goal', async () => {
    await goals.createGoal({ objective: 'old task' });
    const args = { value: 5, unit: 'turns' } as const;
    const preparation = await prepareNativeTool(setGoalBudgetTool, args);
    if (preparation?.type !== 'execute') throw new Error('preparation should be executable');
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });

    const result = await executePreparedTool(setGoalBudgetTool, preparation, {
      turnId: 0,
      toolCallId: 'call_old_budget',
      args,
      signal,
    });

    expect(toolResultText(result)).toBe('Goal budget not set: the current goal changed.');
    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      budget: { turnBudget: null },
    });
  });

  it('SetGoalBudget does not apply a no-goal execution to an externally created goal', async () => {
    const args = { value: 5, unit: 'turns' } as const;
    const preparation = await prepareNativeTool(setGoalBudgetTool, args);
    if (preparation?.type !== 'execute') throw new Error('preparation should be executable');
    const created = await goals.createGoal({ objective: 'external task' });

    const result = await executePreparedTool(setGoalBudgetTool, preparation, {
      turnId: 0,
      toolCallId: 'call_old_budget',
      args,
      signal,
    });

    expect(toolResultText(result)).toBe('Goal budget not set: the current goal changed.');
    expect(goals.getGoal().goal).toMatchObject({
      goalId: created.goalId,
      budget: { turnBudget: null },
    });
  });

  it('SetGoalBudget ignores a stale call from a replaced goal turn', async () => {
    await goals.createGoal({ objective: 'old task' });
    publishCoreTurnStarted(eventBus, 1);
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });

    const results = await executeGoalCalls(
      [goalToolCall('call_old_budget', 'SetGoalBudget', { value: 5, unit: 'turns' })],
      1,
    );

    expect(results[0]?.result.output).toBe(
      'Goal changed since this turn started; ignored stale goal tool call.',
    );
    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      budget: { turnBudget: null },
    });
  });

  it('SetGoalBudget applies a delayed execution to a goal created earlier in the same batch', async () => {
    publishCoreTurnStarted(eventBus, 2);

    const results = await executeGoalCalls(
      [
        goalToolCall('call_create', 'CreateGoal', { objective: 'new task' }),
        goalToolCall('call_budget', 'SetGoalBudget', { value: 5, unit: 'turns' }),
      ],
      2,
    );

    expect(results.find((result) => result.toolName === 'SetGoalBudget')?.result.output).toBe(
      'Goal budget set: 5 turns.',
    );
    expect(goals.getGoal().goal).toMatchObject({
      objective: 'new task',
      budget: { turnBudget: 5 },
    });
  });

  it('SetGoalBudget applies a same-batch budget to the replacement goal', async () => {
    await goals.createGoal({ objective: 'old task' });
    publishCoreTurnStarted(eventBus, 3);

    const results = await executeGoalCalls(
      [
        goalToolCall('call_replace', 'CreateGoal', { objective: 'new task', replace: true }),
        goalToolCall('call_budget', 'SetGoalBudget', { value: 5, unit: 'turns' }),
      ],
      3,
    );

    expect(results.find((result) => result.toolName === 'SetGoalBudget')?.result.output).toBe(
      'Goal budget set: 5 turns.',
    );
    expect(goals.getGoal().goal).toMatchObject({
      objective: 'new task',
      budget: { turnBudget: 5 },
    });
  });

  it('UpdateGoal accepts only active / complete / blocked statuses', () => {
    for (const status of ['active', 'complete', 'blocked']) {
      expect(UpdateGoalToolInputSchema.safeParse({ status }).success).toBe(true);
    }
    expect(UpdateGoalToolInputSchema.safeParse({ status: 'blocked', reason: 'x' }).success).toBe(
      false,
    );
    for (const status of ['paused', 'impossible', 'cancelled', '']) {
      expect(UpdateGoalToolInputSchema.safeParse({ status }).success).toBe(false);
    }
  });

  it('UpdateGoal forbids model-driven goal pauses', async () => {
    await goals.createGoal({ objective: 'work' });
    const validator = compileToolArgsValidator(updateGoalTool.parameters);

    expect(validateToolArgs(validator, { status: 'paused' })).not.toBeNull();

    const preparation = await prepareNativeTool(updateGoalTool, { status: 'paused' } as never);
    if (preparation?.type !== 'synthetic') throw new Error('expected synthetic preparation');
    expect(preparation.result.outcome).toBe('failed');
    expect(toolResultText(preparation.result)).toBe(
      'Invalid goal status. Use `active`, `complete`, or `blocked`.',
    );
    expect(goals.getGoal().goal?.status).toBe('active');
  });

  it('UpdateGoal complete returns the completion summary prompt with a stopTurn structure field', async () => {
    await goals.createGoal({ objective: 'ship it' });
    const result = await executeTool(updateGoalTool, {
      turnId: 0,
      toolCallId: 'call_c',
      args: { status: 'complete' },
      signal,
    });

    expect(result.stopTurn).toBe(true);
    const output = toolResultText(result);
    expect(output).toContain('Goal completed successfully');
    expect(output).toContain('Worked');
    expect(output).toContain('Write a concise final message for the user');
  });

  it('UpdateGoal blocked returns the blocked-reason prompt with a stopTurn structure field', async () => {
    await goals.createGoal({ objective: 'ship it' });
    const result = await executeTool(updateGoalTool, {
      turnId: 0,
      toolCallId: 'call_b',
      args: { status: 'blocked' },
      signal,
    });

    expect(result.stopTurn).toBe(true);
    const output = toolResultText(result);
    expect(output).toContain('Goal blocked.');
    expect(output).toContain('Worked');
    expect(output).toContain('concrete blocker');
  });

  it('UpdateGoal does not apply a delayed outcome to a replacement goal', async () => {
    await goals.createGoal({ objective: 'old task' });
    const args = { status: 'complete' } as const;
    const preparation = await prepareNativeTool(updateGoalTool, args);
    if (preparation?.type !== 'execute') throw new Error('preparation should be executable');
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });

    const result = await executePreparedTool(updateGoalTool, preparation, {
      turnId: 0,
      toolCallId: 'call_old_outcome',
      args,
      signal,
    });

    expect(toolResultText(result)).toBe('Goal not completed: the current goal changed.');
    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      status: 'active',
    });
  });

  it('UpdateGoal does not apply a no-goal outcome to an externally created goal', async () => {
    const args = { status: 'complete' } as const;
    const preparation = await prepareNativeTool(updateGoalTool, args);
    if (preparation?.type !== 'execute') throw new Error('preparation should be executable');
    const created = await goals.createGoal({ objective: 'external task' });

    const result = await executePreparedTool(updateGoalTool, preparation, {
      turnId: 0,
      toolCallId: 'call_old_outcome',
      args,
      signal,
    });

    expect(toolResultText(result)).toBe('Goal not completed: the current goal changed.');
    expect(goals.getGoal().goal).toMatchObject({
      goalId: created.goalId,
      status: 'active',
    });
  });

  it.each([
    ['complete', null, 'Goal completed successfully'],
    ['blocked', 'blocked', 'Goal blocked.'],
  ] as const)(
    'UpdateGoal applies %s to a goal replaced earlier in the same batch',
    async (updateStatus, expectedCurrentStatus, expectedOutput) => {
      await goals.createGoal({ objective: 'old task' });
      publishCoreTurnStarted(eventBus, 4);

      const results = await executeGoalCalls(
        [
          goalToolCall('call_replace', 'CreateGoal', { objective: 'new task', replace: true }),
          goalToolCall('call_outcome', 'UpdateGoal', { status: updateStatus }),
        ],
        4,
      );

      const outcome = results.find((result) => result.toolName === 'UpdateGoal')?.result;
      expect(outcome?.output).toContain(expectedOutput);
      expect(goals.getGoal().goal?.status ?? null).toBe(expectedCurrentStatus);
    },
  );

  it.each([
    ['complete', null, 'Goal completed successfully'],
    ['blocked', 'blocked', 'Goal blocked.'],
  ] as const)(
    'UpdateGoal applies %s when the goal was created earlier in the same batch',
    async (updateStatus, expectedCurrentStatus, expectedOutput) => {
      publishCoreTurnStarted(eventBus, 5);

      const results = await executeGoalCalls(
        [
          goalToolCall('call_create', 'CreateGoal', { objective: 'new task', replace: true }),
          goalToolCall('call_outcome', 'UpdateGoal', { status: updateStatus }),
        ],
        5,
      );

      const outcome = results.find((result) => result.toolName === 'UpdateGoal')?.result;
      expect(outcome?.output).toContain(expectedOutput);
      expect(goals.getGoal().goal?.status ?? null).toBe(expectedCurrentStatus);
    },
  );

  it('UpdateGoal reports no active goal when completing/blocking/resuming without one', async () => {
    const doneResult = await executeTool(updateGoalTool, {
      turnId: 0,
      toolCallId: 'call_n1',
      args: { status: 'complete' },
      signal,
    });
    expect(doneResult.outcome).toEqual({ type: 'success' });
    expect(toolResultText(doneResult)).toBe('Goal not completed: no active goal.');

    const blockedResult = await executeTool(updateGoalTool, {
      turnId: 0,
      toolCallId: 'call_n2',
      args: { status: 'blocked' },
      signal,
    });
    expect(blockedResult.outcome).toEqual({ type: 'success' });
    expect(toolResultText(blockedResult)).toBe('Goal not blocked: no active goal.');

    const resumedResult = await executeTool(updateGoalTool, {
      turnId: 0,
      toolCallId: 'call_n3',
      args: { status: 'active' },
      signal,
    });
    expect(resumedResult.outcome).toEqual({ type: 'success' });
    expect(toolResultText(resumedResult)).toBe('Goal not resumed: no current goal.');
  });

  async function countGoalTurn(turnId: number): Promise<void> {
    const abortController = new AbortController();
    publishCoreTurnStarted(eventBus, turnId);
    await runStepStarting(
      stubLoopHookRegistry(loopService).hook,
      { turnId, step: 1, messages: loopService.rawHistory(), profile: {} },
      abortController.signal,
    );
  }

  async function executeGoalCalls(
    calls: ToolCall[],
    turnId: number,
  ): Promise<ExecutedAgentToolResult[]> {
    return executeAgentTool(toolExecutor, calls, { turnId, signal });
  }

  function goalToolCall(
    id: string,
    name: 'CreateGoal' | 'GetGoal' | 'SetGoalBudget' | 'UpdateGoal',
    args: Record<string, unknown>,
  ): ToolCall {
    return { type: 'function', id, name, arguments: JSON.stringify(args) };
  }
});

