import type { SessionWorktreeFacts } from '../sessions/sessionWire';
import type { SessionWorktreeService } from './sessionWorktreeService';
import { sessionWorktreeWire } from './sessionWorktreeState';

/** What a session's wire form needs from worktrees: the stored state, refreshed when a service is running. */
export function sessionWorktreeFacts(
  worktrees: Pick<SessionWorktreeService, 'refreshFacts'> | undefined,
): SessionWorktreeFacts {
  return {
    wire: sessionWorktreeWire,
    refreshFacts: async (sessions) => {
      await worktrees?.refreshFacts(sessions);
    },
  };
}
