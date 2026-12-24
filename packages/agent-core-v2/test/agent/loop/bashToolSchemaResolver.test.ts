import { describe, expect, it } from 'vitest';

import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import type { ToolDescription } from '@moonshot-ai/core/llm/message';
import { createBashToolSchemaResolver } from '#/agent/loop/bashToolSchemaResolver';

function createRequest(tools: readonly ToolDescription[]): LlmRequest {
  return {
    profile: { tools: [...tools] },
    content: { messages: [] },
  } as unknown as LlmRequest;
}

describe('createBashToolSchemaResolver', () => {
  it('strips disable_timeout from Bash parameters', async () => {
    const resolver = createBashToolSchemaResolver();
    const bashTool: ToolDescription = {
      name: 'Bash',
      description: 'run bash',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          disable_timeout: { type: 'boolean' },
        },
        required: ['command'],
        additionalProperties: false,
      },
    };

    const result = await resolver.resolve(createRequest([bashTool]), undefined as never);

    const resolvedBash = result.profile?.tools?.find((tool) => tool.name === 'Bash');
    expect(resolvedBash?.parameters).toEqual({
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
      additionalProperties: false,
    });
  });

  it('removes disable_timeout from required when present', async () => {
    const resolver = createBashToolSchemaResolver();
    const bashTool: ToolDescription = {
      name: 'Bash',
      description: 'run bash',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' }, disable_timeout: { type: 'boolean' } },
        required: ['command', 'disable_timeout'],
      },
    };

    const result = await resolver.resolve(createRequest([bashTool]), undefined as never);

    const resolvedBash = result.profile?.tools?.find((tool) => tool.name === 'Bash');
    expect(resolvedBash?.parameters['required']).toEqual(['command']);
  });

  it('does not touch non-Bash tools', async () => {
    const resolver = createBashToolSchemaResolver();
    const readTool: ToolDescription = {
      name: 'Read',
      description: 'read file',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
    };

    const request = createRequest([readTool]);
    const result = await resolver.resolve(request, undefined as never);

    expect(result).toBe(request);
    expect(result.profile?.tools?.[0]).toBe(readTool);
  });

  it('returns the original request when Bash schema already lacks disable_timeout', async () => {
    const resolver = createBashToolSchemaResolver();
    const bashTool: ToolDescription = {
      name: 'Bash',
      description: 'run bash',
      parameters: { type: 'object', properties: { command: { type: 'string' } } },
    };

    const request = createRequest([bashTool]);
    const result = await resolver.resolve(request, undefined as never);

    expect(result).toBe(request);
  });

  it('returns the original request when profile.tools is undefined', async () => {
    const resolver = createBashToolSchemaResolver();
    const request = { content: { messages: [] } } as unknown as LlmRequest;

    const result = await resolver.resolve(request, undefined as never);

    expect(result).toBe(request);
  });
});
