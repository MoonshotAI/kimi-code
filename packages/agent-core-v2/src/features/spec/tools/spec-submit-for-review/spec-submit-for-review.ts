import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SpecSubmitForReviewInputSchema = z
  .object({
    acceptanceReport: z
      .string()
      .min(1)
      .describe(
        'Your acceptance report. Cover every task id from tasks.md; for each, state the command or steps you ran, the actual result and the evidence (output, exit code, file:line or artifact). This is a claim set, not proof: the independent verifier will re-check it.',
      ),
  })
  .strict();

export type SpecSubmitForReviewInput = z.infer<typeof SpecSubmitForReviewInputSchema>;

export interface ISpecSubmitForReviewTool extends AgentTool<SpecSubmitForReviewInput> {
  readonly _serviceBrand: undefined;
}

export const ISpecSubmitForReviewTool = createDecorator<ISpecSubmitForReviewTool>(
  'specSubmitForReviewTool',
);