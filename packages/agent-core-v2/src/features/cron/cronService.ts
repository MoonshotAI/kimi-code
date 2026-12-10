import { ulid } from 'ulid';
import { assign, fromCallback, sendTo, setup, type Snapshot } from 'xstate';

import { createDecorator, IInstantiationService } from '#/_base/di/instantiation';
import { IntervalTimer, TimeoutTimer } from '#/_base/utils/timer';
import type { CronJobOrigin, CronMissedOrigin, ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService, type Turn } from '#/agent/loop/loop';
import {
  AgentActorService,
  type AgentActorContext,
  type AgentActorRestoreEvent,
} from '#/agent/actorService/agentActorService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { registerEvent2Class } from '#/app/event/event2';
import { IConfigService } from '#/app/config/config';
import { type ClockSources, resolveClockSources, SYSTEM_CLOCKS } from '#/features/cron/internal/clock';
import { type CronConfig, CRON_SECTION, DEFAULT_CRON_CONFIG } from '#/features/cron/configSection';
import { computeNextCronRun, parseCronExpression, type ParsedCronExpression } from '#/features/cron/internal/cron-expr';
import { cronStaleThresholdAt, type CronTask, type CronTaskInit } from '#/features/cron/cronTask';
import { renderCronFireXml } from '#/features/cron/internal/format';
import { computeJitteredNext, nextCronTaskFire, jitteredNextCronRunMs, oneShotJitteredNextCronRunMs } from '#/features/cron/internal/jitter';
import type { CronDeletedEvent, CronScheduledEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { BugIndicatingError } from '#/errors';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { ContextAppendLoopEvent, ContextAppendMessage } from '#/agent/contextMemory/contextEvents';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { Forked } from '#/session/agentLifecycle/forked';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { IEventBus } from '#/app/event/eventBus';
import { restoredWaitDeliveries } from '#/agent/task/completionRestore';
import { IAgentTaskService } from '#/agent/task/task';
import { taskNotificationId } from '#/agent/task/taskOutput';
import { TurnEnded, TurnPrompt } from '#/agent/loop/turnOps';
import type { WireRecord } from '#/wire/record';
import { IWireService } from '#/wire/wire';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IFlagService } from '#/app/flag/flag';
import { WORKSPACE_TASK_CENTER_FLAG } from './flag';

import { CronExecutionObserver, cronTurnOutcome, type CronTurnOutcome, journalToolEvidence } from './cronExecutionObserver';
import { CronAdd, CronCursor, CronDelete, CronFired, type CronModelState } from './cronOps';

import { createCronExecutionState, foldCronExecution } from './cronExecutionFold';
import { isUnresolvedCronExecution, type CronExecution, type CronExecutionModel, type CronFailureKind } from './cronExecution';
import { CronExecutionQueued, CronExecutionHandingOff, CronExecutionObserved, CronExecutionFinished } from './cronExecutionOps';

const executionEvents = [CronExecutionQueued, CronExecutionHandingOff, CronExecutionObserved, CronExecutionFinished];
for (const event of executionEvents) registerEvent2Class(event);
registerEvent2Class(CronAdd);
registerEvent2Class(CronDelete);
registerEvent2Class(CronCursor);
registerEvent2Class(Forked);

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const MAX_COALESCE_ITERATIONS = 10_000;
const CRON_ID_REGEX: RegExp = /^(?:[0-9a-f]{8}|[0-9A-HJKMNP-TV-Z]{26})$/i;
const MAX_ID_ATTEMPTS = 8;

export const CRON_SCHEDULED = 'cron_scheduled' as const;
export const CRON_FIRED = 'cron_fired' as const;
export const CRON_MISSED = 'cron_missed' as const;
export const CRON_DELETED = 'cron_deleted' as const;

const CRON_FORK_CLEARED_REMINDER = [
  'This fork does not have any scheduled cron tasks.',
  'Tasks from the source session continue to run in the source session.',
  'Create new tasks here if needed.',
].join(' ');

const CRON_FORK_CLEARED_REMINDER_NAME = 'cron_fork_cleared';

function isCronForkClearedReminder(message: ContextMessage): boolean {
  const origin = message.origin;
  return origin?.kind === 'injection' && origin.variant === CRON_FORK_CLEARED_REMINDER_NAME;
}

interface CronActorContext {
  readonly model: CronModelState;
  readonly runtime: AgentActorContext<CronModelState>;
}

interface CronCommitEvent {
  readonly type: 'cron.commit';
  readonly model: CronModelState;
}

interface CronTickEvent {
  readonly type: 'cron.tick';
  readonly command?: () => Promise<void>;
  readonly resolve?: () => void;
  readonly reject?: (error: unknown) => void;
}

type CronActorEvent = CronCommitEvent | AgentActorRestoreEvent | CronTickEvent;
type CronActorSnapshot = Snapshot<unknown> & { readonly context: CronActorContext };

interface CronEffectState {
  clocks: ClockSources;
  readonly parsedCache: Map<string, ParsedCronExpression>;
  readonly lastSeenAt: Map<string, number>;
  readonly inFlight: Set<string>;
}

function configOf(runtime: AgentActorContext<CronModelState>): IConfigService {
  return runtime.get(IConfigService);
}

function cronConfigOf(runtime: AgentActorContext<CronModelState>): CronConfig {
  return configOf(runtime).get<CronConfig>(CRON_SECTION) ?? DEFAULT_CRON_CONFIG;
}

function clocksOf(runtime: AgentActorContext<CronModelState>): ClockSources {
  const config = cronConfigOf(runtime);
  return resolveClockSources(config.clock, config.debug) ?? SYSTEM_CLOCKS;
}

function telemetryOf(runtime: AgentActorContext<CronModelState>): ITelemetryService {
  return runtime.get(ITelemetryService);
}

function debugLog(runtime: AgentActorContext<CronModelState>, message: string): void {
  if (cronConfigOf(runtime).debug) process.stderr.write(`[cron/session] ${message}\n`);
}

function isStaleAt(
  runtime: AgentActorContext<CronModelState>,
  task: CronTask,
  now: number,
): boolean {
  const threshold = cronStaleThresholdAt(task, cronConfigOf(runtime).noStale);
  return threshold !== null && Number.isFinite(now) && now >= threshold;
}

function parsedCron(state: CronEffectState, expression: string): ParsedCronExpression {
  const cached = state.parsedCache.get(expression);
  if (cached !== undefined) return cached;
  const parsed = parseCronExpression(expression);
  state.parsedCache.set(expression, parsed);
  return parsed;
}

function countCoalesced(
  runtime: AgentActorContext<CronModelState>,
  task: CronTask,
  parsed: ParsedCronExpression,
  firstFireMs: number,
  nowMs: number,
): { count: number; lastDueMs: number } {
  let count = 1;
  let cursor = firstFireMs;
  let lastDueMs = firstFireMs;
  const noJitter = cronConfigOf(runtime).noJitter;
  while (count < MAX_COALESCE_ITERATIONS) {
    const next = computeNextCronRun(parsed, cursor);
    if (next === null || next > nowMs) break;
    const jitteredNext = task.recurring === false
      ? oneShotJitteredNextCronRunMs(task, next, undefined, noJitter)
      : jitteredNextCronRunMs(task, parsed, next, undefined, noJitter);
    if (jitteredNext > nowMs) break;
    count += 1;
    cursor = next;
    lastDueMs = next;
  }
  return { count, lastDueMs };
}

function removeTasks(
  runtime: AgentActorContext<CronModelState>,
  ids: readonly string[],
  reason: 'cancelled' | 'one_shot_fired' | 'expired' = 'cancelled',
): readonly string[] {
  const removed = ids.filter((id) => runtime.getState().tasks.has(id));
  if (removed.length > 0) void runtime.dispatch(new CronDelete({ ids: removed, reason, endedAt: clocksOf(runtime).wallNow() }));
  return removed;
}

function deliverFire(
  runtime: AgentActorContext<CronModelState>,
  task: CronTask,
  context: { readonly coalescedCount: number; readonly firedAt: number },
): Promise<boolean> {
  const origin: CronJobOrigin = {
    kind: 'cron_job',
    jobId: task.id,
    cron: task.cron,
    recurring: task.recurring !== false,
    coalescedCount: context.coalescedCount,
    stale: isStaleAt(runtime, task, context.firedAt),
  };
  const buffered = runtime.get(IAgentLoopService).snapshot().state === 'running';
  try {
    runtime.get(IAgentLoopService).notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: renderCronFireXml(origin, task.prompt) }],
        origin,
      },
    });
  } catch (error) {
    debugLog(runtime, `steer threw for task ${task.id}: ${error instanceof Error ? error.message : String(error)}`);
    return Promise.resolve(false);
  }
  void runtime.dispatch(new CronFired({ origin, prompt: task.prompt }));
  telemetryOf(runtime).track2(CRON_FIRED, {
    recurring: task.recurring !== false,
    coalesced_count: context.coalescedCount,
    stale: origin.stale,
    buffered,
  });
  return Promise.resolve(true);
}

async function processDue(
  runtime: AgentActorContext<CronModelState>,
  state: CronEffectState,
  task: CronTask,
  now: number,
): Promise<void> {
  if (state.inFlight.has(task.id)) return;
  let parsed: ParsedCronExpression;
  try {
    parsed = parsedCron(state, task.cron);
  } catch (error) {
    debugLog(runtime, `tick failed to parse cron for task ${task.id}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const cursor = task.lastFiredAt !== undefined && task.lastFiredAt <= now ? task.lastFiredAt : task.createdAt;
  const baseFromMs = Math.max(task.createdAt, cursor, state.lastSeenAt.get(task.id) ?? task.createdAt);
  const nextFireAt = computeJitteredNext(task, parsed, baseFromMs, cronConfigOf(runtime).noJitter);
  if (nextFireAt === null || now < nextFireAt) return;
  const ideal = computeNextCronRun(parsed, baseFromMs);
  let coalescedCount = 1;
  let lastDueMs: number | null = null;
  if (task.recurring !== false && ideal !== null) {
    const result = countCoalesced(runtime, task, parsed, ideal, now);
    coalescedCount = Math.max(1, result.count);
    lastDueMs = result.lastDueMs;
  }
  const ledger = runtime.getState().ledger;
  const scheduledAt = ideal ?? nextFireAt;
  if ([...ledger.executions.values()].some((entry) => entry.taskId === task.id &&
    (entry.state === 'needs_review' || (entry.trigger === 'scheduled' &&
      (entry.finishedAt === undefined || entry.occurrenceEnd >= scheduledAt))))) return;
  if (runtime.get(IFlagService).enabled(WORKSPACE_TASK_CENTER_FLAG)) {
    await runtime.dispatch(new CronExecutionQueued({
      executionId: ulid(), promptId: ulid(), requestedAt: now, taskId: task.id,
      trigger: 'scheduled', idempotencyKey: String(scheduledAt), scheduledAt,
      occurrenceEnd: lastDueMs ?? scheduledAt, coalescedCount,
    }));
    await runtime.get(IEventDispatcher).flush();
    return;
  }
  state.inFlight.add(task.id);
  const firedAt = state.clocks.wallNow();
  let delivered = false;
  try {
    delivered = await deliverFire(runtime, task, { coalescedCount, firedAt });
  } catch (error) {
    debugLog(runtime, `deliverDue threw for task ${task.id}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    state.inFlight.delete(task.id);
  }
  if (!delivered) return;
  if (task.recurring === false || isStaleAt(runtime, task, firedAt)) {
    const removed = removeTasks(runtime, [task.id], task.recurring === false ? 'one_shot_fired' : 'expired');
    state.lastSeenAt.delete(task.id);
    if (task.recurring !== false && removed.length > 0) {
      const properties: CronDeletedEvent = { task_id: task.id, agent_id: undefined };
      telemetryOf(runtime).track2(CRON_DELETED, properties);
    }
    return;
  }
  const advancedTo = lastDueMs ?? now;
  state.lastSeenAt.set(task.id, advancedTo);
  if (runtime.getState().tasks.has(task.id)) {
    void runtime.dispatch(new CronCursor({ id: task.id, lastFiredAt: advancedTo }));
  }
}

async function commitScheduledOccurrence(runtime: AgentActorContext<CronModelState>, execution: CronExecution, handedOffAt: number): Promise<void> {
  if (execution.trigger !== 'scheduled') return;
  const task = runtime.getState().tasks.get(execution.taskId);
  if (!task || (task.lastFiredAt !== undefined && task.lastFiredAt >= execution.occurrenceEnd)) return;
  if (task.recurring === false || isStaleAt(runtime, task, handedOffAt)) {
    await runtime.dispatch(new CronDelete({ ids: [task.id], endedAt: handedOffAt, reason: task.recurring === false ? 'one_shot_fired' : 'expired' }));
  } else {
    await runtime.dispatch(new CronCursor({ id: task.id, lastFiredAt: execution.occurrenceEnd }));
  }
  await runtime.get(IEventDispatcher).flush();
}

function hasJournalFinalAnswer(records: readonly WireRecord[], turnId: number): boolean {
  let stepId: string | undefined;
  let hasText = false;
  let hasToolCall = false;
  let finalAnswer = false;
  for (const record of records) {
    if (record.type !== ContextAppendLoopEvent.type) continue;
    const event = ContextAppendLoopEvent.schema.safeParse(record).data?.event;
    if (!event || typeof event !== 'object' || !('turnId' in event) || event.turnId !== String(turnId)) continue;
    if (event.type === 'step.begin') {
      stepId = event.uuid;
      hasText = false;
      hasToolCall = false;
      finalAnswer = false;
    }
    if (event.type === 'content.part' && event.stepUuid === stepId && event.part?.type === 'text' && event.part.text.length > 0) hasText = true;
    if (event.type === 'tool.call' && event.stepUuid === stepId) hasToolCall = true;
    if (event.type === 'step.end' && event.uuid === stepId) {
      finalAnswer = hasText && !hasToolCall && event.finishReason === 'end_turn' && event.providerFinishReason === 'completed';
    }
  }
  return finalAnswer;
}

async function handOffNext(runtime: AgentActorContext<CronModelState>, observer: CronExecutionObserver): Promise<void> {
  const loop = runtime.get(IAgentLoopService);
  const ledger = runtime.getState().ledger;
  const executions = [...ledger.executions.values()];
  if (loop.snapshot().state === 'running' || executions.some((execution) =>
    execution.state === 'handing_off' || execution.state === 'running' || execution.state === 'waiting_approval')) return;
  const unresolvedTasks = new Set(executions.filter((entry) =>
    entry.state === 'needs_review' || entry.state === 'waiting_result').map((entry) => entry.taskId));
  const execution = executions.find((entry) => entry.state === 'queued' && !unresolvedTasks.has(entry.taskId));
  if (!execution) return;
  const task = ledger.tasks.get(execution.taskId)?.task;
  if (!task) throw new Error('Cron execution lost its schedule');
  const now = clocksOf(runtime).wallNow();
  const origin: CronJobOrigin = {
    kind: 'cron_job', jobId: task.id, executionId: execution.executionId, trigger: execution.trigger,
    cron: task.cron, recurring: task.recurring !== false, coalescedCount: execution.coalescedCount ?? 1,
    stale: execution.trigger === 'scheduled' && isStaleAt(runtime, task, now),
  };
  const dispatcher = runtime.get(IEventDispatcher);
  const executionId = execution.executionId;
  const subscription = observer.observe(execution);
  try {
    await runtime.dispatch(new CronExecutionHandingOff({ executionId, handedOffAt: now }));
    await dispatcher.flush();
    const receipt = loop.notify({
      role: 'user', content: [{ type: 'text', text: renderCronFireXml(origin, task.prompt) }],
      attributes: { promptId: execution.promptId, origin: { ...origin } },
    });
    if (receipt.id !== execution.promptId || !loop.promptSnapshot(receipt.id)) throw new Error('Cron receipt mismatch');
    await runtime.dispatch(new CronExecutionObserved({ executionId, state: 'running', startedAt: now }));
    await dispatcher.flush();
    await commitScheduledOccurrence(runtime, execution, now);
    telemetryOf(runtime).track2(CRON_FIRED, {
      recurring: origin.recurring, coalesced_count: origin.coalescedCount, stale: origin.stale, buffered: false,
    });
    void runtime.dispatch(new CronFired({ origin, prompt: task.prompt }));
  } catch (error) {
    subscription.dispose();
    await runtime.dispatch(new CronExecutionFinished({ executionId, state: 'needs_review', finishedAt: clocksOf(runtime).wallNow() }));
    await dispatcher.flush();
    runtime.send({ type: 'cron.tick' });
    throw error;
  }
  const finish = async () => {
    try {
      await loop.waitPrompt(execution.promptId, 'settled');
    } finally {
      runtime.send({ type: 'cron.tick', command: async () => {
        await observer.settle(executionId);
        await dispatcher.flush();
        runtime.send({ type: 'cron.tick' });
      } });
    }
  };
  void finish().catch((error: unknown) => debugLog(runtime, String(error)));
}

async function tickCron(
  observer: CronExecutionObserver,
  runtime: AgentActorContext<CronModelState>,
  state: CronEffectState,
): Promise<void> {
  await configOf(runtime).ready;
  if (cronConfigOf(runtime).disabled) return;
  const { tasks, ledger } = runtime.getState();
  if (tasks.size === 0 && ![...ledger.executions.values()].some((entry) => entry.state === 'queued')) return;
  if (runtime.get(IAgentLoopService).snapshot().state === 'running') return;
  const now = state.clocks.wallNow();
  if (runtime.get(IFlagService).enabled(WORKSPACE_TASK_CENTER_FLAG)) {
    for (const task of runtime.getState().tasks.values()) await processDue(runtime, state, task, now);
  } else {
    await Promise.all([...runtime.getState().tasks.values()].map((task) => processDue(runtime, state, task, now)));
  }
  if ([...runtime.getState().ledger.executions.values()].some((entry) => entry.state === 'queued')) {
    runtime.send({ type: 'cron.tick', command: () => handOffNext(runtime, observer) });
  }
}

function waitingApprovalCalls(records: readonly WireRecord[], execution: CronExecution) {
  const calls = new Set<string>();
  let turnId: string | undefined;
  if (execution.state !== 'waiting_approval') return { turnId, calls };
  for (const record of records) {
    if (record.type !== CronExecutionObserved.type || record['executionId'] !== execution.executionId) continue;
    const observation = CronExecutionObserved.schema.safeParse(record).data;
    if (!observation) continue;
    turnId = observation.turnIds?.at(-1) ?? turnId;
    if (observation.state !== 'waiting_approval') calls.clear();
    else if (observation.turnIds?.length || calls.size === 0) {
      for (const id of observation.toolCallIds ?? []) calls.add(id);
    }
  }
  return { turnId, calls };
}

async function recoverExecution(
  runtime: AgentActorContext<CronModelState>, observer: CronExecutionObserver, execution: CronExecution,
  records: readonly WireRecord[], waitDeliveries: ReadonlySet<string>, waiting: ReturnType<typeof waitingApprovalCalls>,
): Promise<void> {
  const { executionId } = execution;
  const first = records.findIndex((record) => {
    if (record.type !== TurnPrompt.type || record['promptId'] !== execution.promptId) return false;
    const origin = TurnPrompt.schema.safeParse(record).data?.origin;
    return origin?.kind === 'cron_job' && origin.executionId === executionId && origin.jobId === execution.taskId;
  });
  if (first >= 0 || execution.state !== 'handing_off') {
    await runtime.get(IEventDispatcher).flush();
    await commitScheduledOccurrence(runtime, execution, execution.handedOffAt ?? execution.requestedAt);
  }
  const backgrounds = new Set(execution.resultRefs.flatMap((ref) => ref.kind === 'background' ? [ref.taskId] : []));
  const handled = new Set<string>();
  const turns = new Set<string>();
  let state: CronTurnOutcome = 'needs_review';
  let failureKind: CronFailureKind | undefined;
  let approvalConfirmed = execution.state !== 'waiting_approval';
  for (let index = first; index >= 0 && index < records.length; index++) {
    const record = records[index]!;
    if (record.type !== TurnPrompt.type) continue;
    const prompt = TurnPrompt.schema.safeParse(record).data;
    if (!prompt || prompt.turnId === undefined) continue;
    const origin = prompt.origin;
    if (index !== first && !(origin?.kind === 'task' && backgrounds.has(origin.taskId) &&
      origin.notificationId === taskNotificationId(origin.taskId, origin.status) && prompt.promptId === origin.notificationId)) continue;
    const turnId = prompt.turnId;
    turns.add(String(turnId));
    await runtime.dispatch(new CronExecutionObserved({ executionId, state: 'running', turnIds: [String(turnId)] }));
    const end = records.findIndex((item, pos) => pos > index && item.type === TurnEnded.type && item['turnId'] === turnId);
    const ended = TurnEnded.schema.safeParse(records[end]).data;
    if (!ended || ended.stopReason === 'prompt_only') {
      state = 'needs_review';
      break;
    }
    const slice = records.slice(index + 1, end);
    const consumed = new Set<string>();
    const competition = slice.some((item) => {
      if (item.type === 'turn.steer') return item['turnId'] === turnId;
      if (item.type !== ContextAppendMessage.type) return false;
      const message = ContextAppendMessage.schema.safeParse(item).data?.message;
      if (message?.role !== 'user' || message.origin?.kind === 'injection') return false;
      const source = message.origin;
      if (source?.kind === 'task' && backgrounds.has(source.taskId) && source.notificationId === taskNotificationId(source.taskId, source.status) &&
        (message.id === undefined || message.id === source.notificationId)) {
        consumed.add(source.notificationId);
        return false;
      }
      return message.id !== undefined && message.id !== prompt.promptId;
    });
    if (competition) {
      state = 'needs_review';
      break;
    }
    const finalAnswer = hasJournalFinalAnswer(slice, turnId);
    const evidence = await journalToolEvidence(slice, turnId, runtime);
    if (waiting.turnId === String(turnId) && waiting.calls.size > 0) {
      approvalConfirmed = [...waiting.calls].every((id) => evidence.approval.verified.has(id));
    }
    for (const ref of evidence.resultRefs) if (ref.kind === 'background') backgrounds.add(ref.taskId);
    if (finalAnswer) evidence.resultRefs.push({ kind: 'session', turnId: String(turnId) });
    if (evidence.toolCallIds.length || evidence.resultRefs.length) await runtime.dispatch(new CronExecutionObserved({
      executionId, state: 'running', toolCallIds: evidence.toolCallIds, resultRefs: evidence.resultRefs,
    }));
    const outcome = cronTurnOutcome({
      reason: ended.reason, continuation: ended.continuation, modelStep: Boolean(ended.modelSteps?.length),
      finalAnswer, background: backgrounds.size > 0, error: ended.error,
      approval: evidence.approval.decision, incompleteResults: evidence.incompleteResults,
    });
    state = outcome.state;
    failureKind = outcome.failureKind;
    if (state !== 'finished') break;
    if (origin?.kind === 'task') handled.add(origin.notificationId);
    for (const id of consumed) handled.add(id);
  }
  if (!approvalConfirmed || !execution.turnIds.every((id) => turns.has(id))) state = 'needs_review';
  if (state === 'finished' && backgrounds.size) {
    for (const taskId of backgrounds) {
      const task = runtime.get(IAgentTaskService).getTask(taskId);
      if (!task) continue;
      const id = taskNotificationId(taskId, task.status);
      if (waitDeliveries.has([taskId, task.status, id].join('\0'))) handled.add(id);
    }
    const unattributed = records.slice(first).some((item) => {
      if (item.type !== ContextAppendMessage.type) return false;
      const source = ContextAppendMessage.schema.safeParse(item).data?.message?.origin;
      return source?.kind === 'task' && backgrounds.has(source.taskId) && !handled.has(source.notificationId);
    });
    if (unattributed) state = 'needs_review';
    observer.markNoticesHandled(executionId, handled);
  }
  await observer.settle(executionId, { state, ...(state === 'failed' && { failureKind }) });
}

const cronEffects = fromCallback(({
  input,
  receive,
  sendBack,
}: {
  input: {
    readonly runtime: AgentActorContext<CronModelState>;
    readonly restore: AgentActorRestoreEvent;
  };
  receive: (listener: (event: CronTickEvent) => void) => void;
  sendBack: (event: CronActorEvent) => void;
}) => {
  if (input.runtime.agent.agentId !== MAIN_AGENT_ID) return;
  if (input.runtime.getState().forkNotice.reminderPending) {
    input.runtime.get(IAgentReminderService).notify(CRON_FORK_CLEARED_REMINDER, {
      variant: CRON_FORK_CLEARED_REMINDER_NAME,
    });
  }
  const timer = new IntervalTimer({ unref: true });
  const state: CronEffectState = {
    clocks: SYSTEM_CLOCKS,
    parsedCache: new Map(),
    lastSeenAt: new Map(),
    inFlight: new Set(),
  };
  const observer = new CronExecutionObserver(input.runtime, () => clocksOf(input.runtime).wallNow());
  let disposed = false;
  const resultTimer = new TimeoutTimer();
  let checkingResults = false;
  const checkWaitingResults = async () => {
    for (const execution of input.runtime.getState().ledger.executions.values()) {
      if (execution.state === 'waiting_result') await observer.checkResults(execution);
    }
  };
  const trackResults = () => {
    if (disposed || checkingResults || ![...input.runtime.getState().ledger.executions.values()].some((entry) => entry.state === 'waiting_result')) return;
    checkingResults = true;
    resultTimer.cancelAndSet(() => {
      sendBack({ type: 'cron.tick', command: async () => {
        try {
          await checkWaitingResults();
        } finally {
          checkingResults = false;
          trackResults();
        }
      } });
    }, DEFAULT_POLL_INTERVAL_MS);
  };
  const resultSubscription = input.runtime.onDidChange(trackResults);
  let signalHandler: NodeJS.SignalsListener | undefined;
  const idleSubscription = input.runtime.get(IEventBus).subscribe(CoreLoopEvent, ({ agentId, event }) => {
    if (agentId === input.runtime.agent.agentId && event.type === 'turn.ended' &&
      [...input.runtime.getState().ledger.executions.values()].some((entry) => entry.state === 'queued')) sendBack({ type: 'cron.tick' });
  });
  const restore = configOf(input.runtime).ready.then(async () => {
    if (disposed) return;
    for (const execution of input.runtime.getState().ledger.executions.values()) {
      if (execution.state === 'waiting_result') observer.observe(execution);
    }
    const ambiguous = [...input.runtime.getState().ledger.executions.values()].filter((execution) =>
      execution.state === 'handing_off' || execution.state === 'running' || execution.state === 'waiting_approval' ||
      (execution.state === 'waiting_result' && execution.resultRefs.some((ref) => ref.kind === 'background')));
    if (ambiguous.length) {
      const { journal, restorable } = input.runtime.get(IWireService).readRestoreChains();
      const records = journal.filter((record) => record['agentId'] === input.runtime.agent.agentId);
      const delivered = restoredWaitDeliveries(restorable, input.runtime.agent.agentId);
      for (const execution of ambiguous) await recoverExecution(input.runtime, observer, execution, records, delivered, waitingApprovalCalls(journal, execution));
    }
    await checkWaitingResults();
    trackResults();
    if (ambiguous.length > 0) await input.runtime.get(IEventDispatcher).flush();
    if (disposed) return;
    const config = cronConfigOf(input.runtime);
    state.clocks = resolveClockSources(config.clock, config.debug) ?? SYSTEM_CLOCKS;
    if ([...input.runtime.getState().ledger.executions.values()].some((entry) => entry.state === 'queued')) sendBack({ type: 'cron.tick' });
    const poll = config.manualTick ? null : config.pollIntervalMs;
    const interval = poll === undefined ? DEFAULT_POLL_INTERVAL_MS : poll;
    if (interval !== null && interval !== 0) {
      timer.cancelAndSet(() => { sendBack({ type: 'cron.tick' }); }, interval);
    }
    if (process.platform !== 'win32' && config.manualTick) {
      signalHandler = () => { sendBack({ type: 'cron.tick' }); };
      process.on('SIGUSR1', signalHandler);
    }
  });
  input.restore.waitUntil(restore);
  let commands = restore;
  receive((event) => {
    const current = commands.then(async () => {
      await restore;
      if (disposed) throw new Error('Cron runtime disposed');
      if (event.command) await event.command();
      else await tickCron(observer, input.runtime, state);
    });
    commands = current.catch(() => {});
    void current.then(
      () => { event.resolve?.(); },
      (error: unknown) => {
        if (event.reject) event.reject(error);
        else if (!disposed) debugLog(input.runtime, String(error));
      },
    );
  });
  return () => {
    disposed = true;
    timer.dispose();
    idleSubscription.dispose();
    resultSubscription.dispose();
    resultTimer.dispose();
    observer.dispose();
    if (signalHandler !== undefined) process.off('SIGUSR1', signalHandler);
    state.inFlight.clear();
    state.lastSeenAt.clear();
    state.parsedCache.clear();
  };
});

function nextFireFor(
  runtime: AgentActorContext<CronModelState>,
  task: CronTask,
): number | null {
  try {
    return nextCronTaskFire(task, clocksOf(runtime).wallNow(), cronConfigOf(runtime).noJitter);
  } catch (error) {
    debugLog(runtime, `nextFireFor skipping task ${task.id}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const cronActorLogic = setup({
  types: {} as {
    context: CronActorContext;
    input: AgentActorContext<CronModelState>;
    events: CronActorEvent;
  },
  actors: { cronEffects },
}).createMachine({
  context: ({ input }) => ({
    model: { ledger: createCronExecutionState(), tasks: new Map(), forkNotice: { reminderPending: false } },
    runtime: input,
  }),
  initial: 'beforeRestore',
  states: {
    beforeRestore: {
      on: {
        'runtime.restore': 'active',
        'cron.tick': {
          actions: ({ event }) => { event.reject?.(new Error('Cron runtime is not restored')); },
        },
      },
    },
    active: {
      invoke: {
        id: 'cronEffects',
        src: 'cronEffects',
        input: ({ context, event }) => ({
          runtime: context.runtime,
          restore: event as AgentActorRestoreEvent,
        }),
      },
      on: {
        'cron.tick': { actions: sendTo('cronEffects', ({ event }) => event) },
      },
    },
  },
  on: {
    'cron.commit': {
      actions: assign({ model: ({ event }) => event.model }),
    },
  },
});

export class CronCommandError extends Error {
  constructor(readonly reason: 'capability_disabled' | 'scheduling_disabled' | 'plan_ended' | 'execution_unresolved', message: string) {
    super(message);
  }
}

export interface IAgentCronService {
  readonly _serviceBrand: undefined;
  requestRun(taskId: string, input: { idempotencyKey: string }): Promise<CronExecution>;
  cancelSchedule(taskId: string): Promise<void>;
  getExecutionState(): CronExecutionModel;
  now(): number;
  isDisabled(): boolean;
  addTask(init: CronTaskInit): CronTask;
  removeTasks(ids: readonly string[]): readonly string[];
  getTask(id: string): CronTask | undefined;
  list(): readonly CronTask[];
  isStale(task: CronTask): boolean;
  getNextFireTime(): number | null;
  getNextFireForTask(taskId: string): number | null;
  computeDisplayNextFire(
    task: CronTask,
    parsed: ParsedCronExpression,
    idealMs: number,
  ): number | null;
  handleMissed(
    tasks: readonly CronTask[],
    renderMissedNotification: (tasks: readonly CronTask[]) => readonly ContentPart[],
  ): Turn | undefined;
  emitScheduled(task: CronTask, agentId?: string): void;
  emitDeleted(taskId: string, agentId?: string): void;
  tick(): Promise<void>;
}

export const IAgentCronService = createDecorator<IAgentCronService>('agentCronService');

export class AgentCronService extends AgentActorService<CronModelState> implements IAgentCronService {
  declare readonly _serviceBrand: undefined;

  private readonly actor: AgentActorContext<CronModelState>;

  constructor(
    @IEventDispatcher dispatcher: IEventDispatcher,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    super(dispatcher, scopeContext, instantiation);
    this.actor = this.attachActor(cronActorLogic, {
      id: 'cron',
      durable: {
        events: [CronAdd, CronDelete, CronCursor, Forked, ContextAppendMessage, ...executionEvents],
        undoable: false,
        transition: (state, event) => {
          if (!(event instanceof ContextAppendMessage)) state.ledger = foldCronExecution(state.ledger, event.serialize());
          if (event instanceof CronAdd) {
            state.tasks.set(event.task.id, event.task);
            return;
          }
          if (event instanceof CronDelete) {
            for (const id of event.ids) state.tasks.delete(id);
            return;
          }
          if (event instanceof CronCursor) {
            const task = state.tasks.get(event.id);
            if (task !== undefined) state.tasks.set(event.id, { ...task, lastFiredAt: event.lastFiredAt });
            return;
          }
          if (event instanceof Forked) {
            state.forkNotice.reminderPending =
              state.tasks.size > 0 || state.forkNotice.reminderPending;
            state.tasks.clear();
            return;
          }
          if (event instanceof ContextAppendMessage) {
            if (state.forkNotice.reminderPending && isCronForkClearedReminder(event.message)) {
              state.forkNotice.reminderPending = false;
            }
          }
        },
        read: (snapshot) => (snapshot as CronActorSnapshot).context.model,
        commit: (actor, model) => { actor.send({ type: 'cron.commit', model }); },
      },
    });
  }

  requestRun(taskId: string, input: { idempotencyKey: string }): Promise<CronExecution> {
    return new Promise((resolve, reject) => {
      this.actor.send({
        type: 'cron.tick', reject,
        command: async () => {
          const ledger = this.getExecutionState();
          const previousId = ledger.idempotencyKeys.get(JSON.stringify([taskId, 'manual', input.idempotencyKey]));
          const previous = previousId === undefined ? undefined : ledger.executions.get(previousId);
          if (previous) {
            await this.actor.get(IEventDispatcher).flush();
            resolve(previous);
            return;
          }
          if (!this.actor.get(IFlagService).enabled(WORKSPACE_TASK_CENTER_FLAG)) throw new CronCommandError('capability_disabled', 'Workspace task center is disabled');
          if (this.isDisabled()) throw new CronCommandError('scheduling_disabled', 'Cron scheduling is disabled');
          if (!this.getTask(taskId)) throw new CronCommandError('plan_ended', 'Cron schedule is no longer active');
          if (!input.idempotencyKey.trim()) throw new Error('An idempotency key is required');
          if ([...ledger.executions.values()].some((entry) => entry.taskId === taskId && isUnresolvedCronExecution(entry))) {
            throw new CronCommandError('execution_unresolved', 'A cron execution is unresolved');
          }
          const executionId = ulid();
          await this.actor.dispatch(new CronExecutionQueued({
            executionId, taskId, trigger: 'manual', idempotencyKey: input.idempotencyKey,
            promptId: ulid(), requestedAt: this.now(),
          }));
          await this.actor.get(IEventDispatcher).flush();
          resolve(this.getExecutionState().executions.get(executionId)!);
          this.actor.send({ type: 'cron.tick' });
        },
      });
    });
  }

  cancelSchedule(taskId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.actor.send({
        type: 'cron.tick', resolve, reject,
        command: async () => {
          if (!this.getTask(taskId)) throw new CronCommandError('plan_ended', 'Cron schedule is no longer active');
          await this.actor.dispatch(new CronDelete({ ids: [taskId], reason: 'cancelled', endedAt: this.now() }));
          await this.actor.get(IEventDispatcher).flush();
        },
      });
    });
  }

  getExecutionState(): CronExecutionModel {
    return this.actor.getState().ledger;
  }

  now(): number {
    return clocksOf(this.actor).wallNow();
  }

  isDisabled(): boolean {
    return cronConfigOf(this.actor).disabled;
  }

  addTask(init: CronTaskInit): CronTask {
    const tasks = this.actor.getState().ledger.tasks;
    let id: string | undefined;
    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
      const candidate = ulid();
      if (CRON_ID_REGEX.test(candidate) && !tasks.has(candidate)) {
        id = candidate;
        break;
      }
    }
    if (id === undefined) {
      throw new BugIndicatingError(`SessionCronService: failed to generate a unique ULID after ${MAX_ID_ATTEMPTS} attempts`);
    }
    const task: CronTask = { ...init, id, createdAt: this.now() };
    void this.actor.dispatch(new CronAdd({ task }));
    return task;
  }

  removeTasks(ids: readonly string[]): readonly string[] {
    return removeTasks(this.actor, ids);
  }

  getTask(id: string): CronTask | undefined {
    return this.actor.getState().tasks.get(id);
  }

  list(): readonly CronTask[] {
    return [...this.actor.getState().tasks.values()];
  }

  isStale(task: CronTask): boolean {
    return isStaleAt(this.actor, task, this.now());
  }

  getNextFireTime(): number | null {
    let min: number | null = null;
    for (const task of this.actor.getState().tasks.values()) {
      const next = nextFireFor(this.actor, task);
      if (next !== null && (min === null || next < min)) min = next;
    }
    return min;
  }

  getNextFireForTask(taskId: string): number | null {
    const task = this.actor.getState().tasks.get(taskId);
    return task === undefined ? null : nextFireFor(this.actor, task);
  }

  computeDisplayNextFire(
    task: CronTask,
    parsed: ParsedCronExpression,
    idealMs: number,
  ): number | null {
    const noJitter = cronConfigOf(this.actor).noJitter;
    if (task.recurring === false) {
      return oneShotJitteredNextCronRunMs(task, idealMs, undefined, noJitter);
    }
    return jitteredNextCronRunMs(task, parsed, idealMs, undefined, noJitter);
  }

  handleMissed(
    tasks: readonly CronTask[],
    renderMissedNotification: (tasks: readonly CronTask[]) => readonly ContentPart[],
  ): Turn | undefined {
    if (tasks.length === 0) return undefined;
    const origin: CronMissedOrigin = { kind: 'cron_missed', count: tasks.length };
    this.actor.get(IAgentLoopService).notify({
      message: { role: 'user', content: [...renderMissedNotification(tasks)], origin },
    });
    telemetryOf(this.actor).track2(CRON_MISSED, { count: tasks.length });
    return undefined;
  }

  emitScheduled(task: CronTask, agentId?: string): void {
    const properties: CronScheduledEvent = { recurring: task.recurring !== false, agent_id: agentId };
    telemetryOf(this.actor).track2(CRON_SCHEDULED, properties);
  }

  emitDeleted(taskId: string, agentId?: string): void {
    const properties: CronDeletedEvent = { task_id: taskId, agent_id: agentId };
    telemetryOf(this.actor).track2(CRON_DELETED, properties);
  }

  tick(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.actor.send({ type: 'cron.tick', resolve, reject });
    });
  }
}
