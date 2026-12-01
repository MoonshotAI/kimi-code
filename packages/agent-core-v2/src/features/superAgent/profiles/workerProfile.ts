import {
  normalizeAgentProfile,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import { renderSystemPromptResult } from '#/app/agentProfileCatalog/profile-shared';

import { SUPERAGENT_WORKER_PROFILE_NAME } from '../execution/sessionHost';
import TEAM_COMMUNICATION from '../prompts/team/communication.md?raw';
import TEAM_DELIVERY from '../prompts/team/delivery.md?raw';
import TEAM_SCOPE from '../prompts/team/scope.md?raw';
import WORKER_PROMPT from '../prompts/worker.md?raw';
import { SUPERAGENT_HANDBACK_TOOL_NAME } from '../tools/handback/handback';
import { SUPERAGENT_READ_TOOL_NAME } from '../tools/read/read';
import { SUPERAGENT_REPLY_TOOL_NAME } from '../tools/reply/reply';
import { SUPERAGENT_REPORT_TOOL_NAME } from '../tools/report/report';

export const SUPERAGENT_WORKER_TOOLS = [
  'Bash',
  'Edit',
  'FetchURL',
  'Glob',
  'Grep',
  'Read',
  'RepoMap',
  'run_code',
  'lsp',
  'Skill',
  'SnapshotList',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'TodoList',
  'WaitFor',
  'WebSearch',
  'Write',
  'mcp__*',
  SUPERAGENT_REPORT_TOOL_NAME,
  SUPERAGENT_REPLY_TOOL_NAME,
  SUPERAGENT_HANDBACK_TOOL_NAME,
  SUPERAGENT_READ_TOOL_NAME,
] as const;

export const SUPERAGENT_WORKER_EXCLUDED_TOOLS = [
  'AskUserQuestion',
  'ExitPlanMode',
  'ExitSpecMode',
  'Agent',
  'AgentSwarm',
  'NotifyUser',
  'CreateGoal',
  'GetGoal',
  'SetGoalBudget',
  'UpdateGoal',
  'CronCreate',
  'CronDelete',
  'CronList',
  'TowerInit',
  'TowerPlan',
  'TowerSpawn',
  'TowerMerge',
  'TowerRebase',
  'TowerTeardown',
  'TowerSend',
  'TowerInbox',
  'TowerFinding',
  'TowerReview',
  'TowerMission',
  'TowerStatus',
] as const;

const WORKER_ROLE = [
  WORKER_PROMPT.trim(),
  TEAM_SCOPE.trim(),
  TEAM_COMMUNICATION.trim(),
  TEAM_DELIVERY.trim(),
].join('\n\n');

export const WORKER_PROFILE: AgentProfile = normalizeAgentProfile({
  name: SUPERAGENT_WORKER_PROFILE_NAME,
  description:
    'Superagent worker — executes one ticket inside its own git worktree under an immutable mandate, and coordinates only through the SuperAgent* tools. Owned by the superagent feature; the superagent starts it for one ticket and is never spawned as a subagent.',
  tools: SUPERAGENT_WORKER_TOOLS,
  disallowedTools: SUPERAGENT_WORKER_EXCLUDED_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(WORKER_ROLE, context, { skillActive: true }),
});
