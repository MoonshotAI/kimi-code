import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_REMEMBER_TOOL_NAME = 'SuperAgentRemember' as const;

export const SuperAgentRememberInputSchema = z.object({
  kind: z
    .enum(['constraint', 'correction', 'open_question'])
    .describe('What this entry records for the workers.'),
  text: z
    .string()
    .min(1)
    .max(500)
    .describe('The constraint or correction in the user own words, at most 500 characters.'),
  scope: z
    .enum(['global', 'ticket', 'thread', 'space'])
    .default('global')
    .describe('global applies to every ticket; ticket, thread and space need their id.'),
  ticketId: z.string().min(1).optional().describe('The ticket for scope ticket.'),
  threadKey: z.string().min(1).optional().describe('The thread for scope thread.'),
  spaceId: z.string().min(1).optional().describe('The space for scope space.'),
  replaces: z
    .string()
    .min(1)
    .optional()
    .describe('The id of the entry this one supersedes.'),
  expiresAt: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Unix time in milliseconds after which the entry stops applying.'),
});

export type SuperAgentRememberInput = z.infer<typeof SuperAgentRememberInputSchema>;

export interface ISuperAgentRememberTool extends AgentTool<SuperAgentRememberInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentRememberTool = createDecorator<ISuperAgentRememberTool>(
  'superAgentRememberTool',
);
