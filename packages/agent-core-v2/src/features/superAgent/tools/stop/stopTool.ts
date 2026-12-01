import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import {
  SUPERAGENT_STOP_TOOL_NAME,
  SuperAgentStopInputSchema,
  type ISuperAgentStopTool,
  type SuperAgentStopInput,
} from './stop';
import DESCRIPTION from './stop.md?raw';

export class SuperAgentStopTool implements ISuperAgentStopTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_STOP_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentStopInputSchema);

  constructor(
    @ISuperAgentService private readonly service: ISuperAgentService,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {}

  resolveExecution(args: SuperAgentStopInput): ToolExecution {
    return {
      description: `Stopping superagent ticket ${args.ticketId}`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        try {
          const result = await this.service.runtime.stopTicketFromRouter(
            this.sessionContext.sessionId,
            args.ticketId,
            args.reason,
          );
          if (result.status === 'refused') {
            return { isError: true, output: result.detail };
          }
          return { output: `Ticket ${args.ticketId} stopped and its mandate withdrawn.` };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}
