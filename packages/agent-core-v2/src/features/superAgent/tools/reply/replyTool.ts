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
  SUPERAGENT_REPLY_TOOL_NAME,
  SuperAgentReplyInputSchema,
  type ISuperAgentReplyTool,
  type SuperAgentReplyInput,
} from './reply';
import DESCRIPTION from './reply.md?raw';

export class SuperAgentReplyTool implements ISuperAgentReplyTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_REPLY_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentReplyInputSchema);

  constructor(
    @ISuperAgentService private readonly service: ISuperAgentService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {}

  resolveExecution(args: SuperAgentReplyInput): ToolExecution {
    return {
      description: `Replying ${args.purpose} on the bound superagent ticket`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        const ticketId = await boundTicketId(this.metadata);
        if (ticketId === undefined) return { isError: true, output: SUPERAGENT_NO_TICKET_BINDING };
        const assignmentId = await boundAssignmentId(this.metadata);
        try {
          const accepted = await this.service.runtime.engine.replyTicket(
            ticketId,
            args.text,
            args.purpose,
            assignmentId,
            this.sessionContext.sessionId,
          );
          if (!accepted) {
            return {
              isError: true,
              output: `Reply for ticket ${ticketId} was not queued: the ticket is ended or has no thread.`,
            };
          }
          return { output: `Reply queued for ticket ${ticketId} (${args.purpose}).` };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}
