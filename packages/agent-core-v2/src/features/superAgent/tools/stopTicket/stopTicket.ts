import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_STOP_TICKET_TOOL_NAME = 'SuperAgentStopTicket' as const;

export const SuperAgentStopTicketInputSchema = z.object({
  ticketId: z.string().min(1).describe('The ticket to stop.'),
  reason: z
    .string()
    .min(1)
    .optional()
    .describe("Why the ticket is being stopped, in the person's own words."),
});

export type SuperAgentStopTicketInput = z.infer<typeof SuperAgentStopTicketInputSchema>;

export interface ISuperAgentStopTicketTool extends AgentTool<SuperAgentStopTicketInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentStopTicketTool = createDecorator<ISuperAgentStopTicketTool>(
  'superAgentStopTicketTool',
);
