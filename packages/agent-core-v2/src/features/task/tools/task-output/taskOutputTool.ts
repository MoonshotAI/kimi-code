import { type ToolExecuteContext, type ToolPrepareContext, type ToolPreparation, type ToolReturn } from '@moonshot-ai/core/tool/types';
import { toInputJsonSchema } from '#/tool/input-schema';

import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  type AgentToolContext,
  type AgentToolExecutionHandler,
  type AgentToolFields,
  IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  okTextToolReturn,
  type AgentToolPrepared,
  type AgentToolUpdate,
} from '#/agent/toolExecutor/toolPrepared';
import { IAgentTaskService, PARTIAL_OUTPUT_NOTICE, type AgentTaskIncrementalOutput, type AgentTaskInfo } from '#/features/task/agent/task';
import { TERMINAL_STATUSES } from '#/features/task/agent/types';
import { formatPlainObject, formatTaskRecord, terminalReason } from '#/features/task/agent/tools/format';
import { formatTaskWallTime } from '#/features/task/agent/wallTime';
import { taskToolPreparation } from '#/features/task/tools/taskPrepared';
import { formatTaskList } from '#/features/task/tools/task-list/taskListTool';
import { IAgentGoalService } from '#/features/goal/goalService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  appendRepeatWaitWarning,
  collectExtrasFinished,
  countTurnWaitCall,
  executeTaskWait,
  formatNoTasksText,
  listRunningTasks,
  runningTaskHandlers,
  startWaitProgress,
  type TurnWaitTally,
  type WaitProgressHandle,
  waitProgressUpdate,
} from '../taskWaitSupport';
import { ITaskOutputTool, TaskOutputInputSchema, type TaskOutputInput } from './task-output';
import DESCRIPTION from './task-output.md?raw';

type TaskOutputOutcome =
  | 'completed'
  | 'snapshot'
  | 'timed_out'
  | 'task_not_found'
  | 'aborted'
  | 'interrupted';

export function taskOutputProgressUpdate(
  args: TaskOutputInput,
  runningCount: number,
  startedAt: number,
  now: number,
): AgentToolUpdate {
  return waitProgressUpdate(args.timeout ?? 0, runningCount, startedAt, now);
}

function fullOutputHint(output: AgentTaskIncrementalOutput): string | undefined {
  if (!output.fullOutputAvailable || output.outputPath === undefined) return undefined;
  return (
    'Full log is at output_path; use Read with path, line_offset, and n_lines to page through it. ' +
    `The next TaskOutput call treats only bytes from ${String(output.cursorBytes)} onward as new.`
  );
}

export type TaskOutputProgressHandle = WaitProgressHandle;

export function startTaskOutputProgress(
  args: TaskOutputInput,
  tasks: { list(activeOnly?: boolean): readonly AgentTaskInfo[] },
  onUpdate: ((update: AgentToolUpdate) => void) | undefined,
  startedAt: number,
): TaskOutputProgressHandle {
  return startWaitProgress(args.timeout ?? 0, tasks, onUpdate, startedAt);
}

export class TaskOutputTool implements ITaskOutputTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'TaskOutput' as const;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TaskOutputInputSchema);

  private readonly isSubagent: boolean;
  private tally: TurnWaitTally | undefined;

  constructor(
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentTaskService private readonly tasks: IAgentTaskService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentGoalService private readonly goals: IAgentGoalService,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
  ) {
    this.isSubagent = scopeContext.agentId !== MAIN_AGENT_ID;
  }

  prepare({ args }: ToolPrepareContext<TaskOutputInput>): ToolPreparation<AgentToolPrepared> {
    const timeout = args.timeout ?? 0;
    const description = timeout <= 0
      ? `Reading output of task ${args.task_id ?? ''}`
      : args.task_id === undefined
        ? `Waiting up to ${String(timeout)}s for any background task`
        : `Waiting up to ${String(timeout)}s for task ${args.task_id}`;
    return taskToolPreparation(this.name, description, args.task_id ?? 'any');
  }

  async execute(
    ctx: ToolExecuteContext<TaskOutputInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    const startedAt = Date.now();
    const timeoutS = args.timeout ?? 0;
    const timeoutMs = timeoutS * 1000;
    if (timeoutMs <= 0) {
      return this.executeSnapshot(ctx, args, runningTaskHandlers(this.toolExecutor), startedAt);
    }

    const tally = this.countCall(ctx.context.turnId);
    return executeTaskWait(this.toolExecutor, this.getTask, tally, {
      ctx,
      taskId: args.task_id,
      timeoutS,
      startedAt,
      noTasksText: formatNoTasksText('outputStatus', timeoutMs),
      onOutcome: (outcome, extraCompletedCount) =>
        this.track(args, startedAt, timeoutMs, outcome, extraCompletedCount),
      wrapOutput: (output) => this.withRepeatWarning(output, tally),
      formatInterrupted: () => this.formatInterrupted(args, startedAt, timeoutMs),
      formatTimeout: (waited) => this.formatTimeout(args, waited, startedAt, timeoutMs),
      formatCompleted: (finished, extras) => this.formatTaskResult(finished, 'completed', startedAt, timeoutMs, extras),
    });
  }

  private async executeSnapshot(
    ctx: ToolExecuteContext<TaskOutputInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
    args: TaskOutputInput,
    runningAtStart: readonly AgentToolExecutionHandler[],
    startedAt: number,
  ): Promise<ToolReturn> {
    if (args.task_id === undefined) {
      return failedToolReturn(
        'task_id is required when timeout is 0. Pass task_id for an immediate snapshot, or pass a positive timeout to wait for any running task.',
      );
    }
    const current = this.getTask(args.task_id);
    if (current === undefined) {
      this.track(args, startedAt, 0, 'task_not_found', 0);
      return failedToolReturn(`Task not found: ${args.task_id}`);
    }
    const terminal = TERMINAL_STATUSES.has(current.status);
    const outputStatus = terminal ? 'completed' : 'snapshot';
    const extras = terminal ? collectExtrasFinished(this.getTask, runningAtStart, current.taskId) : [];
    const output = await this.formatTaskResult(current, outputStatus, startedAt, 0, extras);
    this.track(args, startedAt, 0, outputStatus, extras.length);
    return okTextToolReturn(ctx, output);
  }

  private countCall(turnId: number): TurnWaitTally {
    this.tally = countTurnWaitCall(this.tally, turnId);
    return this.tally;
  }

  private withRepeatWarning(output: string, tally: TurnWaitTally): string {
    return appendRepeatWaitWarning('blocking TaskOutput call', output, tally, this.repeatWaitAdvice());
  }

  private repeatWaitAdvice(): string {
    if (this.isSubagent) {
      return "Stop waiting by reflex: repeated waits burn time your caller is waiting on. Before calling TaskOutput with a positive timeout again, do every part of your task that does not depend on the running background task. Wait again only for a result you truly cannot finish without — ending your turn is your final hand-off, so do not hand off without it, but never wait for tasks you do not need.";
    }
    if (this.goals.getGoal().goal?.status === 'active') {
      return 'Stop waiting by reflex: repeated waits stall the goal. Before calling TaskOutput with a positive timeout again, do every piece of remaining goal work that does not depend on the running background task — there is almost always some. Wait again only if nothing else can proceed until it finishes; even then, a positive-timeout TaskOutput beats polling with Bash sleep or ending the turn only to be continued again.';
    }
    return 'Stop blocking on TaskOutput. Repeated waiting wastes the user\'s time and is almost never the right move. Do not wait again in this turn unless the user explicitly asked you to wait; use timeout=0 only for a non-blocking snapshot. Do something useful now — another part of the task, or verifying earlier work — or end your turn with a progress update. Finished background tasks notify you automatically, so you will not miss the result.';
  }

  private formatRunningList(running: readonly AgentTaskInfo[]): string {
    return formatTaskList(running, true, {
      outputSizeBytes: (taskId) => this.tasks.outputSizeBytes(taskId),
    });
  }

  private readonly getTask = (taskId: string): AgentTaskInfo | undefined =>
    this.tasks.getTask(taskId);

  private async formatTimeout(
    args: TaskOutputInput,
    waited: AgentTaskInfo,
    startedAt: number,
    timeoutMs: number,
  ): Promise<string> {
    if (args.task_id !== undefined) {
      return this.formatTaskResult(waited, 'timed_out', startedAt, timeoutMs, []);
    }
    const lines = [
      formatPlainObject({
        outputStatus: 'timed_out',
        waitedMs: Date.now() - startedAt,
        timeoutMs,
      }),
      'The wait ended before any task finished — a timeout is not an error. Prefer continuing with other work over waiting again, or pass task_id to read incremental output; completion arrives via automatic notification.',
    ];
    const running = listRunningTasks(this.toolExecutor);
    if (running.length > 0) {
      lines.push('', '[still_running]', this.formatRunningList(running));
    }
    return lines.join('\n');
  }

  private async formatInterrupted(
    args: TaskOutputInput,
    startedAt: number,
    timeoutMs: number,
  ): Promise<string> {
    const lines = [
      formatPlainObject({
        outputStatus: 'interrupted',
        reason: 'steer',
        taskId: args.task_id,
        waitedMs: Date.now() - startedAt,
        timeoutMs,
      }),
      'New input ended this wait early. Read the new input before deciding what to do next. Background tasks have not been stopped; completion still arrives via automatic notification.',
    ];
    if (args.task_id !== undefined) {
      const current = this.getTask(args.task_id);
      if (current !== undefined) {
        lines.push(
          '',
          `The following output was retrieved after waiting ${formatTaskWallTime({ startedAt, endedAt: Date.now() })}.`,
          '',
          '[task]',
          ...(await this.formatTaskBody(current)),
        );
      }
    }
    const running = listRunningTasks(this.toolExecutor);
    if (running.length > 0) {
      lines.push('', '[still_running]', this.formatRunningList(running));
    }
    return lines.join('\n');
  }

  private async formatTaskResult(
    info: AgentTaskInfo,
    outputStatus: 'completed' | 'snapshot' | 'timed_out',
    startedAt: number,
    timeoutMs: number,
    extras: readonly AgentTaskInfo[],
  ): Promise<string> {
    const section = outputStatus === 'completed' ? 'finished' : 'task';
    const guidance = outputStatus === 'snapshot'
      ? 'Non-blocking snapshot (timeout=0). The task is still running; completion arrives via automatic notification.'
      : outputStatus === 'timed_out'
        ? this.isSubagent
          ? 'The wait ended before the task finished — a timeout is not an error. If you need its result, call TaskOutput with a positive timeout again: ending your turn is your hand-off, and a completion notification after it reaches no one.'
          : 'The wait ended before the task finished — a timeout is not an error. Prefer continuing with other work over waiting again; completion arrives via automatic notification.'
        : undefined;
    const lines = [
      formatPlainObject({
        outputStatus,
        retrievalStatus: TERMINAL_STATUSES.has(info.status) ? 'success' : 'not_ready',
        taskId: info.taskId,
        waitedMs: Date.now() - startedAt,
        timeoutMs,
      }),
      `The following output was retrieved after waiting ${formatTaskWallTime({ startedAt, endedAt: Date.now() })}.`,
    ];
    if (guidance !== undefined) lines.push('', guidance);
    lines.push('', `[${section}]`, ...(await this.formatTaskBody(info)));
    if (extras.length > 0) {
      lines.push(
        '',
        '[completed_during_wait]',
        extras.map((extra) => formatTaskRecord(extra)).join('\n---\n'),
        'Use TaskOutput(task_id=..., timeout=0) with one of the task_id values above to read its output.',
      );
    }
    const running = listRunningTasks(this.toolExecutor);
    if (running.length > 0) {
      lines.push('', '[still_running]', this.formatRunningList(running));
    }
    return lines.join('\n');
  }

  private async formatTaskBody(info: AgentTaskInfo): Promise<string[]> {
    const output = await this.tasks.readIncrementalOutput(info.taskId);
    if (output === undefined) return ['[no output available]'];
    const lines = [
      formatTaskRecord({
        ...info,
        outputPath: output.outputPath,
        terminalReason: terminalReason(info),
        outputSizeBytes: output.outputSizeBytes,
        fullOutputHint: fullOutputHint(output),
      }),
    ];
    const context = output.firstContext;
    if (info.kind === 'agent' && output.newStartBytes > 0 && (output.oldOutput || output.newOutput)) {
      const latest = info.status === 'running' ? this.getTask(info.taskId) ?? info : info;
      const unfinished = latest.status !== 'completed' && (latest.status !== 'running' || latest.stopReason !== undefined);
      if (unfinished && !(context?.text ?? output.oldOutput).startsWith(PARTIAL_OUTPUT_NOTICE)) {
        lines.push('', PARTIAL_OUTPUT_NOTICE);
      }
    }
    if (output.oldOutput.length > 0) {
      lines.push(
        '',
        `[old_output] (context before byte ${String(output.oldEndBytes)}; already seen, do not treat as new)`,
        output.oldOutput,
      );
    }
    const omitted = context?.startBytes ?? output.omittedBytes;
    if (omitted > 0) {
      lines.push(
        '',
        `[note: ${String(omitted)} bytes omitted before ${context ? 'earlier_context' : 'new_output'}${output.outputPath !== undefined ? `; full log: ${output.outputPath}` : ''}]`,
      );
    }
    if (context) {
      lines.push('', `[earlier_context] (bytes ${String(context.startBytes)}..${String(output.newStartBytes)})`, context.text);
    }
    if (output.newOutput.length === 0) {
      lines.push('', '[new_output] (no new output since last check)');
      return lines;
    }
    lines.push(
      '',
      `[new_output] (bytes ${String(output.newStartBytes)}..${String(output.cursorBytes)}, new since last check)`,
      output.newOutput,
    );
    return lines;
  }

  private track(
    args: TaskOutputInput,
    startedAt: number,
    timeoutMs: number,
    outcome: TaskOutputOutcome,
    extraCompletedCount: number,
  ): void {
    this.telemetry.track2('task_output_completed', {
      outcome,
      timeout_ms: timeoutMs,
      waited_ms: Date.now() - startedAt,
      has_task_id: args.task_id !== undefined,
      extra_completed_count: extraCompletedCount,
    });
  }
}
