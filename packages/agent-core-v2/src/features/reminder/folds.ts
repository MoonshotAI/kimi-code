import type { Message } from '@moonshot-ai/core/llm/message';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { ReminderFold } from './types';

function originOf(message: Message): PromptOrigin | undefined {
  const contextOrigin = (message as ContextMessage).origin;
  if (contextOrigin !== undefined) return contextOrigin;
  return message.attributes?.origin as PromptOrigin | undefined;
}

export function latestDisclosureFold<D = unknown>(variant: string): ReminderFold<D | undefined> {
  return {
    initial: () => undefined,
    reduce: (state, message) => {
      const origin = originOf(message);
      if (origin?.kind === 'injection' && origin.variant === variant) {
        return origin.disclosure as D | undefined;
      }
      return state;
    },
  };
}
