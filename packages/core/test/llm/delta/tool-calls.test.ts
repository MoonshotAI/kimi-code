// Historical coverage: issue #4584; PR #4586 and #4628.
import { describe, expect, it } from 'vitest';

import { anthropicProtocol } from '#/llm/builtin/protocol/anthropic/index';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { openAIResponsesProtocol } from '#/llm/builtin/protocol/openai-responses/index';
import { kimiOpenAIProtocol } from '#/llm/builtin/provider/kimi/protocol';
import {
  createUserMessage,
  isToolCall,
  isToolCallPart,
  type StreamedMessagePart,
  type ToolCallPart,
  type ToolDescription,
} from '#/llm/message';
import type { LlmRunEvent } from '#/llm/response';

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
    server().llm.on(
      { predicate: () => true },
      rawMockResponse('openai-chat', {
        sse: {
          events: [
            openAIChunk({
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'weather', arguments: '{"city":"Paris"}' },
                },
              ],
            }),
            openAIChunk({
              tool_calls: [
                {
                  index: 1,
                  id: 'call_2',
                  type: 'function',
                  function: { name: 'search', arguments: '{"query":"news"}' },
                },
              ],
            }),
            openAIChunk(
              {},
              {
                finishReason: 'tool_calls',
                usage: { prompt_tokens: 2, completion_tokens: 4 },
              },
            ),
          ],
        },
      }),
    );
    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        profile: {
          tools: [
            {
              name: 'weather',
              description: 'Get weather',
              parameters: {
                type: 'object',
                properties: { city: { type: 'string' } },
              },
            },
            {
              name: 'search',
              description: 'Search',
              parameters: {
                type: 'object',
                properties: { query: { type: 'string' } },
              },
            },
          ],
        },
      }),
      endpoint: aimockEndpoint(server().url),
    });

    expect(doneOutcome(result.outcome).message.toolCalls.map((call) => call.id)).toEqual([
      'call_1',
      'call_2',
    ]);
    expect(
      result.events
        .filter((event) => event.type === 'llm.delta.tool_call_end')
        .map((event) => event.toolCall.id),
    ).toEqual(['call_1', 'call_2']);
    expect(
      result.events
        .filter((event) => event.type === 'llm.delta.tool_call_end')
        .map((event) => event.index),
    ).toEqual([0, 1]);
  });

  it('preserves tool-call id from early id-only delta without function object', async () => {
    server().llm.on(
      { predicate: () => true },
      rawMockResponse('openai-chat', {
        sse: {
          events: [
            openAIChunk({
              tool_calls: [
                {
                  index: 0,
                  id: 'call_expected',
                  type: 'function',
                },
              ],
            }),
            openAIChunk({
              tool_calls: [
                {
                  index: 0,
                  function: { name: 'weather', arguments: '{"city":"Paris"}' },
                },
              ],
            }),
            openAIChunk(
              {},
              {
                finishReason: 'tool_calls',
                usage: { prompt_tokens: 2, completion_tokens: 4 },
              },
            ),
          ],
        },
      }),
    );
    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        profile: {
          tools: [
            {
              name: 'weather',
              description: 'Get weather',
              parameters: {
                type: 'object',
                properties: { city: { type: 'string' } },
              },
            },
          ],
        },
      }),
      endpoint: aimockEndpoint(server().url),
    });

    expect(doneOutcome(result.outcome).message.toolCalls.map((call) => call.id)).toEqual([
      'call_expected',
    ]);
    expect(
      result.events
        .filter((event) => event.type === 'llm.delta.tool_call_end')
        .map((event) => event.toolCall.id),
    ).toEqual(['call_expected']);
  });
});

function streamedParts(events: readonly LlmRunEvent[]): StreamedMessagePart[] {
  return events.flatMap((event) => event.type === 'llm.delta.part' ? [event.part] : []);
}

function streamedToolCallParts(events: readonly LlmRunEvent[]): ToolCallPart[] {
  return streamedParts(events).filter(isToolCallPart);
}

describe('LLM streamed tool_call_part toolCallId', () => {
  const server = useAimockServer();

  it('stamps toolCallId on interleaved OpenAI Chat deltas with buffered headers and text between fragments', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({ content: 'Checking ' }),
          openAIChunk({
            tool_calls: [{ index: 0, id: 'call_weather', type: 'function', function: { arguments: '{"city":' } }],
          }),
          openAIChunk({
            tool_calls: [{ index: 1, id: 'call_search', type: 'function', function: { name: 'search', arguments: '' } }],
          }),
          openAIChunk({
            tool_calls: [{ index: 0, function: { name: 'weather', arguments: '"Paris"' } }],
          }),
          openAIChunk({
            tool_calls: [{ index: 1, function: { arguments: '{"query":' } }],
          }),
          openAIChunk({ content: 'done' }),
          openAIChunk({
            tool_calls: [{ index: 0, function: { arguments: ',"unit":"c"}' } }],
          }),
          openAIChunk({
            tool_calls: [{ index: 1, function: { arguments: '"moon"}' } }],
          }),
          openAIChunk({}, { finishReason: 'tool_calls', usage: { prompt_tokens: 3, completion_tokens: 5 } }),
        ],
      },
    }));

    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        profile: {
          tools: [
            { name: 'weather', description: 'Weather', parameters: { type: 'object', properties: {} } },
            { name: 'search', description: 'Search', parameters: { type: 'object', properties: {} } },
          ],
        },
      }),
      endpoint: aimockEndpoint(server().url),
    });

    expect(streamedParts(result.events).filter(isToolCall).map((call) => [call.id, call.arguments])).toEqual([
      ['call_search', ''],
      ['call_weather', '{"city":"Paris"'],
    ]);
    expect(streamedToolCallParts(result.events)).toEqual([
      { type: 'tool_call_part', argumentsPart: '{"query":', index: 1, toolCallId: 'call_search' },
      { type: 'tool_call_part', argumentsPart: ',"unit":"c"}', index: 0, toolCallId: 'call_weather' },
      { type: 'tool_call_part', argumentsPart: '"moon"}', index: 1, toolCallId: 'call_search' },
    ]);
    expect(doneOutcome(result.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_search', name: 'search', arguments: '{"query":"moon"}' },
      { type: 'function', id: 'call_weather', name: 'weather', arguments: '{"city":"Paris","unit":"c"}' },
    ]);
    expect(result.events.filter((event) => event.type === 'llm.delta.tool_call_end').map((event) => [
      event.toolCall.id,
      event.toolCall.arguments,
    ])).toEqual([
      ['call_search', '{"query":"moon"}'],
      ['call_weather', '{"city":"Paris","unit":"c"}'],
    ]);
  });

  it('stamps toolCallId on OpenAI Chat indexless fragments and leaves leading orphan fragments unbound', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({ tool_calls: [{ function: { arguments: 'orphan' } }] }),
          openAIChunk({
            tool_calls: [{ id: 'call_first', type: 'function', function: { name: 'first', arguments: '{"a":' } }],
          }),
          openAIChunk({ tool_calls: [{ function: { arguments: '1}' } }] }),
          openAIChunk({
            tool_calls: [{ id: 'call_second', type: 'function', function: { name: 'second', arguments: '' } }],
          }),
          openAIChunk({ tool_calls: [{ function: { arguments: '{"b":2}' } }] }),
          openAIChunk({}, { finishReason: 'tool_calls' }),
        ],
      },
    }));

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
    });

    const parts = streamedToolCallParts(result.events);
    expect(parts).toEqual([
      { type: 'tool_call_part', argumentsPart: 'orphan' },
      { type: 'tool_call_part', argumentsPart: '1}', toolCallId: 'call_first' },
      { type: 'tool_call_part', argumentsPart: '{"b":2}', toolCallId: 'call_second' },
    ]);
    expect('toolCallId' in parts[0]!).toBe(false);
    expect(doneOutcome(result.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_first', name: 'first', arguments: '{"a":1}' },
      { type: 'function', id: 'call_second', name: 'second', arguments: '{"b":2}' },
    ]);
  });

  it.each([true, false])('stamps toolCallId on Anthropic input_json_delta parts (stream=%s)', async (stream) => {
    server().llm.on({ predicate: () => true }, rawMockResponse('anthropic', stream
      ? {
          sse: {
            eventNames: true,
            events: [
              {
                type: 'message_start',
                message: {
                  id: 'msg-tools',
                  type: 'message',
                  role: 'assistant',
                  model: 'test-model',
                  content: [],
                  stop_reason: null,
                  usage: { input_tokens: 5, output_tokens: 1 },
                },
              },
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Looking up' } },
              { type: 'content_block_stop', index: 0 },
              {
                type: 'content_block_start',
                index: 1,
                content_block: { type: 'tool_use', id: 'call_a', name: 'weather', input: {} },
              },
              {
                type: 'content_block_start',
                index: 2,
                content_block: { type: 'tool_use', id: 'call_b', name: 'search', input: {} },
              },
              { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"city":' } },
              { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query":' } },
              { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"sf"}' } },
              { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"ai"}' } },
              { type: 'content_block_stop', index: 1 },
              { type: 'content_block_stop', index: 2 },
              { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 12 } },
              { type: 'message_stop' },
            ],
          },
        }
      : {
          json: {
            id: 'msg-tools',
            type: 'message',
            role: 'assistant',
            model: 'test-model',
            stop_reason: 'tool_use',
            usage: { input_tokens: 5, output_tokens: 12 },
            content: [
              {
                type: 'tool_use',
                id: 'call_a',
                name: 'weather',
                input: { city: 'sf' },
              },
              {
                type: 'tool_use',
                id: 'call_b',
                name: 'search',
                input: { query: 'ai' },
              },
            ],
          },
        }));

    const result = await runGenerate(anthropicProtocol, {
      module: testModule({ model: { ...TEST_MODEL, maxOutputTokens: 4096 } }),
      endpoint: aimockEndpoint(server().url, ''),
      stream,
    });

    expect(streamedToolCallParts(result.events)).toEqual(stream
      ? [
          { type: 'tool_call_part', argumentsPart: '{"city":', index: 1, toolCallId: 'call_a' },
          { type: 'tool_call_part', argumentsPart: '{"query":', index: 2, toolCallId: 'call_b' },
          { type: 'tool_call_part', argumentsPart: '"sf"}', index: 1, toolCallId: 'call_a' },
          { type: 'tool_call_part', argumentsPart: '"ai"}', index: 2, toolCallId: 'call_b' },
        ]
      : [
          { type: 'tool_call_part', argumentsPart: '{"city":"sf"}', index: 0, toolCallId: 'call_a' },
          { type: 'tool_call_part', argumentsPart: '{"query":"ai"}', index: 1, toolCallId: 'call_b' },
        ]);
    expect(doneOutcome(result.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_a', name: 'weather', arguments: '{"city":"sf"}' },
      { type: 'function', id: 'call_b', name: 'search', arguments: '{"query":"ai"}' },
    ]);
  });

  it.each([true, false])('stamps toolCallId on OpenAI Responses deltas and final suffixes (stream=%s)', async (stream) => {
    const item = { type: 'function_call', id: 'fc_1', call_id: 'call_resp', name: 'weather' };
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-responses', stream
      ? {
          sse: {
            events: [
              { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
              { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '{"city":' },
              {
                type: 'response.output_item.done',
                output_index: 0,
                item: { ...item, arguments: '{"city":"sf"}' },
              },
              { type: 'response.completed', response: { id: 'resp_1', status: 'completed' } },
            ],
          },
        }
      : {
          json: {
            id: 'resp_1',
            status: 'completed',
            output: [{ ...item, arguments: '{"city":"sf"}' }],
          },
        }));

    const result = await runGenerate(openAIResponsesProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      stream,
    });

    expect(streamedToolCallParts(result.events)).toEqual(stream
      ? [
          { type: 'tool_call_part', argumentsPart: '{"city":', index: 'fc_1', toolCallId: 'call_resp' },
          { type: 'tool_call_part', argumentsPart: '"sf"}', index: 'fc_1', toolCallId: 'call_resp' },
        ]
      : []);
    expect(streamedParts(result.events).filter(isToolCall).map((call) => [call.id, call.arguments])).toEqual([
      ['call_resp', stream ? '' : '{"city":"sf"}'],
    ]);
    expect(doneOutcome(result.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_resp', name: 'weather', arguments: '{"city":"sf"}' },
    ]);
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
    server().llm.on(
      { predicate: () => true },
      rawMockResponse('openai-chat', {
        sse: {
          events: [
            openAIChunk({
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'first', arguments: '{"city":"Paris"}' },
                  extra_content: { google: { thought_signature: 'sig-1' } },
                },
              ],
            }),
            openAIChunk({
              role: 'assistant',
              tool_calls: [
                {
                  index: 1,
                  id: 'call_2',
                  type: 'function',
                  function: { name: 'second', arguments: '{"city":"Tokyo"}' },
                },
              ],
            }),
            openAIChunk({ content: '', role: 'assistant' }, { finishReason: 'tool_calls' }),
          ],
        },
      }),
    );
    const result = await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools } }),
      endpoint: aimockEndpoint(server().url),
    });

    const message = doneOutcome(result.outcome).message;
    expect(message.toolCalls.map((call) => call.passthrough)).toEqual([
      { [key]: { extra_content: { google: { thought_signature: 'sig-1' } } } },
      undefined,
    ]);
    expect(
      result.events
        .filter((event) => event.type === 'llm.delta.part')
        .map((event) => event.part.type),
    ).toEqual(['function', 'function']);
    expect(
      result.events
        .filter((event) => event.type === 'llm.delta.tool_call_end')
        .map((event) => event.toolCall.id),
    ).toEqual(['call_1', 'call_2']);
  });

  it('preserves passthrough fields from single-chunk indexless tool calls', async () => {
    const key = `${server().url}/v1#test-model`;
    server().llm.on(
      { predicate: () => true },
      rawMockResponse('openai-chat', {
        sse: {
          events: [
            openAIChunk({
              role: 'assistant',
              tool_calls: [
                {
                  id: 'call_no_index',
                  type: 'function',
                  function: { name: 'first', arguments: '{}' },
                  extra_content: {
                    google: { thought_signature: 'sig-no-index' },
                  },
                },
              ],
            }),
            openAIChunk({ role: 'assistant' }, { finishReason: 'tool_calls' }),
          ],
        },
      }),
    );
    const result = await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools } }),
      endpoint: aimockEndpoint(server().url),
    });

    const calls = doneOutcome(result.outcome).message.toolCalls;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.id).toBe('call_no_index');
    expect(calls[0]?.passthrough).toEqual({
      [key]: {
        extra_content: { google: { thought_signature: 'sig-no-index' } },
      },
    });
  });

  it('replays passthrough fields only to the same base URL and model and keeps them when switching back', async () => {
    server().llm.on(
      { predicate: () => true },
      rawMockResponse('openai-chat', {
        sse: {
          events: [
            openAIChunk({
              content: [
                {
                  type: 'text',
                  text: '',
                  extra_content: { google: { thought_signature: 'sig-part' } },
                },
              ],
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'first', arguments: '{}' },
                  extra_content: { google: { thought_signature: 'sig-tool' } },
                },
              ],
            }),
            openAIChunk({}, { finishReason: 'tool_calls' }),
          ],
        },
      }),
    );
    const endpoint = aimockEndpoint(server().url);
    const first = await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools } }),
      endpoint,
    });
    const assistant = doneOutcome(first.outcome).message;
    const followUpMessages = [
      createUserMessage('hi'),
      assistant,
      {
        role: 'tool' as const,
        toolCallId: 'call_1',
        content: [{ type: 'text' as const, text: 'ok' }],
      },
    ];
    server().llm.on(
      { predicate: () => true },
      rawMockResponse('openai-chat', {
        sse: {
          events: [openAIChunk({ content: 'done' }), openAIChunk({}, { finishReason: 'stop' })],
        },
      }),
    );

    await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools }, messages: followUpMessages }),
      endpoint,
    });
    const otherModel = {
      ...TEST_MODEL,
      spec: { ...TEST_MODEL.spec, name: 'other-model' },
    };
    await runGenerate(openAIProtocol, {
      module: testModule({
        model: otherModel,
        profile: { tools },
        messages: followUpMessages,
      }),
      endpoint,
    });
    const kimiModel = {
      ...TEST_MODEL,
      spec: { ...TEST_MODEL.spec, provider: 'kimi', name: 'kimi-for-coding' },
    };
    await runGenerate(kimiOpenAIProtocol, {
      module: testModule({
        model: kimiModel,
        profile: { tools },
        messages: followUpMessages,
      }),
      endpoint,
    });
    await runGenerate(openAIProtocol, {
      module: testModule({ profile: { tools }, messages: followUpMessages }),
      endpoint,
    });

    const outbound = server()
      .llm.getRequests()
      .slice(1)
      .map((request) => {
        const body = request.body as { messages: { role: string }[] };
        return body.messages.find((message) => message.role === 'assistant');
      });
    const signed = {
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: '',
          extra_content: { google: { thought_signature: 'sig-part' } },
        },
      ],
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'first', arguments: '{}' },
          extra_content: { google: { thought_signature: 'sig-tool' } },
        },
      ],
    };
    const stripped = {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'first', arguments: '{}' },
        },
      ],
    };
    const { content: _content, ...kimiStripped } = stripped;
    expect(outbound).toEqual([signed, stripped, kimiStripped, signed]);
  });
});
