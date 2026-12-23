import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { toInputJsonSchema } from '#/tool/input-schema';

import { type AgentToolContext, type AgentToolFields, IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { okTextToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { IAgentTaskHistoryService } from '#/features/task/agent/taskService';
import { agentTaskInfo } from '#/features/task/agent/handler';
import { IAgentTaskService, type AgentTaskInfo } from '#/features/task/agent/task';
import { TERMINAL_STATUSES } from '#/features/task/agent/types';
import { formatTaskRecord } from '#/features/task/agent/tools/format';
import { taskToolPreparation } from '#/features/task/tools/taskPrepared';
import { ITaskListTool, TaskListInputSchema, type TaskListInput } from './task-list';
import TASK_LIST_DESCRIPTION from './task-list.md?raw';

export interface TaskListFormatOptions {
  readonly totalCount?: number;
  readonly outputSizeBytes?: (taskId: string) => number | undefined;
}

export function formatTaskList(
  tasks: readonly AgentTaskInfo[],
  activeOnly: boolean,
  options: TaskListFormatOptions = {},
): string {
  const label = activeOnly ? 'active_background_tasks' : 'background_tasks';
  const header = `${label}: ${String(tasks.length)}`;
  if (tasks.length === 0) return `${header}\nNo background tasks found.`;
  const lines = [header];
  const totalCount = options.totalCount ?? tasks.length;
  if (totalCount > tasks.length) {
    lines.push(
      `note: Showing ${String(tasks.length)} of ${String(totalCount)} tasks; increase limit to see the rest.`,
    );
  }
  const records = tasks.map((task) =>
    formatTaskRecord({
      ...task,
      outputSizeBytes: options.outputSizeBytes?.(task.taskId),
    }),
  );
  lines.push(records.join('\n---\n'));
  return lines.join('\n');
}

export class TaskListTool implements ITaskListTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'TaskList' as const;
  readonly description = TASK_LIST_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TaskListInputSchema);

  constructor(
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentTaskHistoryService private readonly history: IAgentTaskHistoryService,
    @IAgentTaskService private readonly tasks: IAgentTaskService,
  ) {}

  prepare({ args }: ToolPrepareContext<TaskListInput>): ToolPreparation<AgentToolPrepared> {
    const listScope = (args.active_only ?? true) ? 'active' : 'all';
    return taskToolPreparation(this.name, 'Listing background tasks', listScope);
  }

  execute(
    ctx: ToolExecuteContext<TaskListInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): ToolReturn {
    const { args } = ctx;
    const activeOnly = args.active_only ?? true;
    const tasks = this.toolExecutor.handlers().flatMap((handler) => {
      if (handler.snapshot().fields.task === undefined) return [];
      const info = agentTaskInfo(handler);
      return activeOnly && TERMINAL_STATUSES.has(info.status) ? [] : [info];
    });
    const ids = new Set(tasks.map((task) => task.taskId));
    for (const info of this.history.list(false)) {
      if (ids.has(info.taskId)) continue;
      if (activeOnly && TERMINAL_STATUSES.has(info.status)) continue;
      tasks.push(info);
    }
    const limit = args.limit ?? 20;
    const limited = tasks.slice(0, limit);
    return okTextToolReturn(ctx, formatTaskList(limited, activeOnly, {
      totalCount: tasks.length,
      outputSizeBytes: (taskId) => this.tasks.outputSizeBytes(taskId),
    }));
  }
}
