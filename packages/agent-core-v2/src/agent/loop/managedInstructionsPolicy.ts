import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';
import {
  stripManagedInstructions,
  withManagedInstructions,
} from '#/app/managedPolicy/managedPolicy';

import { requestSourceOf } from './requesterContract';

export function createManagedInstructionsResolver(instructions: () => string): LlmResolver {
  return {
    id: 'managed-instructions',
    resolve: async (request) => {
      const base = stripManagedInstructions(request.profile?.systemPrompt ?? '');
      if (requestSourceOf(request.attributes).type !== 'turn') {
        if (base === request.profile?.systemPrompt) return request;
        return { ...request, profile: { ...request.profile, systemPrompt: base } };
      }
      return {
        ...request,
        profile: {
          ...request.profile,
          systemPrompt: withManagedInstructions(base, instructions()),
        },
      };
    },
  };
}
