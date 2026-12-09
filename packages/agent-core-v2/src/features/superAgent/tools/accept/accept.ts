import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

import {
  MAX_VERDICT_EVIDENCE_ITEMS,
  VERDICT_EVIDENCE_KINDS,
  VERDICT_OUTCOMES,
} from '../../bunny/verdict';

export const SUPERAGENT_ACCEPT_TOOL_NAME = 'SuperAgentAccept' as const;

export const SuperAgentAcceptEvidenceSchema = z.object({
  kind: z.enum(VERDICT_EVIDENCE_KINDS).describe('Evidence kind: file, command, output, url, or other.'),
  ref: z.string().min(1).describe('Referenced file path, command line, or URL.'),
  detail: z.string().min(1).optional().describe('What was observed or verified at that reference.'),
});

export const SuperAgentAcceptInputSchema = z.object({
  ticketId: z.string().min(1).describe('The ticket to accept.'),
  reason: z
    .string()
    .min(1)
    .optional()
    .describe("What was reviewed and accepted, in the person's own words."),
  outcome: z
    .enum(VERDICT_OUTCOMES)
    .optional()
    .describe('Optional review verdict outcome (pass, fail, or partial; defaults to pass).'),
  evidence: z
    .array(SuperAgentAcceptEvidenceSchema)
    .max(MAX_VERDICT_EVIDENCE_ITEMS)
    .optional()
    .describe('Optional structured verification evidence recorded with the accepted verdict.'),
});

export type SuperAgentAcceptInput = z.infer<typeof SuperAgentAcceptInputSchema>;

export interface ISuperAgentAcceptTool extends AgentTool<SuperAgentAcceptInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentAcceptTool = createDecorator<ISuperAgentAcceptTool>('superAgentAcceptTool');
