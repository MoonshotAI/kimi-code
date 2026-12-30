import {
  DEFAULT_AGENT_PROFILE_NAME,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  renderPromptTemplateResult,
  renderSystemPromptResult,
} from '#/app/agentProfileCatalog/profile-shared';
import { TOWER_MAIN_EXECUTION_TOOL_NAMES } from '#/features/tower/tower';

import SUBAGENT_PROMPT from './subagent.md?raw';

export const DEFAULT_SUBAGENT_PROFILE_NAME = 'subagent';

const MAIN_AGENT_ONLY_TOOLS = new Set<string>([
  'Agent',
  'AgentSwarm',
  'AskUserQuestion',
  'ExitPlanMode',
  'CreateGoal',
  'GetGoal',
  'SetGoalBudget',
  'UpdateGoal',
  ...TOWER_MAIN_EXECUTION_TOOL_NAMES,
]);

const AGENT_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'Grep',
  'Glob',
  'Bash',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'CronCreate',
  'CronList',
  'CronDelete',
  'ReadMediaFile',
  'TodoList',
  'Skill',
  'WebSearch',
  'Agent',
  'AgentSwarm',
  'FetchURL',
  'AskUserQuestion',
  'NotifyUser',
  'ExitPlanMode',
  'CreateGoal',
  'GetGoal',
  'SetGoalBudget',
  'UpdateGoal',
  ...TOWER_MAIN_EXECUTION_TOOL_NAMES,
  'mcp__*',
] as const;

export const DEFAULT_SUBAGENT_TOOLS: readonly string[] = AGENT_TOOLS.filter(
  (name) => !MAIN_AGENT_ONLY_TOOLS.has(name),
);

export const DEFAULT_AGENT_PROFILE: AgentProfile = {
  name: DEFAULT_AGENT_PROFILE_NAME,
  description: 'Default agent',
  tools: AGENT_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult('', context, { builtinInstructions: context.builtinInstructions }),
};

export const DEFAULT_SUBAGENT_PROFILE: AgentProfile = {
  name: DEFAULT_SUBAGENT_PROFILE_NAME,
  description: 'Default subagent',
  tools: DEFAULT_SUBAGENT_TOOLS,
  renderSystemPrompt: (context) => renderPromptTemplateResult(SUBAGENT_PROMPT.trim(), context),
};

export const BUILTIN_AGENT_PROFILES: readonly AgentProfile[] = [
  DEFAULT_AGENT_PROFILE,
];
