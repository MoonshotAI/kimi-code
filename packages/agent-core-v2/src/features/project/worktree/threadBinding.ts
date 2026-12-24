import type { AgentMeta } from '#/session/sessionMetadata/sessionMetadata';

import { PROJECT_THREAD_WORKTREE_LABEL_KEY } from '../projectTypes';

export function agentsInOwnWorktree(agents: Readonly<Record<string, AgentMeta>> | undefined): ReadonlySet<string> {
  const found = new Set<string>();
  for (const agentId of Object.keys(agents ?? {})) {
    const visited = new Set<string>();
    let current: string | null | undefined = agentId;
    while (typeof current === 'string' && !visited.has(current)) {
      visited.add(current);
      const meta: AgentMeta | undefined = agents?.[current];
      if ((meta?.labels?.[PROJECT_THREAD_WORKTREE_LABEL_KEY] ?? '') !== '') {
        found.add(agentId);
        break;
      }
      current = meta?.parentAgentId;
    }
  }
  return found;
}
