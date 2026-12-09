import type { ServiceIdentifier } from '#/_base/di/instantiation';
import type { AnyAgentTool } from '#/agent/toolRegistry/toolContribution';

import { ISuperAgentAcceptTool, SUPERAGENT_ACCEPT_TOOL_NAME } from '../tools/accept/accept';
import { ISuperAgentAnswerTool, SUPERAGENT_ANSWER_TOOL_NAME } from '../tools/answer/answer';
import { ISuperAgentDispatchTool, SUPERAGENT_DISPATCH_TOOL_NAME } from '../tools/dispatch/dispatch';
import { ISuperAgentModeExitTool, SUPERAGENT_MODE_EXIT_TOOL_NAME } from '../tools/modeExit/modeExit';
import { ISuperAgentReadTool, SUPERAGENT_READ_TOOL_NAME } from '../tools/read/read';
import {
  ISuperAgentRememberTool,
  SUPERAGENT_REMEMBER_TOOL_NAME,
} from '../tools/remember/remember';
import { ISuperAgentSpaceTool, SUPERAGENT_SPACE_TOOL_NAME } from '../tools/space/space';
import {
  ISuperAgentStopTicketTool,
  SUPERAGENT_STOP_TICKET_TOOL_NAME,
} from '../tools/stopTicket/stopTicket';

export interface SuperAgentModeToolContribution {
  readonly id: ServiceIdentifier<AnyAgentTool>;
  readonly name: string;
}

export const SUPERAGENT_MODE_TOOL_CONTRIBUTIONS: readonly SuperAgentModeToolContribution[] = [
  { id: ISuperAgentDispatchTool, name: SUPERAGENT_DISPATCH_TOOL_NAME },
  { id: ISuperAgentReadTool, name: SUPERAGENT_READ_TOOL_NAME },
  { id: ISuperAgentRememberTool, name: SUPERAGENT_REMEMBER_TOOL_NAME },
  { id: ISuperAgentSpaceTool, name: SUPERAGENT_SPACE_TOOL_NAME },
  { id: ISuperAgentAcceptTool, name: SUPERAGENT_ACCEPT_TOOL_NAME },
  { id: ISuperAgentAnswerTool, name: SUPERAGENT_ANSWER_TOOL_NAME },
  { id: ISuperAgentStopTicketTool, name: SUPERAGENT_STOP_TICKET_TOOL_NAME },
  { id: ISuperAgentModeExitTool, name: SUPERAGENT_MODE_EXIT_TOOL_NAME },
];

export const SUPERAGENT_MODE_TOOL_NAMES: readonly string[] = SUPERAGENT_MODE_TOOL_CONTRIBUTIONS.map(
  (tool) => tool.name,
);

export const SUPERAGENT_MODE_INTERACTION_TOOLS: readonly string[] = ['AskUserQuestion', 'NotifyUser'];

export const SUPERAGENT_MODE_ALLOWED_TOOLS: readonly string[] = [
  ...SUPERAGENT_MODE_TOOL_NAMES,
  ...SUPERAGENT_MODE_INTERACTION_TOOLS,
];

export function superAgentModeDenialReason(name: string): string {
  return `Tool "${name}" is not available in SuperAgent mode; only coordination tools are allowed. Ask the person to exit SuperAgent mode to run it.`;
}
