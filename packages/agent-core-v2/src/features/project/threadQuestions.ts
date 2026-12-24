import type { ApprovalRequest } from '#/features/interaction/approval';
import type { QuestionRequest } from '#/features/interaction/question';
import { interactions } from '#/human/interaction/facade';
import { INTERACTION_TAG_SESSION_ID, type Interaction } from '#/human/interaction/interaction';

/** Questions and approvals of a session that nobody has answered yet, oldest first. */
export function openQuestions(sessionId: string): readonly Interaction[] {
  return interactions
    .findAll({ resolved: false, tags: { [INTERACTION_TAG_SESSION_ID]: sessionId } })
    .filter((item) => item.kind === 'question' || item.kind === 'approval');
}

export function questionNote(interaction: Interaction): string {
  if (interaction.kind === 'question') {
    const payload = interaction.payload as QuestionRequest | undefined;
    const first = payload?.questions?.[0]?.question?.trim();
    return first && first.length > 0 ? first : 'Waiting for answer';
  }
  const payload = interaction.payload as ApprovalRequest | undefined;
  const action = payload?.action?.trim() ?? payload?.toolName?.trim();
  return action && action.length > 0 ? action : 'Waiting for approval';
}
