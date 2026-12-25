import {
  normalizeAgentProfile,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  renderSystemPromptResult,
  skillActiveFor,
} from '#/app/agentProfileCatalog/profile-shared';

import { PROJECT_THREAD_PROFILE } from './projectTypes';
import { THREAD_PROJECT_TOOL_NAMES } from './threadToolNames';

export const PROJECT_THREAD_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'Grep',
  'Glob',
  'Bash',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'WaitFor',
  'ReadMediaFile',
  'Skill',
  'WebSearch',
  'FetchURL',
  'AskUserQuestion',
  'NotifyUser',
  'Agent',
  'mcp__*',
  ...THREAD_PROJECT_TOOL_NAMES,
];

const PROJECT_THREAD_ROLE = [
  'You are a dedicated Project Thread Worker operating inside a Tower Project, which spreads work over several threads.',
  'Work autonomously and thoroughly on the assigned thread objective. You may use workspace tools, MCP tools, the built-in browser (when enabled), and delegate bounded helper subtasks via Agent.',
  'Write durable deliverables to the project\'s outputs folder and save durable cross-thread insights to its memory folder when appropriate. Your project context gives both folders by their full paths.',
  'Use TurnProgress to show the user the steps of a turn: a few short plain phrases, as its description says. Use WrapUp when finishing a turn.',
  'Use SendMessage(to="coordinator", ...) to report meaningful results or blockers back to the Coordinator. The Coordinator is the only agent you can write to.',
  'The user may also message you directly in this thread at any time; prioritize user instructions immediately.',
].join('\n');

export const PROJECT_THREAD_PROFILE_DEF: AgentProfile = normalizeAgentProfile({
  name: PROJECT_THREAD_PROFILE,
  description: 'Dedicated Project Thread worker with full execution, MCP, built-in browser, and 1-level subagent capabilities.',
  tools: PROJECT_THREAD_TOOLS,
  subagents: ['coder', 'explore'],
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(PROJECT_THREAD_ROLE, context, {
      skillActive: skillActiveFor(PROJECT_THREAD_TOOLS),
    }),
});
