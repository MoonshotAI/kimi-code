import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { toInputJsonSchema } from '#/tool/input-schema';

import { type AgentToolContext, type AgentToolFields, IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  okTextToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { IAgentTaskHistoryService } from '#/features/task/agent/taskService';
import { agentTaskInfo } from '#/features/task/agent/handler';
import { TERMINAL_STATUSES } from '#/features/task/agent/types';
import { formatTaskWallTime } from '#/features/task/agent/wallTime';
import { taskToolPreparation } from '#/features/task/tools/taskPrepared';
import { ITaskStopTool, TaskStopInputSchema, type TaskStopInput } from './task-stop';
import TASK_STOP_DESCRIPTION from './task-stop.md?raw';

export class TaskStopTool implements ITaskStopTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'TaskStop' as const;
  readonly description = TASK_STOP_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TaskStopInputSchema);

  constructor(
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentTaskHistoryService private readonly history: IAgentTaskHistoryService,
  ) {}

  prepare({ args }: ToolPrepareContext<TaskStopInput>): ToolPreparation<AgentToolPrepared> {
    return taskToolPreparation(this.name, `Stopping task ${args.task_id}`, args.task_id);
  }

  async execute(
    ctx: ToolExecuteContext<TaskStopInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    const handler = this.toolExecutor.handler(args.task_id);
    const info = handler?.snapshot().fields.task === undefined ? this.history.getTask(args.task_id) : agentTaskInfo(handler);
    if (!info) {
      return failedToolReturn(`Task not found: ${args.task_id}`);
    }

    const trimmedReason = args.reason?.trim();
    const reason = trimmedReason === undefined || trimmedReason.length === 0
      ? 'Stopped by TaskStop'
      : trimmedReason;

    if (TERMINAL_STATUSES.has(info.status)) {
      return okTextToolReturn(
        ctx,
        `task_elapsed: ${formatTaskWallTime(info)}\n` +
          `task_id: ${info.taskId}\n` +
          `status: ${info.status}\n` +
          `reason: ${terminalStopReason(info.stopReason)}`,
      );
    }

    if (handler === undefined) {
      return failedToolReturn(`Failed to stop task: ${args.task_id}`);
    }
    await handler.stop(reason);
    const result = agentTaskInfo(handler);
    return okTextToolReturn(ctx, [
      `task_elapsed: ${formatTaskWallTime(result)}`,
      `task_id: ${result.taskId}`,
      `status: ${result.status}`,
      `reason: ${result.stopReason ?? reason}`,
    ].join('\n'));
  }
}


function terminalStopReason(reason: string | undefined): string {
  const trimmed = reason?.trim();
  return trimmed === undefined || trimmed.length === 0 ? 'Task already in terminal state' : trimmed;
}
