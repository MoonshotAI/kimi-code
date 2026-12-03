// Historical coverage: issue #96, #2226 and #2506; PR #3601.
import { describe, expect, it } from 'vitest';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';

import {
  aimockEndpoint,
  doneOutcome,
  openAIChunk,
  rawMockResponse,
  runGenerate,
  testModule,
  useAimockServer,
} from '../harness';

describe('LLM streamed message parts', () => {
  const server = useAimockServer();

  it('as a user, I want reasoning and text parts to keep their order and adjacent text to accumulate', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({ reasoning_content: 'reasoning' }),
          openAIChunk({ content: 'answer' }),
          openAIChunk({ content: ' complete' }),
          openAIChunk({}, { finishReason: 'stop' }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([
      { type: 'think', think: 'reasoning', reasoningKey: 'reasoning_content' },
      { type: 'text', text: 'answer complete' },
    ]);
    expect(result.events.filter((event) => event.type === 'llm.delta.part').map((event) => event.part.type)).toEqual([
      'think',
      'text',
      'text',
    ]);
  });

  it('preserves opaque extensions through settlement and late tool-call deltas', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            content: [{ type: 'text', text: 'checking', x_part: { source: 'part' } }],
            x_message: { source: 'message' },
          }),
          openAIChunk({
            tool_calls: [{
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'weather', arguments: '{"city":"Paris"}' },
              extras: { thought_signature_b64: 'legacy-extras' },
              x_tool: { source: 'tool' },
              extra_content: { google: { thought_signature: 'tool-signature' } },
            }],
          }),
          openAIChunk({
            tool_calls: [{
              index: 0,
              function: { arguments: '' },
              x_late: { arrived: 'later' },
            }],
          }),
          openAIChunk({}, { finishReason: 'tool_calls' }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        profile: {
          tools: [{
            name: 'weather',
            description: 'Get weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
          }],
        },
      }),
      endpoint: aimockEndpoint(server().url),
    });

    const message = doneOutcome(result.outcome).message;
    expect(message.wireExtensions).toEqual({ openai: { x_message: { source: 'message' } } });
    expect(message.content).toEqual([{
      type: 'text',
      text: 'checking',
      wireExtensions: { openai: { x_part: { source: 'part' } } },
    }]);
    expect(message.toolCalls).toEqual([{
      type: 'function',
      id: 'call_1',
      name: 'weather',
      arguments: '{"city":"Paris"}',
      extras: { thought_signature_b64: 'legacy-extras' },
      wireExtensions: {
        openai: {
          x_tool: { source: 'tool' },
          x_late: { arrived: 'later' },
          extra_content: { google: { thought_signature: 'tool-signature' } },
        },
      },
    }]);
  });

  it('skips null structured content entries while preserving text extensions', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            content: [null, { type: 'text', text: 'ok', x_part: { source: 'part' } }],
          }),
          openAIChunk({}, { finishReason: 'stop' }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([{
      type: 'text',
      text: 'ok',
      wireExtensions: { openai: { x_part: { source: 'part' } } },
    }]);
  });
});
