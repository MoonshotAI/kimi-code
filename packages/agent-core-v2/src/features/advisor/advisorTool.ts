import { z } from 'zod';

import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolSideEffects,
  type AgentTool,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import { ADVISOR_TOOL_DESCRIPTION, ADVISOR_TOOL_NAME, IAdvisorService } from './advisor';

const AdvisorToolInputSchema = z.object({});

const FAILURE_OUTCOMES = new Set([
  'timed_out',
  'cancelled',
  'context_overflow',
  'model_unavailable',
  'provider_error',
]);

export class AdvisorTool implements AgentTool<Record<string, never>> {
  declare readonly _serviceBrand: undefined;
  readonly name = ADVISOR_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description = ADVISOR_TOOL_DESCRIPTION;
  readonly parameters = toInputJsonSchema(AdvisorToolInputSchema);

  constructor(@IAdvisorService private readonly advisorService: IAdvisorService) {}

  resolveExecution(_args: Record<string, never>): ToolExecution {
    const alias = this.advisorService.currentModelAlias();
    return {
      description: alias === undefined ? 'Consulting advisor' : `Consulting advisor (${alias})`,
      approvalRule: this.name,
      execute: (ctx) => this.execute(ctx),
    };
  }

  private async execute(ctx: ExecutableToolContext): Promise<ExecutableToolResult> {
    const result = await this.advisorService.consult({
      turnId: ctx.turnId,
      toolCallId: ctx.toolCallId,
      signal: ctx.signal,
      steerSignal: ctx.steerSignal,
      onUpdate: ctx.onUpdate,
    });
    ctx.set?.({
      advisor: {
        outcome: result.outcome,
        modelAlias: result.modelAlias,
        durationMs: result.durationMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        omittedMessages: result.omittedMessages,
      },
    });
    const note =
      result.omittedMessages !== undefined && result.omittedMessages > 0
        ? `${result.omittedMessages} earlier message${result.omittedMessages === 1 ? '' : 's'} omitted from advisor context`
        : undefined;
    if (FAILURE_OUTCOMES.has(result.outcome)) {
      return {
        isError: true,
        output: result.text,
        note,
      };
    }
    return {
      output: result.text,
      note,
    };
  }
}
