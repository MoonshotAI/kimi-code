import { providerHttpError } from '../../harness/index';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PassThrough, Readable, type Writable } from 'node:stream';

import { isUserCancellation } from '#/_base/utils/abort';
import { TurnEnded } from '#/agent/loop/turnOps';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { createToolMessage } from '@moonshot-ai/core/llm/message';

import type { IDisposable } from '#/_base/di/lifecycle';
import { USER_PROMPT_ORIGIN, type PromptOrigin } from '#/agent/contextMemory/types';
import { AgentGoalService, IAgentGoalService } from '#/features/goal/goalService';
import { IGoalDeadlineScheduler } from '#/features/goal/goalDeadlineScheduler';

import { GoalUpdate, GoalUpdated } from '#/features/goal/goalOps';
import { PromptCompleted, PromptStarted, PromptSteered, PromptSubmitted } from '#/agent/prompt/promptEvents';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IAgentTaskService } from '#/agent/task/task';
import { installControlledTask, startControlledTaskInLoop } from '../../agent/task/stubs';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { UpdateGoalToolInputSchema } from '#/features/goal/tools/update-goal/update-goal';
import {
  createMaxStepsExceededError,
  IAgentLoopService,
  type AfterStepContext,
  type PromptHandle,
} from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode, PermissionPolicyResult } from '#/agent/permissionPolicy/types';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import type { WireRecord } from '#/wire/record';
import { IEventBus } from '#/app/event/eventBus';
import { APIConnectionError, APIStatusError } from '#/provider-catalog/errors';
import type { ToolCall } from '#human/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { ErrorCodes, Error2, errorInfo, toKimiErrorPayload } from '#/errors';
import type { ExecutableTool, RunnableToolExecution } from '#/tool/toolContract';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import {
  InMemoryWireRecordPersistence,
  agentService,
  appService,
  createTestAgent as createHarnessTestAgent,
  execEnvServices,
  permissionModeServices,
  createMockProvider,
  telemetryServices,
  type TestAgentContext,
  type TestAgentOptions,
  type TestAgentServiceOverride,
  wireRecordPersistenceServices,
} from '../../harness';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubFlag } from '../../app/flag/stubs';
import { IFlagService } from '#/app/flag/flag';
import { stubLoopWithHooks, type StubLoop, type StubTurn } from '../../agent/loop/stubs';
import { stubToolExecutorEvents, type ToolExecutorEventStubs } from '../../agent/toolExecutor/stubs';
import { executeLegacyTool, type LegacyExecutionResult } from '../../agent/toolExecutor/execute';
import { stubAgentSwarm } from './stubs';
import { stubAgentContext } from '../../agent/agentContext/stubs';

function createUnrestoredTestAgent(
  ...inputs: readonly (TestAgentServiceOverride | TestAgentOptions)[]
): TestAgentContext {
  return createHarnessTestAgent(agentService(IAgentSwarmService, stubAgentSwarm()), ...inputs);
}

function createTestAgent(
  ...inputs: readonly (TestAgentServiceOverride | TestAgentOptions)[]
): TestAgentContext {
  const context = createUnrestoredTestAgent(...inputs);
  return context;
}

const testAgent = createTestAgent;

type GoalServiceTestManager = IAgentGoalService;
type GoalRecord = WireRecord & { type: `goal.${string}` };
type TurnEndedInput = {
  readonly reason: TurnEnded['reason'];
  readonly error?: unknown;
};

const GOAL_CONTINUATION_ORIGIN: PromptOrigin = { kind: 'system_trigger', name: 'goal_continuation' };

interface ManualDeadline {
  readonly dueAt: number;
  readonly callback: () => void;
  cancelled: boolean;
}

class ManualGoalDeadlineScheduler implements IGoalDeadlineScheduler {
  declare readonly _serviceBrand: undefined;

  private currentTime = 0;
  private readonly deadlines = new Set<ManualDeadline>();

  now(): number {
    return this.currentTime;
  }

  schedule(delayMs: number, callback: () => void): IDisposable {
    const deadline: ManualDeadline = {
      dueAt: this.currentTime + Math.max(0, delayMs),
      callback,
      cancelled: false,
    };
    this.deadlines.add(deadline);
    return {
      dispose: () => {
        deadline.cancelled = true;
        this.deadlines.delete(deadline);
      },
    };
  }

  advanceBy(deltaMs: number): void {
    this.currentTime += deltaMs;
    while (true) {
      const due = [...this.deadlines]
        .filter((deadline) => !deadline.cancelled && deadline.dueAt <= this.currentTime)
        .toSorted((left, right) => left.dueAt - right.dueAt)[0];
      if (due === undefined) return;
      this.deadlines.delete(due);
      due.callback();
    }
  }
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function blockingGenerate(): {
  readonly requester: NonNullable<TestAgentOptions['generate']>;
  readonly started: Promise<void>;
  readonly signal: () => AbortSignal;
} {
  const started = deferred();
  let activeSignal: AbortSignal | undefined;
  const requester = createMockProvider((request, signal) => {
    const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
    activeSignal = options?.signal;
    started.resolve();
    return waitForAbort(options!.signal!);
  });
  return {
    requester,
    started: started.promise,
    signal: () => {
      if (activeSignal === undefined) throw new Error('LLM request has not started');
      return activeSignal;
    },
  };
}

const zeroUsage: TokenUsage = {
  inputCacheRead: 0,
  inputCacheCreation: 0,
  inputOther: 0,
  output: 0,
};

function goalRecords(records: readonly WireRecord[]): readonly GoalRecord[] {
  return records.filter((record): record is GoalRecord => record.type.startsWith('goal.'));
}

async function restoreGoalRecords(
  ctx: TestAgentContext,
  goals: IAgentGoalService,
  records: readonly WireRecord[],
): Promise<void> {
  goals.getGoal();
  await ctx.restore(records as readonly WireRecord[]);
}

function makeTurn(id: number): StubTurn {
  return {
    id,
    signal: new AbortController().signal,
    ready: Promise.resolve(),
    result: Promise.resolve({ type: 'completed', steps: 0, truncated: false }),
    cancel: () => true,
  };
}

async function runGoalStep(loopService: StubLoop, turn: StubTurn): Promise<boolean> {
  const step = {
    turnId: turn.id,
    step: 1,
    firstStepOfTurn: true,
    signal: turn.signal,
  };
  const afterStep: AfterStepContext = {
    turnId: turn.id,
    step: 1,
    firstStepOfTurn: true,
    signal: turn.signal,
    usage: zeroUsage,
    finishReason: 'completed' as const,
    tools: [],
    stopTurn: false,
  };
  await loopService.hooks.onWillBeginStep.run(step);
  await loopService.hooks.onDidFinishStep.run(afterStep);
  return loopService.drainNextBatch() !== undefined;
}

async function recordStepUsage(
  usageService: TestAgentContext['usage'],
  goals: IAgentGoalService,
  turn: StubTurn,
  usage: TokenUsage,
): Promise<boolean> {
  await usageService.record('mock-model', usage, { type: 'turn', turnId: turn.id, step: 1 });
  return goals.getGoal().goal?.budget.overBudget === true;
}

async function runTerminalUpdateGoalResult(
  loopService: StubLoop,
  turn: StubTurn,
  status: 'complete' | 'blocked',
  output: string,
): Promise<void> {
  const toolCall: ToolCall = {
    type: 'function',
    id: 'call_update_goal',
    name: 'UpdateGoal',
    arguments: JSON.stringify({ status }),
  };
  await loopService.hooks.onDidFinishStep.run({
    turnId: turn.id,
    step: 1,
    firstStepOfTurn: true,
    signal: turn.signal,
    usage: zeroUsage,
    finishReason: 'completed',
    tools: [{
      toolCall,
      outcome: {
        type: 'succeeded',
        message: createToolMessage(toolCall.id, [{ type: 'text', text: output }], {
          source: 'tool',
        }),
      },
      result: { output },
    }],
    stopTurn: false,
  });
}

async function executeToolCall(
  toolExecutor: IAgentToolExecutorService,
  turn: StubTurn,
  toolCall: ToolCall,
): Promise<LegacyExecutionResult[]> {
  return executeLegacyTool(toolExecutor, [toolCall], {
    turnId: turn.id,
    signal: turn.signal,
  });
}

function endTurn(
  eventBus: IEventBus,
  turn: StubTurn,
  result: TurnEndedInput = { reason: 'completed' },
): void {
  const error = result.error !== undefined ? toKimiErrorPayload(result.error) : undefined;
  eventBus.publish(
    new TurnEnded({ agentId: 'main',
      turnId: turn.id,
      reason: result.reason,
      error,
      durationMs: 0,
    }),
  );
}

describe('AgentGoalService', () => {
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let goals: GoalServiceTestManager;
  let records: WireRecord[];
  let events: GoalUpdated[];
  let telemetry: TelemetryRecord[];

  beforeEach(() => {
    const persistence = new InMemoryWireRecordPersistence();
    telemetry = [];
    events = [];
    ctx = createTestAgent(
      wireRecordPersistenceServices(persistence),
      telemetryServices(recordingTelemetry(telemetry)),
    );
    context = ctx.get(IAgentLoopService);
    goals = ctx.get(IAgentGoalService);
    records = persistence.records;
    const eventBus = ctx.get(IEventBus);
    eventBus.subscribe(GoalUpdated, (event) => events.push(event));
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  describe('AgentGoalService creation', () => {
    it('creates a goal and exposes it through getGoal', async () => {
      const snapshot = await goals.createGoal({ objective: 'Ship feature X' });

      expect(snapshot.objective).toBe('Ship feature X');
      expect(snapshot.status).toBe('active');
      expect(goals.getGoal().goal?.goalId).toBe(snapshot.goalId);
    });

    it('stores a completion criterion when provided', async () => {
      const snapshot = await goals.createGoal({
        objective: 'Ship feature X',
        completionCriterion: ' tests pass ',
      });

      expect(snapshot.completionCriterion).toBe('tests pass');
      expect(goals.getGoal().goal?.completionCriterion).toBe('tests pass');
    });

    it('truncates an over-long completion criterion instead of failing', async () => {
      const snapshot = await goals.createGoal({
        objective: 'Ship feature X',
        completionCriterion: 'c'.repeat(4001),
      });

      expect(snapshot.completionCriterion).toBe('c'.repeat(4000));
      expect(goals.getGoal().goal?.completionCriterion).toBe('c'.repeat(4000));
    });

    it('sets no default work caps when none is provided', async () => {
      const snapshot = await goals.createGoal({ objective: 'Do work' });

      expect(snapshot.budget.turnBudget).toBeNull();
      expect(snapshot.budget.tokenBudget).toBeNull();
      expect(snapshot.budget.wallClockBudgetMs).toBeNull();
      expect(snapshot.budget.overBudget).toBe(false);
    });

    it('rejects empty and too-long objectives', async () => {
      await expect(goals.createGoal({ objective: '   ' })).rejects.toMatchObject({
        code: ErrorCodes.GOAL_OBJECTIVE_EMPTY,
      });
      await expect(goals.createGoal({ objective: 'x'.repeat(4001) })).rejects.toMatchObject({
        code: ErrorCodes.GOAL_OBJECTIVE_TOO_LONG,
      });
    });

    it('rejects duplicate active, paused, and blocked goals without replace', async () => {
      await goals.createGoal({ objective: 'first' });
      await expect(goals.createGoal({ objective: 'second' })).rejects.toMatchObject({
        code: ErrorCodes.GOAL_ALREADY_EXISTS,
      });
      await goals.pauseGoal();
      await expect(goals.createGoal({ objective: 'second' })).rejects.toMatchObject({
        code: ErrorCodes.GOAL_ALREADY_EXISTS,
      });
      await goals.resumeGoal();
      await goals.markBlocked({ reason: 'stuck' });
      await expect(goals.createGoal({ objective: 'second' })).rejects.toMatchObject({
        code: ErrorCodes.GOAL_ALREADY_EXISTS,
      });
    });

    it('replaces an existing goal when replace is set', async () => {
      const first = await goals.createGoal({ objective: 'first' });
      const second = await goals.createGoal({ objective: 'second', replace: true });
      await ctx.wire.flush();

      expect(second.goalId).not.toBe(first.goalId);
      expect(goals.getGoal().goal?.objective).toBe('second');
      expect(goalRecords(records).map((record) => record.type)).toEqual([
        'goal.create',
        'goal.clear',
        'goal.create',
      ]);
    });

    it('cancels with dispatcher-style empty input', async () => {
      await goals.createGoal({ objective: 'work' });
      const removed = await goals.cancelGoal({});
      expect(removed.status).toBe('active');
      expect(goals.getGoal().goal).toBeNull();
    });
  });

  describe('AgentGoalService objective edit', () => {
    it('changes only the objective of an active goal and notifies clients', async () => {
      const created = await goals.createGoal({ objective: 'old task', completionCriterion: 'tests pass' });
      await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 100 } }, 'model');
      await goals.incrementTurn();
      await goals.recordTokenUsage(7);
      const before = goals.getGoal().goal!;
      events.length = 0;

      const edited = await goals.editGoalObjective({ objective: '  new task  ' });

      expect(edited).toEqual({ ...before, objective: 'new task', wallClockMs: edited.wallClockMs });
      expect(edited).toMatchObject({
        goalId: created.goalId,
        status: 'active',
        completionCriterion: 'tests pass',
        turnsUsed: 1,
        tokensUsed: 7,
      });
      expect(goals.getGoal().goal?.objective).toBe('new task');
      expect(events).toHaveLength(1);
      expect(events[0]?.snapshot).toEqual(edited);
      expect(events[0]?.change).toBeUndefined();
      expect(records).toContainEqual(
        expect.objectContaining({ type: 'goal.update', objective: 'new task' }),
      );
    });

    it('keeps a blocked goal in its status', async () => {
      const created = await goals.createGoal({ objective: 'old task' });
      await goals.markBlocked({ reason: 'need creds' });
      const terminalReason = goals.getGoal().goal?.terminalReason;

      const edited = await goals.editGoalObjective({ objective: 'new task' });

      expect(edited).toMatchObject({
        goalId: created.goalId,
        objective: 'new task',
        status: 'blocked',
        terminalReason,
      });
    });

    it('does not record or emit anything when the objective is unchanged', async () => {
      await goals.createGoal({ objective: 'same task' });
      const recordCount = records.length;
      events.length = 0;

      await goals.editGoalObjective({ objective: ' same task ' });

      expect(records).toHaveLength(recordCount);
      expect(events).toHaveLength(0);
    });

    it('rejects a missing goal', async () => {
      await expect(goals.editGoalObjective({ objective: 'new task' })).rejects.toMatchObject({
        code: 'goal.not_found',
      });
    });

    it('rejects a goal still in complete status', async () => {
      await goals.createGoal({ objective: 'old task' });
      void ctx.get(IEventDispatcher).dispatch(new GoalUpdate({ agentId: 'main', status: 'complete' }));

      await expect(goals.editGoalObjective({ objective: 'new task' })).rejects.toMatchObject({
        code: 'goal.status_invalid',
      });
      expect(goals.getGoal().goal?.objective).toBe('old task');
    });

    it('rejects empty text and keeps the objective', async () => {
      await goals.createGoal({ objective: 'old task' });

      await expect(goals.editGoalObjective({ objective: '   ' })).rejects.toMatchObject({
        code: 'goal.objective_empty',
      });
      expect(goals.getGoal().goal?.objective).toBe('old task');
    });
  });

  describe('AgentGoalService lifecycle', () => {
    it('emits typed lifecycle and completion changes', async () => {
      await goals.createGoal({ objective: 'work', completionCriterion: 'tests pass' });
      expect(events.at(-1)?.change).toBeUndefined();

      await goals.pauseGoal();
      expect(events.at(-1)?.change).toMatchObject({ kind: 'lifecycle', status: 'paused' });

      await goals.resumeGoal();
      expect(events.at(-1)?.change).toMatchObject({ kind: 'lifecycle', status: 'active' });

      await goals.markComplete({ reason: 'done' }, 'model');
      const completion = events.find((event) => event.change?.kind === 'completion')?.change;
      expect(completion).toMatchObject({ kind: 'completion', status: 'complete', reason: 'done' });
      expect(goals.getGoal().goal).toBeNull();
      expect(events.at(-1)?.snapshot).toBeNull();
    });

    it('keeps blocked goals resumable', async () => {
      await goals.createGoal({ objective: 'work', completionCriterion: 'tests pass' });
      const blocked = await goals.markBlocked({ reason: 'need creds' });
      expect(blocked?.status).toBe('blocked');
      expect(blocked?.terminalReason).toBe('need creds');

      const resumed = await goals.resumeGoal();
      expect(resumed.status).toBe('active');
      expect(resumed.terminalReason).toBeUndefined();
    });

    it('accepts a steer during a real goal continuation with the same prompt lifecycle', async () => {
      await ctx.restorePersisted();
      ctx.mockNextResponse({ type: 'text', text: 'Made progress.' });
      const endedTurnIds: number[] = [];
      const endedTurnReasons: string[] = [];
      const continuationTurnIds: number[] = [];
      const promptLifecycle: string[] = [];
      const eventBus = ctx.get(IEventBus);
      eventBus.subscribe(TurnEnded, (event) => {
        endedTurnIds.push(event.turnId);
        endedTurnReasons.push(event.reason);
      });
      eventBus.subscribe(TurnStarted, (event) => {
        if (
          event.origin.kind === 'system_trigger' &&
          event.origin.name === 'goal_continuation'
        ) {
          continuationTurnIds.push(event.turnId);
        }
      });
      eventBus.subscribe(PromptSubmitted, (event) => promptLifecycle.push(`submitted:${event.promptId}`));
      eventBus.subscribe(PromptStarted, (event) => promptLifecycle.push(`started:${event.promptId}`));
      eventBus.subscribe(PromptSteered, (event) => promptLifecycle.push(`steered:${event.activePromptId}`));
      eventBus.subscribe(PromptCompleted, (event) => promptLifecycle.push(`completed:${event.promptId}`));
      const loop = ctx.get(IAgentLoopService);
      const continuationStarted = deferred();
      const continuationRelease = deferred();
      let armed = true;
      loop.hooks.onWillBeginStep.register('test-hold-goal-continuation', async (_hookCtx, next) => {
        if (armed) {
          armed = false;
          continuationStarted.resolve();
          await continuationRelease.promise;
        }
        await next();
      });

      await goals.createGoal({ objective: 'finish the task' });
      await goals.markBlocked({ reason: 'need credentials' });
      const [resumed, repeated] = await Promise.all([
        goals.resumeGoal({ continueIfBlocked: true }),
        goals.resumeGoal({ continueIfBlocked: true }),
      ]);
      expect(resumed.status).toBe('active');
      expect(repeated.status).toBe('active');
      await continuationStarted.promise;
      const activePromptId = loop.snapshot().activePromptId!;
      expect(loop.snapshot()).toMatchObject({ activeTurnId: 0, activePromptId: expect.any(String) });

      const steer = ctx.rpc.steer({ input: [{ type: 'text', text: 'steer during goal' }] });
      await goals.markBlocked({ reason: 'stop after the steered response' });
      continuationRelease.resolve();
      const result = await steer;
      await loop.settled();
      await vi.waitFor(() => expect(promptLifecycle).toContain(`completed:${activePromptId}`));

      expect(result).toMatchObject({ turn_id: 1, state: 'running', steered: true });
      expect(ctx.llmCalls).toHaveLength(1);
      expect(JSON.stringify(ctx.llmCalls[0])).toContain('steer during goal');
      expect(continuationTurnIds).toEqual([0]);
      expect(endedTurnIds).toEqual([0, 1]);
      expect(endedTurnReasons).toEqual(['completed', 'completed']);
      expect(promptLifecycle.filter((entry) => entry.endsWith(`:${activePromptId}`))).toEqual([
        `submitted:${activePromptId}`,
        `started:${activePromptId}`,
        `steered:${activePromptId}`,
        `completed:${activePromptId}`,
      ]);
      expect(loop.history().find((entry) => entry.origin?.kind === 'system_trigger')?.origin).toEqual({
        kind: 'system_trigger',
        name: 'goal_continuation',
      });
      expect(goals.getGoal().goal?.status).toBe('blocked');
    });

    it('pauseOnInterrupt parks active goals and no-ops for stopped goals', async () => {
      await goals.createGoal({ objective: 'work', completionCriterion: 'tests pass' });
      const paused = await goals.pauseOnInterrupt({ reason: 'Paused after interruption' });
      expect(paused?.status).toBe('paused');
      expect(paused?.terminalReason).toBe('Paused after interruption');

      expect(await goals.pauseOnInterrupt({ reason: 'again' })).toBeNull();
      expect(goals.getGoal().goal?.status).toBe('paused');
    });

    it('cancelGoal discards the goal and throws when missing', async () => {
      await ctx.restorePersisted();
      await goals.createGoal({ objective: 'work' });
      const removed = await goals.cancelGoal();
      expect(removed.status).toBe('active');
      expect(goals.getGoal()).toEqual({ goal: null });
      context.flushReminders();
      const reminder = context.history().at(-1);
      expect(reminder?.origin).toEqual({
        kind: 'injection',
        variant: 'goal_cancelled',
      });
      expect(JSON.stringify(reminder?.content)).toContain('Ignore earlier active-goal reminders');
      await expect(goals.cancelGoal()).rejects.toMatchObject({ code: ErrorCodes.GOAL_NOT_FOUND });
    });

    it('forbids model-driven goal pauses', async () => {
      await goals.createGoal({ objective: 'work' });
      const tool = ctx.get(IAgentToolRegistryService).resolve('UpdateGoal');
      if (tool === undefined) throw new Error('UpdateGoal should be registered');

      for (const status of ['active', 'complete', 'blocked']) {
        expect(UpdateGoalToolInputSchema.safeParse({ status }).success).toBe(true);
      }
      for (const status of ['paused', 'impossible', 'cancelled', '']) {
        expect(UpdateGoalToolInputSchema.safeParse({ status }).success).toBe(false);
      }

      const execution = tool.resolveExecution({ status: 'paused' } as never);
      expect(execution).toMatchObject({
        isError: true,
        output: 'Invalid goal status. Use `active`, `complete`, or `blocked`.',
      });
      expect(goals.getGoal().goal?.status).toBe('active');
    });
  });

  describe('AgentGoalService accounting and budgets', () => {
    it('counts tokens and turns only while active', async () => {
      await goals.createGoal({ objective: 'work' });
      await goals.recordTokenUsage(30);
      await goals.incrementTurn();
      expect(goals.getGoal().goal).toMatchObject({ tokensUsed: 30, turnsUsed: 1 });

      await goals.pauseGoal();
      await goals.recordTokenUsage(12);
      await goals.incrementTurn();
      expect(goals.getGoal().goal).toMatchObject({ tokensUsed: 30, turnsUsed: 1 });
    });

    it('sets budget limits through SetGoalBudget-style updates', async () => {
      await goals.createGoal({ objective: 'work' });
      const snapshot = await goals.setBudgetLimits(
        {
          budgetLimits: { tokenBudget: 100, turnBudget: 2, wallClockBudgetMs: 1000 },
        },
        'model',
      );

      expect(snapshot.budget.tokenBudget).toBe(100);
      expect(snapshot.budget.turnBudget).toBe(2);
      expect(snapshot.budget.wallClockBudgetMs).toBe(1000);
    });

    it('blocks when a token budget is reached', async () => {
      await goals.createGoal({ objective: 'work' });
      await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 10 } }, 'model');

      const snapshot = await goals.recordTokenUsage(10);

      expect(snapshot).toMatchObject({
        status: 'blocked',
        tokensUsed: 10,
        terminalReason: 'Blocked after goal budget reached: token budget 10',
      });
      expect(goals.getGoal().goal).toMatchObject({
        status: 'blocked',
        budget: {
          tokenBudgetReached: true,
          overBudget: true,
        },
      });
    });

    it('blocks when a newly set budget is already exhausted', async () => {
      await goals.createGoal({ objective: 'work' });
      await goals.incrementTurn();

      const snapshot = await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');

      expect(snapshot).toMatchObject({
        status: 'blocked',
        terminalReason: 'Blocked after goal budget reached: turn budget 1',
      });
    });

    it('tracks telemetry without goal text', async () => {
      await goals.createGoal({ objective: 'private objective', replace: true });
      await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 100 } }, 'model');
      await goals.incrementTurn();
      await goals.pauseGoal({ reason: 'private pause reason' });
      await goals.resumeGoal();
      await goals.markComplete({ reason: 'private completion reason' }, 'model');

      expect(telemetry.map((record) => record.event)).toEqual([
        'goal_created',
        'goal_budget_set',
        'goal_continued',
        'goal_status_changed',
        'goal_status_changed',
        'goal_status_changed',
        'goal_cleared',
      ]);
      expect(telemetry[0]?.properties).toEqual({
        agent_id: 'main',
        actor: 'user',
        replace: true,
        mode: 'agent',
        model: 'mock-model',
        protocol: 'openai',
        provider_type: 'kimi',
      });
      expect(telemetry[1]?.properties).toMatchObject({ actor: 'model', has_token_budget: true });
      expect(telemetry[3]?.properties).toMatchObject({ status: 'paused', actor: 'user' });
      expect(JSON.stringify(telemetry)).not.toContain('private objective');
      expect(JSON.stringify(telemetry)).not.toContain('private pause reason');
      expect(JSON.stringify(telemetry)).not.toContain('private completion reason');
    });
  });

  describe('AgentGoalService records', () => {
    it('records only replay-relevant create/update/clear fields', async () => {
      await goals.createGoal({ objective: 'work', completionCriterion: 'tests pass' });
      await goals.recordTokenUsage(5);
      await goals.incrementTurn();
      await goals.setBudgetLimits({ budgetLimits: { turnBudget: 2 } }, 'model');
      await goals.markBlocked({ reason: 'stuck' });
      await goals.resumeGoal();
      await goals.cancelGoal();
      await ctx.wire.flush();

      const recordsWithoutMetadata = goalRecords(records);
      expect(recordsWithoutMetadata).toEqual([
        expect.objectContaining({
          type: 'goal.create',
          goalId: expect.any(String),
          objective: 'work',
          completionCriterion: 'tests pass',
          wallClockResumedAt: expect.any(Number),
        }),
        expect.objectContaining({ type: 'goal.update', tokensUsed: 5 }),
        expect.objectContaining({ type: 'goal.update', turnsUsed: 1 }),
        expect.objectContaining({
          type: 'goal.update',
          budgetLimits: { turnBudget: 2 },
        }),
        expect.objectContaining({
          type: 'goal.update',
          status: 'blocked',
          reason: 'stuck',
          actor: 'runtime',
        }),
        expect.objectContaining({
          type: 'goal.update',
          status: 'active',
          wallClockResumedAt: expect.any(Number),
          actor: 'user',
        }),
        expect.objectContaining({ type: 'goal.clear' }),
      ]);
      expect(recordsWithoutMetadata[0]).not.toHaveProperty('actor');
      expect(recordsWithoutMetadata[0]).not.toHaveProperty('budgetLimits');
      expect(recordsWithoutMetadata[1]).not.toHaveProperty('goalId');
      expect(recordsWithoutMetadata[1]).not.toHaveProperty('status');
      expect(recordsWithoutMetadata.at(-1)).not.toHaveProperty('goalId');
      expect(recordsWithoutMetadata.at(-1)).not.toHaveProperty('reason');
    });

    it('restores state from patch records', async () => {
      await restoreGoalRecords(ctx, goals, [
        {
          type: 'goal.create',
          goalId: 'g1',
          objective: 'work',
          completionCriterion: 'tests pass',
          time: Date.parse('2026-01-01T00:00:00.000Z'),
        },
        { type: 'goal.update', tokensUsed: 5 },
        { type: 'goal.update', turnsUsed: 1 },
        { type: 'goal.update', budgetLimits: { turnBudget: 2 } },
        { type: 'goal.update', status: 'blocked', reason: 'stuck' },
      ]);

      expect(goals.getGoal().goal).toMatchObject({
        objective: 'work',
        completionCriterion: 'tests pass',
        status: 'blocked',
        terminalReason: 'stuck',
        tokensUsed: 5,
        turnsUsed: 1,
      });
      expect(goals.getGoal().goal?.budget.turnBudget).toBe(2);
    });

    it('normalizes active replayed goals to paused', async () => {
      await ctx.dispose();
      const persistence = new InMemoryWireRecordPersistence();
      ctx = createUnrestoredTestAgent(
        wireRecordPersistenceServices(persistence),
        telemetryServices(recordingTelemetry(telemetry)),
      );
      context = ctx.get(IAgentLoopService);
      goals = ctx.get(IAgentGoalService);
      records = persistence.records;
      ctx.get(IEventBus).subscribe(GoalUpdated, (event) => events.push(event));
      await restoreGoalRecords(ctx, goals, [
        {
          type: 'goal.create',
          goalId: 'g1',
          objective: 'resume me',
        },
      ]);

      expect(goals.getGoal().goal).toMatchObject({
        status: 'paused',
        terminalReason: 'Paused after agent resume',
      });
      expect(goalRecords(records).filter((record) => record.type === 'goal.update')).toEqual([
        expect.objectContaining({
          type: 'goal.update',
          status: 'paused',
          reason: 'Paused after agent resume',
        }),
      ]);
    });
  });
});

describe('AgentGoalService goal-start review', () => {
  interface ApprovalCall {
    readonly result: Extract<PermissionPolicyResult, { kind: 'ask' }>;
    readonly origin: string;
  }

  const goalStartDisplay: ToolInputDisplay = {
    kind: 'goal_start',
    objective: 'Ship feature X',
    completionCriterion: undefined,
    mode: 'manual',
  };

  let ctx: TestAgentContext | undefined;
  let executorEvents: ToolExecutorEventStubs;
  let approvalCalls: ApprovalCall[];

  function approvalStub(): IAgentToolApprovalService {
    return {
      _serviceBrand: undefined,
      resolvePermissionResolution: async () => undefined,
      requestToolApproval: async (_context, result, origin) => {
        approvalCalls.push({ result, origin });
        return undefined;
      },
      formatDenyMessage: (message) => message,
      formatApprovalRejectionMessage: () => 'rejected',
    };
  }

  async function setup(mode: PermissionMode): Promise<void> {
    approvalCalls = [];
    executorEvents = stubToolExecutorEvents();
    ctx = createTestAgent(
      permissionModeServices(mode),
      agentService(IAgentToolApprovalService, approvalStub()),
      agentService(IAgentToolExecutorService, executorEvents.executor),
    );
    await ctx.restorePersisted();
  }

  afterEach(async () => {
    await ctx?.dispose();
  });

  function createGoalHookContext(display: ToolInputDisplay | undefined): ResolvedToolExecutionHookContext {
    const toolCall: ToolCall = {
      type: 'function',
      id: 'call_create_goal',
      name: 'CreateGoal',
      arguments: JSON.stringify({ objective: 'Ship feature X' }),
    };
    const execution: RunnableToolExecution = {
      description: 'Creating a goal',
      display,
      approvalRule: 'CreateGoal',
      execute: async () => ({ output: '' }),
    };
    return {
      turnId: 1,
      signal: new AbortController().signal,
      toolCall,
      toolCalls: [toolCall],
      args: { objective: 'Ship feature X' },
      execution,
    };
  }

  it('routes a goal_start CreateGoal through toolApproval and applies the mode switch', async () => {
    await setup('manual');
    const hookCtx = createGoalHookContext(goalStartDisplay);

    const decision = await executorEvents.fireBeforeExecute(hookCtx);

    expect(approvalCalls).toHaveLength(1);
    expect(approvalCalls[0]!.origin).toBe('goal-start-review-ask');
    expect(approvalCalls[0]!.result.kind).toBe('ask');
    expect(decision).toBeUndefined();

    const resolved = approvalCalls[0]!.result.resolveApproval?.({
      decision: 'approved',
      selectedLabel: 'yolo',
    });
    expect(resolved).toBeUndefined();
    expect(ctx!.get(IAgentPermissionModeService).mode).toBe('yolo');
  });

  it('does not review CreateGoal in auto mode', async () => {
    await setup('auto');
    const hookCtx = createGoalHookContext(goalStartDisplay);

    const decision = await executorEvents.fireBeforeExecute(hookCtx);

    expect(approvalCalls).toHaveLength(0);
    expect(decision).toBeUndefined();
  });

  it('does not review CreateGoal without a goal_start display', async () => {
    await setup('manual');
    const hookCtx = createGoalHookContext({ kind: 'generic', summary: 'Creating a goal' });

    const decision = await executorEvents.fireBeforeExecute(hookCtx);

    expect(approvalCalls).toHaveLength(0);
    expect(decision).toBeUndefined();
  });

});

describe('AgentGoalService core workflow hooks', () => {
  let ctx: TestAgentContext | undefined;
  let context: IAgentLoopService;
  let goals: IAgentGoalService;
  let loopService: StubLoop;
  let toolExecutor: IAgentToolExecutorService;
  let usageService: TestAgentContext['usage'];
  let eventBus: IEventBus;
  let clock: ManualGoalDeadlineScheduler;

  beforeEach(async () => {
    loopService = stubLoopWithHooks();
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
    clock = new ManualGoalDeadlineScheduler();
    ctx = createTestAgent(
      appService(IGoalDeadlineScheduler, clock),
      agentService(IAgentLoopService, loopService),
      permissionModeServices('auto'),
    );
    context = ctx.get(IAgentLoopService);
    goals = ctx.get(IAgentGoalService);
    toolExecutor = ctx.get(IAgentToolExecutorService);
    usageService = ctx.usage;
    eventBus = ctx.get(IEventBus);
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    await ctx?.dispose();
  });

  async function startLiveContinuation(
    abortResult = true,
  ): Promise<ReturnType<typeof vi.fn<() => boolean>>> {
    const abort = vi.fn<() => boolean>(() => abortResult);
    const turn: StubTurn = { ...makeTurn(41), result: new Promise<never>(() => {}), cancel: () => abort() };
    vi.spyOn(loopService, 'submit').mockReturnValue({ id: 'p' });
    vi.spyOn(loopService, 'promptHandle').mockReturnValue({
      launched: Promise.resolve(turn),
      completion: new Promise(() => {}),
    } as unknown as PromptHandle);

    await goals.createGoal({ objective: 'finish the task' });
    await goals.markBlocked({ reason: 'need credentials' });
    await goals.resumeGoal({ continueIfBlocked: true });
    await Promise.resolve();
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    return abort;
  }

  it('starts a continuation when a user resumes an idle blocked goal', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.markBlocked({ reason: 'need credentials' });

    const resumed = await goals.resumeGoal({ continueIfBlocked: true });

    expect(resumed.status).toBe('active');
    expect(loopService.launches).toHaveLength(1);
    expect(loopService.drainNextBatch(context)).toBeDefined();
    expect(context.history().at(-1)?.origin).toEqual({
      kind: 'system_trigger',
      name: 'goal_continuation',
    });
  });

  it.each([{ status: 'paused' as const }, { status: 'blocked' as const }])(
    'queues a continuation when a live non-goal turn resumes a $status goal',
    async ({ status }) => {
      await goals.createGoal({ objective: 'finish the task' });
      if (status === 'paused') {
        await goals.pauseGoal();
      } else {
        await goals.markBlocked({ reason: 'need credentials' });
      }
      const turn = makeTurn(49);
      eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
      await loopService.hooks.onWillBeginStep.run({
        turnId: turn.id,
        step: 1,
        firstStepOfTurn: true,
        signal: turn.signal,
      });

      await goals.resumeGoal();
      endTurn(eventBus, turn);

      await vi.waitFor(() => {
        expect(loopService.launches).toHaveLength(1);
      });
      expect(loopService.drainNextBatch(context)).toBeDefined();
      expect(context.history().at(-1)?.origin).toEqual({
        kind: 'system_trigger',
        name: 'goal_continuation',
      });
    },
  );

  it('records a live non-goal turn against the paused goal it resumes', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.pauseGoal();
    const turn = makeTurn(50);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await loopService.hooks.onWillBeginStep.run({
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
    });

    await goals.resumeGoal();
    await recordStepUsage(usageService, goals, turn, { ...zeroUsage, output: 5 });
    endTurn(eventBus, turn);

    expect(goals.getGoal().goal).toMatchObject({
      status: 'active',
      turnsUsed: 1,
      tokensUsed: 5,
    });
  });

  it('aborts a live continuation when the user pauses the goal', async () => {
    const abort = await startLiveContinuation();

    await goals.pauseGoal();

    expect(abort).toHaveBeenCalledOnce();
  });

  it('aborts a live continuation when the user cancels the goal', async () => {
    const abort = await startLiveContinuation();

    await goals.cancelGoal();

    expect(abort).toHaveBeenCalledOnce();
  });

  it('aborts a live continuation when the user replaces the goal', async () => {
    const abort = await startLiveContinuation();

    await goals.createGoal({ objective: 'new task', replace: true });

    expect(abort).toHaveBeenCalledOnce();
  });

  it('queues a continuation for a replacement goal created by its current goal turn', async () => {
    await goals.createGoal({ objective: 'old task' });
    const turn = makeTurn(47);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await loopService.hooks.onWillBeginStep.run({
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
    });
    const toolCall: ToolCall = {
      type: 'function',
      id: 'call_replace_goal',
      name: 'CreateGoal',
      arguments: JSON.stringify({ objective: 'new task', replace: true }),
    };
    const results = await executeToolCall(toolExecutor, turn, toolCall);
    expect(results[0]?.result.isError).not.toBe(true);

    endTurn(eventBus, turn);

    await vi.waitFor(() => {
      expect(loopService.launches).toHaveLength(1);
    });
    expect(goals.getGoal().goal).toMatchObject({ objective: 'new task', status: 'active' });
    expect(loopService.drainNextBatch(context)).toBeDefined();
    expect(context.history().at(-1)?.origin).toEqual({
      kind: 'system_trigger',
      name: 'goal_continuation',
    });
  });

  it('leaves the running turn alone when the objective is edited', async () => {
    const created = await goals.createGoal({ objective: 'old task' });
    const turn = makeTurn(70);
    const cancel = vi.spyOn(loopService, 'cancel');
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));

    await goals.editGoalObjective({ objective: 'new task' });

    expect(cancel).not.toHaveBeenCalled();
    expect(turn.signal.aborted).toBe(false);
    expect(goals.getGoal().goal).toMatchObject({ goalId: created.goalId, status: 'active' });
  });

  it('ignores UpdateGoal complete from a turn that started before the objective edit', async () => {
    await goals.createGoal({ objective: 'old task' });
    const turn = makeTurn(71);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await goals.editGoalObjective({ objective: 'new task' });

    const results = await executeToolCall(toolExecutor, turn, {
      type: 'function',
      id: 'call_update_after_edit',
      name: 'UpdateGoal',
      arguments: JSON.stringify({ status: 'complete' }),
    });

    expect(results[0]!.result.output).toContain('The goal objective was edited since this turn started');
    expect(goals.getGoal().goal).toMatchObject({ objective: 'new task', status: 'active' });
  });

  it('ignores UpdateGoal blocked when the objective is edited while the call awaits approval', async () => {
    const created = await goals.createGoal({ objective: 'old task' });
    const turn = makeTurn(74);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    const listener = toolExecutor.registerLegacyStarting((event) => {
      event.waitUntil(async () => {
        await goals.editGoalObjective({ objective: 'new task' });
        return undefined;
      });
    });

    const results = await executeToolCall(toolExecutor, turn, {
      type: 'function',
      id: 'call_update_during_approval',
      name: 'UpdateGoal',
      arguments: JSON.stringify({ status: 'blocked' }),
    });
    listener.dispose();

    expect(results[0]!.result.output).toContain('The goal objective was edited since this turn started');
    expect(goals.getGoal().goal).toMatchObject({
      goalId: created.goalId,
      objective: 'new task',
      status: 'active',
    });
  });

  it('accepts UpdateGoal complete for a goal that replaced the edited goal in the same turn', async () => {
    await goals.createGoal({ objective: 'old task' });
    const turn = makeTurn(75);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await goals.editGoalObjective({ objective: 'new task' });
    await executeToolCall(toolExecutor, turn, {
      type: 'function',
      id: 'call_replace_after_edit',
      name: 'CreateGoal',
      arguments: JSON.stringify({ objective: 'replacement task', replace: true }),
    });

    const results = await executeToolCall(toolExecutor, turn, {
      type: 'function',
      id: 'call_update_after_replace',
      name: 'UpdateGoal',
      arguments: JSON.stringify({ status: 'complete' }),
    });

    expect(results[0]!.result.output).not.toContain('The goal objective was edited since this turn started');
    expect(goals.getGoal().goal).toBeNull();
  });

  it('ignores UpdateGoal complete when a same-turn replacement goal is edited', async () => {
    await goals.createGoal({ objective: 'old task' });
    const turn = makeTurn(76);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await executeToolCall(toolExecutor, turn, {
      type: 'function',
      id: 'call_replace_before_edit',
      name: 'CreateGoal',
      arguments: JSON.stringify({ objective: 'replacement task', replace: true }),
    });
    await goals.editGoalObjective({ objective: 'edited replacement' });

    const results = await executeToolCall(toolExecutor, turn, {
      type: 'function',
      id: 'call_update_after_replacement_edit',
      name: 'UpdateGoal',
      arguments: JSON.stringify({ status: 'complete' }),
    });

    expect(results[0]!.result.output).toContain('The goal objective was edited since this turn started');
    expect(goals.getGoal().goal).toMatchObject({ objective: 'edited replacement', status: 'active' });
  });

  it('accepts UpdateGoal again on the turn after the objective edit', async () => {
    await goals.createGoal({ objective: 'old task' });
    const editedTurn = makeTurn(72);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: editedTurn.id, origin: USER_PROMPT_ORIGIN }));
    await goals.editGoalObjective({ objective: 'new task' });
    vi.spyOn(loopService, 'submit').mockReturnValue({ id: 'p' });
    vi.spyOn(loopService, 'promptHandle').mockReturnValue({
      launched: new Promise(() => {}),
      completion: new Promise(() => {}),
    } as never);
    endTurn(eventBus, editedTurn);

    const nextTurn = makeTurn(73);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: nextTurn.id, origin: USER_PROMPT_ORIGIN }));
    await executeToolCall(toolExecutor, nextTurn, {
      type: 'function',
      id: 'call_update_next_turn',
      name: 'UpdateGoal',
      arguments: JSON.stringify({ status: 'complete' }),
    });

    expect(goals.getGoal().goal).toBeNull();
  });

  it('does not charge a same-turn replacement goal for usage owned by the prior goal', async () => {
    await goals.createGoal({ objective: 'old task' });
    const turn = makeTurn(48);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await loopService.hooks.onWillBeginStep.run({
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
    });
    const toolCall: ToolCall = {
      type: 'function',
      id: 'call_replace_goal',
      name: 'CreateGoal',
      arguments: JSON.stringify({ objective: 'new task', replace: true }),
    };
    await executeToolCall(toolExecutor, turn, toolCall);

    await recordStepUsage(usageService, goals, turn, { ...zeroUsage, output: 5 });

    expect(goals.getGoal().goal).toMatchObject({
      objective: 'new task',
      tokensUsed: 0,
    });
  });

  it('keeps a replacement goal isolated from late user-turn accounting', async () => {
    await goals.createGoal({ objective: 'old task' });
    const oldTurn = makeTurn(42);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: oldTurn.id, origin: USER_PROMPT_ORIGIN }));

    const replacement = await goals.createGoal({ objective: 'new task', replace: true });
    await loopService.hooks.onWillBeginStep.run({
      turnId: oldTurn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: oldTurn.signal,
    });
    await recordStepUsage(usageService, goals, oldTurn, { ...zeroUsage, output: 5 });
    endTurn(eventBus, oldTurn);

    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      status: 'active',
      turnsUsed: 0,
      tokensUsed: 0,
    });
    expect(loopService.drainNextBatch()).toBeDefined();
    expect(loopService.snapshot().hasPendingRequests).toBe(false);
    expect(loopService.launches).toEqual([]);
  });

  it('ignores a late outcome continuation from a replaced goal user turn', async () => {
    await goals.createGoal({ objective: 'old task' });
    const oldTurn = makeTurn(45);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: oldTurn.id, origin: USER_PROMPT_ORIGIN }));
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });

    await runTerminalUpdateGoalResult(loopService, oldTurn, 'complete', 'old outcome');
    await loopService.hooks.onDidFinishStep.run({
      turnId: oldTurn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: oldTurn.signal,
      usage: zeroUsage,
      finishReason: 'completed',
      tools: [],
      stopTurn: false,
    });

    expect(loopService.snapshot().hasPendingRequests).toBe(false);
    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      status: 'active',
    });
  });

  it.each([
    { name: 'CreateGoal', args: { objective: 'late task', replace: true } },
    { name: 'UpdateGoal', args: { status: 'complete' } },
    { name: 'SetGoalBudget', args: { value: 5, unit: 'turns' } },
  ])('rejects a stale $name call from a replaced goal turn', async ({ name, args }) => {
    await goals.createGoal({ objective: 'old task' });
    const oldTurn = makeTurn(46);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: oldTurn.id, origin: USER_PROMPT_ORIGIN }));
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });
    const toolCall: ToolCall = {
      type: 'function',
      id: 'call_stale_goal_tool',
      name,
      arguments: JSON.stringify(args),
    };

    const results = await executeToolCall(toolExecutor, oldTurn, toolCall);

    expect(results).toHaveLength(1);
    expect(results[0]!.result.output).toBe(
      'Goal changed since this turn started; ignored stale goal tool call.',
    );
    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      status: 'active',
      turnsUsed: 0,
      tokensUsed: 0,
    });
  });

  it.each([
    { reason: 'cancelled' as const },
    { reason: 'failed' as const, error: new Error('old turn failed') },
  ])('keeps a replacement goal active after the replaced goal turn ends as $reason', async (result) => {
    await goals.createGoal({ objective: 'old task' });
    const oldTurn = makeTurn(43);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: oldTurn.id, origin: USER_PROMPT_ORIGIN }));
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });

    endTurn(eventBus, oldTurn, result);

    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      status: 'active',
      turnsUsed: 0,
      tokensUsed: 0,
    });
  });

  it.each([
    { reason: 'completed' as const },
    { reason: 'failed' as const, error: new Error('old continuation failed') },
  ])('keeps a replacement goal isolated when the replaced goal continuation settles as $reason', async (result) => {
    await goals.createGoal({ objective: 'old task' });
    const oldUserTurn = makeTurn(44);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: oldUserTurn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, oldUserTurn);
    endTurn(eventBus, oldUserTurn);
    await vi.waitFor(() => {
      expect(loopService.launches).toHaveLength(1);
    });

    const continuationTurn = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main',
        turnId: continuationTurn.id,
        origin: { kind: 'system_trigger', name: 'goal_continuation' },
      }),
    );
    const replacement = await goals.createGoal({ objective: 'new task', replace: true });

    await loopService.hooks.onWillBeginStep.run({
      turnId: continuationTurn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: continuationTurn.signal,
    });
    await recordStepUsage(usageService, goals, continuationTurn, { ...zeroUsage, output: 7 });
    endTurn(eventBus, continuationTurn, result);

    expect(goals.getGoal().goal).toMatchObject({
      goalId: replacement.goalId,
      status: 'active',
      turnsUsed: 0,
      tokensUsed: 0,
    });
    expect(loopService.launches).toHaveLength(1);
  });

  it('cancels a preserved continuation turn after its original receipt settles', async () => {
    const abort = await startLiveContinuation(false);
    const cancel = vi.spyOn(loopService, 'cancel').mockReturnValue(true);
    await goals.markBlocked({ reason: 'still need credentials' }, 'model');
    await goals.cancelGoal();

    expect(abort).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith({ turnId: 41 }, expect.any(Error));
    expect(isUserCancellation(cancel.mock.calls[0]?.[1])).toBe(false);
  });

  it.each(['turn', 'token', 'wall-clock'] as const)(
    'keeps a goal blocked when its %s budget is exhausted before resume',
    async (budget) => {
      await goals.createGoal({ objective: 'finish the task' });
      if (budget === 'turn') {
        await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');
      } else if (budget === 'token') {
        await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 1 } }, 'model');
      } else {
        await goals.setBudgetLimits({ budgetLimits: { wallClockBudgetMs: 1 } }, 'model');
        clock.advanceBy(1);
      }

      const turn = makeTurn(101);
      eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
      if (budget === 'token') {
        await recordStepUsage(usageService, goals, turn, { ...zeroUsage, output: 1 });
      } else {
        await runGoalStep(loopService, turn);
      }
      endTurn(eventBus, turn);
      expect(loopService.snapshot()).toMatchObject({ state: 'idle', hasPendingRequests: false });

      const resumed = await goals.resumeGoal({ continueIfBlocked: true });

      expect(resumed.status).toBe('blocked');
      expect(resumed.budget.overBudget).toBe(true);
      expect(resumed.terminalReason).toMatch(/^Blocked after goal budget reached:/);
      expect(loopService.launches).toEqual([]);
    },
  );

  it('does not launch another turn when a user resumes a blocked goal during a live turn', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const turn = loopService.startTurn();
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await goals.markBlocked({ reason: 'need credentials' });
    const resumed = await goals.resumeGoal({ continueIfBlocked: true });

    expect(resumed.status).toBe('active');
    expect(loopService.launches).toEqual([turn.id]);
  });

  it('does not launch a continuation when another loop request is pending', async () => {
    loopService.notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'queued work' }],
        origin: USER_PROMPT_ORIGIN,
      },
    });
    await goals.createGoal({ objective: 'finish the task' });
    await goals.markBlocked({ reason: 'need credentials' });

    const resumed = await goals.resumeGoal({ continueIfBlocked: true });

    expect(resumed.status).toBe('active');
    expect(loopService.launches).toEqual([]);
    expect(loopService.drainNextBatch(context)).toBeDefined();
    expect(context.history().at(-1)?.origin).toEqual(USER_PROMPT_ORIGIN);
  });

  it('launches only one continuation when blocked resume is repeated', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.markBlocked({ reason: 'need credentials' });

    await goals.resumeGoal({ continueIfBlocked: true });
    const repeated = await goals.resumeGoal({ continueIfBlocked: true });

    expect(repeated.status).toBe('active');
    expect(loopService.launches).toHaveLength(1);
  });

  it('does not launch a continuation when a paused goal resumes by default', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.pauseGoal();

    const resumed = await goals.resumeGoal();

    expect(resumed.status).toBe('active');
    expect(loopService.launches).toEqual([]);
  });

  it('starts one continuation when a caller opts to resume a paused goal', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.pauseGoal();

    const resumed = await goals.resumeGoal({ continueIfPaused: true });

    expect(resumed.status).toBe('active');
    expect(loopService.launches).toHaveLength(1);
  });

  it('starts a continuation after an opted paused resume waits for a cancelled turn', async () => {
    await startLiveContinuation();
    const submit = vi.mocked(loopService.submit);

    await goals.pauseGoal();
    const resumed = await goals.resumeGoal({ continueIfPaused: true });
    endTurn(eventBus, makeTurn(41), { reason: 'cancelled' });

    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(resumed.status).toBe('active');
    expect(goals.getGoal().goal?.status).toBe('active');
  });

  it('counts an active goal turn and launches the next continuation', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const turn = makeTurn(1);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, turn);
    endTurn(eventBus, turn);

    expect(goals.getGoal().goal).toMatchObject({
      status: 'active',
      turnsUsed: 1,
    });
    expect(loopService.launches).toHaveLength(1);
    expect(loopService.drainNextBatch(context)).toBeDefined();
    expect(context.history().at(-1)?.origin).toEqual({
      kind: 'system_trigger',
      name: 'goal_continuation',
    });
    expect(JSON.stringify(context.history().at(-1)?.content)).toContain('Continue working toward');
  });

  async function flushIdleContinuation(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  it('backs off idle goal continuations after consecutive turns make no tool progress', async () => {
    await goals.createGoal({ objective: 'wait for external work' });

    const starter = makeTurn(1);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: starter.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, starter);
    endTurn(eventBus, starter);

    expect(loopService.launches).toHaveLength(1);

    const second = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: second.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, second);
    endTurn(eventBus, second);
    await flushIdleContinuation();

    expect(loopService.launches).toHaveLength(1);

    clock.advanceBy(59_999);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);

    clock.advanceBy(1);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(2);

    const third = makeTurn(loopService.launches[1]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: third.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, third);
    endTurn(eventBus, third);
    clock.advanceBy(5 * 60_000 - 1);
    await flushIdleContinuation();

    expect(loopService.launches).toHaveLength(2);

    clock.advanceBy(1);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(3);

    const fourth = makeTurn(loopService.launches[2]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: fourth.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, fourth);
    endTurn(eventBus, fourth);
    clock.advanceBy(15 * 60_000 - 1);
    await flushIdleContinuation();

    expect(loopService.launches).toHaveLength(3);

    clock.advanceBy(1);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(4);
  });

  it('resets the idle continuation backoff when a goal turn makes tool progress', async () => {
    await goals.createGoal({ objective: 'wait for external work' });

    const starter = makeTurn(1);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: starter.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, starter);
    endTurn(eventBus, starter);
    expect(loopService.launches).toHaveLength(1);

    const second = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: second.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, second);
    endTurn(eventBus, second);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);

    clock.advanceBy(60_000);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(2);

    const progressing = makeTurn(loopService.launches[1]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: progressing.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    const toolCall: ToolCall = {
      type: 'function',
      id: 'call_get_goal',
      name: 'GetGoal',
      arguments: '{}',
    };
    await loopService.hooks.onWillBeginStep.run({
      turnId: progressing.id,
      step: 1,
      firstStepOfTurn: true,
      signal: progressing.signal,
    });
    await loopService.hooks.onDidFinishStep.run({
      turnId: progressing.id,
      step: 1,
      firstStepOfTurn: true,
      signal: progressing.signal,
      usage: zeroUsage,
      finishReason: 'tool_calls',
      tools: [{
        toolCall,
        outcome: {
          type: 'succeeded',
          message: createToolMessage(toolCall.id, [{ type: 'text', text: '{}' }], {
            source: 'tool',
          }),
        },
        result: { output: '{}', stopTurn: false },
      }],
      stopTurn: false,
    });
    endTurn(eventBus, progressing);
    await flushIdleContinuation();

    expect(loopService.launches).toHaveLength(3);
  });

  it('wakes a backed-off idle continuation when steered input arrives', async () => {
    await goals.createGoal({ objective: 'wait for external work' });

    const starter = makeTurn(1);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: starter.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, starter);
    endTurn(eventBus, starter);
    expect(loopService.launches).toHaveLength(1);

    const second = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: second.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, second);
    endTurn(eventBus, second);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);

    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 77, origin: USER_PROMPT_ORIGIN }));
    await flushIdleContinuation();

    clock.advanceBy(60_000);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);
  });

  it('invalidates a delayed idle continuation across pause and default resume', async () => {
    await goals.createGoal({ objective: 'wait for external work' });

    const starter = makeTurn(1);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: starter.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, starter);
    endTurn(eventBus, starter);
    expect(loopService.launches).toHaveLength(1);

    const second = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: second.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, second);
    endTurn(eventBus, second);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);

    await goals.pauseGoal();
    const resumed = await goals.resumeGoal();
    expect(resumed.status).toBe('active');
    expect(loopService.launches).toHaveLength(1);

    clock.advanceBy(15 * 60_000);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);
  });

  it('does not launch a duplicate continuation when pause and continueIfPaused resume occur during idle backoff', async () => {
    await goals.createGoal({ objective: 'wait for external work' });

    const starter = makeTurn(1);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: starter.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, starter);
    endTurn(eventBus, starter);
    expect(loopService.launches).toHaveLength(1);

    const second = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: second.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, second);
    endTurn(eventBus, second);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);

    await goals.pauseGoal();
    vi.spyOn(loopService, 'snapshot').mockReturnValue({
      ...loopService.snapshot(),
      state: 'idle',
      hasPendingRequests: false,
    });
    const resumed = await goals.resumeGoal({ continueIfPaused: true });
    expect(resumed.status).toBe('active');
    expect(loopService.launches).toHaveLength(2);

    clock.advanceBy(15 * 60_000);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(2);
  });

  it('invalidates a delayed idle continuation across blocked and default resume', async () => {
    await goals.createGoal({ objective: 'wait for external work' });

    const starter = makeTurn(1);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: starter.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, starter);
    endTurn(eventBus, starter);
    expect(loopService.launches).toHaveLength(1);

    const second = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main', turnId: second.id, origin: GOAL_CONTINUATION_ORIGIN }),
    );
    await runGoalStep(loopService, second);
    endTurn(eventBus, second);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);

    await goals.markBlocked({ reason: 'waiting on external input' });
    const resumed = await goals.resumeGoal();
    expect(resumed.status).toBe('active');
    expect(loopService.launches).toHaveLength(1);

    clock.advanceBy(15 * 60_000);
    await flushIdleContinuation();
    expect(loopService.launches).toHaveLength(1);
  });

  it('blocks the next continuation only after the final allowed turn ends', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');

    const turn = makeTurn(11);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await loopService.hooks.onWillBeginStep.run({
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
    });

    expect(goals.getGoal().goal).toMatchObject({
      status: 'active',
      turnsUsed: 1,
    });

    const afterStep: AfterStepContext = {
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
      usage: zeroUsage,
      finishReason: 'completed',
      tools: [],
      stopTurn: false,
    };
    await loopService.hooks.onDidFinishStep.run(afterStep);

    expect(afterStep.stopTurn).toBe(false);
    expect(goals.getGoal().goal?.status).toBe('active');

    endTurn(eventBus, turn);

    expect(goals.getGoal().goal).toMatchObject({
      status: 'blocked',
      turnsUsed: 1,
      terminalReason: 'Blocked after goal budget reached: turn budget 1',
    });
    expect(loopService.launches).toEqual([]);
  });

  it('completes on the final allowed continuation without applying the turn budget block', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.setBudgetLimits({ budgetLimits: { turnBudget: 2 } }, 'model');

    const firstTurn = makeTurn(14);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: firstTurn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, firstTurn);
    endTurn(eventBus, firstTurn);

    await vi.waitFor(() => expect(loopService.launches).toHaveLength(1));
    const continuation = makeTurn(loopService.launches[0]!);
    eventBus.publish(
      new TurnStarted({ agentId: 'main',
        turnId: continuation.id,
        origin: { kind: 'system_trigger', name: 'goal_continuation' },
      }),
    );
    await loopService.hooks.onWillBeginStep.run({
      turnId: continuation.id,
      step: 1,
      firstStepOfTurn: true,
      signal: continuation.signal,
    });

    const completed = await goals.markComplete({ reason: 'done' }, 'model');
    endTurn(eventBus, continuation);

    expect(completed).toMatchObject({ status: 'complete', turnsUsed: 2 });
    expect(goals.getGoal().goal).toBeNull();
    expect(loopService.launches).toHaveLength(1);
  });

  it('requests a blocked outcome step when the final allowed turn blocks the goal', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');

    const turn = makeTurn(15);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await loopService.hooks.onWillBeginStep.run({
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
    });
    await goals.markBlocked({}, 'model');
    await runTerminalUpdateGoalResult(loopService, turn, 'blocked', 'outcome prompt');

    const afterStep: AfterStepContext = {
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
      usage: zeroUsage,
      finishReason: 'completed',
      tools: [],
      stopTurn: false,
    };
    await loopService.hooks.onDidFinishStep.run(afterStep);

    expect(loopService.snapshot().hasPendingRequests).toBe(true);
    expect(goals.getGoal().goal).toMatchObject({ status: 'blocked', turnsUsed: 1 });
  });

  it('accounts recorded turn usage for active goal turns', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 7 } }, 'model');

    const turn = loopService.startTurn();
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));

    expect(
      await recordStepUsage(usageService, goals, turn, {
        inputCacheRead: 100_000,
        inputCacheCreation: 50_000,
        inputOther: 40_000,
        output: 4,
      }),
    ).toBe(false);
    expect(goals.getGoal().goal).toMatchObject({ status: 'active', tokensUsed: 4 });
    expect(
      await recordStepUsage(usageService, goals, turn, {
        inputCacheRead: 0,
        inputCacheCreation: 0,
        inputOther: 90_000,
        output: 3,
      }),
    ).toBe(true);

    expect(goals.getGoal().goal).toMatchObject({
      status: 'blocked',
      tokensUsed: 7,
      terminalReason: 'Blocked after goal budget reached: token budget 7',
    });
  });

  it('ignores recorded turn usage for non-goal turns', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const turn = makeTurn(99);
    expect(
      await recordStepUsage(usageService, goals, turn, {
        inputCacheRead: 0,
        inputCacheCreation: 0,
        inputOther: 10,
        output: 5,
      }),
    ).toBe(false);
    expect(goals.getGoal().goal).toMatchObject({
      status: 'active',
      tokensUsed: 0,
    });
  });

  it('counts the goal-creating turn as the first goal turn and continues', async () => {
    const turn = makeTurn(2);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, turn);

    await goals.createGoal({ objective: 'finish the task' }, 'model');
    endTurn(eventBus, turn);

    await vi.waitFor(() => expect(loopService.launches).toHaveLength(1));
    expect(goals.getGoal().goal).toMatchObject({
      status: 'active',
      turnsUsed: 1,
    });
  });

  it('blocks at the turn budget when the goal-creating turn consumes it', async () => {
    const turn = makeTurn(12);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, turn);

    await goals.createGoal({ objective: 'finish the task' }, 'model');
    await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');
    endTurn(eventBus, turn);

    await vi.waitFor(() => expect(goals.getGoal().goal?.status).toBe('blocked'));
    expect(goals.getGoal().goal).toMatchObject({
      status: 'blocked',
      turnsUsed: 1,
      terminalReason: 'Blocked after goal budget reached: turn budget 1',
    });
    expect(loopService.launches).toEqual([]);
  });

  it('charges post-creation step output tokens for the goal-creating turn', async () => {
    const turn = makeTurn(13);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, turn);

    await goals.createGoal({ objective: 'finish the task' }, 'model');
    expect(
      await recordStepUsage(usageService, goals, turn, {
        inputCacheRead: 100,
        inputCacheCreation: 0,
        inputOther: 50,
        output: 6,
      }),
    ).toBe(false);

    expect(goals.getGoal().goal).toMatchObject({
      status: 'active',
      tokensUsed: 6,
    });
  });

  it('requests one final outcome turn after a terminal UpdateGoal tool result', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const turn = makeTurn(3);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    const step = {
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
    };
    const afterStep: AfterStepContext = {
      turnId: turn.id,
      step: 1,
      firstStepOfTurn: true,
      signal: turn.signal,
      usage: zeroUsage,
      finishReason: 'completed' as const,
      tools: [],
      stopTurn: false,
    };
    await loopService.hooks.onWillBeginStep.run(step);

    await goals.markComplete({}, 'model');
    await runTerminalUpdateGoalResult(loopService, turn, 'complete', 'outcome prompt');
    await loopService.hooks.onDidFinishStep.run(afterStep);

    expect(loopService.snapshot().hasPendingRequests).toBe(true);
    expect(goals.getGoal().goal).toBeNull();
    expect(loopService.launches).toEqual([]);
    expect(JSON.stringify(context.history())).not.toContain('goal_completion_summary');
    expect(JSON.stringify(context.history())).not.toContain('goal_blocked_reason');

    expect(loopService.drainNextBatch(context)).toBeDefined();
    const secondAfterStep: AfterStepContext = {
      turnId: turn.id,
      step: 2,
      firstStepOfTurn: false,
      signal: turn.signal,
      usage: zeroUsage,
      finishReason: 'completed' as const,
      tools: [],
      stopTurn: false,
    };
    await loopService.hooks.onDidFinishStep.run(secondAfterStep);
    endTurn(eventBus, turn);
    expect(loopService.snapshot().hasPendingRequests).toBe(false);
  });

  it('pauses active goals after failed turns', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const turn = makeTurn(4);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    endTurn(eventBus, turn, { reason: 'failed', error: new Error('boom') });

    expect(goals.getGoal().goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after runtime error: boom',
    });
    expect(loopService.launches).toEqual([]);
  });

  it('continues the goal when a goal turn hits the per-turn step limit', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const turn = makeTurn(4);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, turn);
    endTurn(eventBus, turn, { reason: 'failed', error: createMaxStepsExceededError(1) });

    expect(goals.getGoal().goal).toMatchObject({ status: 'active', turnsUsed: 1 });
    expect(loopService.launches).toHaveLength(1);
    expect(loopService.drainNextBatch(context)).toBeDefined();
    expect(context.history().at(-1)?.origin).toEqual({
      kind: 'system_trigger',
      name: 'goal_continuation',
    });
    const prompt = JSON.stringify(context.history().at(-1)?.content);
    expect(prompt).toContain('per-turn step limit');
    expect(prompt).toContain('Pick up where that turn stopped');
  });

  it('blocks active goals when the user prompt hook blocks the turn', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const turn = makeTurn(5);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    endTurn(eventBus, turn, { reason: 'blocked' });

    expect(goals.getGoal().goal).toMatchObject({
      status: 'blocked',
      terminalReason: 'Blocked by UserPromptSubmit hook',
    });
    expect(loopService.launches).toEqual([]);
  });

  it('pauses the goal when the continuation launch fails', async () => {
    await goals.createGoal({ objective: 'finish the task' });
    vi.spyOn(loopService, 'submit').mockImplementation(() => {
      throw new Error('wire dispatch exploded');
    });
    const updates: GoalUpdated[] = [];
    eventBus.subscribe(GoalUpdated, (event) => updates.push(event));

    const turn = makeTurn(21);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: turn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, turn);
    endTurn(eventBus, turn);

    await vi.waitFor(() => expect(goals.getGoal().goal?.status).toBe('paused'));
    expect(goals.getGoal().goal?.terminalReason).toBe(
      'Paused after goal continuation failure: wire dispatch exploded',
    );
    expect(updates.at(-1)?.snapshot).toMatchObject({ status: 'paused' });
  });

  it('queues one continuation and lets the loop start it automatically', async () => {
    await goals.createGoal({ objective: 'finish the task' });

    const goalTurn = makeTurn(31);
    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: goalTurn.id, origin: USER_PROMPT_ORIGIN }));
    await runGoalStep(loopService, goalTurn);
    endTurn(eventBus, goalTurn);

    await vi.waitFor(() => expect(loopService.launches).toHaveLength(1));
    expect(goals.getGoal().goal?.status).toBe('active');
    expect(loopService.snapshot().hasPendingRequests).toBe(true);
  });
});

describe('goal error catalog metadata', () => {
  it('surfaces title and action hints for every goal error code', () => {
    expect(errorInfo('goal.already_exists')).toEqual({
      title: 'A goal is already active',
      retryable: false,
      public: true,
      action: 'Use `/goal replace <objective>` to replace the current goal.',
    });
    expect(errorInfo('goal.not_found')).toEqual({
      title: 'No goal found',
      retryable: false,
      public: true,
      action: 'Start a goal with `/goal <objective>` first.',
    });
    expect(errorInfo('goal.objective_empty')).toEqual({
      title: 'Goal objective is empty',
      retryable: false,
      public: true,
      action: 'Provide a non-empty objective.',
    });
    expect(errorInfo('goal.objective_too_long')).toEqual({
      title: 'Goal objective is too long',
      retryable: false,
      public: true,
      action: 'Keep the objective under 4000 characters; reference long details by file path.',
    });
    expect(errorInfo('goal.status_invalid')).toEqual({
      title: 'Invalid goal status transition',
      retryable: false,
      public: true,
      action: 'Only an active goal can be paused; resume a blocked goal with `/goal resume`.',
    });
    expect(errorInfo('goal.metadata_reserved')).toEqual({
      title: 'Goal metadata is reserved',
      retryable: false,
      public: true,
      action: 'Do not write metadata.custom.goal directly; use the goal lifecycle methods.',
    });
    expect(errorInfo('goal.not_resumable')).toEqual({
      title: 'Goal is not resumable',
      retryable: false,
      public: true,
      action: 'Only paused or blocked goals can be resumed.',
    });
    expect(errorInfo('goal.unsupported_agent')).toEqual({
      title: 'Goals are unavailable for subagents',
      retryable: false,
      public: true,
      action: 'Run goal lifecycle commands on the main agent.',
    });
  });
});

describe('AgentGoalService API boundary', () => {
  it('exposes only goal commands, queries, and observations', () => {
    expect(Object.getOwnPropertyNames(AgentGoalService.prototype).toSorted()).toEqual([
      'cancelGoal',
      'constructor',
      'createGoal',
      'editGoalObjective',
      'getGoal',
      'incrementTurn',
      'isGoalToolTarget',
      'isObjectiveEditedSinceTurnStart',
      'markBlocked',
      'markComplete',
      'pauseGoal',
      'pauseOnInterrupt',
      'recordTokenUsage',
      'resumeGoal',
      'setBudgetLimits',
    ]);
  });
});

describe('AgentGoalService agent eligibility', () => {
  let ctx: TestAgentContext;

  beforeEach(() => {
    ctx = createTestAgent(
      agentService(IAgentScopeContext, {
        _serviceBrand: undefined,
        agentId: 'sub-1',
        agentContext: stubAgentContext('sub-1', 0),
        scope: (subKey?: string) =>
          subKey === undefined ? 'test/agents/sub-1' : `test/agents/sub-1/${subKey}`,
      }),
    );
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it.each([
    ['getGoal', (goals: IAgentGoalService) => goals.getGoal()],
    ['isGoalToolTarget', (goals: IAgentGoalService) => goals.isGoalToolTarget(1, 'goal-1')],
    ['isObjectiveEditedSinceTurnStart', (goals: IAgentGoalService) => goals.isObjectiveEditedSinceTurnStart(1)],
    ['createGoal', (goals: IAgentGoalService) => goals.createGoal({ objective: 'work' })],
    ['pauseGoal', (goals: IAgentGoalService) => goals.pauseGoal()],
    ['resumeGoal', (goals: IAgentGoalService) => goals.resumeGoal()],
    ['setBudgetLimits', (goals: IAgentGoalService) =>
      goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } })],
    ['editGoalObjective', (goals: IAgentGoalService) => goals.editGoalObjective({ objective: 'work' })],
    ['cancelGoal', (goals: IAgentGoalService) => goals.cancelGoal()],
    ['markBlocked', (goals: IAgentGoalService) => goals.markBlocked()],
    ['markComplete', (goals: IAgentGoalService) => goals.markComplete()],
  ] as const)(
    '%s rejects direct goal service access when the agent is a subagent',
    async (_name, call) => {
      const goals = ctx.get(IAgentGoalService);
        await expect(Promise.resolve().then<unknown>(() => call(goals))).rejects.toMatchObject({
        code: 'goal.unsupported_agent',
        details: { agentId: 'sub-1' },
      });
    },
  );

  it.each([
    ['createGoal', () => ctx.rpc.createGoal({ objective: 'work' })],
    ['getGoal', () => ctx.rpc.getGoal({})],
    ['pauseGoal', () => ctx.rpc.pauseGoal({})],
    ['resumeGoal', () => ctx.rpc.resumeGoal({})],
    ['cancelGoal', () => ctx.rpc.cancelGoal({})],
  ] as const)(
    '%s rejects subagent goal RPC access with the stable goal error',
    async (_name, call) => {
      await expect(call()).rejects.toMatchObject({
        code: 'goal.unsupported_agent',
        details: { agentId: 'sub-1' },
      });
    },
  );

  it('does not continue a previously persisted goal when the agent is a subagent', async () => {
    await ctx.restore([
      { type: 'goal.create', goalId: 'legacy-subagent-goal', objective: 'work' },
    ]);
    ctx.mockNextResponse({ type: 'text', text: 'Handled as one normal subagent turn.' });

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(1));

    expect(ctx.llmCalls).toHaveLength(1);
  });
});

describe('goal pause classification on provider errors', () => {
  type GenerateFn = NonNullable<TestAgentOptions['generate']>;

  function singleAttemptAgentOptions(): Pick<TestAgentOptions, 'initialConfig'> {
    return {
      initialConfig: {
        providers: {},
        loopControl: { maxAttemptsPerStep: 1 },
      },
    };
  }

  async function goalAfterFailedTurn(generate: GenerateFn) {
    const ctx = testAgent({ generate, ...singleAttemptAgentOptions() });
    ctx.configure();
    await ctx.restorePersisted();
    const goals = ctx.get(IAgentGoalService);
    await goals.createGoal({ objective: 'work' });

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'work' }] });
    await ctx.untilTurnEnd();

    return goals.getGoal().goal;
  }

  it('pauses the goal on provider rate limits', async () => {
    const goal = await goalAfterFailedTurn(createMockProvider(async () => {
      return providerHttpError(429, 'Rate limited', { requestId: 'req-429' })
    }));

    expect(goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after provider rate limit',
    });
  });

  it('pauses the goal on provider connection errors', async () => {
    const goal = await goalAfterFailedTurn(createMockProvider(async () => {
      throw new Error('socket hang up');
    }));

    expect(goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after provider connection error: socket hang up',
    });
  });

  it('pauses the goal on provider authentication errors', async () => {
    const goal = await goalAfterFailedTurn(createMockProvider(async () => {
      return providerHttpError(401, 'Unauthorized', { requestId: 'req-401' })
    }));

    expect(goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after provider authentication error: Unauthorized',
    });
  });

  it('pauses the goal on model configuration errors', async () => {
    const goal = await goalAfterFailedTurn(createMockProvider(async () => {
      throw new Error2(ErrorCodes.MODEL_NOT_CONFIGURED, 'Model not set');
    }));

    expect(goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after model configuration error: LLM not set, send "/login" to login',
    });
  });

  it('pauses the goal on provider safety policy blocks', async () => {
    const goal = await goalAfterFailedTurn(createMockProvider(async () => ({
      id: 'mock-filtered',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'filtered' }],
        toolCalls: [],
      },
      usage: { inputOther: 0, output: 0, inputCacheRead: 0, inputCacheCreation: 0 },
      finishReason: 'filtered',
      rawFinishReason: 'content_filter',
    })));

    expect(goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after provider safety policy block',
    });
  });
});

describe('AgentGoalService hard wall-clock deadline', () => {
  it('saves elapsed time on close and resumes only the remaining budget', async () => {
    const clock = new ManualGoalDeadlineScheduler();
    const persistence = new InMemoryWireRecordPersistence();
    const ctx = createTestAgent(
      appService(IGoalDeadlineScheduler, clock),
      wireRecordPersistenceServices(persistence),
    );
    let restored: TestAgentContext | undefined;
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      ctx.configure();
      await ctx.restorePersisted();
      const lifecycle = ctx.get(IAgentLifecycleService);
      const agent = ctx.get(IAgentScopeContext).agentContext;
      const goals = ctx.get(IAgentGoalService);
      await goals.createGoal({ objective: 'finish bounded work' });
      await goals.setBudgetLimits({ budgetLimits: { wallClockBudgetMs: 10_000 } });
      clock.advanceBy(3_000);
      await lifecycle.remove(agent);

      now.mockReturnValue(100_000);
      const restoredClock = new ManualGoalDeadlineScheduler();
      restored = createTestAgent(appService(IGoalDeadlineScheduler, restoredClock));
      restored.configure();
      await restored.restore([...persistence.records]);
      const resumedGoals = restored.get(IAgentGoalService);
      expect(resumedGoals.getGoal().goal).toMatchObject({
        status: 'paused',
        wallClockMs: 3_000,
        budget: { remainingWallClockMs: 7_000, overBudget: false },
      });

      restoredClock.advanceBy(50_000);
      await resumedGoals.resumeGoal();
      restoredClock.advanceBy(6_999);
      expect(resumedGoals.getGoal().goal).toMatchObject({
        status: 'active',
        wallClockMs: 9_999,
        budget: { remainingWallClockMs: 1, overBudget: false },
      });
      restoredClock.advanceBy(1);
      expect(resumedGoals.getGoal().goal).toMatchObject({
        status: 'blocked',
        wallClockMs: 10_000,
        budget: { remainingWallClockMs: 0, wallClockBudgetReached: true },
      });
    } finally {
      now.mockRestore();
      await restored?.dispose();
      await ctx.dispose();
    }
  });

  it('aborts an in-flight LLM request when the wall-clock budget expires', async () => {
    const clock = new ManualGoalDeadlineScheduler();
    const llm = blockingGenerate();
    const ctx = createTestAgent(appService(IGoalDeadlineScheduler, clock), {
      generate: llm.requester,
    });
    try {
      ctx.configure();
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });
      await ctx
        .get(IAgentGoalService)
        .setBudgetLimits({ budgetLimits: { wallClockBudgetMs: 1_000 } }, 'user');

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await llm.started;
      clock.advanceBy(1_000);

      expect(llm.signal().aborted).toBe(true);
      const events = await ctx.untilTurnEnd();
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'cancelled' }),
        }),
      );
      expect((await ctx.rpc.getGoal({})).goal).toMatchObject({
        status: 'blocked',
        wallClockMs: 1_000,
        budget: { wallClockBudgetReached: true },
        terminalReason: 'Blocked after goal budget reached: wall-clock budget 1000ms',
      });
    } finally {
      await ctx.dispose();
    }
  });

  it('aborts an in-flight tool execution when the wall-clock budget expires', async () => {
    const clock = new ManualGoalDeadlineScheduler();
    const toolStarted = deferred();
    let toolSignal: AbortSignal | undefined;
    const tool: ExecutableTool = {
      name: 'SlowWork',
      description: 'Wait for cancellation.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      resolveExecution: () => ({
        approvalRule: 'SlowWork',
        accesses: [],
        execute: async ({ signal }) => {
          toolSignal = signal;
          toolStarted.resolve();
          return waitForAbort(signal);
        },
      }),
    };
    const ctx = createTestAgent(
      appService(IGoalDeadlineScheduler, clock),
      permissionModeServices('yolo'),
    );
    try {
      ctx.get(IAgentToolRegistryService).register(tool);
      ctx.configure({ tools: ['SlowWork'] });
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });
      await ctx
        .get(IAgentGoalService)
        .setBudgetLimits({ budgetLimits: { wallClockBudgetMs: 1_000 } }, 'user');
      ctx.mockNextResponse({
        type: 'function',
        id: 'slow_work',
        name: 'SlowWork',
        arguments: '{}',
      });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await toolStarted.promise;
      clock.advanceBy(1_000);

      expect(toolSignal?.aborted).toBe(true);
      const events = await ctx.untilTurnEnd();
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'cancelled' }),
        }),
      );
      expect((await ctx.rpc.getGoal({})).goal).toMatchObject({
        status: 'blocked',
        budget: { wallClockBudgetReached: true },
      });
    } finally {
      await ctx.dispose();
    }
  });

  it('keeps the goal-cancellation abort authoritative when it precedes the wall-clock deadline', async () => {
    const clock = new ManualGoalDeadlineScheduler();
    const llm = blockingGenerate();
    const ctx = createTestAgent(appService(IGoalDeadlineScheduler, clock), {
      generate: llm.requester,
    });
    try {
      ctx.configure();
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });
      await ctx
        .get(IAgentGoalService)
        .setBudgetLimits({ budgetLimits: { wallClockBudgetMs: 1_000 } }, 'user');
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await llm.started;

      await ctx.rpc.cancelGoal({});
      expect(llm.signal()).toMatchObject({
        aborted: true,
        reason: expect.objectContaining({ message: 'Goal cancelled' }),
      });
      expect(isUserCancellation(llm.signal().reason)).toBe(false);
      clock.advanceBy(1_000);

      await ctx.untilTurnEnd();
      expect((await ctx.rpc.getGoal({})).goal).toBeNull();
    } finally {
      await ctx.dispose();
    }
  });
});

describe('AgentGoalService mid-turn budget stop', () => {
  it('grants one tool-free grace step when a token budget is reached mid-turn', async () => {
    const ctx = createTestAgent();
    try {
      ctx.configure({ tools: ['GetGoal'] });
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'work' });
      const goals = ctx.get(IAgentGoalService);
        await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 1 } }, 'model');

      ctx.mockNextResponse({
        type: 'function',
        id: 'g1',
        name: 'GetGoal',
        arguments: JSON.stringify({}),
      });
      ctx.mockNextResponse({ type: 'text', text: 'Final status: budget exhausted.' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'work' }] });
      const events = await ctx.untilTurnEnd();

      expect(ctx.llmCalls).toHaveLength(2);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'completed' }),
        }),
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'failed' }),
        }),
      );

      const history = ctx.get(IAgentLoopService).history();
      const toolResultIndex = history.findIndex((message) => message.role === 'tool');
      const reminderIndex = history.findIndex(
        (message) =>
          message.origin?.kind === 'injection' && message.origin.variant === 'goal_budget_stop',
      );
      expect(toolResultIndex).toBeGreaterThanOrEqual(0);
      expect(reminderIndex).toBeGreaterThan(toolResultIndex);
      expect(JSON.stringify(history)).toContain('Final status: budget exhausted.');

      const goal = (await ctx.rpc.getGoal({})).goal;
      expect(goal?.status).toBe('blocked');
      expect(goal?.terminalReason).toMatch(/^Blocked after goal budget reached/);
      expect(goal?.tokensUsed).toBeGreaterThan(1);
    } finally {
      await ctx.dispose();
    }
  });

  it('lets an automatic continuation report final status after crossing its token budget', async () => {
    const ctx = createTestAgent();
    try {
      ctx.configure({ tools: ['GetGoal'] });
      await ctx.restorePersisted();
      const goals = ctx.get(IAgentGoalService);
        await goals.createGoal({ objective: 'work' });
      await goals.markBlocked({ reason: 'ready for a fresh continuation' });
      await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 1 } }, 'model');

      ctx.mockNextResponse({
        type: 'function',
        id: 'g1',
        name: 'GetGoal',
        arguments: JSON.stringify({}),
      });
      ctx.mockNextResponse({ type: 'text', text: 'Final status: budget exhausted.' });

      const turnEnd = ctx.untilTurnEnd();
      await goals.resumeGoal({ continueIfBlocked: true });
      const events = await turnEnd;

      expect(ctx.llmCalls).toHaveLength(2);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'completed' }),
        }),
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'cancelled' }),
        }),
      );

      const history = ctx.get(IAgentLoopService).history();
      expect(JSON.stringify(history)).toContain('Final status: budget exhausted.');
      expect(goals.getGoal().goal).toMatchObject({
        status: 'blocked',
        budget: { tokenBudgetReached: true },
      });
    } finally {
      await ctx.dispose();
    }
  });

  it('rejects tool calls made during the budget grace step without executing them', async () => {
    const ctx = createTestAgent();
    try {
      ctx.configure({ tools: ['GetGoal', 'SetGoalBudget'] });
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'work' });
      const goals = ctx.get(IAgentGoalService);
        await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 1 } }, 'model');

      ctx.mockNextResponse({
        type: 'function',
        id: 'g1',
        name: 'GetGoal',
        arguments: JSON.stringify({}),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'g2',
        name: 'SetGoalBudget',
        arguments: JSON.stringify({ value: 5, unit: 'turns' }),
      });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'work' }] });
      const events = await ctx.untilTurnEnd();

      expect(ctx.llmCalls).toHaveLength(2);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'completed' }),
        }),
      );

      const history = ctx.get(IAgentLoopService).history();
      const toolResults = history.filter((message) => message.role === 'tool');
      expect(toolResults).toHaveLength(2);
      expect(JSON.stringify(toolResults.at(-1))).toContain(
        'Goal budget exhausted; tool calls are rejected. Write your final message.',
      );

      const goal = (await ctx.rpc.getGoal({})).goal;
      expect(goal?.status).toBe('blocked');
      expect(goal?.budget.turnBudget).toBeNull();
    } finally {
      await ctx.dispose();
    }
  });

  it('rejects goal tool calls when an exhausted turn budget is resumed during a prompt', async () => {
    const ctx = createTestAgent();
    try {
      ctx.configure({ tools: ['UpdateGoal', 'SetGoalBudget'] });
      await ctx.restorePersisted();
      const goals = ctx.get(IAgentGoalService);
        await goals.createGoal({ objective: 'work' });
      await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');
      await goals.incrementTurn();
      await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');

      ctx.mockNextResponse({
        type: 'function',
        id: 'resume',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'active' }),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'raise-budget',
        name: 'SetGoalBudget',
        arguments: JSON.stringify({ value: 5, unit: 'turns' }),
      });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'resume the goal' }] });
      await ctx.untilTurnEnd();

      expect(ctx.llmCalls).toHaveLength(2);
      const history = ctx.get(IAgentLoopService).history();
      expect(JSON.stringify(history)).toContain(
        'Goal budget exhausted; tool calls are rejected. Write your final message.',
      );
      await vi.waitFor(() => expect(goals.getGoal().goal?.status).toBe('blocked'));
      expect(goals.getGoal().goal?.budget.turnBudget).toBe(1);
    } finally {
      await ctx.dispose();
    }
  });

  it("runs the prompt as a normal turn when the goal's turn budget was reached at launch", async () => {
    const telemetry: TelemetryRecord[] = [];
    const ctx = createTestAgent(telemetryServices(recordingTelemetry(telemetry)));
    try {
      ctx.configure();
      await ctx.restorePersisted();
      const goals = ctx.get(IAgentGoalService);
        await goals.createGoal({ objective: 'work' });
      await goals.setBudgetLimits({ budgetLimits: { turnBudget: 1 } }, 'model');
      await goals.incrementTurn();
      expect(goals.getGoal().goal?.status).toBe('active');
      const telemetryAfterResume = telemetry.length;

      ctx.mockNextResponse({ type: 'text', text: 'Answering the prompt normally.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      const events = await ctx.untilTurnEnd();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(ctx.llmCalls).toHaveLength(1);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'completed' }),
        }),
      );

      const goal = goals.getGoal().goal;
      expect(goal?.status).toBe('blocked');
      expect(goal?.terminalReason).toBe('Blocked after goal budget reached: turn budget 1');
      expect(goal?.turnsUsed).toBe(1);
      expect(
        telemetry.slice(telemetryAfterResume).map((record) => record.event),
      ).not.toContain('goal_continued');
      expect(
        ctx.allEvents.filter(
          (entry) => entry.type === '[rpc]' && entry.event === 'turn.started',
        ),
      ).toHaveLength(1);
    } finally {
      await ctx.dispose();
    }
  });
});

describe('AgentGoalService goal outcome tool result flow', () => {
  it('lets an automatic continuation explain the blocker after UpdateGoal blocks the goal', async () => {
    const ctx = createTestAgent();
    try {
      ctx.configure({ tools: ['UpdateGoal'] });
      await ctx.restorePersisted();
      const goals = ctx.get(IAgentGoalService);
        await goals.createGoal({ objective: 'work' });
      await goals.markBlocked({ reason: 'ready for a fresh continuation' });

      ctx.mockNextResponse({
        type: 'function',
        id: 'blocked',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'blocked' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'Blocked because credentials are unavailable.' });

      const turnEnd = ctx.untilTurnEnd();
      const startedTurnIds: number[] = [];
      ctx.get(IEventBus).subscribe(TurnStarted, (event) => {
        startedTurnIds.push(event.turnId);
      });
      await goals.resumeGoal({ continueIfBlocked: true });
      const events = await turnEnd;
      await ctx.get(IAgentLoopService).settled();

      expect(ctx.llmCalls).toHaveLength(2);
      expect(startedTurnIds).toHaveLength(2);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'completed' }),
        }),
      );
      const history = ctx.get(IAgentLoopService).history();
      expect(JSON.stringify(history)).toContain('Blocked because credentials are unavailable.');
      expect(history.at(-1)?.role).toBe('assistant');
      expect(goals.getGoal().goal?.status).toBe('blocked');
    } finally {
      await ctx.dispose();
    }
  });

  it('does not force a goal outcome summary after maxStepsPerTurn is exhausted', async () => {
    const ctx = createTestAgent({
      initialConfig: { providers: {}, loopControl: { maxStepsPerTurn: 1 } },
    });
    try {
      ctx.configure({ tools: ['GetGoal', 'UpdateGoal'] });
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'work' });

      ctx.mockNextResponse({
        type: 'function',
        id: 'complete',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'complete' }),
      });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'work' }] });
      const events = await ctx.untilTurnEnd();

      expect(ctx.llmCalls).toHaveLength(1);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'completed' }),
        }),
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'failed' }),
        }),
      );
      expect((await ctx.rpc.getGoal({})).goal).toBeNull();
      const history = ctx.get(IAgentLoopService).history();
      expect(JSON.stringify(history)).toContain('Write a concise final message');
      expect(history.at(-1)?.role).toBe('tool');
    } finally {
      await ctx.dispose();
    }
  });
});

describe('AgentGoalService fork boundaries', () => {
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let goals: IAgentGoalService;

  beforeEach(() => {
    ctx = createUnrestoredTestAgent(wireRecordPersistenceServices(new InMemoryWireRecordPersistence()));
    context = ctx.get(IAgentLoopService);
    goals = ctx.get(IAgentGoalService);
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('appends a fork-cleared reminder when a fork clears a copied goal', async () => {
    await restoreGoalRecords(ctx, goals, [
      { type: 'goal.create', goalId: 'source-goal', objective: 'source work' },
      { type: 'forked' },
    ]);

    expect(goals.getGoal().goal).toBeNull();
    context.flushReminders();
    const reminder = context.history().at(-1);
    expect(reminder?.origin).toEqual({
      kind: 'injection',
      variant: 'goal_fork_cleared',
    });
    const text = JSON.stringify(reminder?.content);
    expect(text).toContain('This fork does not have a current goal.');
    expect(text).toContain('Ignore earlier active-goal reminders from the source session.');
    expect(text).toContain('Handle requests normally unless the user starts a new goal.');
  });

  it('does not re-deliver a fork-cleared reminder recorded with the legacy system_trigger origin', async () => {
    await restoreGoalRecords(ctx, goals, [
      { type: 'goal.create', goalId: 'source-goal', objective: 'source work' },
      { type: 'forked' },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: '<system-reminder>\nlegacy fork cleared\n</system-reminder>' },
          ],
          toolCalls: [],
          origin: { kind: 'system_trigger', name: 'goal_fork_cleared' },
        },
      },
    ]);

    expect(context.history()).toHaveLength(1);
    expect(context.history()[0]?.origin).toEqual({ kind: 'system_trigger', name: 'goal_fork_cleared' });
  });

  it('does not append a fork-cleared reminder when the fork had no goal', async () => {
    await restoreGoalRecords(ctx, goals, [{ type: 'forked' }]);

    expect(goals.getGoal().goal).toBeNull();
    expect(context.history()).toEqual([]);
  });

  it('does not append a fork-cleared reminder when the goal was cleared before the fork', async () => {
    await restoreGoalRecords(ctx, goals, [
      { type: 'goal.create', goalId: 'source-goal', objective: 'source work' },
      { type: 'goal.clear' },
      { type: 'forked' },
    ]);

    expect(context.history()).toEqual([]);
  });
});

describe('AgentGoalService WaitFor regression', () => {
  it('does not launch a goal continuation while WaitFor is pending', async () => {
    const ctx = createTestAgent(appService(IFlagService, stubFlag((id) => id === 'wait_for')));
    try {
      ctx.configure({ tools: ['WaitFor', 'UpdateGoal'] });
      installControlledTask(ctx);
      await ctx.restorePersisted();
      const controlled = await startControlledTaskInLoop(ctx, { description: 'bg work' });
      const baselineLlmCalls = ctx.llmCalls.length;
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });

      const continuationTurnIds: number[] = [];
      ctx.get(IEventBus).subscribe(TurnStarted, (event) => {
        if (event.origin.kind === 'system_trigger' && event.origin.name === 'goal_continuation') {
          continuationTurnIds.push(event.turnId);
        }
      });

      ctx.mockNextResponse({
        type: 'function',
        id: 'wait_1',
        name: 'WaitFor',
        arguments: JSON.stringify({ timeout: 30 }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'slice done' });
      ctx.mockNextResponse({
        type: 'function',
        id: 'ug_1',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'complete' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'done' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(baselineLlmCalls + 1));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(continuationTurnIds).toEqual([]);

      controlled.resolve('done');

      await vi.waitFor(() => expect(continuationTurnIds).toHaveLength(1));
      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(baselineLlmCalls + 4));
    } finally {
      await ctx.dispose();
    }
  });
});

describe('AgentGoalService WaitFor background scenarios', () => {
  function controllableSpawn(): {
    spawn: IHostProcessService['spawn'];
    pushOutput: (text: string) => void;
    finish: (code: number) => void;
  } {
    const stdout = new PassThrough();
    let resolveWait!: (code: number) => void;
    const waitPromise = new Promise<number>((resolve) => {
      resolveWait = resolve;
    });
    const proc: IHostProcess = {
      _serviceBrand: undefined,
      stdin: { write: vi.fn(), end: vi.fn() } as unknown as Writable,
      stdout,
      stderr: Readable.from([]),
      pid: 10097,
      exitCode: null,
      wait: vi.fn(() => waitPromise) as IHostProcess['wait'],
      kill: vi.fn(async () => {
        stdout.destroy();
        resolveWait(143);
      }) as IHostProcess['kill'],
      dispose: vi.fn().mockResolvedValue(undefined) as IHostProcess['dispose'],
    };
    return {
      spawn: vi.fn(async () => proc),
      pushOutput: (text) => {
        stdout.write(text);
      },
      finish: (code) => {
        stdout.end();
        resolveWait(code);
      },
    };
  }

  async function waitForToolExecution(ctx: TestAgentContext, toolCallId: string): Promise<void> {
    await vi.waitFor(() => {
      const handler = ctx.get(IAgentToolExecutorService).handlerForCall(toolCallId);
      expect(handler?.snapshot().phase).toBe('execute');
    });
  }

  async function expectBackgroundOutput(ctx: TestAgentContext, output: string): Promise<void> {
    const tasks = ctx.get(IAgentTaskService).list(false);
    expect(tasks).toHaveLength(1);
    expect(await ctx.get(IAgentTaskService).readOutput(tasks[0]!.taskId)).toContain(output);
  }

  function watchTurns(ctx: TestAgentContext): {
    continuationTurnIds: number[];
    endedReasons: string[];
  } {
    const continuationTurnIds: number[] = [];
    const endedReasons: string[] = [];
    const eventBus = ctx.get(IEventBus);
    eventBus.subscribe(TurnStarted, (event) => {
      if (event.origin.kind === 'system_trigger' && event.origin.name === 'goal_continuation') {
        continuationTurnIds.push(event.turnId);
      }
    });
    eventBus.subscribe(TurnEnded, (event) => {
      endedReasons.push(event.reason);
    });
    return { continuationTurnIds, endedReasons };
  }

  it('dispatches a background bash task, waits for it, and completes the goal without a goal continuation', async () => {
    const sh = controllableSpawn();
    const ctx = createTestAgent(
      appService(IFlagService, stubFlag((id) => id === 'wait_for')),
      execEnvServices({ processRunner: { spawn: sh.spawn } }),
      permissionModeServices('yolo'),
    );
    try {
      ctx.configure();
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });
      const { continuationTurnIds, endedReasons } = watchTurns(ctx);

      ctx.mockNextResponse({
        type: 'function',
        id: 'bash_1',
        name: 'Bash',
        arguments: JSON.stringify({ command: 'sleep 30', run_in_background: true, description: 'bg sleep' }),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'wait_1',
        name: 'WaitFor',
        arguments: JSON.stringify({ timeout: 30 }),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'ug_1',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'complete' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'done' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(2));
      await waitForToolExecution(ctx, 'wait_1');

      expect(continuationTurnIds).toEqual([]);

      sh.pushOutput('BG-OUTPUT\n');
      sh.finish(0);

      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(4));
      expect(continuationTurnIds).toEqual([]);
      const history = JSON.stringify(ctx.llmCalls[2]?.history);
      expect(history).toContain('wait_status: completed');
      expect(history).toContain('<output-file');
      await expectBackgroundOutput(ctx, 'BG-OUTPUT');
      expect((await ctx.rpc.getGoal({})).goal).toBeNull();
      expect(endedReasons).toEqual(['completed', 'completed', 'completed']);
    } finally {
      await ctx.dispose();
    }
  });

  it('waits for a dispatched controlled background task and completes the goal without a goal continuation', async () => {
    const ctx = createTestAgent(appService(IFlagService, stubFlag((id) => id === 'wait_for')));
    try {
      ctx.configure();
      installControlledTask(ctx);
      await ctx.restorePersisted();
      const controlled = await startControlledTaskInLoop(ctx, {
        description: 'investigate flaky test',
      });
      const baselineLlmCalls = ctx.llmCalls.length;
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });
      const { continuationTurnIds, endedReasons } = watchTurns(ctx);

      ctx.mockNextResponse({
        type: 'function',
        id: 'wait_1',
        name: 'WaitFor',
        arguments: JSON.stringify({ timeout: 30 }),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'ug_1',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'complete' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'done' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(baselineLlmCalls + 1));
      await waitForToolExecution(ctx, 'wait_1');

      expect(continuationTurnIds).toEqual([]);

      controlled.resolve('SUBAGENT-FINDINGS: the test is order-dependent');

      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(baselineLlmCalls + 3));
      expect(continuationTurnIds).toEqual([]);
      const history = JSON.stringify(ctx.llmCalls[baselineLlmCalls + 1]?.history);
      expect(history).toContain('wait_status: completed');
      expect(history).toContain('kind: question');
      expect(history).toContain('SUBAGENT-FINDINGS');
      expect((await ctx.rpc.getGoal({})).goal).toBeNull();
      expect(endedReasons).toEqual(['completed', 'completed', 'completed']);
    } finally {
      await ctx.dispose();
    }
  });

  it('waits again after a WaitFor timeout and still completes the goal without continuations', async () => {
    const sh = controllableSpawn();
    const ctx = createTestAgent(
      appService(IFlagService, stubFlag((id) => id === 'wait_for')),
      execEnvServices({ processRunner: { spawn: sh.spawn } }),
      permissionModeServices('yolo'),
    );
    try {
      ctx.configure();
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });
      const { continuationTurnIds, endedReasons } = watchTurns(ctx);

      ctx.mockNextResponse({
        type: 'function',
        id: 'bash_1',
        name: 'Bash',
        arguments: JSON.stringify({ command: 'sleep 30', run_in_background: true, description: 'bg sleep' }),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'wait_1',
        name: 'WaitFor',
        arguments: JSON.stringify({ timeout: 1 }),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'wait_2',
        name: 'WaitFor',
        arguments: JSON.stringify({ timeout: 30 }),
      });
      ctx.mockNextResponse({
        type: 'function',
        id: 'ug_1',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'complete' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'done' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(3), { timeout: 5000 });
      await waitForToolExecution(ctx, 'wait_2');

      expect(continuationTurnIds).toEqual([]);
      const timedOutHistory = JSON.stringify(ctx.llmCalls[2]?.history);
      expect(timedOutHistory).toContain('wait_status: timed_out');
      expect(timedOutHistory).toContain('[still_running]');

      sh.pushOutput('BG-OUTPUT\n');
      sh.finish(0);

      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(5));
      expect(continuationTurnIds).toEqual([]);
      const completedHistory = JSON.stringify(ctx.llmCalls[3]?.history);
      expect(completedHistory).toContain('wait_status: completed');
      expect(completedHistory).toContain('<output-file');
      await expectBackgroundOutput(ctx, 'BG-OUTPUT');
      expect((await ctx.rpc.getGoal({})).goal).toBeNull();
      expect(endedReasons).toEqual(['completed', 'completed', 'completed']);
    } finally {
      await ctx.dispose();
    }
  });

  it('runs a ten-turn goal chain with WaitFor in a continuation turn', async () => {
    const sh = controllableSpawn();
    const clock = new ManualGoalDeadlineScheduler();
    const ctx = createTestAgent(
      appService(IGoalDeadlineScheduler, clock),
      appService(IFlagService, stubFlag((id) => id === 'wait_for')),
      execEnvServices({ processRunner: { spawn: sh.spawn } }),
      permissionModeServices('yolo'),
    );
    try {
      ctx.configure();
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });
      const { continuationTurnIds, endedReasons } = watchTurns(ctx);

      ctx.mockNextResponse({
        type: 'function',
        id: 'bash_1',
        name: 'Bash',
        arguments: JSON.stringify({ command: 'sleep 30', run_in_background: true, description: 'bg sleep' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'slice 1 done' });
      ctx.mockNextResponse({
        type: 'function',
        id: 'wait_1',
        name: 'WaitFor',
        arguments: JSON.stringify({ timeout: 30 }),
      });
      for (let round = 2; round <= 9; round++) {
        ctx.mockNextResponse({ type: 'text', text: `slice ${String(round)} done` });
      }
      ctx.mockNextResponse({
        type: 'function',
        id: 'ug_1',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'complete' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'done' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(3));
      await waitForToolExecution(ctx, 'wait_1');

      sh.pushOutput('BG-OUTPUT\n');
      sh.finish(0);

      await vi.waitFor(
        () => {
          clock.advanceBy(15 * 60_000);
          expect(ctx.llmCalls).toHaveLength(13);
        },
        { timeout: 5000 },
      );

      expect(continuationTurnIds).toHaveLength(9);
      expect(endedReasons).toEqual(Array<string>(12).fill('completed'));
      const waitResultHistory = JSON.stringify(ctx.llmCalls[3]?.history);
      expect(waitResultHistory).toContain('wait_status: completed');
      expect(waitResultHistory).toContain('<output-file');
      await expectBackgroundOutput(ctx, 'BG-OUTPUT');
      expect((await ctx.rpc.getGoal({})).goal).toBeNull();
    } finally {
      await ctx.dispose();
    }
  });
});

describe('AgentGoalService WaitFor flag', () => {
  it('does not offer WaitFor by default when the experimental flag is unset', async () => {
    const ctx = createTestAgent();
    try {
      ctx.configure();
      await ctx.restorePersisted();
      await ctx.rpc.createGoal({ objective: 'finish bounded work' });

      ctx.mockNextResponse({ type: 'text', text: 'slice done' });
      ctx.mockNextResponse({
        type: 'function',
        id: 'ug_1',
        name: 'UpdateGoal',
        arguments: JSON.stringify({ status: 'complete' }),
      });
      ctx.mockNextResponse({ type: 'text', text: 'done' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start work' }] });
      await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(3));

      for (const call of ctx.llmCalls) {
        expect(call.tools.map((tool) => tool.name)).not.toContain('WaitFor');
      }
      expect((await ctx.rpc.getGoal({})).goal).toBeNull();
    } finally {
      await ctx.dispose();
    }
  });
});
