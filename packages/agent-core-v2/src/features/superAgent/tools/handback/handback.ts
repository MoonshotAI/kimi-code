import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_HANDBACK_TOOL_NAME = 'SuperAgentHandback' as const;

export const SuperAgentHandbackInputSchema = z.object({
  reason: z
    .string()
    .min(1)
    .describe(
      'Why this ticket is outside the mandate: what was asked, what the mandate covers, and where the work belongs instead.',
    ),
});

export type SuperAgentHandbackInput = z.infer<typeof SuperAgentHandbackInputSchema>;

export interface ISuperAgentHandbackTool extends AgentTool<SuperAgentHandbackInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentHandbackTool =
  createDecorator<ISuperAgentHandbackTool>('superAgentHandbackTool');
