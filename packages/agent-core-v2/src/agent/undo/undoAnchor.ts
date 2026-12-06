import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { TurnTrigger } from '@moonshot-ai/core/loop/contract/inbox';
import type { PromptOrigin } from '#/agent/contextMemory/types';

export interface TurnPromptAnchorInput {
  readonly origin?: PromptOrigin;
  readonly trigger?: TurnTrigger;
  readonly input?: readonly ContentPart[];
  readonly promptId?: string;
}

export function isValidUndoCount(count: number): boolean {
  return Number.isSafeInteger(count) && count > 0;
}

export function isUndoAnchorOrigin(origin: PromptOrigin | undefined): boolean {
  if (origin === undefined || origin.kind === 'user') return true;
  return (
    (origin.kind === 'skill_activation' || origin.kind === 'plugin_command') &&
    origin.trigger === 'user-slash'
  );
}

export function isUndoAnchorTurnPrompt(prompt: TurnPromptAnchorInput): boolean {
  if (prompt.trigger === 'continue') return false;
  if (prompt.trigger === undefined && prompt.promptId === undefined && prompt.input?.length === 0) {
    return false;
  }
  return isUndoAnchorOrigin(prompt.origin);
}
