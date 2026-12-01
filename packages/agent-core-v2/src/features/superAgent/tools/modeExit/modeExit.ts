import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_MODE_EXIT_TOOL_NAME = 'SuperAgentModeExit' as const;

export const SuperAgentModeExitInputSchema = z.object({});

export type SuperAgentModeExitInput = z.infer<typeof SuperAgentModeExitInputSchema>;

export interface ISuperAgentModeExitTool extends AgentTool<SuperAgentModeExitInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentModeExitTool = createDecorator<ISuperAgentModeExitTool>(
  'superAgentModeExitTool',
);
