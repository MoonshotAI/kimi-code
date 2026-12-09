import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import type { SuperAgentReportResult } from '../../engine/ports';
import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import {
  boundAssignmentId,
  boundTicketId,
  stageText,
  SUPERAGENT_NO_TICKET_BINDING,
} from '../shared';
import {
  SUPERAGENT_REPORT_TOOL_NAME,
  SuperAgentReportToolInputSchema,
  type ISuperAgentReportTool,
  type SuperAgentReportToolInput,
} from './report';
import DESCRIPTION from './report.md?raw';

export function describeReport(result: SuperAgentReportResult): string {
  if (!result.accepted) {
    if (result.reason === 'stale-assignment') {
      return `Report for ticket ${result.ticketId} was not accepted: this session no longer holds the ticket's assignment, so nothing was recorded. Read the ticket again before reporting.`;
    }
    return `Report for ticket ${result.ticketId} was not accepted: ${result.reason}.`;
  }
  return `Report recorded for ticket ${result.ticketId}; the ticket is now ${stageText(result.stage)}.`;
}

export class SuperAgentReportTool implements ISuperAgentReportTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_REPORT_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentReportToolInputSchema);

  constructor(
    @ISuperAgentService private readonly service: ISuperAgentService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {}

  resolveExecution(args: SuperAgentReportToolInput): ToolExecution {
    return {
      description: `Reporting ${args.state} on the bound superagent ticket`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        const ticketId = await boundTicketId(this.metadata);
        if (ticketId === undefined) return { isError: true, output: SUPERAGENT_NO_TICKET_BINDING };
        const assignmentId = await boundAssignmentId(this.metadata);
        try {
          const result = await this.service.runtime.engine.reportAssignment(
            ticketId,
            {
              state: args.state,
              summary: args.summary,
              ...(assignmentId === undefined ? {} : { assignmentId }),
              ...(args.question === undefined ? {} : { question: args.question }),
              ...(args.pullRequest === undefined ? {} : { pullRequest: args.pullRequest }),
              ...(args.evidence === undefined ? {} : { evidence: args.evidence }),
            },
            assignmentId,
            this.sessionContext.sessionId,
          );
          if (!result.accepted && result.reason === 'stale-assignment') {
            return { isError: true, output: describeReport(result) };
          }
          return { output: describeReport(result) };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}
