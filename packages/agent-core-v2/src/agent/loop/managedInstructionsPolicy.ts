import type { Message } from '@moonshot-ai/core/llm/message';
import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import { withManagedInstructions } from '#/app/managedPolicy/managedPolicy';
import { pendingManagedInstructionsReminder } from '#/features/managedInstructions/managedInstructionsReminder';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';

export function createManagedInstructionsResolver(
  recorded: () => string,
  current: () => string,
  estimateMessage: (message: Message) => number,
): LlmResolver {
  return {
    id: 'managed-instructions',
    resolve: async (request) => {
      const instructions = recorded();
      return withPendingReminder(
        withRecordedInstructions(request, instructions),
        instructions,
        current(),
        estimateMessage,
      );
    },
  };
}

function withRecordedInstructions(request: LlmRequest, instructions: string): LlmRequest {
  if (instructions.length === 0) return request;
  const base = request.profile?.systemPrompt ?? '';
  const systemPrompt = withManagedInstructions(base, instructions);
  if (systemPrompt === base) return request;
  return { ...request, profile: { ...request.profile, systemPrompt } };
}

function withPendingReminder(
  request: LlmRequest,
  recorded: string,
  current: string,
  estimateMessage: (message: Message) => number,
): LlmRequest {
  const messages = request.content.messages;
  const pending = pendingManagedInstructionsReminder(current, recorded, messages);
  if (pending === undefined || messages.length === 0) return request;
  const reminder: Message = { role: 'user', content: [{ type: 'text', text: wrapSystemReminder(pending) }] };
  const at = request.attributes?.kind === 'loop' ? messages.length : messages.length - 1;
  const usedTokens = request.content.usedTokens;
  return {
    ...request,
    content: {
      ...request.content,
      messages: [...messages.slice(0, at), reminder, ...messages.slice(at)],
      ...(usedTokens === undefined ? {} : { usedTokens: usedTokens + estimateMessage(reminder) }),
    },
  };
}
