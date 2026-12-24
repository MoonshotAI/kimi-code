import type { Scope } from '#/_base/di/scope';
import type { ClientKind } from '#/app/clientKind/clientKind';
import type { Project } from '#/app/project/project';

import type { PromptItem, PromptSubmission } from '../protocol/rest-prompt';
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
}

export interface KapOperationContext {
  readonly core: Scope;
  readonly worktree?: KapWorktreeHooks;
  readonly sessionWorktrees?: KapSessionWorktreeHooks;
}
