import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SUPERAGENT_ROUTE_TOOL_NAME = 'SuperAgentRoute' as const;

export const SuperAgentRouteDirectionSchema = z.object({
  implementationRequested: z
    .boolean()
    .describe('Whether the message asks for implementation work rather than a question or a note.'),
  targetBasis: z
    .enum(['specified', 'existing-standard', 'undetermined'])
    .describe(
      'Where the target of the change comes from: specified by the message, an existing standard in the repository, or undetermined.',
    ),
  requiresDesignDecision: z
    .boolean()
    .describe('Whether the work needs a design decision a person must make first.'),
  evidence: z.string().min(1).describe('The message text that supports this direction judgement.'),
});

export const SuperAgentRouteRuleAssessmentSchema = z.object({
  ruleId: z.string().min(1).describe('The id of an enabled policy rule, exactly as listed.'),
  matched: z.boolean().describe('Whether this rule matches the candidate.'),
  reason: z.string().min(1).describe('Why the rule matched or did not match.'),
});

export const SuperAgentRouteAssessmentSchema = z.object({
  decision: z
    .enum(['accept', 'ignore', 'unavailable', 'attach'])
    .describe(
      'accept takes the work; attach sends the message to the ticket it names; ignore declines it; unavailable means the candidate could not be read.',
    ),
  ruleAssessments: z
    .array(SuperAgentRouteRuleAssessmentSchema)
    .describe(
      'Exactly one assessment for every enabled rule, with no extra rule ids; empty only for a follow-up the executor already owns.',
    ),
  direction: SuperAgentRouteDirectionSchema.optional().describe(
    'Required when the decision is accept.',
  ),
  title: z
    .string()
    .min(1)
    .optional()
    .describe('A short ticket title; required when the decision is accept.'),
  scope: z
    .string()
    .min(1)
    .optional()
    .describe('The mandate scope the ticket would run under; required when the decision is accept.'),
  reason: z.string().min(1).describe('One sentence explaining the decision.'),
  intentEvidence: z
    .string()
    .optional()
    .describe('The message text that proves the sender wants the work done; required for accept.'),
  ticketId: z
    .string()
    .min(1)
    .optional()
    .describe('The existing ticket the message names; required when the decision is attach.'),
});

export const SuperAgentRouteInputSchema = z.object({
  evaluationId: z
    .string()
    .min(1)
    .describe('The evaluation id from the candidate message; do not invent one.'),
  assessment: SuperAgentRouteAssessmentSchema,
});

export type SuperAgentRouteInput = z.infer<typeof SuperAgentRouteInputSchema>;

export interface ISuperAgentRouteTool extends AgentTool<SuperAgentRouteInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentRouteTool = createDecorator<ISuperAgentRouteTool>('superAgentRouteTool');
