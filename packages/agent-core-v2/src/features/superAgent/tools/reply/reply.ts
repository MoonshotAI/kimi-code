import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_REPLY_TOOL_NAME = 'SuperAgentReply' as const;
export const SUPERAGENT_REPLY_PURPOSES = ['acknowledgement', 'answer', 'result'] as const;

export const SuperAgentReplyInputSchema = z.object({
  text: z
    .string()
    .min(1)
    .describe(
      'The message that goes back to the person on the ticket thread; plain text, no ticket ids.',
    ),
  purpose: z
    .enum(SUPERAGENT_REPLY_PURPOSES)
    .describe(
      'acknowledgement confirms receipt without promising a result; answer answers something the person asked; result delivers the outcome the person can use.',
    ),
});

export type SuperAgentReplyInput = z.infer<typeof SuperAgentReplyInputSchema>;

export interface ISuperAgentReplyTool extends AgentTool<SuperAgentReplyInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentReplyTool = createDecorator<ISuperAgentReplyTool>('superAgentReplyTool');
