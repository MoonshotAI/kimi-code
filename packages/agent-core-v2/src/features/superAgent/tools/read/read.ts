import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_READ_TOOL_NAME = 'SuperAgentRead' as const;

export const SuperAgentReadInputSchema = z.object({
  ticketId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'The ticket to read. Omit it to read the ticket bound to this session, or, when none is bound, the policy and the open tickets.',
    ),
});

export type SuperAgentReadInput = z.infer<typeof SuperAgentReadInputSchema>;

export interface ISuperAgentReadTool extends AgentTool<SuperAgentReadInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentReadTool = createDecorator<ISuperAgentReadTool>('superAgentReadTool');
