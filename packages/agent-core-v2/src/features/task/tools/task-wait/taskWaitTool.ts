import { type ToolExecuteContext, type ToolPrepareContext, type ToolPreparation, type ToolReturn } from '@moonshot-ai/core/tool/types';
import { toInputJsonSchema } from '#/tool/input-schema';

import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  type AgentToolContext,
  type AgentToolFields,
  IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, type AgentToolPrepared, type AgentToolUpdate } from '#/agent/toolExecutor/toolPrepared';
import { IAgentTaskHistoryService } from '#/features/task/agent/taskService';
import { agentTaskInfo } from '#/features/task/agent/handler';
import type { AgentTaskInfo } from '#/features/task/agent/task';
import { formatPlainObject, formatTaskRecord, terminalReason } from '#/features/task/agent/tools/format';
import { IFlagService } from '#/app/flag/flag';
import { WAIT_FOR_FLAG_ID } from './flag';
import { IAgentGoalService } from '#/features/goal/goalService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { IWaitForTool, WaitForInputSchema, type WaitForInput } from './task-wait';
import WAIT_FOR_DESCRIPTION from './task-wait.md?raw';
import { formatTaskList } from '#/features/task/tools/task-list/taskListTool';
import { taskToolPreparation } from '#/features/task/tools/taskPrepared';
import {
  appendRepeatWaitWarning,
  countTurnWaitCall,
  executeTaskWait,
  formatNoTasksText,
  listRunningTasks,
  startTaskWaitProgress,
  type TurnWaitTally,
  type WaitProgressHandle,
  waitProgressUpdate,
} from '../taskWaitSupport';

type WaitForOutcome = 'completed' | 'timed_out' | 'task_not_found' | 'aborted' | 'interrupted';

export function waitForProgressUpdate(
  args: WaitForInput,
  runningCount: number,
  startedAt: number,
  now: number,
): AgentToolUpdate {
  return waitProgressUpdate(args.timeout, runningCount, startedAt, now);
}

export function startWaitProgress(
  args: WaitForInput,
  tasks: { list(activeOnly?: boolean): readonly AgentTaskInfo[] },
  onUpdate: ((update: AgentToolUpdate) => void) | undefined,
  startedAt: number,
): WaitProgressHandle {
  return startTaskWaitProgress(args.timeout, tasks, onUpdate, startedAt);
}

export class WaitForTool implements IWaitForTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'WaitFor' as const;
  readonly description: string = WAIT_FOR_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(WaitForInputSchema);

  private readonly isSubagent: boolean;
  private tally: TurnWaitTally | undefined;

  constructor(
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentTaskHistoryService private readonly history: IAgentTaskHistoryService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IFlagService private readonly flags: IFlagService,
    @IAgentGoalService private readonly goals: IAgentGoalService,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
  ) {
    this.isSubagent = scopeContext.agentId !== MAIN_AGENT_ID;
  }

  prepare({ args }: ToolPrepareContext<WaitForInput>): ToolPreparation<AgentToolPrepared> {
    const description =
      args.task_id === undefined
        ? `Waiting up to ${String(args.timeout)}s for any background task`
        : `Waiting up to ${String(args.timeout)}s for task ${args.task_id}`;
    return taskToolPreparation(this.name, description, args.task_id ?? 'any');
  }

  async execute(
    ctx: ToolExecuteContext<WaitForInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    if (!this.flags.enabled(WAIT_FOR_FLAG_ID)) {
      return failedToolReturn('WaitFor is disabled: the wait_for experimental flag is off.');
    }
    const tally = this.countCall(ctx.context.turnId);
    const startedAt = Date.now();
    const timeoutMs = args.timeout * 1000;
    return executeTaskWait(this.toolExecutor, this.getTask, tally, {
      ctx,
      taskId: args.task_id,
      timeoutS: args.timeout,
      startedAt,
      noTasksText: formatNoTasksText('waitStatus', timeoutMs),
      onOutcome: (outcome, extraCompletedCount) =>
        this.track(args, startedAt, timeoutMs, outcome, extraCompletedCount),
      wrapOutput: (output) => this.withRepeatWarning(output, tally),
      formatInterrupted: () => this.formatInterrupted(args, startedAt, timeoutMs),
      formatTimeout: () => this.formatTimeout(args, startedAt, timeoutMs),
      formatCompleted: (finished, extras) => this.formatCompleted(finished, extras, startedAt, timeoutMs),
    });
  }

  private readonly getTask = (taskId: string): AgentTaskInfo | undefined => {
    const handler = this.toolExecutor.handler(taskId);
    return handler?.snapshot().fields.task === undefined ? this.history.getTask(taskId) : agentTaskInfo(handler);
  };

  private countCall(turnId: number): TurnWaitTally {
    this.tally = countTurnWaitCall(this.tally, turnId);
    return this.tally;
  }

  private withRepeatWarning(output: string, tally: TurnWaitTally): string {
    return appendRepeatWaitWarning('WaitFor call', output, tally, this.repeatWaitAdvice());
  }

  private repeatWaitAdvice(): string {
    if (this.isSubagent) {
      return "Stop waiting by reflex: repeated waits burn time your caller is waiting on. Before calling WaitFor again, do every part of your task that does not depend on the running background task. Wait again only for a result you truly cannot finish without — ending your turn is your final hand-off, so do not hand off without it, but never wait for tasks you do not need.";
    }
    if (this.goals.getGoal().goal?.status === 'active') {
      return 'Stop waiting by reflex: repeated waits stall the goal. Before calling WaitFor again, do every piece of remaining goal work that does not depend on the running background task — there is almost always some. Wait again only if nothing else can proceed until it finishes; even then, WaitFor beats polling with Bash sleep or ending the turn only to be continued again.';
    }
    return 'Stop calling WaitFor. Repeated waiting wastes the user\'s time and is almost never the right move. Do not call it again in this turn unless the user explicitly asked you to wait. Do something useful now — another part of the task, or verifying earlier work — or end your turn with a progress update. Finished background tasks notify you automatically, so you will not miss the result.';
  }

  private formatTimeout(args: WaitForInput, startedAt: number, timeoutMs: number): string {
    const lines = [
      formatPlainObject({
        waitStatus: 'timed_out',
        taskId: args.task_id,
        waitedMs: Date.now() - startedAt,
        timeoutMs,
      }),
      this.isSubagent
        ? 'The wait ended before the task finished — a timeout is not an error. If you need its result, call WaitFor again: ending your turn is your hand-off, and a completion notification after it reaches no one.'
        : 'The wait ended before the task finished — a timeout is not an error. Prefer continuing with other work over waiting again; completion arrives via automatic notification.',
    ];
    const running = listRunningTasks(this.toolExecutor);
    if (running.length > 0) {
      lines.push('', '[still_running]', formatTaskList(running, true));
    }
    return lines.join('\n');
  }

  private formatInterrupted(args: WaitForInput, startedAt: number, timeoutMs: number): string {
    const lines = [
      formatPlainObject({
        waitStatus: 'interrupted',
        reason: 'steer',
        taskId: args.task_id,
        waitedMs: Date.now() - startedAt,
        timeoutMs,
      }),
      'New input ended this wait early. Read the new input before deciding what to do next. Background tasks have not been stopped; completion still arrives via automatic notification.',
    ];
    const running = listRunningTasks(this.toolExecutor);
    if (running.length > 0) {
      lines.push('', '[still_running]', formatTaskList(running, true));
    }
    return lines.join('\n');
  }

  private formatCompleted(
    finished: AgentTaskInfo,
    extras: readonly AgentTaskInfo[],
    startedAt: number,
    timeoutMs: number,
  ): string {
    const lines = [
      formatPlainObject({
        waitStatus: 'completed',
        taskId: finished.taskId,
        waitedMs: Date.now() - startedAt,
        timeoutMs,
      }),
      '',
      '[finished]',
      formatTaskRecord({ ...finished, terminalReason: terminalReason(finished) }),
    ];
    if (extras.length > 0) {
      lines.push(
        '',
        '[completed_during_wait]',
        extras.map((extra) => formatTaskRecord(extra)).join('\n---\n'),
        'Use TaskOutput with one of the task_id values above to read the full output.',
      );
    }
    const running = listRunningTasks(this.toolExecutor);
    if (running.length > 0) {
      lines.push('', '[still_running]', formatTaskList(running, true));
    }
    return lines.join('\n');
  }

  private track(
    args: WaitForInput,
    startedAt: number,
    timeoutMs: number,
    outcome: WaitForOutcome,
    extraCompletedCount: number,
  ): void {
    this.telemetry.track2('wait_for_completed', {
      outcome,
      timeout_ms: timeoutMs,
      waited_ms: Date.now() - startedAt,
      has_task_id: args.task_id !== undefined,
      extra_completed_count: extraCompletedCount,
    });
  }
}
