import {
  normalizeAgentProfile,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import { renderSystemPromptResult } from '#/app/agentProfileCatalog/profile-shared';

import { SUPERAGENT_ROUTER_PROFILE_NAME } from '../execution/sessionHost';
import ROUTER_PROMPT from '../prompts/router.md?raw';
import TEAM_COMMUNICATION from '../prompts/team/communication.md?raw';
import TEAM_SCOPE from '../prompts/team/scope.md?raw';
import { SUPERAGENT_READ_TOOL_NAME } from '../tools/read/read';
import { SUPERAGENT_ROUTE_TOOL_NAME } from '../tools/route/route';
import { SUPERAGENT_STOP_TOOL_NAME } from '../tools/stop/stop';

export const SUPERAGENT_ROUTER_TOOLS = [
  SUPERAGENT_ROUTE_TOOL_NAME,
  SUPERAGENT_STOP_TOOL_NAME,
  SUPERAGENT_READ_TOOL_NAME,
  'TaskList',
  'NotifyUser',
] as const;

const ROUTER_ROLE = [ROUTER_PROMPT.trim(), TEAM_SCOPE.trim(), TEAM_COMMUNICATION.trim()].join(
  '\n\n',
);

export const ROUTER_PROFILE: AgentProfile = normalizeAgentProfile({
  name: SUPERAGENT_ROUTER_PROFILE_NAME,
  description:
    'Superagent router — decides from a candidate message whether the superagent takes the work. Owned by the superagent feature; it is the main agent of its own session and is never spawned as a subagent.',
  tools: SUPERAGENT_ROUTER_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(ROUTER_ROLE, context, {
      skillActive: false,
      readOnly: true,
    }),
});
