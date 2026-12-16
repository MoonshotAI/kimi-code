import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';

export const TaskListInputSchema = z.object({
  active_only: z
    .boolean()
    .optional()
    .default(true)
    .describe('Whether to list only non-terminal background tasks.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('Maximum number of tasks to return.')
    .optional(),
});

export type TaskListInput = z.infer<typeof TaskListInputSchema>;

export interface ITaskListTool extends NativeAgentTool<TaskListInput> { readonly _serviceBrand: undefined }
export const ITaskListTool = createDecorator<ITaskListTool>('taskListTool');
