import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';

import { TOWER_EXEC_MAX_TIMEOUT_MS } from './sandbox';

export const TOWER_EXEC_TOOL_NAME = 'TowerExec' as const;

export const TowerExecToolInputSchema = z.object({
  code: z.string().min(1).max(64_000),
  timeout_ms: z.number().int().min(1_000).max(TOWER_EXEC_MAX_TIMEOUT_MS).optional(),
});

export type TowerExecToolInput = z.infer<typeof TowerExecToolInputSchema>;

export interface ITowerExecTool extends NativeAgentTool<TowerExecToolInput> {
  readonly name: typeof TOWER_EXEC_TOOL_NAME;
}

export const ITowerExecTool = createDecorator<ITowerExecTool>('towerExecTool');
