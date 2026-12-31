import type { Scope } from '@moonshot-ai/agent-core-v2';
import { runPromptSubmission } from '@moonshot-ai/agent-core-v2/kap/prompts/promptSubmission';

import { promptSubmissionSchema } from '../protocol/rest-prompt';
import { activateSkillRequestSchema } from '../protocol/rest-skill';
import type { HeldPromptDispatcher } from '../services/worktrees/heldPrompts';
import { kapOperationContext } from './operationContext';
import { runSkillActivation } from './skills';

export function heldPromptDispatcher(core: Scope): HeldPromptDispatcher {
  const context = kapOperationContext(core);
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
      { requestId: held.prompt_id },
    );
  };
}
