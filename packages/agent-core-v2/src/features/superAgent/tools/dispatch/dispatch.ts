import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_DISPATCH_TOOL_NAME = 'SuperAgentDispatch' as const;

export const SuperAgentDispatchInputSchema = z.object({
  title: z.string().min(1).describe('A short ticket title.'),
  scope: z.string().min(1).describe('The mandate scope the ticket runs under.'),
  instruction: z
    .string()
    .min(1)
    .describe('What the worker must do, in the words the person used.'),
  space: z
    .string()
    .min(1)
    .optional()
    .describe('Space id or name to run the ticket in; unset runs it outside a space.'),
});

export type SuperAgentDispatchToolInput = z.infer<typeof SuperAgentDispatchInputSchema>;

export interface ISuperAgentDispatchTool extends AgentTool<SuperAgentDispatchToolInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentDispatchTool = createDecorator<ISuperAgentDispatchTool>(
  'superAgentDispatchTool',
);
