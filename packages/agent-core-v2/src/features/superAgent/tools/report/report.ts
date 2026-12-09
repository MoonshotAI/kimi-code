import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

import { MAX_VERDICT_EVIDENCE_ITEMS, VERDICT_EVIDENCE_KINDS } from '../../bunny/verdict';

export const SUPERAGENT_REPORT_TOOL_NAME = 'SuperAgentReport' as const;
export const SUPERAGENT_REPORT_STATES = [
  'progress',
  'waiting',
  'ready',
  'blocked',
  'failed',
  'dropped',
] as const;

export const SuperAgentPullRequestRefSchema = z.union([
  z.object({
    number: z.number().int().positive().describe('The pull request number.'),
    repo: z
      .string()
      .min(1)
      .optional()
      .describe('The "owner/name" repository; defaults to the configured source repository.'),
  }),
  z.string().min(1).describe('A GitHub pull request URL or "owner/name#123".'),
]);

export const SuperAgentReportEvidenceSchema = z.object({
  kind: z.enum(VERDICT_EVIDENCE_KINDS).describe('Evidence kind: file, command, output, url, or other.'),
  ref: z.string().min(1).describe('Referenced file path, command line, or URL.'),
  detail: z.string().min(1).optional().describe('What was verified or observed.'),
});

export const SuperAgentReportToolInputSchema = z.object({
  state: z
    .enum(SUPERAGENT_REPORT_STATES)
    .describe(
      'progress keeps the ticket working; waiting ends this turn without ending the ticket; ready completes the ticket unless it names a pull request, in which case the ticket follows that pull request; blocked and failed raise a question that needs one answer; dropped hands the work back.',
    ),
  summary: z
    .string()
    .min(1)
    .describe(
      'What is done and what is left, with the verification you ran. For ready, name the branch and, when one exists, the pull request.',
    ),
  question: z
    .string()
    .min(1)
    .optional()
    .describe(
      'One concrete question a person can answer, required for blocked and failed: the decision or missing fact that stops the work.',
    ),
  pullRequest: SuperAgentPullRequestRefSchema.optional().describe(
    'The pull request a ready report produced, so the ticket can watch it for merge or close even when it was opened from an issue thread.',
  ),
  evidence: z
    .array(SuperAgentReportEvidenceSchema)
    .max(MAX_VERDICT_EVIDENCE_ITEMS)
    .optional()
    .describe('Optional structured verification evidence backing this report.'),
});

export type SuperAgentReportToolInput = z.infer<typeof SuperAgentReportToolInputSchema>;

export interface ISuperAgentReportTool extends AgentTool<SuperAgentReportToolInput> {
  readonly _serviceBrand: undefined;
}

export const ISuperAgentReportTool = createDecorator<ISuperAgentReportTool>('superAgentReportTool');
