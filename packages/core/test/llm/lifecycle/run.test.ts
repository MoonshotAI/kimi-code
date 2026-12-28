// Historical coverage: PR #101 (stream timing), PR #1448 (request trace), PR #3624 (retry lifecycle), PR #4820 (DI-free LLM core).
import { getEventListeners } from 'node:events';

import { beforeEach, describe, expect, it } from 'vitest';

import { anthropicProtocol } from '#/llm/builtin/protocol/anthropic/index';
import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { kimiOpenAIProtocol } from '#/llm/builtin/provider/kimi/protocol';
import {
  createAssistantMessage,
  createSystemMessage,
  createToolMessage,
  createUserMessage,
} from '#/llm/message';
import type { LlmResolver } from '#/llm/policy/resolver';
import { setLog } from '#/utils/log';

import {
  aimockEndpoint,
  doneOutcome,
  openAIChunk,
  openAICompletion,
  rawMockResponse,
  runGenerate,
  TEST_MODEL,
  testModule,
  useAimockServer,
} from '../harness';

const WEATHER_PROFILE = {
  tools: [{
    name: 'weather',
    description: 'Get weather',
    parameters: { type: 'object', properties: { city: { type: 'string' } } },
  }],
} as const;

const GEMINI_REPLY = {
  candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
};

const ANTHROPIC_STREAM = [
  {
    type: 'message_start',
    message: {
      id: 'msg-1',
      type: 'message',
      role: 'assistant',
      model: 'test-model',
      content: [],
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
];

describe('resolved context budget', () => {
  const server = useAimockServer();
  const profile = {
    tools: [{
      name: 'lookup',
      description: 'x'.repeat(8192),
      parameters: { type: 'object' },
      deferred: true,
    }],
  } as const;
  const model = { ...TEST_MODEL, spec: { ...TEST_MODEL.spec, maxContextSize: 1024 } };
  const resolvers: readonly LlmResolver[] = [{
    id: 'disclose-tools',
    recoveryRequest: 'resolved',
    resolve: async (request) => ({
      ...request,
      profile: {
        ...request.profile,
        tools: request.profile?.tools?.filter((tool) => tool.deferred !== true),
      },
      content: {
        ...request.content,
        messages: [...request.content.messages, createSystemMessage('Load catalog')],
      },
    }),
  }];

  beforeEach(() => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      json: openAICompletion({ content: 'ok' }, { finishReason: 'stop' }),
    }));
  });

  it.each([
    { usedTokens: undefined, messages: undefined, maxTokens: 1024 },
    { usedTokens: 0, messages: undefined, maxTokens: 1024 },
    { usedTokens: 800, messages: undefined, maxTokens: 1024 },
    { usedTokens: 2048, messages: undefined, maxTokens: 1024 },
    {
      usedTokens: undefined,
      messages: [
        createUserMessage('earlier'),
        createAssistantMessage([{ type: 'text', text: 'ok' }], [], {
          usage: { inputOther: 100, inputCacheRead: 600, inputCacheCreation: 50, output: 50 },
        }),
        createUserMessage('hi'),
      ],
      maxTokens: 1024,
    },
  ])('budgets the resolved request with usage $usedTokens and output cap $maxTokens', async ({ usedTokens, messages, maxTokens }) => {
    const module = testModule<never>({ model, profile, usedTokens, messages });
    const original = structuredClone(module);
    const result = await runGenerate(kimiOpenAIProtocol, {
      module,
      endpoint: aimockEndpoint(server().url),
      stream: false,
      resolvers,
    });

    expect(result.outcome.type).toBe('done');
    expect(server().llm.getRequests().map(({ body }) => body?.['max_completion_tokens'])).toEqual([maxTokens]);
    expect(module).toEqual(original);
  });

  it.each([
    { maxOutputTokens: undefined, usedTokens: 800, maxTokens: undefined },
    { maxOutputTokens: 500, usedTokens: 100, maxTokens: 500 },
    { maxOutputTokens: 500, usedTokens: 800, maxTokens: 224 },
    { maxOutputTokens: 500, usedTokens: 2048, maxTokens: 1 },
  ])('clamps plain openai output cap to the remaining window with cap $maxOutputTokens and usage $usedTokens', async ({ maxOutputTokens, usedTokens, maxTokens }) => {
    const module = testModule<never>({
      model: { ...model, maxOutputTokens },
      profile,
      usedTokens,
    });
    const result = await runGenerate(openAIProtocol, {
      module,
      endpoint: aimockEndpoint(server().url),
      stream: false,
      resolvers,
    });

    expect(result.outcome.type).toBe('done');
    expect(server().llm.getRequests().map(({ body }) => body?.['max_tokens'])).toEqual([maxTokens]);
  });
});

describe('LLM run boundaries', () => {
  const server = useAimockServer();

  it('as an event consumer, I want streaming and replay to share message semantics and ordered run events', async () => {
    const finish = { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } as const;
    const toolCall = {
      type: 'function',
      id: 'call_1',
      function: { name: 'weather', arguments: '{}' },
    };
    const usage = {
      prompt_tokens: 8,
      completion_tokens: 2,
      total_tokens: 10,
      prompt_tokens_details: { cached_tokens: 0 },
    };
    server().llm.on({ predicate: () => true }, (request) => rawMockResponse(
      'openai-chat',
      request.stream === true
        ? {
            headers: { 'x-request-id': 'req-success' },
            sse: {
              events: [
                openAIChunk({ role: 'assistant', content: 'hello' }, { id: 'msg-1' }),
                openAIChunk({ tool_calls: [{ index: 0, ...toolCall }] }),
                openAIChunk({}, { finishReason: 'tool_calls', usage }),
              ],
            },
          }
        : {
            headers: { 'x-request-id': 'req-success' },
            json: openAICompletion(
              { content: 'hello', tool_calls: [toolCall] },
              { id: 'msg-1', finishReason: 'tool_calls', usage },
            ),
          },
    ));

    const streamed = await runGenerate(openAIProtocol, {
      module: testModule({ profile: WEATHER_PROFILE }),
      endpoint: aimockEndpoint(server().url),
    });
    const done = doneOutcome(streamed.outcome);
    expect(done.message).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'hello' }],
      toolCalls: [{
        type: 'function',
        id: 'call_1',
        name: 'weather',
        arguments: '{}',
      }],
      attributes: {
        source: 'llm',
        model: { provider: 'test', model: 'test-model' },
        finish,
        messageId: 'msg-1',
      },
    });
    expect(done.usage).toMatchObject({ inputOther: 8, output: 2 });
    expect(done.requestId).toBe('req-success');
    expect(done.timing).toMatchObject({
      firstTokenLatencyMs: expect.any(Number),
      streamDurationMs: expect.any(Number),
    });
    expect(streamed.events.map((event) => event.type)).toEqual([
      'llm.started',
      'llm.requested',
      'llm.delta.response_header',
      'llm.delta.request_id',
      'llm.delta.message_id',
      'llm.delta.part',
      'llm.delta.part',
      'llm.delta.usage',
      'llm.delta.tool_call_end',
      'llm.delta.finish',
      'llm.delta.timing',
      'llm.ended',
    ]);
    expect(streamed.events[1]).toMatchObject({
      type: 'llm.requested',
      provider: 'test',
      model: 'test-model',
      systemPromptHash: expect.any(String),
      toolsHash: expect.any(String),
      messageCount: 1,
      attempt: '1',
    });
    expect(streamed.events[1]).not.toHaveProperty('messages');
    expect(streamed.events[1]).not.toHaveProperty('tools');
    expect(streamed.events.at(-1)).toMatchObject({ type: 'llm.ended', outcome: done });

    const replayed = doneOutcome((await runGenerate(openAIProtocol, {
      module: testModule({ profile: WEATHER_PROFILE }),
      endpoint: aimockEndpoint(server().url),
      stream: false,
    })).outcome);
    expect(replayed.message.content).toEqual(done.message.content);
    expect(replayed.message.toolCalls).toEqual(done.message.toolCalls);
    expect(replayed.message.attributes).toMatchObject({ finish, messageId: 'msg-1' });
    expect(replayed.usage).toEqual(done.usage);
    expect(replayed.finish).toEqual(done.finish);
    expect(replayed.requestId).toBe(done.requestId);

    const encoded = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('run tool', { promptId: 'p-1', origin: { kind: 'user' } }),
        createAssistantMessage([], [{ type: 'function', id: 'call_1', name: 'weather', arguments: '{}' }]),
        createToolMessage('call_1', 'boom', { isError: true, stopTurn: true }),
      ],
    }));
    expect(encoded.params.messages).toEqual([
      { role: 'user', content: 'run tool' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'weather', arguments: '{}' } }],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: '<system>ERROR: Tool execution failed.</system>\nboom',
      },
    ]);
  });

  it('as a user, I want resolver failures to end without requested or synthetic delta events', async () => {
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: {
        resolvers: [{
          id: 'fail-resolution',
          resolve: async () => {
            throw new Error('resolver failed');
          },
        }],
      },
    });

    expect(result.outcome).toMatchObject({
      type: 'failed',
      error: { message: 'resolver failed' },
    });
    expect(result.events.map((event) => event.type)).toEqual([
      'llm.started',
      'llm.ended',
    ]);
    expect(server().llm.getRequests()).toHaveLength(0);
  });

  it('as a user, I want cancellation before generation to prevent any provider request', async () => {
    const controller = new AbortController();
    controller.abort('stop before start');

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      signal: controller.signal,
    });

    expect(result.outcome).toMatchObject({ type: 'aborted', message: null });
    expect(result.events.map((event) => event.type)).toEqual(['llm.started', 'llm.ended']);
    expect(server().llm.getRequests()).toHaveLength(0);
  });

  it('as a user, I want cancellation during resolution to prevent any provider request', async () => {
    const controller = new AbortController();
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      signal: controller.signal,
      policy: {
        resolvers: [{
          id: 'cancel-resolution',
          resolve: async (request) => {
            controller.abort('stop resolving');
            return request;
          },
        }],
      },
    });

    expect(result.outcome).toMatchObject({ type: 'aborted', message: null });
    expect(result.events.map((event) => event.type)).toEqual(['llm.started', 'llm.ended']);
    expect(server().llm.getRequests()).toHaveLength(0);
  });

  it.each([
    {
      request: 'streamed Gemini',
      outcome: 'done',
      run: (signal: AbortSignal) => {
        server().llm.on({ predicate: () => true }, rawMockResponse('gemini', { sse: { events: [GEMINI_REPLY] } }));
        return runGenerate(googleGenAIProtocol, {
          module: testModule(),
          endpoint: aimockEndpoint(server().url, '/v1beta'),
          signal,
        });
      },
    },
    {
      request: 'non-streaming Gemini',
      outcome: 'done',
      run: (signal: AbortSignal) => {
        server().llm.on({ predicate: () => true }, rawMockResponse('gemini', { json: GEMINI_REPLY }));
        return runGenerate(googleGenAIProtocol, {
          module: testModule(),
          endpoint: aimockEndpoint(server().url, '/v1beta'),
          stream: false,
          signal,
        });
      },
    },
    {
      request: 'rejected Gemini',
      outcome: 'failed',
      run: (signal: AbortSignal) => {
        server().llm.on({ predicate: () => true }, rawMockResponse('gemini', {
          status: 400,
          json: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'bad request' } },
        }));
        return runGenerate(googleGenAIProtocol, {
          module: testModule(),
          endpoint: aimockEndpoint(server().url, '/v1beta'),
          signal,
        });
      },
    },
    {
      request: 'streamed OpenAI',
      outcome: 'done',
      run: (signal: AbortSignal) => {
        server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
          sse: { events: [openAIChunk({ content: 'ok' }, { finishReason: 'stop' })] },
        }));
        return runGenerate(openAIProtocol, {
          module: testModule(),
          endpoint: aimockEndpoint(server().url),
          signal,
        });
      },
    },
    {
      request: 'streamed Anthropic',
      outcome: 'done',
      run: (signal: AbortSignal) => {
        server().llm.on({ predicate: () => true }, rawMockResponse('anthropic', {
          sse: { events: ANTHROPIC_STREAM, eventNames: true },
        }));
        return runGenerate(anthropicProtocol, {
          module: testModule(),
          endpoint: aimockEndpoint(server().url, ''),
          signal,
        });
      },
    },
  ])('as a long-running session, I want a finished $request request to leave no listener on my abort signal', async ({ outcome, run }) => {
    const session = new AbortController();
    const signal = AbortSignal.any([session.signal, new AbortController().signal]);

    const result = await run(signal);

    expect(result.outcome.type).toBe(outcome);
    expect(getEventListeners(signal, 'abort')).toEqual([]);
  });

  it('as an event consumer, I want resolver rewrites to emit a notice before the requested summary', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: { events: [openAIChunk({ content: 'ok' }, { finishReason: 'stop' })] },
    }));

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: {
        resolvers: [{
          id: 'test-resolver',
          resolve: async (request, { report }) => {
            report({ code: 'request_rewritten', message: 'Resolver rewrote the request.' });
            return { ...request, model: { ...request.model, cacheKey: 'resolved' } };
          },
        }],
      },
    });

    expect(result.outcome.type).toBe('done');
    expect(result.events.slice(0, 3).map((event) => event.type)).toEqual([
      'llm.started',
      'llm.notice',
      'llm.requested',
    ]);
    expect(result.events[1]).toMatchObject({
      type: 'llm.notice',
      notice: { source: 'test-resolver', code: 'request_rewritten' },
    });
    expect(server().llm.getRequests()[0]?.body).toMatchObject({ prompt_cache_key: 'resolved' });
  });

  it('as an event consumer, I want encoder adjustments to emit a notice within the requested attempt', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('anthropic', {
      headers: { 'request-id': 'req-notice' },
      json: {
        id: 'msg-notice',
        type: 'message',
        role: 'assistant',
        model: 'test-model',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    }));

    const result = await runGenerate(anthropicProtocol, {
      module: testModule({
        model: {
          spec: {
            provider: 'anthropic',
            name: 'test-model',
            capability: { thinking: true },
            thinking: { supportEfforts: ['low'] },
          },
          thinking: { effort: 'custom' },
          maxOutputTokens: 1024,
        },
      }),
      endpoint: aimockEndpoint(server().url, ''),
      stream: false,
    });

    expect(result.outcome.type).toBe('done');
    expect(result.events.slice(0, 3).map((event) => event.type)).toEqual([
      'llm.started',
      'llm.requested',
      'llm.notice',
    ]);
    expect(result.events[2]).toMatchObject({
      type: 'llm.notice',
      notice: {
        source: 'legalize-model',
        code: 'anthropic-thinking-effort-not-listed',
        data: { effort: 'custom', knownEfforts: ['low'] },
      },
    });

    const warnings: unknown[][] = [];
    const debugLogs: unknown[][] = [];
    setLog({
      debug: (...args) => debugLogs.push(args),
      info: () => {},
      warn: (...args) => warnings.push(args),
      error: () => {},
    });
    server().llm.clearFixtures();
    server().llm.clearRequests();
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      json: openAICompletion({ content: 'ok' }, { finishReason: 'stop' }),
    }));
    const duplicated = await runGenerate(kimiOpenAIProtocol, {
      module: testModule({
        profile: {
          tools: [
            { name: 'weather', description: 'old top', parameters: { type: 'object' } },
            {
              name: 'weather',
              description: 'new top',
              parameters: { type: 'object' },
              deferred: true,
            },
          ],
        },
        messages: [
          {
            role: 'system',
            content: [{ type: 'text', text: 'older' }],
            tools: [
              { name: 'weather', description: 'old system', parameters: { type: 'object' } },
              { name: 'local', description: 'old local', parameters: { type: 'object' } },
            ],
          },
          {
            role: 'system',
            content: [],
            tools: [
              { name: 'weather', description: 'new system', parameters: { type: 'object' } },
              { name: 'local', description: 'new local', parameters: { type: 'object' } },
            ],
          },
          {
            role: 'system',
            content: [],
            tools: [
              { name: 'weather', description: 'empty after dedupe', parameters: { type: 'object' } },
            ],
          },
          { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        ],
      }),
      endpoint: aimockEndpoint(server().url),
      stream: false,
    });

    expect(duplicated.outcome.type).toBe('done');
    expect(duplicated.events.filter((event) => event.type === 'llm.notice')).toMatchObject([
      {
        notice: {
          source: 'legalize-tools',
          code: 'duplicate_tool_declaration',
          data: { name: 'weather', kept: 'profile.tools[1]', dropped: 4 },
        },
      },
      {
        notice: {
          source: 'legalize-tools',
          code: 'duplicate_tool_declaration',
          data: { name: 'local', kept: 'messages[1].tools[1]', dropped: 1 },
        },
      },
    ]);
    expect(warnings).toMatchObject([
      [{ name: 'weather', kept: 'profile.tools[1]', dropped: 4 }, expect.any(String)],
      [{ name: 'local', kept: 'messages[1].tools[1]', dropped: 1 }, expect.any(String)],
    ]);
    expect(debugLogs).toContainEqual([{ pass: 'with-capabilities' }, 'llm encode stage']);
    expect(debugLogs).toContainEqual([{ pass: 'legalize-tools' }, 'llm encode stage']);
    expect(server().llm.getRequests()[0]?.body).toMatchObject({
      tools: [{
        type: 'function',
        function: { name: 'weather', description: 'new top', parameters: { type: 'object' } },
      }],
      messages: [
        { role: 'system', content: 'older' },
        {
          role: 'system',
          tools: [{
            type: 'function',
            function: { name: 'local', description: 'new local', parameters: { type: 'object' } },
          }],
        },
        { role: 'system', content: '' },
        { role: 'user', content: 'hi' },
      ],
    });
  });
});
