import { describe, expect, it } from 'bun:test';

import { coreProviderRequesters, getProviderDefinition } from '#/provider-catalog/provider/provider-definition';

describe('google-ai-plan provider definition', () => {
  it('registers the plan requester and its per-user quota endpoint', () => {
    const definition = getProviderDefinition('google-ai-plan', 'google-genai');
    expect(definition).toBeDefined();
    expect(definition?.requester).toBe(coreProviderRequesters.googleAIPlan);
    expect(definition?.endpoint?.defaultBaseUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    );
  });
});
