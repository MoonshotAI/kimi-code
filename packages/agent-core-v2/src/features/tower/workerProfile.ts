import {
  normalizeAgentProfile,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  renderSystemPromptResult,
  skillActiveFor,
  TASK_AGENT_ROLE_PREFIX,
} from '#/app/agentProfileCatalog/profile-shared';
import { isToolActive } from '#/agent/toolPolicy/evaluate';
import { isMcpToolName } from '#/tool/toolContract';

import { TOWER_WORKER_EXECUTION_TOOL_NAMES, TOWER_WORKER_PROFILE } from './tower';
import TOWER_WORKER_ROLE_OVERLAY from './tower-worker-overlay.md?raw';

const TOWER_WORKER_TOOLS = [
  'Bash',
  ...TOWER_WORKER_EXECUTION_TOOL_NAMES,
  'CronCreate',
  'CronDelete',
  'CronList',
  'Edit',
  'Glob',
  'Grep',
  'Read',
  'ReadMediaFile',
  'Skill',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'TodoList',
  'WebSearch',
  'FetchURL',
  'Write',
  'mcp__*',
] as const;

const CODER_ROLE =
  `${TASK_AGENT_ROLE_PREFIX}\n\n` +
  'Your final message is the entire handoff. ' +
  'Make it technically complete: what you changed and why, the path of every file you touched, ' +
  'how you verified the change (tests or commands run, with results), and anything left undone ' +
  'or worth follow-up. If you are stopped before finishing, the parent receives only what ' +
  'you have written so far, so keep the handoff current.';

const TOWER_WORKER_ROLE = `${CODER_ROLE}\n\n${TOWER_WORKER_ROLE_OVERLAY.trim()}`;

export const TOWER_WORKER_PROFILE_DEF: AgentProfile = normalizeAgentProfile({
  name: TOWER_WORKER_PROFILE,
  description:
    'Tower worker/reviewer agent — executes one tower mission in its own git worktree (or reviews one branch), coordinating through the TowerExec sandbox API. Spawned via tower.spawn.',
  whenToUse:
    'Use this agent for non-trivial software engineering work that may require reading files, editing code, running commands, and returning a compact but technically complete summary to the parent agent.',
  tools: TOWER_WORKER_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(TOWER_WORKER_ROLE, context, {
      skillActive: skillActiveFor(TOWER_WORKER_TOOLS),
    }),
});

export interface TowerWorkerToolPolicy {
  readonly activeToolNames?: readonly string[];
  readonly disallowedTools?: readonly string[];
}

export function intersectTowerWorkerToolPolicy(
  parent: TowerWorkerToolPolicy,
  worker: TowerWorkerToolPolicy,
): { readonly activeToolNames: readonly string[] | undefined; readonly disallowedTools: readonly string[] } {
  const disallowedTools = [
    ...new Set([...(worker.disallowedTools ?? []), ...(parent.disallowedTools ?? [])]),
  ];
  if (parent.activeToolNames === undefined) {
    return { activeToolNames: worker.activeToolNames, disallowedTools };
  }
  const protocolTools = new Set<string>(TOWER_WORKER_EXECUTION_TOOL_NAMES);
  const activeToolNames: string[] = [];
  const seen = new Set<string>();
  const push = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    activeToolNames.push(name);
  };
  for (const name of worker.activeToolNames ?? []) {
    if (isMcpToolName(name)) continue;
    if (protocolTools.has(name) || isToolActive({ tools: parent.activeToolNames }, name, 'builtin')) {
      push(name);
    }
  }
  for (const pattern of parent.activeToolNames) {
    if (isMcpToolName(pattern)) push(pattern);
  }
  return { activeToolNames, disallowedTools };
}
