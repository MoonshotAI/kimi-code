import type { LlmResolver } from "@moonshot-ai/core/llm/policy/resolver";
import { withManagedInstructions } from "#/app/managedPolicy/managedPolicy";

export function createManagedInstructionsResolver(instructions: () => string): LlmResolver {
  return {
    id: 'managed-instructions',
    resolve: (request) => {
      const current = instructions();
      if (current.length === 0) return Promise.resolve(request);
      const base = request.profile?.systemPrompt ?? '';
      const systemPrompt = withManagedInstructions(base, current);
      if (systemPrompt === base) return Promise.resolve(request);
      return Promise.resolve({
        ...request,
        profile: {
          ...request.profile,
          systemPrompt,
        },
      });
    },
  };
}
