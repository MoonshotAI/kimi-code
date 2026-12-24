import type { Message } from '#/llm/message';
import type { Pattern } from '#/llm/protocol/pattern';
import type { ModelLegality } from '#/llm/protocol/rules/model';

const stripUnsignedThinking: Pattern<Message> = {
  name: 'stripUnsignedThinking',
  rewrite(items, index) {
    const message = items[index];
    if (message === undefined) return null;
    const content = message.content.filter(
      (part) => part.type !== 'think' || (part.encrypted !== undefined && part.encrypted.length > 0),
    );
    if (content.length === message.content.length) return null;
    if (content.length === 0 && message.role === 'assistant' && message.toolCalls.length === 0) {
      return { consumed: 1, replacement: [] };
    }
    return { consumed: 1, replacement: [{ ...message, content }] };
  },
};

export function openAIResponsesThinkingHistoryPatterns(): readonly Pattern<Message>[] {
  return [stripUnsignedThinking];
}

export const openAIResponsesModelLegality: ModelLegality = {
  sampling: ['temperature', 'topP'],
};
