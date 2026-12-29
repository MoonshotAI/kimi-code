import type { AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  renderSystemPromptResult,
  SUBAGENT_HANDOFF_ROLE,
} from '#/app/agentProfileCatalog/profile-shared';
import { isToolActive } from '#/agent/toolPolicy/evaluate';
import { DEFAULT_SUBAGENT_TOOLS } from '#/session/agentLifecycle/profile/profiles';
import { isMcpToolName } from '#/tool/toolContract';

import { TOWER_WORKER_EXECUTION_TOOL_NAMES, TOWER_WORKER_PROFILE } from './tower';
import TOWER_WORKER_ROLE_OVERLAY from './tower-worker-overlay.md?raw';

const TOWER_WORKER_TOOLS: readonly string[] = [
  ...DEFAULT_SUBAGENT_TOOLS.filter((name) => name !== 'NotifyUser' && name !== 'mcp__*'),
  ...TOWER_WORKER_EXECUTION_TOOL_NAMES,
  'mcp__*',
];

const TOWER_WORKER_ROLE = `${SUBAGENT_HANDOFF_ROLE}\n\n${TOWER_WORKER_ROLE_OVERLAY.trim()}`;

export const TOWER_WORKER_PROFILE_DEF: AgentProfile = {
  name: TOWER_WORKER_PROFILE,
  description:
    'Tower worker/reviewer agent — executes one tower mission in its own git worktree (or reviews one branch), coordinating through the TowerExec sandbox API. Spawned via tower.spawn.',
  whenToUse:
    'Use this agent for non-trivial software engineering work that may require reading files, editing code, running commands, and returning a compact but technically complete summary to the parent agent.',
  tools: TOWER_WORKER_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(TOWER_WORKER_ROLE, context),
};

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
