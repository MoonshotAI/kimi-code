import type { KapOperationContext, Scope } from '@moonshot-ai/agent-core-v2';

import type { ConversationService } from '../services/conversation/conversationService';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';

export function kapOperationContext(
  core: Scope,
  worktrees?: SessionWorktreeService,
  conversations?: ConversationService,
): KapOperationContext {
  return { core, worktrees, conversations };
}
