import type {
  KapOperationContext,
  KapSessionWorktreeHooks,
  Scope,
} from '@moonshot-ai/agent-core-v2';
import type { SessionWorktreeFacts } from '@moonshot-ai/agent-core-v2/kap/sessions/sessionWire';

import { withdrawHeldPrompt } from '../services/worktrees/heldPrompts';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';
import {
  sessionWorktreeWire,
  storedSessionWorktree,
  withoutHeldPrompt,
  withStoredSessionWorktree,
} from '../services/worktrees/sessionWorktreeState';
import { stateInvalid } from '../services/worktrees/worktreeError';
import type { ConversationService } from '../services/conversation/conversationService';
import { skillsForCheckout } from './checkoutSkillPaths';
import { holdSubmissionForWorktree } from './worktreeHold';

export function kapOperationContext(
  core: Scope,
  worktrees?: SessionWorktreeService,
  conversations?: ConversationService,
): KapOperationContext {
  return {
    core,
    worktree: {
      holdPrompt: (sessionId, promptId, submission, clientKind, stoppedBeforeHold) =>
        holdSubmissionForWorktree(core, sessionId, promptId, submission, clientKind, stoppedBeforeHold),
      withdrawHeldPrompt: (sessionId, promptId) => withdrawHeldPrompt(core, sessionId, promptId),
      skillsForCheckout: (sessionId, skills) => skillsForCheckout(core, sessionId, skills),
    },
    sessionWorktrees: worktrees === undefined ? undefined : sessionWorktreeHooks(worktrees),
    conversations,
  };
}

export function sessionWorktreeFacts(worktrees: Pick<SessionWorktreeService, 'refreshFacts'>): SessionWorktreeFacts {
  return {
    wire: sessionWorktreeWire,
    refreshFacts: (sessions) => worktrees.refreshFacts(sessions),
  };
}

function sessionWorktreeHooks(worktrees: SessionWorktreeService): KapSessionWorktreeHooks {
  return {
    ...sessionWorktreeFacts(worktrees),
    planCreate: async (workspace, request) => {
      const planned = await worktrees.planCreate(workspace, request);
      return {
        workspaceId: planned.workspaceId,
        withMetadata: (custom) => withStoredSessionWorktree(custom, planned.stored),
        start: (sessionId) => worktrees.start(sessionId, planned),
      };
    },
    assertForkable: async (sessionId) => {
      if ((await worktrees.read(sessionId))?.setup.status === 'running') {
        throw stateInvalid('wait for worktree setup to finish before forking this session');
      }
    },
    dropInheritedHold: (forkedCustom) => {
      const inherited = storedSessionWorktree(forkedCustom);
      if (inherited?.held_prompt === undefined) return undefined;
      return (current) => withStoredSessionWorktree(current, withoutHeldPrompt(inherited));
    },
    stopSetup: (sessionId) => worktrees.stopSetup(sessionId),
    removeAfterSessionDeletion: (directory, deleteBranch) =>
      worktrees.inventory.removeAfterSessionDeletion(directory, deleteBranch),
  };
}
