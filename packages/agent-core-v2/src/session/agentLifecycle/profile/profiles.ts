import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { installedProgram } from '#/environment/programPath';

import { collectGitContext } from './gitContext';
import { registerAgentProfile } from '#/app/agentProfileCatalog/contribution';
import {
  renderSystemPromptResult,
  SUBAGENT_HANDOFF_ROLE,
  TASK_AGENT_ROLE_PREFIX,
} from '#/app/agentProfileCatalog/profile-shared';
import { TOWER_MAIN_EXECUTION_TOOL_NAMES } from '#/features/tower/tower';

import EXPLORE_ROLE from './explore-overlay.md?raw';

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

export const CODER_TOOLS: readonly string[] = AGENT_TOOLS.filter(
  (name) => !MAIN_AGENT_ONLY_TOOLS.has(name),
);

const EXPLORE_TOOLS = [
  'NotifyUser',
  'Bash',
  'Read',
  'ReadMediaFile',
  'Glob',
  'Grep',
  'WebSearch',
  'FetchURL',
] as const;

registerAgentProfile({
  name: 'agent',
  description: 'Default agent',
  tools: AGENT_TOOLS,
  subagents: ['coder', 'explore', 'plan'],
  renderSystemPrompt: (context) =>
    renderSystemPromptResult('', context, { builtinInstructions: context.builtinInstructions }),
});

registerAgentProfile({
  name: 'coder',
  description:
    'General software engineering agent — the only subagent type with file-editing tools; use it for any delegated task that must modify code.',
  whenToUse:
    'Use this agent for non-trivial software engineering work that may require reading files, editing code, running commands, and returning a compact but technically complete summary to the parent agent.',
  tools: CODER_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(SUBAGENT_HANDOFF_ROLE, context),
});

registerAgentProfile({
  name: 'explore',
  description: 'Fast codebase exploration with prompt-enforced read-only behavior.',
  whenToUse:
    'Fast agent specialized for exploring codebases: it finds files by patterns (e.g. "src/**/*.yaml"), searches code for keywords (e.g. "database connection"), and answers questions about the codebase (e.g. "how does the auth module work?"). When calling this agent, specify the desired thoroughness level: "quick" for basic searches, "medium" for moderate exploration, or "thorough" for comprehensive analysis across multiple locations and naming conventions.',
  tools: EXPLORE_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(`${TASK_AGENT_ROLE_PREFIX}\n\n${EXPLORE_ROLE.trim()}`, context, { readOnly: true }),
  promptPrefix: async ({ cwd, process, environmentId, log }) => {
    try {
      const git = environmentId === LOCAL_ENVIRONMENT_ID ? installedProgram('git') : 'git';
      if (git === undefined) return '';
      return await collectGitContext(process, cwd, log, git);
    } catch {
      return '';
    }
  },
});
