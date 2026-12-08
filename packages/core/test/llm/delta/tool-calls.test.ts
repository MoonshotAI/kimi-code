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

  it('preserves passthrough fields from single-chunk parallel tool calls', async () => {
    const key = `${server().url}/v1#test-model`;
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            role: 'assistant',
            tool_calls: [{
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'first', arguments: '{"city":"Paris"}' },
              extra_content: { google: { thought_signature: 'sig-1' } },
            }],
          }),
          openAIChunk({
            role: 'assistant',
            tool_calls: [{
              index: 1,
              id: 'call_2',
              type: 'function',
              function: { name: 'second', arguments: '{"city":"Tokyo"}' },
            }],
          }),
          openAIChunk({ content: '', role: 'assistant' }, { finishReason: 'tool_calls' }),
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
      undefined,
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

  it('preserves passthrough fields from single-chunk indexless tool calls', async () => {
    const key = `${server().url}/v1#test-model`;
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({
            role: 'assistant',
            tool_calls: [{
              id: 'call_no_index',
              type: 'function',
              function: { name: 'first', arguments: '{}' },
              extra_content: { google: { thought_signature: 'sig-no-index' } },
            }],
          }),
          openAIChunk({ role: 'assistant' }, { finishReason: 'tool_calls' }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools } }),
      endpoint: aimockEndpoint(server().url),
    });

    const calls = doneOutcome(result.outcome).message.toolCalls;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.id).toBe('call_no_index');
    expect(calls[0]?.passthrough).toEqual({
      [key]: { extra_content: { google: { thought_signature: 'sig-no-index' } } },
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

  it.each(['indexless', 'indexed'] as const)(
    'preserves multi-chunk %s tool-call passthrough on a single path and replays it once',
    async (mode) => {
      const key = `${server().url}/v1#test-model`;
      const chunks = mode === 'indexless'
        ? [
            openAIChunk({
              role: 'assistant',
              tool_calls: [{ extra_content: { google: { thought_signature: 'sig-tool' } } }],
            }),
            openAIChunk({
              role: 'assistant',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'first', arguments: '{}' } }],
            }),
          ]
        : [
            openAIChunk({
              role: 'assistant',
              tool_calls: [{
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name: 'first', arguments: '{"city":' },
              }],
            }),
            openAIChunk({
              role: 'assistant',
              tool_calls: [{
                index: 0,
                function: { arguments: '"Paris"}' },
                extra_content: { google: { thought_signature: 'sig-tool' } },
              }],
            }),
          ];
      server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
        sse: {
          events: [
            ...chunks,
            openAIChunk({ content: '', role: 'assistant' }, { finishReason: 'tool_calls' }),
          ],
        },
      }));
      const endpoint = aimockEndpoint(server().url);
      const first = await runGenerate(openAIProtocol, {
        module: testModule({ profile: { tools } }),
        endpoint,
      });
      const assistant = doneOutcome(first.outcome).message;
      expect(assistant.toolCalls[0]?.extras).toBeUndefined();
      expect(assistant.toolCalls[0]?.passthrough).toEqual({
        [key]: { extra_content: { google: { thought_signature: 'sig-tool' } } },
      });

      server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
        sse: { events: [openAIChunk({ content: 'done' }), openAIChunk({}, { finishReason: 'stop' })] },
      }));
      await runGenerate(openAIProtocol, {
        module: testModule({
          profile: { tools },
          messages: [
            createUserMessage('hi'),
            assistant,
            { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'ok' }] },
          ],
        }),
        endpoint,
      });
      const followUp = server().llm.getRequests().at(-1)?.body as {
        messages: { role: string; tool_calls?: Record<string, unknown>[] }[];
      };
      const outbound = followUp.messages.find((message) => message.role === 'assistant');
      expect(outbound).toEqual({
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'first', arguments: mode === 'indexless' ? '{}' : '{"city":"Paris"}' },
          extra_content: { google: { thought_signature: 'sig-tool' } },
        }],
      });
    },
  );
});
