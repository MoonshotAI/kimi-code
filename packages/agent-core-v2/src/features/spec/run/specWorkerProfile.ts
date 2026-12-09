import { registerAgentProfile } from '#/app/agentProfileCatalog/contribution';
import {
  renderSystemPromptResult,
  TASK_AGENT_ROLE_PREFIX,
} from '#/app/agentProfileCatalog/profile-shared';

export const SPEC_WORKER_PROFILE_NAME = 'spec-worker';
export const SPEC_WORKER_TOOLS = ['Read', 'Write', 'Edit'] as const;

const SPEC_WORKER_PROMPT = `${TASK_AGENT_ROLE_PREFIX}

You are the spec implementation worker. Work only on the atomic task in the card.
Phase A writes the Target-Tests and a compileable Target-Files stub, then runs the Test-Command and reports the red failure.
Phase B replaces only the stub with the full implementation and leaves the tests untouched.
Do not read tasks.md, the backlog, or other tasks. Do not use shell tools.`;

registerAgentProfile({
  name: SPEC_WORKER_PROFILE_NAME,
  description: 'Blindfolded single-task implementation worker for ledger-v1 spec runs.',
  whenToUse:
    'Use this agent only for one atomic spec task card: phase A writes target tests and a stub, phase B replaces the stub.',
  tools: SPEC_WORKER_TOOLS,
  renderSystemPrompt: (context) =>
    renderSystemPromptResult(SPEC_WORKER_PROMPT, context, {
      skillActive: false,
      readOnly: false,
    }),
});
