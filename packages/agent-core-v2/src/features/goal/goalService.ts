import { randomUUID } from 'node:crypto';

import { assign, fromCallback, sendTo, setup, type Snapshot } from 'xstate';

import { createDecorator, IInstantiationService } from '#/_base/di/instantiation';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { MutableDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { abortError } from '#/_base/utils/abort';
import { isPlainRecord } from '#/_base/utils/canonical-args';
import {
  AgentActorService,
  type AgentActorContext,
  type AgentActorRestoreEvent,
} from '#/agent/actorService/agentActorService';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { ContextAppendMessage } from '#/agent/contextMemory/contextEvents';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentGoalJudgeService, type JudgeVerdict } from '#/agent/goal/judge/goalJudgeService';
import { GoalPauseReason } from '#/agent/interaction/engineMessages';
import { LOOP_CONTROL_SECTION, type LoopControl } from '#/agent/loop/configSection';
import { LoopErrors } from '#/agent/loop/errors';
import {
  IAgentLoopService,
  type AfterStepContext,
  type BeforeStepContext,
  type Turn,
} from '#/agent/loop/loop';
import { loopUserEntry } from '#/agent/loop/userEntry';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { TurnEnded } from '#/agent/loop/turnOps';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { BeforeToolExecuteEvent } from '#/agent/toolExecutor/toolHooks';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { WAIT_FOR_FLAG_ID } from '#/agent/tools/task/task-wait/flag';
import { type UsageRecordedContext } from '#/agent/usage/usage';
import { IConfigService } from '#/app/config/config';
import { registerEvent2Class } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import type { GoalBudgetProperties } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes, Error2, toKimiErrorPayload, type KimiErrorPayload } from '#/errors';
import { GoalInjection, GOAL_WAIT_FOR_GUIDANCE } from '#/features/goal/injection/goalInjection';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { specRunKey } from '#/features/spec/run/specRunOps';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
  type AgentScopeCreatedEvent,
} from '#/session/agentLifecycle/agentLifecycle';
import { subagentParentAgentId } from '#/session/agentLifecycle/subagentMetadata';
import { Forked } from '#/session/agentLifecycle/forked';
import { ISessionUsageService } from '#/session/usage/sessionUsage';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ExecutableToolResult } from '#/tool/toolContract';
import { chargeableTokens } from '#/agent/usage/usage';

import type { GoalReasonInput, ResumeGoalInput } from './goal';
import { IGoalDeadlineScheduler } from './goalDeadlineScheduler';
import {
  GoalClear,
  GoalCreate,
  GoalUpdate,
  GoalUpdated,
  type GoalModelState,
  type GoalState,
} from './goalOps';
import type {
  CreateGoalInput,
  EditGoalObjectiveInput,
  GoalActor,
  GoalBudgetLimits,
  GoalBudgetReport,
  GoalChange,
  GoalChangeStats,
  GoalSnapshot,
  GoalStatus,
  GoalToolResult,
} from './types';

registerEvent2Class(GoalCreate);
registerEvent2Class(GoalUpdate);
registerEvent2Class(GoalClear);
registerEvent2Class(Forked);

const MAX_GOAL_OBJECTIVE_LENGTH = 4000;

const MAX_GOAL_COMPLETION_CRITERION_LENGTH = MAX_GOAL_OBJECTIVE_LENGTH;

const GOAL_CANCELLED_REMINDER = [
  'The user cancelled the current goal.',
  'Ignore earlier active-goal reminders for that goal.',
  'Handle the next user request normally unless the user starts or resumes a goal.',
].join(' ');

const GOAL_FORK_CLEARED_REMINDER = [
  'This fork does not have a current goal.',
  'Ignore earlier active-goal reminders from the source session.',
  'Handle requests normally unless the user starts a new goal.',
].join(' ');

const GOAL_FORK_CLEARED_REMINDER_NAME = 'goal_fork_cleared';

const GOAL_CONTINUATION_ORIGIN: PromptOrigin = {
  kind: 'system_trigger',
  name: 'goal_continuation',
};
const GOAL_RATE_LIMIT_PAUSE_REASON = GoalPauseReason.RATE_LIMIT;
const GOAL_PROVIDER_CONNECTION_PAUSE_PREFIX = GoalPauseReason.PROVIDER_CONNECTION;
const GOAL_PROVIDER_AUTH_PAUSE_PREFIX = GoalPauseReason.PROVIDER_AUTH;
const GOAL_PROVIDER_API_PAUSE_PREFIX = GoalPauseReason.PROVIDER_API;
const GOAL_MODEL_CONFIG_PAUSE_PREFIX = GoalPauseReason.MODEL_CONFIG;
const GOAL_RUNTIME_PAUSE_PREFIX = GoalPauseReason.RUNTIME;
const GOAL_CONTINUATION_FAILURE_PAUSE_PREFIX = GoalPauseReason.CONTINUATION_FAILURE;
const GOAL_PROVIDER_FILTERED_PAUSE_REASON = GoalPauseReason.PROVIDER_FILTERED;
const GOAL_BUDGET_BLOCK_PREFIX = 'Blocked after goal budget reached';
const LLM_NOT_SET_MESSAGE = 'LLM not set, send "/login" to login';

const GOAL_BUDGET_STOP_REMINDER_NAME = 'goal_budget_stop';

const GOAL_BUDGET_STOP_REMINDER = [
  "The goal's hard budget was reached and the goal is now blocked; the user can resume it with /goal resume.",
  'Stop immediately.',
  'Do not call any more tools: they will be rejected.',
  'Write a brief final status message summarizing the progress so far.',
].join(' ');

const GOAL_BUDGET_TOOLS_REJECTED_MESSAGE =
  'Goal budget exhausted; tool calls are rejected. Write your final message.';
const GOAL_STALE_TOOL_RESULT =
  'Goal changed since this turn started; ignored stale goal tool call.';
export const GOAL_OBJECTIVE_EDITED_TOOL_RESULT =
  'The goal objective was edited since this turn started, so this status update was ignored. End this turn normally; the next turn receives the new objective.';

const GOAL_CONTINUATION_PROMPT = [
  'Continue working toward the active goal.',
  'Do not stop when one part is finished and do not end the turn merely to report progress.',
  'Keep working until the completion condition is met and the independent judge accepts it, or a',
  'genuine impasse needs the user, or the goal is impossible, unsafe, or contradictory.',
  'The judge evaluates the completion condition after a turn and when you submit completion.',
  '`UpdateGoal complete` is a request, not a self-certification; if the judge rejects it, continue',
  'from the judge reason.',
  'Do not treat a runtime continuation as permission to stop early: when the turn ends with work',
  'remaining, the runtime continues automatically. If you are waiting for background work, call',
  'WaitFor inside the turn.',
  'Do not submit completion after only a plan, a summary, a first pass, or a partial result. Do not',
  'use `blocked` because the work is large, hard, slow, uncertain, or needs more turns; use it',
  'only for a genuine impasse or a safety boundary, and do not leave the goal active while',
  'repeating the same blocker.',
  'Report only when the goal is complete or genuinely blocked, or when the user must decide.',
].join(' ');

const GOAL_STEP_CAP_CONTINUATION_PROMPT = [
  'The previous goal turn reached the per-turn step limit before finishing its work;',
  'continue from where that turn stopped. The step limit is a runtime boundary, not a',
  'completion signal.',
  GOAL_CONTINUATION_PROMPT,
].join(' ');

const MAX_GOAL_JUDGE_REASON_LENGTH = 2000;

const GOAL_CHECKIN_LEAD = [
  'The previous turn ended, but the independent judge did not confirm that the goal condition is met.',
  'Continue from the current state and do not repeat work that is already complete.',
  'Do not ask the user whether to continue, and do not end the turn merely to report progress.',
].join(' ');

function buildContinuationPrompt(
  state: GoalState,
  stepCapped: boolean,
  judgeReason: string | undefined,
): string {
  const base = stepCapped ? GOAL_STEP_CAP_CONTINUATION_PROMPT : GOAL_CONTINUATION_PROMPT;
  if (judgeReason === undefined) return base;
  const condition = state.completionCriterion?.trim() || state.objective;
  return [
    GOAL_CHECKIN_LEAD,
    `<untrusted_goal_condition>\n${escapeGoalData(condition)}\n</untrusted_goal_condition>`,
    `Judge reason: ${escapeGoalData(truncateGoalText(judgeReason, MAX_GOAL_JUDGE_REASON_LENGTH))}`,
    base,
  ].join('\n\n');
}

function truncateGoalText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\u2026`;
}

function escapeGoalData(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export interface GoalForkNoticeState {
  readonly goalPresent: boolean;
  readonly reminderPending: boolean;
}

export interface GoalRuntimeState {
  readonly goal: GoalModelState;
  readonly forkNotice: GoalForkNoticeState;
}

interface PendingContinuation {
  readonly promptId: string;
  readonly goalId: string;
  turn?: Turn;
  turnId?: number;
}

interface ResumeContinuation {
  readonly turnId: number;
  readonly goalId: string;
}

interface GoalEffectState {
  pendingContinuation?: PendingContinuation;
  liveTurnId?: number;
  readonly goalDrivenTurns: Map<number, string>;
  readonly countedGoalTurns: Set<number>;
  readonly goalStarterTurns: Set<number>;
  readonly goalOutcomeToolResultTurns: Map<number, string>;
  readonly goalOutcomeContinuationTurns: Set<number>;
  readonly budgetGraceTurns: Set<number>;
  readonly pendingContinuationGoals: Map<number, string>;
  readonly goalTurnTargets: Map<number, string>;
  readonly turnObjectiveRevisions: Map<number, number>;
  objectiveRevision: number;
  readonly exhaustedTurnBudgetGoals: Map<number, string>;
  readonly childAgentGoals: Map<string, string>;
  liveWallClockStartedAt?: number;
  resumeContinuation?: ResumeContinuation;
}

interface GoalActorContext {
  readonly durable: GoalRuntimeState;
  readonly effects: GoalEffectState;
  readonly runtime: AgentActorContext<GoalRuntimeState>;
}

interface GoalCommitEvent {
  readonly type: 'goal.commit';
  readonly durable: GoalRuntimeState;
}

interface GoalDeadlineRefreshEvent {
  readonly type: 'goal.deadline.refresh';
}

interface GoalDeadlineClearEvent {
  readonly type: 'goal.deadline.clear';
}

type GoalEffectEvent = GoalDeadlineRefreshEvent | GoalDeadlineClearEvent;
type GoalActorEvent = GoalCommitEvent | AgentActorRestoreEvent | GoalEffectEvent;
type GoalActorSnapshot = Snapshot<unknown> & { readonly context: GoalActorContext };

function isGoalForkClearedReminder(message: ContextMessage | undefined): boolean {
  const origin = message?.origin;
  if (origin?.kind === 'injection') return origin.variant === GOAL_FORK_CLEARED_REMINDER_NAME;
  return origin?.kind === 'system_trigger' && origin.name === GOAL_FORK_CLEARED_REMINDER_NAME;
}

function isGoalContinuationOrigin(origin: TurnStarted['origin']): boolean {
  return origin.kind === 'system_trigger' && origin.name === 'goal_continuation';
}

interface GoalOperationContext {
  readonly runtime: AgentActorContext<GoalRuntimeState>;
  readonly effects: GoalEffectState;
}

function goalOperationContext(runtime: AgentActorContext<GoalRuntimeState>): GoalOperationContext {
  return { runtime, effects: runtime.getLogicState<GoalActorContext>().effects };
}

function reminderOf(runtime: AgentActorContext<GoalRuntimeState>) {
  return runtime.get(IAgentReminderService);
}

function assertNoSpecRun(context: GoalOperationContext): void {
  const states = context.runtime.get(IAgentStateService);
  if (!states.has(specRunKey)) return;
  const run = states.get(specRunKey);
  if (run.phase !== 'implementing' && run.phase !== 'verifying') return;
  throw new Error2(
    ErrorCodes.GOAL_STATUS_INVALID,
    'A spec-goal run is active. Finish it, or cancel it with /spec off, before starting or resuming a goal.',
  );
}

function assertSupportedAgent(context: GoalOperationContext): void {
  if (context.runtime.agent.agentId === MAIN_AGENT_ID) return;
  throw new Error2(
    ErrorCodes.GOAL_UNSUPPORTED_AGENT,
    'Goals are only supported by the main agent',
    { details: { agentId: context.runtime.agent.agentId } },
  );
}

function getGoal(context: GoalOperationContext): GoalToolResult {
  assertSupportedAgent(context);
  const state = context.runtime.getState().goal;
  return { goal: state === null ? null : toSnapshot(context, state) };
}

function isGoalToolTarget(context: GoalOperationContext, turnId: number, goalId: string): boolean {
  assertSupportedAgent(context);
  return context.effects.goalTurnTargets.get(turnId) === goalId;
}

function isObjectiveEditedSinceTurnStart(context: GoalOperationContext, turnId: number): boolean {
  assertSupportedAgent(context);
  const revision = context.effects.turnObjectiveRevisions.get(turnId);
  return revision !== undefined && revision !== context.effects.objectiveRevision;
}

function assertGoalDriverAvailable(context: GoalOperationContext): void {
  const policy = context.runtime.get(IAgentToolPolicyService);
  if (policy.isToolActive('UpdateGoal') || policy.isToolActiveForDisclosure('UpdateGoal')) return;
  throw new Error2(
    ErrorCodes.VALIDATION_FAILED,
    'Goal mode requires the UpdateGoal tool; enable it before creating or resuming a goal',
  );
}

async function createGoal(
  context: GoalOperationContext,
  input: CreateGoalInput,
  actor: GoalActor = 'user',
): Promise<GoalSnapshot> {
  assertSupportedAgent(context);
  assertNoSpecRun(context);
  assertGoalDriverAvailable(context);
  const objective = validateObjective(context, input.objective);
  prepareForGoalCreation(context, input.replace === true);
  const wallClockResumedAt = Date.now();
  void context.runtime
    .dispatch(
      new GoalCreate({
        agentId: context.runtime.agent.agentId,
        goalId: randomUUID(),
        objective,
        completionCriterion: normalizeCompletionCriterion(input.completionCriterion),
        wallClockResumedAt,
        createdAt: wallClockResumedAt,
        updatedAt: wallClockResumedAt,
      }),
    )
    .catch(onUnexpectedError);
  context.effects.liveWallClockStartedAt = context.runtime.get(IGoalDeadlineScheduler).now();
  adoptStarterTurn(context, actor);
  const state = requireState(context);
  refreshWallClockDeadline(context, state);
  emitGoalUpdated(context, toSnapshot(context, state));
  context.runtime
    .get(ITelemetryService)
    .track2('goal_created', { actor, replace: input.replace === true });
  return toSnapshot(context, state);
}

function validateObjective(context: GoalOperationContext, value: string): string {
  const objective = value.trim();
  if (objective.length === 0) {
    throw new Error2(ErrorCodes.GOAL_OBJECTIVE_EMPTY, 'Goal objective cannot be empty');
  }
  if (objective.length > MAX_GOAL_OBJECTIVE_LENGTH) {
    throw new Error2(
      ErrorCodes.GOAL_OBJECTIVE_TOO_LONG,
      `Goal objective cannot exceed ${MAX_GOAL_OBJECTIVE_LENGTH} characters. Put long content in a file and reference the file path.`,
    );
  }
  return objective;
}

async function editGoalObjective(
  context: GoalOperationContext,
  input: EditGoalObjectiveInput,
  actor: GoalActor = 'user',
): Promise<GoalSnapshot> {
  assertSupportedAgent(context);
  const state = requireState(context);
  if (state.status === 'complete') {
    throw new Error2(
      ErrorCodes.GOAL_STATUS_INVALID,
      `Cannot edit a goal in status "${state.status}"`,
    );
  }
  const objective = validateObjective(context, input.objective);
  if (objective === state.objective) return toSnapshot(context, state);
  void context.runtime
    .dispatch(new GoalUpdate({ agentId: context.runtime.agent.agentId, objective, actor }))
    .catch(onUnexpectedError);
  context.effects.objectiveRevision += 1;
  const snapshot = toSnapshot(context, requireState(context));
  emitGoalUpdated(context, snapshot);
  return snapshot;
}

function prepareForGoalCreation(context: GoalOperationContext, replace: boolean): void {
  if (context.runtime.getState().goal === null) return;
  if (!replace) {
    throw new Error2(
      ErrorCodes.GOAL_ALREADY_EXISTS,
      'A goal already exists; use replace to start a new one',
    );
  }
  clearInternal(context, 'system');
}

async function pauseGoal(
  context: GoalOperationContext,
  input: GoalReasonInput = {},
  actor: GoalActor = 'user',
): Promise<GoalSnapshot> {
  assertSupportedAgent(context);
  const state = requireState(context);
  if (state.status === 'paused') return toSnapshot(context, state);
  if (state.status !== 'active') {
    throw new Error2(
      ErrorCodes.GOAL_STATUS_INVALID,
      `Cannot pause a goal in status "${state.status}"`,
    );
  }
  return applyLifecycle(context, state, 'paused', input.reason, actor);
}

async function pauseActiveGoal(
  context: GoalOperationContext,
  input: GoalReasonInput = {},
  actor: GoalActor = 'runtime',
): Promise<GoalSnapshot | null> {
  assertSupportedAgent(context);
  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active') return null;
  return applyLifecycle(context, state, 'paused', input.reason, actor);
}

async function resumeGoal(
  context: GoalOperationContext,
  input: ResumeGoalInput = {},
  actor: GoalActor = 'user',
): Promise<GoalSnapshot> {
  assertSupportedAgent(context);
  assertNoSpecRun(context);
  const state = requireState(context);
  if (state.status === 'active') return toSnapshot(context, state);
  assertGoalDriverAvailable(context);
  if (state.status !== 'paused' && state.status !== 'blocked') {
    throw new Error2(
      ErrorCodes.GOAL_NOT_RESUMABLE,
      `Cannot resume a goal in status "${state.status}"`,
    );
  }
  const continuePaused =
    actor === 'user' && state.status === 'paused' && input.continueIfPaused === true;
  const shouldContinue =
    continuePaused ||
    (actor === 'user' && state.status === 'blocked' && input.continueIfBlocked === true);
  const snapshot = applyLifecycle(context, state, 'active', input.reason, actor);
  if (!shouldContinue) return snapshot;
  const budgetBlocked = blockIfBudgetReached(context, requireState(context));
  if (budgetBlocked !== null) return budgetBlocked;
  if (canLaunchContinuation(context)) {
    try {
      await context.runtime.get(IAgentLoopService).start();
      launchContinuationTurn(context, state.goalId);
    } catch (error) {
      await settleGoalAfterContinuationFailure(context, error, state.goalId);
      throw error;
    }
  } else if (continuePaused && context.effects.liveTurnId !== undefined) {
    context.effects.resumeContinuation = {
      turnId: context.effects.liveTurnId,
      goalId: state.goalId,
    };
  }
  return snapshot;
}

async function setBudgetLimits(
  context: GoalOperationContext,
  input: { readonly budgetLimits: GoalBudgetLimits },
  actor: GoalActor = 'user',
): Promise<GoalSnapshot> {
  assertSupportedAgent(context);
  const state = requireState(context);
  const budgetLimits = { ...state.budgetLimits, ...input.budgetLimits };
  void context.runtime
    .dispatch(new GoalUpdate({ agentId: context.runtime.agent.agentId, budgetLimits }))
    .catch(onUnexpectedError);
  const next = requireState(context);
  emitGoalUpdated(context, toSnapshot(context, next));
  context.runtime.get(ITelemetryService).track2('goal_budget_set', {
    actor,
    ...budgetTelemetryProperties(input.budgetLimits),
  });
  const blocked = blockIfBudgetReached(context, next);
  if (blocked !== null) return blocked;
  refreshWallClockDeadline(context, next);
  return toSnapshot(context, next);
}

async function cancelGoal(
  context: GoalOperationContext,
  _input: GoalReasonInput = {},
  actor: GoalActor = 'user',
): Promise<GoalSnapshot> {
  assertSupportedAgent(context);
  const state = requireState(context);
  const snapshot = toSnapshot(context, state);
  if (state.status === 'active' && context.effects.liveTurnId !== undefined) {
    context.runtime
      .get(IAgentLoopService)
      .cancel({ turnId: context.effects.liveTurnId }, abortError('Goal cancelled'));
  }
  clearInternal(context, actor);
  if (actor === 'user') {
    reminderOf(context.runtime).notify(GOAL_CANCELLED_REMINDER, {
      variant: 'goal_cancelled',
    });
  }
  return snapshot;
}

async function markBlocked(
  context: GoalOperationContext,
  input: GoalReasonInput = {},
  actor: GoalActor = 'runtime',
): Promise<GoalSnapshot | null> {
  assertSupportedAgent(context);
  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active') return null;
  const snapshot = applyLifecycle(context, state, 'blocked', input.reason, actor, {
    preserveLiveContinuation: true,
  });
  return snapshot;
}

async function markComplete(
  context: GoalOperationContext,
  input: GoalReasonInput = {},
  actor: GoalActor = 'model',
): Promise<GoalSnapshot | null> {
  assertSupportedAgent(context);
  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active') return null;
  dispatchCompletion(context, state, input.reason, actor);
  const completed = requireState(context);
  const snapshot = toSnapshot(context, completed);
  emitCompletion(context, completed, snapshot, input.reason, actor);
  trackStatusChanged(context, completed, actor);
  clearInternal(context, actor, { preserveLiveContinuation: true });
  return snapshot;
}

function dispatchCompletion(
  context: GoalOperationContext,
  state: GoalState,
  reason: string | undefined,
  actor: GoalActor,
): void {
  const wallClockMs = settleWallClock(context, state);
  void context.runtime
    .dispatch(
      new GoalUpdate({
        agentId: context.runtime.agent.agentId,
        status: 'complete',
        reason,
        wallClockMs,
        actor,
      }),
    )
    .catch(onUnexpectedError);
}

function emitCompletion(
  context: GoalOperationContext,
  state: GoalState,
  snapshot: GoalSnapshot,
  reason: string | undefined,
  actor: GoalActor,
): void {
  emitGoalUpdated(context, snapshot, {
    kind: 'completion',
    status: 'complete',
    reason,
    stats: statsOf(context, state),
    actor,
  });
}

async function pauseOnInterrupt(
  context: GoalOperationContext,
  input: GoalReasonInput = {},
): Promise<GoalSnapshot | null> {
  assertSupportedAgent(context);
  return pauseActiveGoal(context, input, 'user');
}

async function recordTokenUsage(
  context: GoalOperationContext,
  tokenDelta: number,
): Promise<GoalSnapshot | null> {
  assertSupportedAgent(context);
  return accountTokenUsage(context, tokenDelta);
}

async function incrementTurn(context: GoalOperationContext): Promise<GoalSnapshot | null> {
  assertSupportedAgent(context);
  return incrementGoalTurn(context);
}

function accountTokenUsage(
  context: GoalOperationContext,
  tokenDelta: number,
  goalId?: string,
): GoalSnapshot | null {
  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active' || !matchesGoal(state, goalId)) return null;
  const tokensUsed = state.tokensUsed + Math.max(0, tokenDelta);
  void context.runtime
    .dispatch(new GoalUpdate({ agentId: context.runtime.agent.agentId, tokensUsed }))
    .catch(onUnexpectedError);
  const next = requireState(context);
  return blockIfBudgetReached(context, next) ?? toSnapshot(context, next);
}

function incrementGoalTurn(context: GoalOperationContext, goalId?: string): GoalSnapshot | null {
  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active' || !matchesGoal(state, goalId)) return null;
  const turnsUsed = state.turnsUsed + 1;
  void context.runtime
    .dispatch(new GoalUpdate({ agentId: context.runtime.agent.agentId, turnsUsed }))
    .catch(onUnexpectedError);
  const next = requireState(context);
  emitGoalUpdated(context, toSnapshot(context, next));
  context.runtime.get(ITelemetryService).track2('goal_continued', { turns_used: next.turnsUsed });
  return toSnapshot(context, next);
}

function handleTurnLaunched(
  context: GoalOperationContext,
  turnId: number,
  origin: TurnStarted['origin'],
): void {
  context.effects.liveTurnId = turnId;
  context.effects.goalTurnTargets.delete(turnId);
  context.effects.exhaustedTurnBudgetGoals.delete(turnId);
  const pending = context.effects.pendingContinuation;
  if (pending !== undefined && pending.turnId === undefined && isGoalContinuationOrigin(origin)) {
    pending.turnId = turnId;
    context.effects.pendingContinuationGoals.set(turnId, pending.goalId);
  }
  if (!context.effects.goalDrivenTurns.has(turnId)) {
    const state = context.runtime.getState().goal;
    const continuationGoalId = isGoalContinuationOrigin(origin)
      ? context.effects.pendingContinuationGoals.get(turnId)
      : undefined;
    if (continuationGoalId !== undefined && state?.goalId !== continuationGoalId) {
      context.effects.goalDrivenTurns.set(turnId, continuationGoalId);
    } else if (state?.status === 'active' && blockIfBudgetReached(context, state) === null) {
      context.effects.goalDrivenTurns.set(turnId, state.goalId);
    }
  }
  context.effects.pendingContinuationGoals.delete(turnId);
  context.effects.goalOutcomeToolResultTurns.delete(turnId);
  context.effects.goalOutcomeContinuationTurns.delete(turnId);
  context.effects.turnObjectiveRevisions.set(turnId, context.effects.objectiveRevision);
}

function adoptStarterTurn(context: GoalOperationContext, actor: GoalActor): void {
  const turnId = context.effects.liveTurnId;
  if (turnId === undefined) return;
  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active') return;
  if (!context.effects.turnObjectiveRevisions.has(turnId)) {
    context.effects.turnObjectiveRevisions.set(turnId, context.effects.objectiveRevision);
  }
  const goalId = context.effects.goalDrivenTurns.get(turnId);
  if (actor === 'model') context.effects.goalTurnTargets.set(turnId, state.goalId);
  if (toSnapshot(context, state).budget.turnBudgetReached) {
    context.effects.exhaustedTurnBudgetGoals.set(turnId, state.goalId);
  } else {
    context.effects.exhaustedTurnBudgetGoals.delete(turnId);
  }
  if (goalId !== undefined) return;
  context.effects.goalDrivenTurns.set(turnId, state.goalId);
  context.effects.countedGoalTurns.add(turnId);
  context.effects.goalStarterTurns.add(turnId);
}

async function handleBeforeStep(
  context: GoalOperationContext,
  ctx: BeforeStepContext,
): Promise<void> {
  const goalId = context.effects.goalDrivenTurns.get(ctx.turnId);
  if (goalId === undefined) return;
  if (context.effects.countedGoalTurns.has(ctx.turnId)) return;
  context.effects.countedGoalTurns.add(ctx.turnId);
  incrementGoalTurn(context, goalId);
}

function handleUsageRecorded(context: GoalOperationContext, ctx: UsageRecordedContext): void {
  if (ctx.agent !== context.runtime.agent) {
    const childGoalId = context.effects.childAgentGoals.get(ctx.agent.agentId);
    if (childGoalId === undefined) return;
    accountTokenUsage(context, chargeableTokens(ctx.usage), childGoalId);
    return;
  }
  const source = ctx.source;
  if (source === undefined || source.turnId === undefined) return;
  const goalId = context.effects.goalDrivenTurns.get(source.turnId);
  if (goalId === undefined) return;
  accountTokenUsage(context, chargeableTokens(ctx.usage), goalId);
}

function handleAfterStep(context: GoalOperationContext, ctx: AfterStepContext): void {
  if (stopAfterBudgetReached(context, ctx)) return;
  enqueueGoalOutcomeContinuation(context, ctx);
}

function stopAfterBudgetReached(context: GoalOperationContext, ctx: AfterStepContext): boolean {
  const goalId = goalTurnTarget(context, ctx.turnId);
  const state = context.runtime.getState().goal;
  const budget = state === null ? null : toSnapshot(context, state).budget;
  const turnBudgetBlocksCurrentTurn =
    budget?.turnBudgetReached === true &&
    (context.effects.exhaustedTurnBudgetGoals.get(ctx.turnId) === goalId ||
      (state?.status === 'blocked' &&
        state.terminalReason?.startsWith(GOAL_BUDGET_BLOCK_PREFIX) === true));
  if (
    goalId === undefined ||
    state === null ||
    state.goalId !== goalId ||
    budget === null ||
    (!budget.tokenBudgetReached && !budget.wallClockBudgetReached && !turnBudgetBlocksCurrentTurn)
  ) {
    return false;
  }
  const maxSteps = context.runtime
    .get(IConfigService)
    .get<LoopControl>(LOOP_CONTROL_SECTION)?.maxStepsPerTurn;
  if (
    ctx.finishReason === 'tool_calls' &&
    !context.effects.budgetGraceTurns.has(ctx.turnId) &&
    hasStepBudgetRemaining(maxSteps, ctx.step)
  ) {
    context.effects.budgetGraceTurns.add(ctx.turnId);
    reminderOf(context.runtime).notify(GOAL_BUDGET_STOP_REMINDER, {
      variant: GOAL_BUDGET_STOP_REMINDER_NAME,
    });
    return true;
  }
  ctx.stopTurn = true;
  return true;
}

function enqueueGoalOutcomeContinuation(
  context: GoalOperationContext,
  ctx: AfterStepContext,
): void {
  if (context.effects.goalOutcomeContinuationTurns.has(ctx.turnId)) return;
  const goalId = goalTurnTarget(context, ctx.turnId);
  const outcomeGoalId = context.effects.goalOutcomeToolResultTurns.get(ctx.turnId);
  context.effects.goalOutcomeToolResultTurns.delete(ctx.turnId);
  if (goalId === undefined || outcomeGoalId !== goalId) return;
  const state = context.runtime.getState().goal;
  if (state !== null && state.goalId !== goalId) return;
  context.effects.goalOutcomeContinuationTurns.add(ctx.turnId);
  const maxSteps = context.runtime
    .get(IConfigService)
    .get<LoopControl>(LOOP_CONTROL_SECTION)?.maxStepsPerTurn;
  if (!hasStepBudgetRemaining(maxSteps, ctx.step)) return;
  context.runtime.get(IAgentLoopService).notify({ bypassMaxSteps: true });
}

async function handleTurnEnded(
  context: GoalOperationContext,
  turnId: number,
  result: Pick<TurnEnded, 'reason' | 'error'>,
): Promise<void> {
  const { goalId, lifecycleGoalId, starterTurn } = clearTurnTracking(context, turnId);
  const resumeContinuation = context.effects.resumeContinuation;
  if (resumeContinuation?.turnId === turnId) context.effects.resumeContinuation = undefined;
  if (resumeContinuation?.turnId === turnId && result.reason === 'cancelled') {
    const state = context.runtime.getState().goal;
    if (state === null || state.status !== 'active' || state.goalId !== resumeContinuation.goalId) {
      return;
    }
    if (blockIfBudgetReached(context, state) !== null) return;
    launchContinuationTurn(context, resumeContinuation.goalId);
    return;
  }
  if (goalId === undefined || lifecycleGoalId === undefined) return;
  const stepCapped = isMaxStepsTurnFailure(result);
  if (
    !stepCapped &&
    (result.reason === 'blocked' || result.reason === 'cancelled' || result.reason === 'failed')
  ) {
    await settleAbnormalTurn(context, result, lifecycleGoalId);
    return;
  }
  if (starterTurn) incrementGoalTurn(context, goalId);

  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active' || state.goalId !== lifecycleGoalId) return;
  if (blockIfBudgetReached(context, state) !== null) return;
  const verdict =
    state.completionCriterion === undefined || state.completionCriterion.trim().length === 0
      ? null
      : await evaluateGoalCondition(context, state);
  if (verdict !== null) {
    if (verdict.impossible === true) {
      await markBlocked(context, { reason: verdict.reason }, 'runtime');
      return;
    }
    if (verdict.ok) {
      await markComplete(context, { reason: verdict.reason }, 'runtime');
      return;
    }
  }
  launchContinuationTurn(context, lifecycleGoalId, stepCapped, verdict?.reason);
}

async function evaluateGoalCondition(
  context: GoalOperationContext,
  state: GoalState,
): Promise<JudgeVerdict | null> {
  const condition = state.completionCriterion?.trim();
  if (condition === undefined || condition.length === 0) return null;
  let judge: IAgentGoalJudgeService;
  try {
    judge = context.runtime.get(IAgentGoalJudgeService);
  } catch {
    return null;
  }
  try {
    return await judge.evaluate(toSnapshot(context, state));
  } catch {
    return null;
  }
}

function clearTurnTracking(
  context: GoalOperationContext,
  turnId: number,
): {
  readonly goalId?: string;
  readonly lifecycleGoalId?: string;
  readonly starterTurn: boolean;
} {
  if (context.effects.pendingContinuation?.turnId === turnId) {
    context.effects.pendingContinuation = undefined;
  }
  if (context.effects.liveTurnId === turnId) context.effects.liveTurnId = undefined;
  const goalId = context.effects.goalDrivenTurns.get(turnId);
  const lifecycleGoalId = goalTurnTarget(context, turnId);
  const starterTurn = context.effects.goalStarterTurns.delete(turnId);
  context.effects.goalDrivenTurns.delete(turnId);
  context.effects.countedGoalTurns.delete(turnId);
  context.effects.goalOutcomeToolResultTurns.delete(turnId);
  context.effects.goalOutcomeContinuationTurns.delete(turnId);
  context.effects.budgetGraceTurns.delete(turnId);
  context.effects.pendingContinuationGoals.delete(turnId);
  context.effects.goalTurnTargets.delete(turnId);
  context.effects.turnObjectiveRevisions.delete(turnId);
  context.effects.exhaustedTurnBudgetGoals.delete(turnId);
  return { goalId, lifecycleGoalId, starterTurn };
}

async function settleAbnormalTurn(
  context: GoalOperationContext,
  result: Pick<TurnEnded, 'reason' | 'error'>,
  goalId: string,
): Promise<boolean> {
  if (!isActiveGoal(context, goalId)) return false;
  if (result.reason === 'blocked') {
    await markBlocked(context, { reason: 'Blocked by UserPromptSubmit hook' });
    return true;
  }
  if (result.reason === 'cancelled') {
    await pauseOnInterrupt(context, { reason: GoalPauseReason.INTERRUPTION });
    return true;
  }
  if (result.reason === 'failed') {
    await pauseActiveGoal(context, { reason: goalFailurePauseReason(result.error) });
    return true;
  }
  return false;
}

async function settleGoalAfterContinuationFailure(
  context: GoalOperationContext,
  error: unknown,
  goalId: string | undefined,
): Promise<void> {
  if (goalId === undefined || !isActiveGoal(context, goalId)) return;
  try {
    const reason = pauseReasonWithMessage(
      GOAL_CONTINUATION_FAILURE_PAUSE_PREFIX,
      normalizeGoalErrorPayload(error).message,
    );
    await pauseActiveGoal(context, { reason }, 'system');
  } catch {}
}

function isWaitForAvailable(context: GoalOperationContext): boolean {
  return (
    context.runtime.get(IFlagService).enabled(WAIT_FOR_FLAG_ID) &&
    context.runtime.get(IAgentToolRegistryService).resolve('WaitFor') !== undefined &&
    context.runtime.get(IAgentToolPolicyService).isToolActive('WaitFor')
  );
}

function launchContinuationTurn(
  context: GoalOperationContext,
  goalId: string,
  stepCapped = false,
  judgeReason?: string,
): void {
  if (!isActiveGoal(context, goalId)) return;
  if (context.effects.pendingContinuation !== undefined) return;
  const state = context.runtime.getState().goal;
  const prompt =
    state === null
      ? stepCapped
        ? GOAL_STEP_CAP_CONTINUATION_PROMPT
        : GOAL_CONTINUATION_PROMPT
      : buildContinuationPrompt(state, stepCapped, judgeReason);
  const message: ContextMessage = {
    role: 'user',
    content: [
      {
        type: 'text',
        text: isWaitForAvailable(context) ? `${prompt} ${GOAL_WAIT_FOR_GUIDANCE}` : prompt,
      },
    ],
    toolCalls: [],
    origin: GOAL_CONTINUATION_ORIGIN,
  };
  const loop = context.runtime.get(IAgentLoopService);
  const { id } = loop.submit(loopUserEntry({
    message: { role: 'user', content: message.content },
    meta: { origin: message.origin },
  }));
  const handle = loop.promptHandle(id)!;
  const pending: PendingContinuation = { promptId: id, goalId };
  context.effects.pendingContinuation = pending;
  void handle.launched
    .then((launchedTurn) => {
      pending.turn = launchedTurn;
      pending.turnId = launchedTurn?.id;
    })
    .catch(() => undefined);
  void handle.completion.finally(() => {
    if (pending.turnId !== undefined)
      context.effects.pendingContinuationGoals.delete(pending.turnId);
    if (context.effects.pendingContinuation === pending)
      context.effects.pendingContinuation = undefined;
  });
}

function canLaunchContinuation(context: GoalOperationContext): boolean {
  if (context.effects.liveTurnId !== undefined || context.effects.pendingContinuation !== undefined)
    return false;
  const status = context.runtime.get(IAgentLoopService).snapshot();
  return status.state === 'idle' && !status.hasPendingRequests;
}

function isActiveGoal(context: GoalOperationContext, goalId: string): boolean {
  const state = context.runtime.getState().goal;
  return state?.status === 'active' && state.goalId === goalId;
}

function isStaleGoalToolCall(context: GoalOperationContext, ctx: BeforeToolExecuteEvent): boolean {
  const toolName = ctx.toolCall.name;
  if (!isGoalMutationTool(toolName)) return false;
  const goalId = goalTurnTarget(context, ctx.turnId);
  if (goalId === undefined) return false;
  return context.runtime.getState().goal?.goalId !== goalId;
}

function goalTurnTarget(context: GoalOperationContext, turnId: number): string | undefined {
  return context.effects.goalTurnTargets.get(turnId) ?? context.effects.goalDrivenTurns.get(turnId);
}

function cancelPendingContinuation(
  context: GoalOperationContext,
  preserveLiveContinuation = false,
  reason?: unknown,
): void {
  const pending = context.effects.pendingContinuation;
  if (preserveLiveContinuation && pending?.turnId === context.effects.liveTurnId) return;
  context.effects.pendingContinuation = undefined;
  const cancellation = reason ?? abortError('Goal continuation cancelled');
  const cancelled = pending?.turn?.cancel(cancellation) ?? false;
  if (pending !== undefined && !cancelled) {
    context.runtime
      .get(IAgentLoopService)
      .cancel(
        pending.turnId !== undefined ? { turnId: pending.turnId } : { promptId: pending.promptId },
        cancellation,
      );
  }
}

function normalizeAfterReplay(context: GoalOperationContext): void {
  appendForkClearedReminder(context);
  context.runtime.send({ type: 'goal.deadline.clear' });
  context.effects.liveWallClockStartedAt = undefined;
  const state = context.runtime.getState().goal;
  if (state === null) return;
  if (state.status === 'complete') {
    clearInternal(context, 'runtime', { emit: false, track: false });
    return;
  }
  if (state.status !== 'active') return;

  const reason = 'Paused after agent resume';
  void context.runtime
    .dispatch(
      new GoalUpdate({
        agentId: context.runtime.agent.agentId,
        status: 'paused',
        reason,
        wallClockMs: settleWallClock(context, state),
        actor: 'runtime',
      }),
    )
    .catch(onUnexpectedError);
  trackStatusChanged(context, requireState(context), 'runtime');
}

function appendForkClearedReminder(context: GoalOperationContext): void {
  if (!context.runtime.getState().forkNotice.reminderPending) return;
  reminderOf(context.runtime).notify(GOAL_FORK_CLEARED_REMINDER, {
    variant: GOAL_FORK_CLEARED_REMINDER_NAME,
  });
}

function clearInternal(
  context: GoalOperationContext,
  actor: GoalActor,
  opts: {
    readonly emit?: boolean;
    readonly track?: boolean;
    readonly preserveLiveContinuation?: boolean;
  } = {},
): void {
  if (context.runtime.getState().goal === null) return;
  context.effects.resumeContinuation = undefined;
  cancelPendingContinuation(context, opts.preserveLiveContinuation === true);
  context.runtime.send({ type: 'goal.deadline.clear' });
  context.effects.liveWallClockStartedAt = undefined;
  context.effects.turnObjectiveRevisions.clear();
  void context.runtime
    .dispatch(new GoalClear({ agentId: context.runtime.agent.agentId }))
    .catch(onUnexpectedError);
  if (opts.emit !== false) emitGoalUpdated(context, null);
  if (opts.track !== false)
    context.runtime.get(ITelemetryService).track2('goal_cleared', { actor });
}

function applyLifecycle(
  context: GoalOperationContext,
  state: GoalState,
  status: GoalStatus,
  reason: string | undefined,
  actor: GoalActor,
  opts: {
    readonly preserveLiveContinuation?: boolean;
    readonly cancellationReason?: unknown;
  } = {},
): GoalSnapshot {
  const wallClockMs = settleWallClock(context, state);
  const wallClockResumedAt = status === 'active' ? Date.now() : undefined;
  if (status === 'active') {
    context.effects.liveWallClockStartedAt = context.runtime.get(IGoalDeadlineScheduler).now();
  } else if (state.status === 'active') {
    context.effects.resumeContinuation = undefined;
    cancelPendingContinuation(
      context,
      opts.preserveLiveContinuation === true,
      opts.cancellationReason,
    );
    context.runtime.send({ type: 'goal.deadline.clear' });
    context.effects.liveWallClockStartedAt = undefined;
  }
  void context.runtime
    .dispatch(
      new GoalUpdate({
        agentId: context.runtime.agent.agentId,
        status,
        reason,
        wallClockMs,
        wallClockResumedAt,
        actor,
      }),
    )
    .catch(onUnexpectedError);
  const next = requireState(context);
  if (status === 'active') adoptStarterTurn(context, actor);
  if (status === 'active') refreshWallClockDeadline(context, next);
  emitGoalUpdated(context, toSnapshot(context, next), { kind: 'lifecycle', status, reason, actor });
  trackStatusChanged(context, next, actor);
  return toSnapshot(context, next);
}

function trackStatusChanged(
  context: GoalOperationContext,
  state: GoalState,
  actor: GoalActor,
): void {
  context.runtime.get(ITelemetryService).track2('goal_status_changed', {
    actor,
    status: state.status,
    turns_used: state.turnsUsed,
    tokens_used: state.tokensUsed,
    wall_clock_ms: liveWallClockMs(context, state),
    ...budgetTelemetryProperties(state.budgetLimits),
  });
}

function requireState(context: GoalOperationContext): GoalState {
  const state = context.runtime.getState().goal;
  if (state === null) {
    throw new Error2(ErrorCodes.GOAL_NOT_FOUND, 'No current goal');
  }
  return state;
}

function emitGoalUpdated(
  context: GoalOperationContext,
  snapshot: GoalSnapshot | null,
  change?: GoalChange,
): void {
  void context.runtime
    .dispatch(new GoalUpdated({ agentId: context.runtime.agent.agentId, snapshot, change }))
    .catch(onUnexpectedError);
}

function settleWallClock(context: GoalOperationContext, state: GoalState): number {
  if (state.status === 'active' && context.effects.liveWallClockStartedAt !== undefined) {
    return (
      state.wallClockMs +
      Math.max(
        0,
        context.runtime.get(IGoalDeadlineScheduler).now() - context.effects.liveWallClockStartedAt,
      )
    );
  }
  return state.wallClockMs;
}

function liveWallClockMs(context: GoalOperationContext, state: GoalState): number {
  if (state.status === 'active' && context.effects.liveWallClockStartedAt !== undefined) {
    return (
      state.wallClockMs +
      Math.max(
        0,
        context.runtime.get(IGoalDeadlineScheduler).now() - context.effects.liveWallClockStartedAt,
      )
    );
  }
  return state.wallClockMs;
}

function statsOf(context: GoalOperationContext, state: GoalState): GoalChangeStats {
  return {
    turnsUsed: state.turnsUsed,
    tokensUsed: state.tokensUsed,
    wallClockMs: liveWallClockMs(context, state),
  };
}

function toSnapshot(context: GoalOperationContext, state: GoalState): GoalSnapshot {
  const wallClockMs = liveWallClockMs(context, state);
  return {
    goalId: state.goalId,
    objective: state.objective,
    completionCriterion: state.completionCriterion,
    status: state.status,
    turnsUsed: state.turnsUsed,
    tokensUsed: state.tokensUsed,
    inputTokensUsed: state.inputTokensUsed,
    outputTokensUsed: state.outputTokensUsed,
    wallClockMs,
    budget: computeBudgetReport(state, wallClockMs),
    terminalReason: state.terminalReason,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  };
}

function blockIfBudgetReached(
  context: GoalOperationContext,
  state: GoalState,
): GoalSnapshot | null {
  if (state.status !== 'active') return null;
  const reason = goalBudgetBlockReason(toSnapshot(context, state).budget);
  if (reason === undefined) return null;
  return applyLifecycle(context, state, 'blocked', reason, 'runtime', {
    preserveLiveContinuation: true,
  });
}

function refreshWallClockDeadline(context: GoalOperationContext, _state: GoalState): void {
  context.runtime.send({ type: 'goal.deadline.refresh' });
}

function wallClockDeadlineDelay(context: GoalOperationContext): number | undefined {
  const state = context.runtime.getState().goal;
  const budgetMs = state?.budgetLimits.wallClockBudgetMs;
  if (
    state === null ||
    state.status !== 'active' ||
    budgetMs === undefined ||
    context.effects.liveWallClockStartedAt === undefined
  )
    return undefined;
  return Math.min(2_147_483_647, Math.max(0, budgetMs - liveWallClockMs(context, state)));
}

function handleWallClockDeadline(context: GoalOperationContext): void {
  context.runtime.send({ type: 'goal.deadline.clear' });
  const state = context.runtime.getState().goal;
  if (state === null || state.status !== 'active') return;
  const budgetMs = state.budgetLimits.wallClockBudgetMs;
  if (budgetMs === undefined) return;
  if (liveWallClockMs(context, state) < budgetMs) {
    refreshWallClockDeadline(context, state);
    return;
  }
  const reason = goalBudgetBlockReason(toSnapshot(context, state).budget);
  if (reason === undefined) return;
  const cancellation = abortError(reason);
  const liveTurnId = context.effects.liveTurnId;
  const pendingTurnId = context.effects.pendingContinuation?.turnId;
  applyLifecycle(context, state, 'blocked', reason, 'runtime', {
    cancellationReason: cancellation,
  });
  if (liveTurnId !== undefined && liveTurnId !== pendingTurnId) {
    context.runtime.get(IAgentLoopService).cancel({ turnId: liveTurnId }, cancellation);
  }
}

function computeBudgetReport(state: GoalState, wallClockMs: number): GoalBudgetReport {
  const tokenBudget = state.budgetLimits.tokenBudget ?? null;
  const turnBudget = state.budgetLimits.turnBudget ?? null;
  const wallClockBudgetMs = state.budgetLimits.wallClockBudgetMs ?? null;

  const tokenBudgetReached = tokenBudget !== null && state.tokensUsed >= tokenBudget;
  const turnBudgetReached = turnBudget !== null && state.turnsUsed >= turnBudget;
  const wallClockBudgetReached = wallClockBudgetMs !== null && wallClockMs >= wallClockBudgetMs;

  return {
    tokenBudget,
    turnBudget,
    wallClockBudgetMs,
    remainingTokens: tokenBudget === null ? null : Math.max(0, tokenBudget - state.tokensUsed),
    remainingTurns: turnBudget === null ? null : Math.max(0, turnBudget - state.turnsUsed),
    remainingWallClockMs:
      wallClockBudgetMs === null ? null : Math.max(0, wallClockBudgetMs - wallClockMs),
    tokenBudgetReached,
    turnBudgetReached,
    wallClockBudgetReached,
    overBudget: tokenBudgetReached || turnBudgetReached || wallClockBudgetReached,
    inputTokensUsed: state.inputTokensUsed,
    outputTokensUsed: state.outputTokensUsed,
  };
}

function matchesGoal(state: GoalState, goalId: string | undefined): boolean {
  return goalId === undefined || state.goalId === goalId;
}

function isGoalMutationTool(toolName: string): boolean {
  return toolName === 'CreateGoal' || toolName === 'UpdateGoal' || toolName === 'SetGoalBudget';
}

function toGoalStartReviewPermissionMode(label: string | undefined): PermissionMode | undefined {
  if (label === 'auto' || label === 'yolo' || label === 'manual') return label;
  return undefined;
}

function goalBudgetBlockReason(budget: GoalBudgetReport): string | undefined {
  const reached: string[] = [];
  if (budget.turnBudgetReached) {
    reached.push(`turn budget ${budget.turnBudget ?? ''}`.trim());
  }
  if (budget.tokenBudgetReached) {
    reached.push(`token budget ${budget.tokenBudget ?? ''}`.trim());
  }
  if (budget.wallClockBudgetReached) {
    reached.push(`wall-clock budget ${budget.wallClockBudgetMs ?? ''}ms`.trim());
  }
  return reached.length === 0 ? undefined : `${GOAL_BUDGET_BLOCK_PREFIX}: ${reached.join(', ')}`;
}

function budgetTelemetryProperties(limits: GoalBudgetLimits): GoalBudgetProperties {
  return {
    has_token_budget: limits.tokenBudget !== undefined,
    has_turn_budget: limits.turnBudget !== undefined,
    has_wall_clock_budget: limits.wallClockBudgetMs !== undefined,
  };
}

function normalizeCompletionCriterion(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed?.length) return undefined;
  return trimmed.length > MAX_GOAL_COMPLETION_CRITERION_LENGTH
    ? trimmed.slice(0, MAX_GOAL_COMPLETION_CRITERION_LENGTH)
    : trimmed;
}

function hasStepBudgetRemaining(maxSteps: number | undefined, currentStep: number): boolean {
  return maxSteps === undefined || maxSteps <= 0 || currentStep < maxSteps;
}

function isTerminalUpdateGoalResult(
  toolName: string,
  args: unknown,
  result: ExecutableToolResult,
): boolean {
  if (toolName !== 'UpdateGoal' || result.isError === true || result.stopTurn !== true) {
    return false;
  }
  if (!isPlainRecord(args)) return false;
  const status = args['status'];
  return status === 'complete' || status === 'blocked';
}

function isMaxStepsTurnFailure(result: Pick<TurnEnded, 'reason' | 'error'>): boolean {
  return (
    result.reason === 'failed' &&
    normalizeGoalErrorPayload(result.error).code === LoopErrors.codes.LOOP_MAX_STEPS_EXCEEDED
  );
}

function goalFailurePauseReason(error: unknown): string {
  const payload = normalizeGoalErrorPayload(error);
  switch (payload.code) {
    case ErrorCodes.PROVIDER_RATE_LIMIT:
      return GOAL_RATE_LIMIT_PAUSE_REASON;
    case ErrorCodes.PROVIDER_CONNECTION_ERROR:
      return pauseReasonWithMessage(GOAL_PROVIDER_CONNECTION_PAUSE_PREFIX, payload.message);
    case ErrorCodes.PROVIDER_AUTH_ERROR:
      return pauseReasonWithMessage(GOAL_PROVIDER_AUTH_PAUSE_PREFIX, payload.message);
    case ErrorCodes.PROVIDER_FILTERED:
      return GOAL_PROVIDER_FILTERED_PAUSE_REASON;
    case ErrorCodes.PROVIDER_API_ERROR:
      return pauseReasonWithMessage(GOAL_PROVIDER_API_PAUSE_PREFIX, payload.message);
    case ErrorCodes.MODEL_NOT_CONFIGURED:
      return pauseReasonWithMessage(GOAL_MODEL_CONFIG_PAUSE_PREFIX, LLM_NOT_SET_MESSAGE);
    case ErrorCodes.MODEL_CONFIG_INVALID:
      return pauseReasonWithMessage(GOAL_MODEL_CONFIG_PAUSE_PREFIX, payload.message);
    default:
      return pauseReasonWithMessage(GOAL_RUNTIME_PAUSE_PREFIX, payload.message);
  }
}

function normalizeGoalErrorPayload(error: unknown): KimiErrorPayload {
  const payload = toKimiErrorPayload(error);
  if (payload.code === ErrorCodes.MODEL_NOT_CONFIGURED) {
    return { ...payload, message: LLM_NOT_SET_MESSAGE };
  }
  return payload;
}

function pauseReasonWithMessage(prefix: string, message: string | undefined): string {
  const trimmed = message?.trim();
  return trimmed === undefined || trimmed.length === 0 ? prefix : `${prefix}: ${trimmed}`;
}

function createGoalEffectHandlers(runtime: AgentActorContext<GoalRuntimeState>) {
  const context = goalOperationContext(runtime);
  return {
    deadlineDelay: () => wallClockDeadlineDelay(context),
    deadlineFired: () => {
      handleWallClockDeadline(context);
    },
    injection: {
      getGoal: () => getGoal(context).goal,
      isWaitForEnabled: () => isWaitForAvailable(context),
    },
    normalize: () => {
      normalizeAfterReplay(context);
    },
    closing: (agent: AgentContext) => {
      if (agent !== runtime.agent) return;
      const state = runtime.getState().goal;
      if (state === null || state.status !== 'active') return;
      applyLifecycle(context, state, 'paused', 'Paused after agent closed', 'runtime');
    },
    childCreated: ({ context: childContext, meta }: AgentScopeCreatedEvent) => {
      if (
        childContext.agentId === runtime.agent.agentId ||
        meta === undefined ||
        subagentParentAgentId(meta) !== runtime.agent.agentId
      ) {
        return;
      }
      const liveTurnId = context.effects.liveTurnId;
      const turnGoalId =
        liveTurnId === undefined ? undefined : context.effects.goalDrivenTurns.get(liveTurnId);
      const state = runtime.getState().goal;
      const goalId = turnGoalId ?? (state?.status === 'active' ? state.goalId : undefined);
      if (goalId !== undefined) {
        context.effects.childAgentGoals.set(childContext.agentId, goalId);
      }
    },
    childClosed: (agent: AgentContext) => {
      context.effects.childAgentGoals.delete(agent.agentId);
    },
    turnStarted: (event: TurnStarted) => {
      handleTurnLaunched(context, event.turnId, event.origin);
    },
    usageRecorded: (usage: UsageRecordedContext) => {
      handleUsageRecorded(context, usage);
    },
    beforeStep: (step: BeforeStepContext) => handleBeforeStep(context, step),
    afterStep: (step: AfterStepContext) => {
      handleAfterStep(context, step);
    },
    approval: (event: BeforeToolExecuteEvent) => {
      const permissionMode = runtime.get(IAgentPermissionModeService);
      if (
        event.toolCall.name !== 'CreateGoal' ||
        permissionMode.mode === 'auto' ||
        event.execution.display?.kind !== 'goal_start'
      )
        return;
      event.waitUntil(async () =>
        runtime.get(IAgentToolApprovalService).requestToolApproval(
          event,
          {
            kind: 'ask',
            resolveApproval: (approval) => {
              if (approval.decision !== 'approved') return undefined;
              const mode = toGoalStartReviewPermissionMode(approval.selectedLabel);
              if (mode !== undefined && mode !== permissionMode.mode) permissionMode.setMode(mode);
              return undefined;
            },
          },
          'goal-start-review-ask',
        ),
      );
    },
    veto: (event: BeforeToolExecuteEvent) => {
      if (isStaleGoalToolCall(context, event)) {
        event.veto({ output: GOAL_STALE_TOOL_RESULT });
        return;
      }
      if (context.effects.budgetGraceTurns.has(event.turnId)) {
        event.veto({ output: GOAL_BUDGET_TOOLS_REJECTED_MESSAGE });
      }
    },
    toolCompleted: (
      tool: Parameters<
        Parameters<IAgentToolExecutorService['hooks']['onDidExecuteTool']['register']>[1]
      >[0],
    ) => {
      const goalId = goalTurnTarget(context, tool.turnId);
      if (
        goalId !== undefined &&
        isTerminalUpdateGoalResult(tool.toolCall.name, tool.args, tool.result)
      )
        context.effects.goalOutcomeToolResultTurns.set(tool.turnId, goalId);
    },
    turnEnded: (event: TurnEnded) => {
      const goalId = goalTurnTarget(context, event.turnId);
      void handleTurnEnded(context, event.turnId, {
        reason: event.reason,
        error: event.error,
      }).catch((error) => settleGoalAfterContinuationFailure(context, error, goalId));
    },
  };
}

const goalEffects = fromCallback(
  ({
    input,
    receive,
  }: {
    input: {
      readonly runtime: AgentActorContext<GoalRuntimeState>;
      readonly restore: AgentActorRestoreEvent;
    };
    receive: (listener: (event: GoalEffectEvent) => void) => void;
  }) => {
    const handlers = createGoalEffectHandlers(input.runtime);
    const deadline = new MutableDisposable<IDisposable>();
    receive((event) => {
      deadline.clear();
      if (event.type === 'goal.deadline.refresh') {
        const delay = handlers.deadlineDelay();
        if (delay !== undefined) {
          deadline.value = input.runtime
            .get(IGoalDeadlineScheduler)
            .schedule(delay, handlers.deadlineFired);
        }
      }
    });
    const disposables: IDisposable[] = [deadline];
    if (input.runtime.agent.agentId === MAIN_AGENT_ID) {
      const lifecycle = input.runtime.get(IAgentLifecycleService);
      disposables.push(lifecycle.onWillClose(handlers.closing));
      if (typeof lifecycle.onDidCreateScope === 'function') {
        disposables.push(lifecycle.onDidCreateScope(handlers.childCreated));
      }
      if (typeof lifecycle.onDidClose === 'function') {
        disposables.push(lifecycle.onDidClose(handlers.childClosed));
      }
      disposables.push(
        new GoalInjection(
          handlers.injection,
          reminderOf(input.runtime),
          input.runtime.get(IAgentContextMemoryService),
        ),
      );
      disposables.push(input.runtime.get(IEventBus).subscribe(TurnStarted, handlers.turnStarted));
      disposables.push(input.runtime.get(ISessionUsageService).onDidRecord(handlers.usageRecorded));
      const loop = input.runtime.get(IAgentLoopService);
      disposables.push(
        loop.hooks.onWillBeginStep.register('goal-count-turn', async (context, next) => {
          await handlers.beforeStep(context);
          await next();
        }),
      );
      disposables.push(
        loop.hooks.onDidFinishStep.register('goal-outcome-continuation', async (context, next) => {
          handlers.afterStep(context);
          await next();
        }),
      );
      const tools = input.runtime.get(IAgentToolExecutorService);
      disposables.push(tools.onBeforeExecuteTool(handlers.approval));
      disposables.push(tools.onBeforeExecuteTool(handlers.veto));
      disposables.push(
        tools.hooks.onDidExecuteTool.register('goal-outcome-tool-result', async (context, next) => {
          handlers.toolCompleted(context);
          await next();
        }),
      );
      disposables.push(input.runtime.get(IEventBus).subscribe(TurnEnded, handlers.turnEnded));
      handlers.normalize();
    }
    input.restore.waitUntil(Promise.resolve());
    return () => {
      for (let index = disposables.length - 1; index >= 0; index -= 1) {
        disposables[index]!.dispose();
      }
    };
  },
);

const goalActorLogic = setup({
  types: {} as {
    context: GoalActorContext;
    input: AgentActorContext<GoalRuntimeState>;
    events: GoalActorEvent;
  },
  actors: { goalEffects },
}).createMachine({
  context: ({ input }) => ({
    durable: {
      goal: null,
      forkNotice: { goalPresent: false, reminderPending: false },
    },
    effects: {
      goalDrivenTurns: new Map(),
      countedGoalTurns: new Set(),
      goalStarterTurns: new Set(),
      goalOutcomeToolResultTurns: new Map(),
      goalOutcomeContinuationTurns: new Set(),
      budgetGraceTurns: new Set(),
      pendingContinuationGoals: new Map(),
      goalTurnTargets: new Map(),
      turnObjectiveRevisions: new Map(),
      objectiveRevision: 0,
      exhaustedTurnBudgetGoals: new Map(),
      childAgentGoals: new Map(),
    },
    runtime: input,
  }),
  initial: 'beforeRestore',
  states: {
    beforeRestore: {
      on: { 'runtime.restore': 'active' },
    },
    active: {
      invoke: {
        id: 'goalEffects',
        src: 'goalEffects',
        input: ({ context, event }) => ({
          runtime: context.runtime,
          restore: event as AgentActorRestoreEvent,
        }),
      },
      on: {
        'goal.deadline.refresh': { actions: sendTo('goalEffects', ({ event }) => event) },
        'goal.deadline.clear': { actions: sendTo('goalEffects', ({ event }) => event) },
      },
    },
  },
  on: {
    'goal.commit': {
      actions: assign({ durable: ({ event }) => event.durable }),
    },
  },
});

export interface IAgentGoalService {
  readonly _serviceBrand: undefined;
  getGoal(): GoalToolResult;
  isGoalToolTarget(turnId: number, goalId: string): boolean;
  isObjectiveEditedSinceTurnStart(turnId: number): boolean;
  createGoal(input: CreateGoalInput, actor?: GoalActor): Promise<GoalSnapshot>;
  editGoalObjective(input: EditGoalObjectiveInput, actor?: GoalActor): Promise<GoalSnapshot>;
  pauseGoal(input?: GoalReasonInput, actor?: GoalActor): Promise<GoalSnapshot>;
  resumeGoal(input?: ResumeGoalInput, actor?: GoalActor): Promise<GoalSnapshot>;
  setBudgetLimits(
    input: { readonly budgetLimits: GoalBudgetLimits },
    actor?: GoalActor,
  ): Promise<GoalSnapshot>;
  cancelGoal(input?: GoalReasonInput, actor?: GoalActor): Promise<GoalSnapshot>;
  markBlocked(input?: GoalReasonInput, actor?: GoalActor): Promise<GoalSnapshot | null>;
  markComplete(input?: GoalReasonInput, actor?: GoalActor): Promise<GoalSnapshot | null>;
  pauseOnInterrupt(input?: GoalReasonInput): Promise<GoalSnapshot | null>;
  recordTokenUsage(tokenDelta: number): Promise<GoalSnapshot | null>;
  incrementTurn(): Promise<GoalSnapshot | null>;
}

export const IAgentGoalService = createDecorator<IAgentGoalService>('agentGoalService');

export class AgentGoalService
  extends AgentActorService<GoalRuntimeState>
  implements IAgentGoalService
{
  declare readonly _serviceBrand: undefined;

  private readonly actor: AgentActorContext<GoalRuntimeState>;

  constructor(
    @IEventDispatcher dispatcher: IEventDispatcher,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    super(dispatcher, scopeContext, instantiation);
    this.actor = this.attachActor(goalActorLogic, {
      id: 'goal',
      durable: {
        events: [GoalCreate, GoalUpdate, GoalClear, Forked, ContextAppendMessage],
        undoable: false,
        transition: (state, event) => {
          if (event instanceof GoalCreate) {
            state.goal = {
              goalId: event.goalId,
              objective: event.objective,
              completionCriterion: event.completionCriterion,
              status: 'active',
              turnsUsed: 0,
              tokensUsed: 0,
              inputTokensUsed: 0,
              outputTokensUsed: 0,
              wallClockMs: 0,
              wallClockResumedAt: event.wallClockResumedAt,
              budgetLimits: {},
              createdAt: event.createdAt ?? event.wallClockResumedAt ?? 0,
              updatedAt: event.updatedAt ?? event.createdAt ?? 0,
            };
            state.forkNotice.goalPresent = true;
            return;
          }
          if (event instanceof GoalUpdate) {
            const s = state.goal;
            if (s !== null) {
              let changed = false;
              if (event.objective !== undefined && event.objective !== s.objective) {
                s.objective = event.objective;
                changed = true;
              }
              if (event.status !== undefined && event.status !== s.status) {
                s.status = event.status;
                s.terminalReason = event.status === 'active' ? undefined : event.reason;
                s.wallClockResumedAt =
                  event.status === 'active' ? event.wallClockResumedAt : undefined;
                changed = true;
              }
              if (event.turnsUsed !== undefined && event.turnsUsed !== s.turnsUsed) {
                s.turnsUsed = event.turnsUsed;
                changed = true;
              }
              if (event.tokensUsed !== undefined && event.tokensUsed !== s.tokensUsed) {
                s.tokensUsed = event.tokensUsed;
                changed = true;
              }
              if (
                event.inputTokensUsed !== undefined &&
                event.inputTokensUsed !== s.inputTokensUsed
              ) {
                s.inputTokensUsed = event.inputTokensUsed;
                changed = true;
              }
              if (
                event.outputTokensUsed !== undefined &&
                event.outputTokensUsed !== s.outputTokensUsed
              ) {
                s.outputTokensUsed = event.outputTokensUsed;
                changed = true;
              }
              if (event.wallClockMs !== undefined && event.wallClockMs !== s.wallClockMs) {
                s.wallClockMs = event.wallClockMs;
                changed = true;
              }
              if (
                event.wallClockResumedAt !== undefined &&
                (event.status ?? s.status) === 'active' &&
                event.wallClockResumedAt !== s.wallClockResumedAt
              ) {
                s.wallClockResumedAt = event.wallClockResumedAt;
                changed = true;
              }
              if (event.budgetLimits !== undefined && event.budgetLimits !== s.budgetLimits) {
                s.budgetLimits = event.budgetLimits;
                changed = true;
              }
              if (changed) s.updatedAt = event.updatedAt ?? Date.now();
            }
            return;
          }
          if (event instanceof GoalClear) {
            state.goal = null;
            state.forkNotice.goalPresent = false;
            return;
          }
          if (event instanceof Forked) {
            state.goal = null;
            state.forkNotice.reminderPending =
              state.forkNotice.goalPresent || state.forkNotice.reminderPending;
            state.forkNotice.goalPresent = false;
            return;
          }
          if (event instanceof ContextAppendMessage) {
            if (state.forkNotice.reminderPending && isGoalForkClearedReminder(event.message)) {
              state.forkNotice.reminderPending = false;
            }
          }
        },
        read: (snapshot) => (snapshot as GoalActorSnapshot).context.durable,
        commit: (actor, durable) => {
          actor.send({ type: 'goal.commit', durable });
        },
      },
    });
  }

  getGoal(): GoalToolResult {
    return getGoal(goalOperationContext(this.actor));
  }

  isGoalToolTarget(turnId: number, goalId: string): boolean {
    return isGoalToolTarget(goalOperationContext(this.actor), turnId, goalId);
  }

  isObjectiveEditedSinceTurnStart(turnId: number): boolean {
    return isObjectiveEditedSinceTurnStart(goalOperationContext(this.actor), turnId);
  }

  async createGoal(input: CreateGoalInput, actor: GoalActor = 'user'): Promise<GoalSnapshot> {
    return createGoal(goalOperationContext(this.actor), input, actor);
  }

  async editGoalObjective(
    input: EditGoalObjectiveInput,
    actor: GoalActor = 'user',
  ): Promise<GoalSnapshot> {
    return editGoalObjective(goalOperationContext(this.actor), input, actor);
  }

  async pauseGoal(input: GoalReasonInput = {}, actor: GoalActor = 'user'): Promise<GoalSnapshot> {
    return pauseGoal(goalOperationContext(this.actor), input, actor);
  }

  async resumeGoal(input: ResumeGoalInput = {}, actor: GoalActor = 'user'): Promise<GoalSnapshot> {
    return resumeGoal(goalOperationContext(this.actor), input, actor);
  }

  async setBudgetLimits(
    input: { readonly budgetLimits: GoalBudgetLimits },
    actor: GoalActor = 'user',
  ): Promise<GoalSnapshot> {
    return setBudgetLimits(goalOperationContext(this.actor), input, actor);
  }

  async cancelGoal(_input: GoalReasonInput = {}, actor: GoalActor = 'user'): Promise<GoalSnapshot> {
    return cancelGoal(goalOperationContext(this.actor), _input, actor);
  }

  async markBlocked(
    input: GoalReasonInput = {},
    actor: GoalActor = 'runtime',
  ): Promise<GoalSnapshot | null> {
    return markBlocked(goalOperationContext(this.actor), input, actor);
  }

  async markComplete(
    input: GoalReasonInput = {},
    actor: GoalActor = 'model',
  ): Promise<GoalSnapshot | null> {
    return markComplete(goalOperationContext(this.actor), input, actor);
  }

  async pauseOnInterrupt(input: GoalReasonInput = {}): Promise<GoalSnapshot | null> {
    return pauseOnInterrupt(goalOperationContext(this.actor), input);
  }

  async recordTokenUsage(tokenDelta: number): Promise<GoalSnapshot | null> {
    return recordTokenUsage(goalOperationContext(this.actor), tokenDelta);
  }

  async incrementTurn(): Promise<GoalSnapshot | null> {
    return incrementTurn(goalOperationContext(this.actor));
  }
}
