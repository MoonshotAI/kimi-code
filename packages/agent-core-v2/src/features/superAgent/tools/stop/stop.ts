import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_STOP_TOOL_NAME = 'SuperAgentStop' as const;

export const SuperAgentStopInputSchema = z.object({
  ticketId: z.string().min(1).describe('The id of the live ticket to stop.'),
  reason: z
    .string()
    .min(1)
    .describe('What the person asked for, quoted from their message, and why that stops the work.'),
});

export type SuperAgentStopInput = z.infer<typeof SuperAgentStopInputSchema>;

export interface ISuperAgentStopTool extends AgentTool<SuperAgentStopInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentStopTool = createDecorator<ISuperAgentStopTool>('superAgentStopTool');
