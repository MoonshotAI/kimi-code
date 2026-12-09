import { describe, expect, it } from 'bun:test';

import type { StreamedMessagePart, ToolCall } from '@moonshot-ai/core/llm/message';
import type { FinishInfo } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { googleAIPlanProtocol } from '#/llm/builtin/protocol/google-ai-plan/index';
import { createDecoder, decodeError, GoogleAIPlanHttpError, replay } from '#/llm/builtin/protocol/google-ai-plan/decode';
import type { GoogleAIPlanOptions } from '#/llm/builtin/protocol/google-ai-plan/index';
import type { LlmModule } from '#/llm/protocol/protocol';

const tool = {
  name: 'get_weather',
  description: 'Get the weather for a city.',
  parameters: { type: 'object', properties: { city: { type: 'string' } } },
};

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

function queuedFetch(
  requests: Request[],
  responses: Response[],
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return (input, init) => {
    requests.push(new Request(requestUrl(input), init));
    const response = responses.shift();
    if (response === undefined) throw new Error('unexpected request');
    return Promise.resolve(response);
  };
}

function moduleOf(
  model: string,
  options: {
    readonly thinking?: string;
    readonly messages?: LlmModule<GoogleAIPlanOptions>['content']['messages'];
    readonly sampling?: LlmModule<GoogleAIPlanOptions>['model']['sampling'];
  } = {},
): LlmModule<GoogleAIPlanOptions> {
  return {
    model: {
      spec: { provider: 'google-ai-plan', name: model },
      ...(options.thinking === undefined ? {} : { thinking: { effort: options.thinking } }),
      maxOutputTokens: 4096,
      ...(options.sampling === undefined ? {} : { sampling: options.sampling }),
    },
    profile: { systemPrompt: 'You are a coding agent.', tools: [tool] },
    content: {
      messages: options.messages ?? [
        { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      ],
    },
    options: undefined,
  };
}

describe('google-ai-plan encode', () => {
  it('encodes system, tools, text, and thinking for Hydrogen', () => {
    const request = googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen', { thinking: 'high' }));
    expect(request.params.model).toBe('gemini-4-hydrogen');
    expect(request.params.system_instruction).toBe('You are a coding agent.');
    expect(request.params.stream).toBe(true);
    expect(request.params.store).toBe(false);
    expect(request.params.generation_config.thinking_level).toBe('high');
    expect(request.params.generation_config.thinking_summaries).toBe('auto');
    expect(request.params.generation_config.max_output_tokens).toBe(4096);
    expect(request.params.tools).toEqual([
      { type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters },
    ]);
    expect(request.params.input).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: 'hello' }] },
    ]);
  });

  it('maps xhigh to xhigh on Neon and to high on Carbon', () => {
    expect(
      googleAIPlanProtocol.encode(moduleOf('gemini-4-neon', { thinking: 'xhigh' })).params
        .generation_config.thinking_level,
    ).toBe('xhigh');
    expect(
      googleAIPlanProtocol.encode(moduleOf('gemini-4-carbon', { thinking: 'xhigh' })).params
        .generation_config.thinking_level,
    ).toBe('high');
  });

  it('rejects off and minimal thinking', () => {
    expect(() => googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen', { thinking: 'off' }))).toThrow();
    expect(() =>
      googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen', { thinking: 'minimal' })),
    ).toThrow();
  });

  it('encodes assistant tool calls and tool results with raw ids', () => {
    const toolCall: ToolCall = {
      type: 'function',
      id: 'get_weather_raw_abcd1234',
      rawId: 'raw-1',
      name: 'get_weather',
      arguments: '{"city":"Shanghai"}',
    };
    const request = googleAIPlanProtocol.encode(
      moduleOf('gemini-4-hydrogen', {
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'weather?' }] },
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'checking' }],
            toolCalls: [toolCall],
          },
          {
            role: 'tool',
            content: [{ type: 'text', text: 'sunny' }],
            toolCallId: toolCall.id,
          },
        ],
      }),
    );
    expect(request.params.input).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: 'weather?' }] },
      { type: 'model_output', content: [{ type: 'text', text: 'checking' }] },
      {
        type: 'function_call',
        id: 'raw-1',
        name: 'get_weather',
        arguments: { city: 'Shanghai' },
        signature: 'skip_thought_signature_validator',
      },
      {
        type: 'function_result',
        call_id: 'raw-1',
        name: 'get_weather',
        result: 'sunny',
      },
    ]);
  });

  it('encodes tool result media as Interactions content', () => {
    const toolCall: ToolCall = {
      type: 'function',
      id: 'get_weather_raw_abcd1234',
      rawId: 'raw-2',
      name: 'get_weather',
      arguments: '{"city":"Shanghai"}',
    };
    const request = googleAIPlanProtocol.encode(
      moduleOf('gemini-4-hydrogen', {
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'weather?' }] },
          {
            role: 'assistant',
            content: [],
            toolCalls: [toolCall],
          },
          {
            role: 'tool',
            toolCallId: toolCall.id,
            content: [
              { type: 'text', text: 'chart' },
              { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
            ],
          },
        ],
      }),
    );
    expect(request.params.input.at(-1)).toEqual({
      type: 'function_result',
      call_id: 'raw-2',
      name: 'get_weather',
      result: [
        { type: 'text', text: 'chart' },
        { type: 'image', data: 'AAAA', mime_type: 'image/png' },
      ],
    });
  });

  it('rejects response formats and unsupported sampling parameters', () => {
    const withFormat: LlmModule<GoogleAIPlanOptions> = {
      ...moduleOf('gemini-4-hydrogen'),
      model: {
        ...moduleOf('gemini-4-hydrogen').model,
        responseFormat: { type: 'json_object' },
      },
    };
    expect(() => googleAIPlanProtocol.encode(withFormat)).toThrow(
      "The 'json_object' response format is not supported by this protocol.",
    );
    expect(() =>
      googleAIPlanProtocol.encode(
        moduleOf('gemini-4-hydrogen', { sampling: { topK: 10 } }),
      ),
    ).toThrow();
  });
});

describe('google-ai-plan decode', () => {
  it('decodes text, thought signature, usage, and finish', () => {
    const parts: StreamedMessagePart[] = [];
    const usages: Partial<TokenUsage>[] = [];
    const finishes: FinishInfo[] = [];
    const decoder = createDecoder({
      onDelta: (part) => parts.push(part),
      onFinish: (finish) => finishes.push(finish),
      onMessageId: () => {},
      onUsage: (usage) => usages.push(usage),
      onError: (error) => {
        throw new Error(error.message);
      },
      onToolCallEnd: () => {},
    }, 'gemini-4-hydrogen');
    decoder.push({ event_type: 'interaction.created', interaction: { id: 'interaction-1' } });
    decoder.push({
      event_type: 'step.start',
      index: 0,
      step: { type: 'thought', summary: [{ type: 'text', text: 'thinking' }] },
    });
    decoder.push({
      event_type: 'step.delta',
      index: 0,
      delta: { type: 'thought_signature', signature: 'sig-1' },
    });
    decoder.push({ event_type: 'step.stop', index: 0 });
    decoder.push({
      event_type: 'step.start',
      index: 1,
      step: { type: 'model_output', content: [{ type: 'text', text: 'OK' }] },
    });
    decoder.push({
      event_type: 'interaction.completed',
      interaction: {
        id: 'interaction-1',
        status: 'completed',
        usage: {
          total_input_tokens: 100,
          total_cached_tokens: 20,
          total_output_tokens: 5,
          total_thought_tokens: 3,
        },
      },
    });
    expect(parts).toContainEqual({ type: 'think', think: 'thinking' });
    expect(parts).toContainEqual({ type: 'think', think: '', encrypted: 'sig-1' });
    expect(parts).toContainEqual({ type: 'text', text: 'OK' });
    expect(usages.at(-1)).toMatchObject({
      inputOther: 80,
      output: 8,
      inputCacheRead: 20,
      inputCacheCreation: 0,
    });
    expect(finishes.at(-1)).toEqual({ finishReason: 'completed', rawFinishReason: 'completed' });
  });

  it('decodes a streamed function call and reports its end', () => {
    const parts: StreamedMessagePart[] = [];
    let ended = 0;
    const decoder = createDecoder({
      onDelta: (part) => parts.push(part),
      onFinish: () => {},
      onMessageId: () => {},
      onUsage: () => {},
      onError: () => {},
      onToolCallEnd: () => {
        ended += 1;
      },
    }, 'gemini-4-hydrogen');
    decoder.push({
      event_type: 'step.start',
      index: 0,
      step: { type: 'function_call', id: 'call-1', name: 'get_weather', signature: 'sig-2' },
    });
    decoder.push({
      event_type: 'step.delta',
      index: 0,
      delta: { type: 'arguments_delta', arguments: '{"city":"Shanghai"}' },
    });
    decoder.push({ event_type: 'step.stop', index: 0 });
    const call = parts.find((part): part is ToolCall => part.type === 'function');
    expect(call).toMatchObject({
      type: 'function',
      rawId: 'call-1',
      name: 'get_weather',
      arguments: '{"city":"Shanghai"}',
      extras: { thought_signature_b64: 'sig-2' },
    });
    expect(ended).toBe(1);
  });

  it('finalizes a function call when the stream ends without step.stop', () => {
    const parts: StreamedMessagePart[] = [];
    let ended = 0;
    const decoder = createDecoder(
      {
        onDelta: (part) => parts.push(part),
        onFinish: () => {
          throw new Error('unexpected finish');
        },
        onMessageId: () => {
          throw new Error('unexpected message id');
        },
        onUsage: () => {
          throw new Error('unexpected usage');
        },
        onError: (error) => {
          throw new Error(error.message);
        },
        onToolCallEnd: () => {
          ended += 1;
        },
      },
      'gemini-4-hydrogen',
    );
    decoder.push({
      event_type: 'step.start',
      index: 0,
      step: { type: 'function_call', id: 'call-1', name: 'get_weather' },
    });
    decoder.push({
      event_type: 'step.delta',
      index: 0,
      delta: { type: 'arguments_delta', arguments: '{"city":"Shanghai"}' },
    });
    decoder.end();
    const call = parts.find((part): part is ToolCall => part.type === 'function');
    expect(call).toMatchObject({
      type: 'function',
      rawId: 'call-1',
      name: 'get_weather',
      arguments: '{"city":"Shanghai"}',
    });
    expect(ended).toBe(1);
  });

  it('names the model in a stream error that has no message', () => {
    const errors: string[] = [];
    const decoder = createDecoder(
      {
        onDelta: () => {},
        onFinish: () => {},
        onMessageId: () => {},
        onUsage: () => {},
        onError: (error) => {
          errors.push(error.message);
        },
        onToolCallEnd: () => {},
      },
      'gemini-4-hydrogen',
    );
    decoder.push({ event_type: 'error', error: {} });
    expect(errors).toEqual(['Google AI plan stream error (gemini-4-hydrogen)']);
  });

  it('rejects a replay that is not an array', () => {
    expect(() => replay({})).toThrow('Google AI plan replay expects an array of stream events.');
  });

  it('maps HTTP errors to quota, rate-limit, and auth errors', () => {
    const quota = decodeError(new GoogleAIPlanHttpError(402, 'quota'));
    expect(quota).toMatchObject({ kind: 'quota_exhausted', retryable: false });
    const rate = decodeError(new GoogleAIPlanHttpError(429, 'slow', null, 1500));
    expect(rate).toMatchObject({ kind: 'rate_limit', retryable: true, retryAfterMs: 1500 });
    const auth = decodeError(new GoogleAIPlanHttpError(401, 'login'));
    expect(auth).toMatchObject({ kind: 'auth', retryable: false });
  });
});

describe('google-ai-plan transport', () => {
  it('sends the Interactions request with a bearer token and parses SSE', async () => {
    const requests: Request[] = [];
    const sse = [
      'data: {"event_type":"interaction.created","interaction":{"id":"i1"}}',
      '',
      'data: {"event_type":"interaction.completed","interaction":{"id":"i1","status":"completed"}}',
      '',
    ].join('\n');
    const fakeFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      requests.push(new Request(requestUrl(input), init));
      return Promise.resolve(
        new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      );
    };
    const client = googleAIPlanProtocol.client(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'token', fetch: fakeFetch },
      undefined,
    );
    const request = googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen'));
    const reply = await googleAIPlanProtocol.sendStream(client, request, new AbortController().signal);
    const events: unknown[] = [];
    for await (const event of reply.body) events.push(event);
    expect(events).toHaveLength(2);
    expect(requests).toHaveLength(1);
    const sent = requests[0];
    expect(sent?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota',
    );
    expect(sent?.headers.get('authorization')).toBe('Bearer token');
    const body = (await sent?.json()) as Record<string, unknown>;
    expect(body['model']).toBe('gemini-4-hydrogen');
  });

  it('re-requests with the continuation token after requires_continuation', async () => {
    const requests: Request[] = [];
    const first = new Response(
      'data: {"event_type":"interaction.completed","interaction":{"status":"requires_continuation","continuation_token":"cont-1"}}\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
    const second = new Response(
      'data: {"event_type":"interaction.completed","interaction":{"status":"completed"}}\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
    const client = googleAIPlanProtocol.client(
      {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'token',
        fetch: queuedFetch(requests, [first, second]),
      },
      undefined,
    );
    const request = googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen'));
    const reply = await googleAIPlanProtocol.sendStream(client, request, new AbortController().signal);
    const events: unknown[] = [];
    for await (const event of reply.body) events.push(event);
    expect(events).toHaveLength(2);
    expect(requests).toHaveLength(2);
    const continued = (await requests[1]?.json()) as Record<string, unknown>;
    expect(continued['continuation_token']).toBe('cont-1');
  });

  it('rejects malformed SSE JSON instead of dropping the event', async () => {
    const fakeFetch = (): Promise<Response> =>
      Promise.resolve(
        new Response('data: {not json}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
    const client = googleAIPlanProtocol.client(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'token', fetch: fakeFetch },
      undefined,
    );
    const request = googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen'));
    const reply = await googleAIPlanProtocol.sendStream(
      client,
      request,
      new AbortController().signal,
    );
    let caught: unknown;
    try {
      await collect(reply.body);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('Invalid Google AI plan stream event');
  });

  it('rejects an SSE response with no body', async () => {
    const fakeFetch = (): Promise<Response> =>
      Promise.resolve(new Response(null, { status: 200 }));
    const client = googleAIPlanProtocol.client(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'token', fetch: fakeFetch },
      undefined,
    );
    const request = googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen'));
    const reply = await googleAIPlanProtocol.sendStream(
      client,
      request,
      new AbortController().signal,
    );
    let caught: unknown;
    try {
      await collect(reply.body);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('no body');
  });

  it('collects streamed events for non-streaming send', async () => {
    const fakeFetch = (): Promise<Response> =>
      Promise.resolve(
        new Response(
          'data: {"event_type":"interaction.completed","interaction":{"status":"completed"}}\n\n',
          {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          },
        ),
      );
    const client = googleAIPlanProtocol.client(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'token', fetch: fakeFetch },
      undefined,
    );
    const request = googleAIPlanProtocol.encode(moduleOf('gemini-4-hydrogen'));
    const reply = await googleAIPlanProtocol.send(client, request, new AbortController().signal);
    expect(reply.body).toHaveLength(1);
  });
});
