import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';
import { withManagedInstructions } from '#/features/managedPolicy/managedPolicy';

export function createManagedInstructionsResolver(instructions: () => string): LlmResolver {
  return {
    id: 'managed-instructions',
    resolve: async (request) => {
      const current = instructions();
      if (current.length === 0) return request;
      const base = request.profile?.systemPrompt ?? '';
      const systemPrompt = withManagedInstructions(base, current);
      if (systemPrompt === base) return request;
      return {
        ...request,
        profile: {
          ...request.profile,
          systemPrompt,
        },
      };
    },
  };
}
