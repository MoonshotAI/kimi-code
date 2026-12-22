import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';

export const TASK_OUTPUT_MAX_TIMEOUT_S = 25 * 60;

export const TaskOutputInputSchema = z.object({
  task_id: z
    .string()
    .optional()
    .describe(
      'Background task ID to read or wait for. Required when timeout is 0; omit with a positive timeout to wait for any running task.',
    ),
  timeout: z
    .number()
    .int()
    .min(0)
    .max(TASK_OUTPUT_MAX_TIMEOUT_S)
    .default(0)
    .describe(
      `Seconds to wait (0-${String(TASK_OUTPUT_MAX_TIMEOUT_S)}, hard cap 25 min, default 0). 0 = immediate snapshot (requires task_id); >0 = wait until completion or timeout (not an error).`,
    )
    .optional(),
});

export type TaskOutputInput = z.infer<typeof TaskOutputInputSchema>;

export interface ITaskOutputTool extends NativeAgentTool<TaskOutputInput> { readonly _serviceBrand: undefined }
export const ITaskOutputTool = createDecorator<ITaskOutputTool>('taskOutputTool');
