import type { ApprovalHandler, ApprovalRequest, ApprovalResponse } from '@moonshot-ai/kimi-code-sdk';

import { adaptApprovalRequest } from './adapter';
import { MAIN_AGENT_ID } from '#/tui/constant/kimi-tui';
import type { ProgramStatusInteractionTracker } from '#/tui/controllers/program-status';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';
import { isToolCallId, type TurnTimeline } from '#/tui/utils/turn-timeline';

import type { ApprovalController } from './controller';

function subagentName(agentId: string, describe: ((agentId: string) => string | undefined) | undefined): string {
  try {
    const description = sanitizeShellOutput(describe?.(agentId) ?? '').replaceAll(/\s+/g, ' ').trim();
    return description === '' ? agentId : description;
  } catch {
    return agentId;
  }
}

export function createApprovalRequestHandler(
  controller: ApprovalController,
  onResponse?: (request: ApprovalRequest, response: ApprovalResponse) => void,
  resolveEnvironment?: () => string | undefined,
  interactionTracker?: ProgramStatusInteractionTracker,
  timeline?: Pick<TurnTimeline, 'approvalRequested'>,
  describeSubagent?: (agentId: string) => string | undefined,
): ApprovalHandler {
  return async (event: ApprovalRequest): Promise<ApprovalResponse> => {
    const agentId = event.agentId ?? MAIN_AGENT_ID;
    if (agentId === MAIN_AGENT_ID && isToolCallId(event.toolCallId)) {
      timeline?.approvalRequested(event.toolCallId, event.toolName);
    }
    const interaction = interactionTracker?.startInteraction({
      agentId: event.agentId,
      kind: 'permission',
    });
    try {
      const data = adaptApprovalRequest(event);
      let environment: string | undefined;
      try {
        environment = resolveEnvironment?.();
      } catch {
        environment = undefined;
      }
      const response = await controller.show({
        ...data,
        ...(environment === undefined ? {} : { environment }),
        ...(agentId === MAIN_AGENT_ID ? {} : { subagent: subagentName(agentId, describeSubagent) }),
      }, event.signal);
      onResponse?.(event, response);
      return response;
    } catch {
      const response: ApprovalResponse = {
        decision: 'cancelled',
        feedback: 'approval handler failed',
      };
      onResponse?.(event, response);
      return response;
    } finally {
      if (interaction !== undefined) interactionTracker?.endInteraction(interaction);
    }
  };
}
