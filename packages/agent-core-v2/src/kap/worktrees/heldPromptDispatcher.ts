import type { Scope } from '#/_base/di/scope';

import { runSkillActivation } from '../operations/skills';
import { runPromptSubmission } from '../prompts/promptSubmission';
import { promptSubmissionSchema } from '../protocol/rest-prompt';
import { activateSkillRequestSchema } from '../protocol/rest-skill';
import type { HeldPromptDispatcher } from './heldPrompts';

/**
 * Sends what a session held back while its worktree was being set up: the
 * prompt or the skill activation, under the prompt id it was accepted with.
 */
export function heldPromptDispatcher(core: Scope): HeldPromptDispatcher {
  const context = { core };
  return async (sessionId, held, request) => {
    if (request.route === 'prompts') {
      await runPromptSubmission(
        context,
        sessionId,
        promptSubmissionSchema.parse(request.body),
        held.prompt_id,
        false,
        undefined,
        request.client_kind,
      );
      return;
    }
    await runSkillActivation(
      core,
      sessionId,
      request.skill_id,
      activateSkillRequestSchema.parse(request.body),
      held.prompt_id,
    );
  };
}
