import { describe, expect, it } from 'bun:test';

import type { Model } from '#/llm-adapter/model/catalog';
import type { ModelRequestEvent } from '#/llm-adapter/model/model-requester';
import { ModelRequesterImpl } from '#/llm-adapter/model/model-requester-impl';
import { ProtocolAdapterRegistry } from '#/llm-adapter/protocol/protocolAdapterRegistry';

import { startMockUpstream } from '../../helpers/mockUpstream';

const registry = new ProtocolAdapterRegistry();

function responsesModel(
  baseUrl: string,
  providerOptions?: Model['providerOptions'],
): Model {
  return {
    id: 'm1',
    name: 'stub-model',
    aliases: [],
    protocol: 'openai_responses',
    headers: {},
    capabilities: {
      image_in: false,
      video_in: false,
      audio_in: false,
      thinking: false,
      tool_use: true,
      max_context_tokens: 128000,
    },
    maxContextSize: 128000,
    alwaysThinking: false,
    providerType: 'stub',
    providerName: 'stub',
    baseUrl,
    providerOptions,
  };
}

const TOOL_MESSAGE = {
  role: 'tool' as const,
  toolCallId: 'call_1',
  toolCalls: [],
  content: [{ type: 'text' as const, text: 'tool output text' }],
};

async function collect(stream: AsyncIterable<ModelRequestEvent>): Promise<ModelRequestEvent[]> {
  const events: ModelRequestEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

async function capturedToolOutput(
  providerOptions: Model['providerOptions'],
): Promise<unknown> {
  const upstream = startMockUpstream({ kind: 'text', chunks: ['hello'] });
  try {
    const model = responsesModel(upstream.baseUrl, providerOptions);
    const impl = new ModelRequesterImpl(model, { resolve: () => registry.resolve(model) });
    await collect(impl.request({ systemPrompt: 'sys', tools: [], messages: [TOOL_MESSAGE] }));
    const body = JSON.parse(upstream.requests[0]?.rawBody ?? '{}') as {
      input?: { type?: string; output?: unknown }[];
    };
    return body.input?.find((item) => item.type === 'function_call_output')?.output;
  } finally {
    await upstream.close();
  }
}

describe('protocol adapter registry tool message conversion', () => {
  it('sends the tool result as plain text when the provider configures extract_text', async () => {
    const output = await capturedToolOutput({ toolMessageConversion: 'extract_text' });

    expect(output).toBe('tool output text');
  });

  it('keeps the structured tool result when the provider does not configure a conversion', async () => {
    const output = await capturedToolOutput(undefined);

    expect(Array.isArray(output)).toBe(true);
  });
});
