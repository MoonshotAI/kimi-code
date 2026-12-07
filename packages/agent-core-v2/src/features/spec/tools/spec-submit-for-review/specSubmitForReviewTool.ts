import { IAgentSpecRunService } from '#/features/spec/run/specRun';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolSideEffects,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import type { ISpecSubmitForReviewTool } from './spec-submit-for-review';
import {
  SpecSubmitForReviewInputSchema,
  type SpecSubmitForReviewInput,
} from './spec-submit-for-review';
import DESCRIPTION from './spec-submit-for-review.md?raw';

export class SpecSubmitForReviewTool implements ISpecSubmitForReviewTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'SpecSubmitForReview' as const;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(
    SpecSubmitForReviewInputSchema,
  );

  constructor(@IAgentSpecRunService private readonly run: IAgentSpecRunService) {}

  resolveExecution(args: SpecSubmitForReviewInput): ToolExecution {
    return {
      description: 'Submitting spec for independent verification',
      approvalRule: this.name,
      execute: (context) => this.execution(args, context),
    };
  }

  private async execution(
    args: SpecSubmitForReviewInput,
    context: ExecutableToolContext,
  ): Promise<ExecutableToolResult> {
    try {
      const result = await this.run.submitForReview(args.acceptanceReport, context.signal);
      return { isError: !result.ok, output: result.output };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { isError: true, output: `Spec verification failed to run: ${message}` };
    }
  }
}