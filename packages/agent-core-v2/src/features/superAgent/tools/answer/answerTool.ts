import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import {
  SUPERAGENT_ANSWER_TOOL_NAME,
  SuperAgentAnswerInputSchema,
  type ISuperAgentAnswerTool,
  type SuperAgentAnswerInput,
} from './answer';
import DESCRIPTION from './answer.md?raw';

export class SuperAgentAnswerTool implements ISuperAgentAnswerTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_ANSWER_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentAnswerInputSchema);

  constructor(@ISuperAgentService private readonly service: ISuperAgentService) {}

  resolveExecution(args: SuperAgentAnswerInput): ToolExecution {
    return {
      description: `Answering the pending question on ticket ${args.ticketId}`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        try {
          const answered = await this.service.answerAttention(args.ticketId, args.answer);
          if (!answered) {
            return {
              isError: true,
              output: `Ticket ${args.ticketId} has no attention to answer or follow up on, so the message was ignored.`,
            };
          }
          return { output: `Answer delivered to ticket ${args.ticketId}.` };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}
