import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_ANSWER_TOOL_NAME = 'SuperAgentAnswer' as const;

export const SuperAgentAnswerInputSchema = z.object({
  ticketId: z.string().min(1).describe('The ticket whose pending question you are answering.'),
  answer: z.string().min(1).describe("The answer, in the person's own words."),
});

export type SuperAgentAnswerInput = z.infer<typeof SuperAgentAnswerInputSchema>;

export interface ISuperAgentAnswerTool extends AgentTool<SuperAgentAnswerInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentAnswerTool = createDecorator<ISuperAgentAnswerTool>('superAgentAnswerTool');
