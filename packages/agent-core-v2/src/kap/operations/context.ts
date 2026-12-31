import type { Scope } from '#/_base/di/scope';

import type { ConversationService } from '../events/conversationService';
import type { SessionWorktreeService } from '../worktrees/sessionWorktreeService';

export interface KapOperationContext {
  readonly core: Scope;
  /**
   * Session worktrees. Without them a session cannot ask for a worktree and a prompt is never
   * held back for one, because nothing would release it.
   */
  readonly worktrees?: SessionWorktreeService;
  /** Conversation feeds; needed by the operations that read or rewrite turns (undo, continue). */
  readonly conversations?: ConversationService;
}
