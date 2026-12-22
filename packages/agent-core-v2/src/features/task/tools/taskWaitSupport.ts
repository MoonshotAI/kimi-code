import { ToolTimeoutError, type ToolExecuteContext, type ToolReturn } from '@moonshot-ai/core/tool/types';

import { abortError, isAbortError, linkAbortSignal } from '#/_base/utils/abort';
import {
  type AgentToolContext,
  type AgentToolExecutionHandler,
  type AgentToolFields,
  type IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import {
  applyToolUpdate,
  failedToolReturn,
  okTextToolReturn,
  type AgentToolPrepared,
  type AgentToolUpdate,
} from '#/agent/toolExecutor/toolPrepared';
import { agentTaskInfo } from '#/features/task/agent/handler';
import type { AgentTaskInfo } from '#/features/task/agent/task';
import { TERMINAL_STATUSES } from '#/features/task/agent/types';
import { formatPlainObject } from '#/features/task/agent/tools/format';

const PROGRESS_INTERVAL_MS = 1_000;

export interface TurnWaitTally {
  readonly turnId: number;
  calls: number;
  waitedMs: number;
}

export interface WaitProgressHandle {
  readonly stop: () => void;
  readonly tick: () => void;
}

export type TaskLookup = (taskId: string) => AgentTaskInfo | undefined;

export function formatWaitSeconds(totalSeconds: number): string {
  if (totalSeconds < 60) return `${String(totalSeconds)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds === 0
      ? `${String(minutes)}m`
      : `${String(minutes)}m ${seconds.toString().padStart(2, '0')}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0
    ? `${String(hours)}h`
    : `${String(hours)}h ${remainingMinutes.toString().padStart(2, '0')}m`;
}

export function waitProgressUpdate(
  timeoutS: number,
  runningCount: number,
  startedAt: number,
  now: number,
): AgentToolUpdate {
  const elapsedS = Math.max(0, Math.round((now - startedAt) / 1000));
  return {
    kind: 'status',
    text:
      `Waiting ${formatWaitSeconds(elapsedS)} / ${formatWaitSeconds(timeoutS)} · ` +
      `${String(runningCount)} background task${runningCount === 1 ? '' : 's'} still running`,
    replace: true,
    fields: {
      wait: {
        elapsedS,
        timeoutS,
        runningCount,
      },
    },
  };
}

export function startTaskWaitProgress(
  timeoutS: number,
  tasks: { list(activeOnly?: boolean): readonly AgentTaskInfo[] },
  onUpdate: ((update: AgentToolUpdate) => void) | undefined,
  startedAt: number,
): WaitProgressHandle {
  if (onUpdate === undefined || timeoutS <= 0) return { stop: () => {}, tick: () => {} };
  const tick = (): void => {
    onUpdate(waitProgressUpdate(timeoutS, tasks.list(true).length, startedAt, Date.now()));
  };
  const interval = setInterval(tick, PROGRESS_INTERVAL_MS);
  interval.unref?.();
  return {
    stop: () => {
      clearInterval(interval);
    },
    tick,
  };
}

export function runningTaskHandlers(
  toolExecutor: IAgentToolExecutorService,
): AgentToolExecutionHandler[] {
  return toolExecutor.handlers().filter((handler) => {
    if (handler.snapshot().fields.task === undefined) return false;
    const status = handler.snapshot().status;
    return status === 'running' || status === 'stopping';
  });
}

export function listRunningTasks(toolExecutor: IAgentToolExecutorService): AgentTaskInfo[] {
  return runningTaskHandlers(toolExecutor).map((handler) => agentTaskInfo(handler));
}

export function countTurnWaitCall(
  previous: TurnWaitTally | undefined,
  turnId: number,
): TurnWaitTally {
  const tally = previous?.turnId === turnId ? previous : { turnId, calls: 0, waitedMs: 0 };
  tally.calls += 1;
  return tally;
}

export function appendRepeatWaitWarning(
  callLabel: string,
  output: string,
  tally: TurnWaitTally,
  advice: string,
): string {
  if (tally.calls < 2) return output;
  const waited = formatWaitSeconds(Math.round(tally.waitedMs / 1000));
  const summary = `This is ${callLabel} ${String(tally.calls)} in this turn, and you have already spent ${waited} waiting.`;
  return [output, '', '[wait_warning]', `${summary} ${advice}`].join('\n');
}

export async function waitForTask(
  toolExecutor: IAgentToolExecutorService,
  getTask: TaskLookup,
  taskId: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<AgentTaskInfo | undefined> {
  const handler = toolExecutor.handler(taskId);
  if (handler === undefined) return getTask(taskId);
  try {
    await handler.wait(timeoutMs, signal);
  } catch (error) {
    if (!(error instanceof ToolTimeoutError)) throw error;
  }
  return getTask(taskId);
}

export async function waitForAnyTask(
  toolExecutor: IAgentToolExecutorService,
  getTask: TaskLookup,
  running: readonly AgentToolExecutionHandler[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<AgentTaskInfo | undefined> {
  const controller = new AbortController();
  const unlink = linkAbortSignal(signal, controller);
  try {
    const outcomes = running.map((handler) =>
      waitForTask(toolExecutor, getTask, handler.taskId, timeoutMs, controller.signal).then(
        (info) => ({ info, error: undefined }),
        (error: unknown) => ({
          info: undefined,
          error: error instanceof Error ? error : new Error(String(error)),
        }),
      ),
    );
    const first = await Promise.race(outcomes);
    if (first.error !== undefined) throw first.error;
    return first.info;
  } finally {
    unlink();
    controller.abort(abortError());
  }
}

export function collectExtrasFinished(
  getTask: TaskLookup,
  runningAtStart: readonly AgentToolExecutionHandler[],
  finishedTaskId: string,
): AgentTaskInfo[] {
  const extras: AgentTaskInfo[] = [];
  for (const handler of runningAtStart) {
    if (handler.taskId === finishedTaskId) continue;
    const current = getTask(handler.taskId);
    if (current !== undefined && TERMINAL_STATUSES.has(current.status)) extras.push(current);
  }
  return extras;
}

export type TaskWaitOutcome = 'completed' | 'timed_out' | 'task_not_found' | 'aborted' | 'interrupted';

export function formatNoTasksText(
  statusField: 'outputStatus' | 'waitStatus',
  timeoutMs: number,
): string {
  return [
    formatPlainObject({ [statusField]: 'no_tasks', waitedMs: 0, timeoutMs }),
    'No background tasks are running, so there is nothing to wait for. Finished tasks report back via automatic notification.',
  ].join('\n\n');
}

export interface TaskWaitExecution<Input> {
  readonly ctx: ToolExecuteContext<Input, AgentToolContext, AgentToolFields, AgentToolPrepared>;
  readonly taskId: string | undefined;
  readonly timeoutS: number;
  readonly startedAt: number;
  readonly noTasksText: string;
  readonly onOutcome: (outcome: TaskWaitOutcome, extraCompletedCount: number) => void;
  readonly wrapOutput: (output: string) => string;
  readonly formatInterrupted: () => string | Promise<string>;
  readonly formatTimeout: (waited: AgentTaskInfo) => string | Promise<string>;
  readonly formatCompleted: (
    finished: AgentTaskInfo,
    extras: readonly AgentTaskInfo[],
  ) => string | Promise<string>;
}

export async function executeTaskWait<Input>(
  toolExecutor: IAgentToolExecutorService,
  getTask: TaskLookup,
  tally: TurnWaitTally,
  execution: TaskWaitExecution<Input>,
): Promise<ToolReturn> {
  const { ctx, taskId, timeoutS, startedAt, noTasksText, onOutcome, wrapOutput } = execution;
  const { steerSignal } = ctx.context;
  const timeoutMs = timeoutS * 1000;
  const runningAtStart = runningTaskHandlers(toolExecutor);

  if (taskId === undefined && runningAtStart.length === 0) {
    onOutcome('completed', 0);
    return okTextToolReturn(ctx, wrapOutput(noTasksText));
  }
  if (taskId !== undefined && getTask(taskId) === undefined) {
    onOutcome('task_not_found', 0);
    return failedToolReturn(wrapOutput(`Task not found: ${taskId}`));
  }

  let waited: AgentTaskInfo | undefined;
  const signal = steerSignal === undefined
    ? ctx.signal
    : AbortSignal.any([ctx.signal, steerSignal]);
  const progress = startTaskWaitProgress(
    timeoutS,
    { list: () => listRunningTasks(toolExecutor) },
    (update) => applyToolUpdate(ctx, update),
    startedAt,
  );
  try {
    waited =
      taskId === undefined
        ? await waitForAnyTask(toolExecutor, getTask, runningAtStart, timeoutMs, signal)
        : await waitForTask(toolExecutor, getTask, taskId, timeoutMs, signal);
  } catch (error) {
    if (
      !ctx.signal.aborted && steerSignal?.aborted &&
      (error === steerSignal.reason || isAbortError(error))
    ) {
      onOutcome('interrupted', 0);
      tally.waitedMs += Date.now() - startedAt;
      return okTextToolReturn(ctx, wrapOutput(await execution.formatInterrupted()));
    }
    onOutcome('aborted', 0);
    throw error;
  } finally {
    progress.stop();
  }
  tally.waitedMs += Date.now() - startedAt;

  if (waited === undefined) {
    onOutcome('task_not_found', 0);
    return failedToolReturn(wrapOutput(`Task not found: ${taskId ?? ''}`));
  }

  if (!TERMINAL_STATUSES.has(waited.status)) {
    onOutcome('timed_out', 0);
    return okTextToolReturn(ctx, wrapOutput(await execution.formatTimeout(waited)));
  }

  const extras = collectExtrasFinished(getTask, runningAtStart, waited.taskId);
  const output = await execution.formatCompleted(waited, extras);
  onOutcome('completed', extras.length);
  return okTextToolReturn(ctx, wrapOutput(output));
}
