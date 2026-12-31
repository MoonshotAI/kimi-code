import type { KapOperationContext, Scope } from '@moonshot-ai/agent-core-v2';

import { withdrawHeldPrompt } from '../services/worktrees/heldPrompts';
import { skillsForCheckout } from './checkoutSkillPaths';
import { holdSubmissionForWorktree } from './worktreeHold';

export function kapOperationContext(core: Scope): KapOperationContext {
  return {
    core,
    worktree: {
      holdPrompt: (sessionId, promptId, submission, clientKind, stoppedBeforeHold) =>
        holdSubmissionForWorktree(core, sessionId, promptId, submission, clientKind, stoppedBeforeHold),
      withdrawHeldPrompt: (sessionId, promptId) => withdrawHeldPrompt(core, sessionId, promptId),
      skillsForCheckout: (sessionId, skills) => skillsForCheckout(core, sessionId, skills),
    },
  };
}
