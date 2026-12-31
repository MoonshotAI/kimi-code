import type { Scope } from '#/_base/di/scope';
import type { ClientKind } from '#/app/clientKind/clientKind';
import type { Project } from '#/app/project/project';

import type { ConversationService } from '../events/conversationService';
import type { PromptItem, PromptSubmission } from '../protocol/rest-prompt';
import type { DeleteSessionWorktreeOutcome } from '../protocol/rest-worktree';
import type { WorktreeSetupRequest } from '../protocol/worktree';
import type { SessionWorktreeFacts } from '../sessions/sessionWire';

export interface KapWorktreeHooks {
  holdPrompt(
    sessionId: string,
    promptId: string,
    submission: PromptSubmission,
    clientKind: ClientKind | undefined,
    stoppedBeforeHold: () => boolean,
  ): Promise<PromptItem | undefined>;
  withdrawHeldPrompt(sessionId: string, promptId: string): Promise<boolean>;
  skillsForCheckout<T extends { readonly name: string; readonly path?: string }>(
    sessionId: string,
    skills: readonly T[] | undefined,
  ): Promise<T[] | undefined>;
}

export interface KapPlannedSessionWorktree {
  readonly workspaceId: string;
  withMetadata(custom: Record<string, unknown>): Record<string, unknown>;
  start(sessionId: string): void;
}

export interface KapSessionWorktreeHooks extends SessionWorktreeFacts {
  planCreate?(
    workspace: Pick<Project, 'id' | 'root' | 'name'>,
    request: WorktreeSetupRequest,
  ): Promise<KapPlannedSessionWorktree>;
  /** Rejects when the session cannot be forked yet, e.g. while its worktree is still being set up. */
  assertForkable?(sessionId: string): Promise<void>;
  /** For a fork that inherited a held prompt: how to rewrite its metadata without it. Otherwise undefined. */
  dropInheritedHold?(
    forkedCustom: Record<string, unknown> | undefined,
  ): ((current: Record<string, unknown> | undefined) => Record<string, unknown>) | undefined;
  stopSetup?(sessionId: string): Promise<void>;
  removeAfterSessionDeletion?(
    directory: string,
    deleteBranch: boolean,
  ): Promise<DeleteSessionWorktreeOutcome | undefined>;
}

export interface KapOperationContext {
  readonly core: Scope;
  readonly worktree?: KapWorktreeHooks;
  readonly sessionWorktrees?: KapSessionWorktreeHooks;
  /** Conversation feeds; needed by the operations that read or rewrite turns (undo, continue). */
  readonly conversations?: ConversationService;
}
