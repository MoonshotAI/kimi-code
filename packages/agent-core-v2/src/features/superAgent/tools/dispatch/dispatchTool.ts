import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import { stageText } from '../shared';
import {
  SUPERAGENT_DISPATCH_TOOL_NAME,
  SuperAgentDispatchInputSchema,
  type ISuperAgentDispatchTool,
  type SuperAgentDispatchToolInput,
} from './dispatch';
import DESCRIPTION from './dispatch.md?raw';

export class SuperAgentDispatchTool implements ISuperAgentDispatchTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_DISPATCH_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentDispatchInputSchema);

  constructor(
    @ISuperAgentService private readonly service: ISuperAgentService,
    @ISessionContext private readonly sessionCtx: ISessionContext,
  ) {}

  resolveExecution(args: SuperAgentDispatchToolInput): ToolExecution {
    return {
      description: `Dispatching superagent ticket "${args.title}"`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        try {
          const result = await this.service.dispatch({
            title: args.title,
            scope: args.scope,
            instruction: args.instruction,
            sessionId: this.sessionCtx.sessionId,
            ...(args.space === undefined ? {} : { space: args.space }),
          });
          if (result.status === 'refused') {
            return {
              isError: true,
              output: `Superagent refused the dispatch: ${result.reason}`,
            };
          }
          return {
            output: `Ticket ${result.ticketId} created (${stageText(result.stage)}). A worker session now owns the work.`,
          };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}
