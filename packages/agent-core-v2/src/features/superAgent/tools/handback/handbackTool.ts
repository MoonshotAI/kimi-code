import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import { boundAssignmentId, boundTicketId, SUPERAGENT_NO_TICKET_BINDING } from '../shared';
import {
  SUPERAGENT_HANDBACK_TOOL_NAME,
  SuperAgentHandbackInputSchema,
  type ISuperAgentHandbackTool,
  type SuperAgentHandbackInput,
} from './handback';
import DESCRIPTION from './handback.md?raw';

export class SuperAgentHandbackTool implements ISuperAgentHandbackTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_HANDBACK_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentHandbackInputSchema);

  constructor(
    @ISuperAgentService private readonly service: ISuperAgentService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {}

  resolveExecution(args: SuperAgentHandbackInput): ToolExecution {
    return {
      description: 'Handing the bound superagent ticket back',
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        const ticketId = await boundTicketId(this.metadata);
        if (ticketId === undefined) return { isError: true, output: SUPERAGENT_NO_TICKET_BINDING };
        const assignmentId = await boundAssignmentId(this.metadata);
        try {
          const accepted = await this.service.runtime.engine.closeTicket(
            ticketId,
            {
              outcome: 'dropped',
              reason: args.reason,
            },
            assignmentId,
            this.sessionContext.sessionId,
          );
          if (!accepted) {
            return {
              isError: true,
              output: `Ticket ${ticketId} is already ended; the handback was ignored.`,
            };
          }
          return { output: `Ticket ${ticketId} handed back and closed; the thread will hear why.` };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}
