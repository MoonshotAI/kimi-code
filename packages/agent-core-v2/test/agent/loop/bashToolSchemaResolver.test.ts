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
  it('updates the saved timeout guidance in either direction without rewriting the session', async () => {
    const move = 'A foreground command that hits its timeout is moved to the background instead of being killed';
    const stop = 'A foreground command that hits its timeout is killed';
    const tool: ToolDescription = {
      name: 'Bash',
      description: `Run a command. ${move}, and you are notified when it completes. Keep this hint.`,
      parameters: {
        type: 'object',
        properties: { timeout: { type: 'integer', description: `Seconds. ${move}.`, maximum: 300 } },
      },
    };
    const request = createRequest([tool]);
    let autoBackground = false;
    const resolver = createBashToolSchemaResolver(() => autoBackground);
    const resolved = await resolver.resolve(request, undefined as never);
    expect(resolved.profile?.tools?.[0]).toMatchObject({
      description: `Run a command. ${stop}. Keep this hint.`,
      parameters: { properties: { timeout: { type: 'integer', description: `Seconds. ${stop}.`, maximum: 300 } } },
    });
    expect(tool.description).toContain(move);
    expect(await resolver.resolve(resolved, undefined as never)).toBe(resolved);
    autoBackground = true;
    expect(await resolver.resolve(resolved, undefined as never)).toEqual(request);
  });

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
