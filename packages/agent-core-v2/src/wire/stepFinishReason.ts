import type { AssistantMessage } from '@moonshot-ai/core/llm/message';
import type { StepOutcome } from '@moonshot-ai/core/loop/index';

function normalizeStepFinishReason(reason: string): string {
  if (reason === 'tool_calls') return 'tool_use';
  if (reason === 'completed') return 'end_turn';
  if (reason === 'truncated') return 'max_tokens';
  return reason;
}

export function stepFinishReason(outcome: StepOutcome, assistant: AssistantMessage | undefined): string {
  if (outcome.type === 'done' && outcome.cause?.reason === 'steered') return 'interrupted';
  switch (outcome.type) {
    case 'failed':
    case 'blocked':
      return 'error';
    case 'aborted':
      return 'interrupted';
    case 'continue':
    case 'done': {
      const finish = assistant?.attributes?.finish?.finishReason;
      if (finish === 'tool_calls' && assistant?.toolCalls.length === 0) return 'other';
      if (finish !== undefined && finish !== null) return normalizeStepFinishReason(finish);
      return outcome.type === 'continue' ? 'tool_use' : 'end_turn';
    }
  }
}
