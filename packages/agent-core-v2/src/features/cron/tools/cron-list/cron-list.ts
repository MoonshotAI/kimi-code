import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';

export const CronListInputSchema = z.object({}).strict();
export type CronListInput = z.infer<typeof CronListInputSchema>;

export interface ICronListTool extends NativeAgentTool<CronListInput> { readonly _serviceBrand: undefined }
export const ICronListTool = createDecorator<ICronListTool>('cronListTool');
