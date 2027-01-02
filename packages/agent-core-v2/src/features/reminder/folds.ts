import type { Message } from '@moonshot-ai/core/llm/message';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import type { ReminderFold } from './types';

function originOf(message: Message): PromptOrigin | undefined {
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

export function stateReminderVariant(
  injectedAt: number | null,
  history: readonly Message[],
  options: {
    readonly fullRefreshTurns: number;
    readonly dedupMinTurns: number;
    readonly refreshOnEarlyUser?: boolean;
  },
): 'full' | 'sparse' | null {
  if (injectedAt === null) return 'full';
  let assistantTurnsSince = 0;
  for (let i = injectedAt + 1; i < history.length; i++) {
    const message = history[i];
    if (message === undefined) continue;
    if (message.role === 'assistant') {
      assistantTurnsSince += 1;
      continue;
    }
    if (
      message.role === 'user' &&
      originOf(message)?.kind !== 'injection' &&
      (options.refreshOnEarlyUser === true || assistantTurnsSince >= 1)
    ) {
      return 'full';
    }
  }
  if (assistantTurnsSince >= options.fullRefreshTurns) return 'full';
  if (assistantTurnsSince >= options.dedupMinTurns) return 'sparse';
  return null;
}
