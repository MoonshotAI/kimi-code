import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_SPACE_TOOL_NAME = 'SuperAgentSpace' as const;
export const SUPERAGENT_SPACE_ACTIONS = [
  'list',
  'get',
  'create',
  'update',
  'context',
  'context-write',
] as const;

export const SuperAgentSpaceInputSchema = z.object({
  action: z
    .enum(SUPERAGENT_SPACE_ACTIONS)
    .describe('list, get, context and context-write read spaces; create and update write them.'),
  space: z
    .string()
    .min(1)
    .optional()
    .describe('Space id or name for get, update, context and context-write.'),
  name: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe('Space name for create, or the new name for update.'),
  goal: z
    .string()
    .max(500)
    .optional()
    .describe('The workline goal injected into every worker in the space.'),
  projects: z
    .array(z.string().min(1).max(200))
    .max(20)
    .optional()
    .describe('Project paths or names associated with the space.'),
  context: z
    .string()
    .max(4_000)
    .optional()
    .describe('Durable context injected into every worker in the space; empty clears it.'),
  revision: z
    .string()
    .min(1)
    .optional()
    .describe('The revision returned by a context read; required by context-write.'),
});

export type SuperAgentSpaceInput = z.infer<typeof SuperAgentSpaceInputSchema>;

export interface ISuperAgentSpaceTool extends AgentTool<SuperAgentSpaceInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentSpaceTool = createDecorator<ISuperAgentSpaceTool>('superAgentSpaceTool');
