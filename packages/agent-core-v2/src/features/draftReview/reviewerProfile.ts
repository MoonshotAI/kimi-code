import { registerAgentProfile } from '#/app/agentProfileCatalog/contribution';
import {
  renderSystemPromptResult,
  TASK_AGENT_ROLE_PREFIX,
} from '#/app/agentProfileCatalog/profile-shared';

import { DRAFT_REVIEWER_ROLE } from './draftReviewPrompt';

const DRAFT_REVIEWER_TOOLS = ['Read', 'Glob', 'Grep'] as const;

const DRAFT_REVIEWER_PROMPT = `${TASK_AGENT_ROLE_PREFIX}\n\n${DRAFT_REVIEWER_ROLE}`;

registerAgentProfile({
  name: 'draft-reviewer',
  description: 'Read-only independent review of a spec or implementation plan before approval.',
  whenToUse:
    'Use this agent to preflight a spec or plan draft: check scope, requirement coverage, investigation evidence, verifiability and risks before the user is asked to approve it.',
  tools: DRAFT_REVIEWER_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(DRAFT_REVIEWER_PROMPT, context, {
      skillActive: false,
      readOnly: true,
    }),
});