import type { Scope } from '#/_base/di/scope';
import type { ClientKind } from '#/app/clientKind/clientKind';

import type { PromptItem, PromptSubmission } from '../protocol/rest-prompt';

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

export interface KapOperationContext {
  readonly core: Scope;
  readonly worktree?: KapWorktreeHooks;
}
