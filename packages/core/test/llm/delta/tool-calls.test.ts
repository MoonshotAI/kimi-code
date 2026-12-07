// Historical coverage: issue #4584; PR #4586 and #4628.
import { describe, expect, it } from 'vitest';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { kimiOpenAIProtocol } from '#/llm/builtin/provider/kimi/protocol';
import { createUserMessage, type ToolDescription } from '#/llm/message';

import {
  aimockEndpoint,
  doneOutcome,
  openAIChunk,
  rawMockResponse,
  runGenerate,
  TEST_MODEL,
  testModule,
  useAimockServer,
} from '../harness';

describe('LLM streamed tool-call boundaries', () => {
  const server = useAimockServer();

  it('as a user, I want every streamed tool call to emit one complete tool_call_end', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            tool_calls: [{
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'weather', arguments: '{"city":"Paris"}' },
            }],
          }),
          openAIChunk({
            tool_calls: [{
              index: 1,
              id: 'call_2',
              type: 'function',
              function: { name: 'search', arguments: '{"query":"news"}' },
            }],
          }),
          openAIChunk({}, {
            finishReason: 'tool_calls',
            usage: { prompt_tokens: 2, completion_tokens: 4 },
          }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        profile: {
          tools: [
            {
              name: 'weather',
              description: 'Get weather',
              parameters: { type: 'object', properties: { city: { type: 'string' } } },
            },
            {
              name: 'search',
              description: 'Search',
              parameters: { type: 'object', properties: { query: { type: 'string' } } },
            },
          ],
        },
      }),
      endpoint: aimockEndpoint(server().url),
    });

    expect(doneOutcome(result.outcome).message.toolCalls.map((call) => call.id)).toEqual(['call_1', 'call_2']);
    expect(result.events.filter((event) => event.type === 'llm.delta.tool_call_end').map((event) => event.toolCall.id)).toEqual([
      'call_1',
      'call_2',
    ]);
    expect(result.events.filter((event) => event.type === 'llm.delta.tool_call_end').map((event) => event.index)).toEqual([0, 1]);
  });
});

describe('OpenAI passthrough fields', () => {
  const server = useAimockServer();
  const tools: ToolDescription[] = [
    {
      name: 'first',
      description: 'First',
      parameters: { type: 'object', properties: {} },
    },
    {
      name: 'second',
      description: 'Second',
      parameters: { type: 'object', properties: {} },
    },
  ];

  it('preserves late passthrough fields across interleaved tool-call deltas without extra part events', async () => {
    const key = `${server().url}/v1#test-model`;
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            tool_calls: [{ index: 0, id: 'call_1', function: { name: 'first', arguments: '{}' } }],
          }),
          openAIChunk({
            tool_calls: [{ index: 1, id: 'call_2', function: { name: 'second', arguments: '{}' } }],
          }),
          openAIChunk({
            tool_calls: [{ index: 0, extra_content: { google: { thought_signature: 'sig-1' } } }],
          }),
          openAIChunk({
            tool_calls: [{ index: 1, extra_content: { google: { thought_signature: 'sig-2' } } }],
          }),
          openAIChunk({}, { finishReason: 'tool_calls' }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools } }),
      endpoint: aimockEndpoint(server().url),
    });

    const message = doneOutcome(result.outcome).message;
    expect(message.toolCalls.map((call) => call.passthrough)).toEqual([
      { [key]: { extra_content: { google: { thought_signature: 'sig-1' } } } },
      { [key]: { extra_content: { google: { thought_signature: 'sig-2' } } } },
    ]);
    expect(result.events.filter((event) => event.type === 'llm.delta.part').map((event) => event.part.type)).toEqual([
      'function',
      'function',
    ]);
    expect(result.events.filter((event) => event.type === 'llm.delta.tool_call_end').map((event) => event.toolCall.id)).toEqual([
      'call_1',
      'call_2',
    ]);
  });

  it('keeps indexless passthrough metadata on its own slot before and after function names', async () => {
    const key = `${server().url}/v1#test-model`;
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            tool_calls: [
              { extra_content: { google: { thought_signature: 'sig-1' } } },
              { id: 'call_2', extra_content: { google: { thought_signature: 'sig-2' } } },
            ],
          }),
          openAIChunk({
            tool_calls: [
              { id: 'call_1', function: { name: 'first', arguments: '{}' } },
              { x_vendor: { slot: 2 } },
            ],
          }),
          openAIChunk({
            tool_calls: [{ function: { name: 'second', arguments: '{}' } }],
          }),
          openAIChunk({
            tool_calls: [{ extra_content: { google: { thought_signature: 'sig-2-late' } } }],
          }),
          openAIChunk({}, { finishReason: 'tool_calls' }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools } }),
      endpoint: aimockEndpoint(server().url),
    });

    const calls = doneOutcome(result.outcome).message.toolCalls;
    expect(calls.map((call) => call.id)).toEqual(['call_1', 'call_2']);
    expect(calls[0]?.passthrough).toEqual({
      [key]: { extra_content: { google: { thought_signature: 'sig-1' } } },
    });
    expect(calls[1]?.passthrough).toEqual({
      [key]: {
        extra_content: { google: { thought_signature: 'sig-2-late' } },
        x_vendor: { slot: 2 },
      },
    });
  });

  it('replays passthrough fields only to the same base URL and model and keeps them when switching back', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            content: [{ type: 'text', text: '', extra_content: { google: { thought_signature: 'sig-part' } } }],
            tool_calls: [{
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'first', arguments: '{}' },
              extra_content: { google: { thought_signature: 'sig-tool' } },
            }],
          }),
          openAIChunk({}, { finishReason: 'tool_calls' }),
        ],
      },
    }));
    const endpoint = aimockEndpoint(server().url);
    const first = await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools } }),
      endpoint,
    });
    const assistant = doneOutcome(first.outcome).message;
    const followUpMessages = [
      createUserMessage('hi'),
      assistant,
      { role: 'tool' as const, toolCallId: 'call_1', content: [{ type: 'text' as const, text: 'ok' }] },
    ];
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: { events: [openAIChunk({ content: 'done' }), openAIChunk({}, { finishReason: 'stop' })] },
    }));

    await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools }, messages: followUpMessages }),
      endpoint,
    });
    const otherModel = { ...TEST_MODEL, spec: { ...TEST_MODEL.spec, name: 'other-model' } };
    await runGenerate(openAIProtocol, {
      module: testModule({ model: otherModel, profile: { tools }, messages: followUpMessages }),
      endpoint,
    });
    const kimiModel = { ...TEST_MODEL, spec: { ...TEST_MODEL.spec, provider: 'kimi', name: 'kimi-for-coding' } };
    await runGenerate(kimiOpenAIProtocol, {
      module: testModule({ model: kimiModel, profile: { tools }, messages: followUpMessages }),
      endpoint,
    });
    await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools }, messages: followUpMessages }),
      endpoint,
    });

    const outbound = server().llm.getRequests().slice(1).map((request) => {
      const body = request.body as { messages: { role: string }[] };
      return body.messages.find((message) => message.role === 'assistant');
    });
    const signed = {
      role: 'assistant',
      content: [{ type: 'text', text: '', extra_content: { google: { thought_signature: 'sig-part' } } }],
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'first', arguments: '{}' },
        extra_content: { google: { thought_signature: 'sig-tool' } },
      }],
    };
    const stripped = {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'first', arguments: '{}' },
      }],
    };
    const { content: _content, ...kimiStripped } = stripped;
    expect(outbound).toEqual([signed, stripped, kimiStripped, signed]);
  });
});
