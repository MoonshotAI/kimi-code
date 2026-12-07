import { registerAgentProfile } from '#/app/agentProfileCatalog/contribution';
import {
  renderSystemPromptResult,
  TASK_AGENT_ROLE_PREFIX,
} from '#/app/agentProfileCatalog/profile-shared';

import { SPEC_VERIFIER_ROLE } from './specVerificationPrompt';

const SPEC_VERIFIER_TOOLS = ['Read', 'Glob', 'Grep', 'Bash'] as const;
const SPEC_VERIFIER_PROMPT = `${TASK_AGENT_ROLE_PREFIX}\n\n${SPEC_VERIFIER_ROLE}`;

registerAgentProfile({
  name: 'spec-verifier',
  description: 'Independent, read-only acceptance verifier for a spec implementation.',
  whenToUse:
    'Use this agent to verify an implemented spec against its frozen requirements and tasks, including running the acceptance commands and checking test integrity.',
  tools: SPEC_VERIFIER_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(SPEC_VERIFIER_PROMPT, context, {
      skillActive: false,
      readOnly: true,
    }),
});