import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import { withManagedInstructions } from '#/app/managedPolicy/managedPolicy';
import { pendingManagedInstructionsReminder } from '#/features/managedInstructions/managedInstructionsReminder';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';

export function createManagedInstructionsResolver(
  recorded: () => string,
  current: () => string,
): LlmResolver {
  return {
    id: 'managed-instructions',
    resolve: async (request) => {
      const instructions = recorded();
      return withOperationReminder(withRecordedInstructions(request, instructions), instructions, current());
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

function withOperationReminder(request: LlmRequest, recorded: string, current: string): LlmRequest {
  if (request.attributes?.kind === 'loop') return request;
  const messages = request.content.messages;
  const reminder = pendingManagedInstructionsReminder(current, recorded, messages);
  if (reminder === undefined || messages.length === 0) return request;
  return {
    ...request,
    content: {
      ...request.content,
      messages: [
        ...messages.slice(0, -1),
        { role: 'user', content: [{ type: 'text', text: wrapSystemReminder(reminder) }] },
        ...messages.slice(-1),
      ],
    },
  };
}
