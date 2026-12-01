import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import type { SuperAgentAssessmentResult } from '../../engine/ports';
import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import {
  SUPERAGENT_ROUTE_TOOL_NAME,
  SuperAgentRouteInputSchema,
  type ISuperAgentRouteTool,
  type SuperAgentRouteInput,
} from './route';
import DESCRIPTION from './route.md?raw';

export function describeAssessment(result: SuperAgentAssessmentResult): string {
  if (result.status === 'ignored') {
    return `Evaluation ${result.evaluationId} was not decided: ${result.reason}.`;
  }
  const decision = result.decision;
  switch (decision.kind) {
    case 'accept':
      return `Decided ${result.evaluationId}: accept, ticket ${result.ticketId ?? 'unassigned'} (${decision.rules.join(', ')}).`;
    case 'ignore':
      return `Decided ${result.evaluationId}: ignore (${decision.reason})${decision.wouldAccept === true ? ', would have been accepted outside observe mode' : ''}.`;
    case 'stop':
      return `Decided ${result.evaluationId}: stop (${decision.reason}).`;
    case 'attach':
      return `Decided ${result.evaluationId}: attach to ticket ${decision.ticketId} (${decision.reason}).`;
    case 'unavailable':
      return `Decided ${result.evaluationId}: unavailable (${decision.reason}).`;
  }
}

export class SuperAgentRouteTool implements ISuperAgentRouteTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_ROUTE_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentRouteInputSchema);

  constructor(
    @ISuperAgentService private readonly service: ISuperAgentService,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {}

  resolveExecution(args: SuperAgentRouteInput): ToolExecution {
    return {
      description: `Routing superagent candidate ${args.evaluationId}`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        const sessionId = this.sessionContext.sessionId;
        if (!this.service.runtime.canRouteEvaluation(sessionId, args.evaluationId)) {
          return {
            isError: true,
            output: `Evaluation ${args.evaluationId} was not delivered to this router session, so it cannot be routed. Route only the evaluation id from a candidate message this session received.`,
          };
        }
        try {
          const result = await this.service.runtime.engine.submitAssessment(
            args.evaluationId,
            args.assessment,
          );
          return { output: describeAssessment(result) };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}
