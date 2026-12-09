import { describe, expect, it } from 'bun:test';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';

import {
  asyncChunks,
  doneOutcome,
  failedOutcome,
  openAIChunk,
  runGenerate,
  testModule,
} from '../harness';

describe('LLM stream adversarial input', () => {
  it('accumulates tool-call arguments split across chunks before the name arrives', async () => {
    const protocol = {
      ...openAIProtocol,
      sendStream: () =>
        Promise.resolve({
          body: asyncChunks([
            openAIChunk({ tool_calls: [{ index: 0, id: 'call_1', function: { arguments: '{"ci' } }] }),
            openAIChunk({ tool_calls: [{ index: 0, function: { arguments: 'ty":"Paris"}' } }] }),
            openAIChunk({ tool_calls: [{ index: 0, function: { name: 'weather', arguments: '' } }] }),
            openAIChunk({}, { finishReason: 'tool_calls' }),
          ]),
          headers: {},
        }),
    };
    const result = await runGenerate(protocol, { module: testModule() });
    expect(doneOutcome(result.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_1', name: 'weather', arguments: '{"city":"Paris"}' },
    ]);
  });

  it('applies usage that arrives without a choices array', async () => {
    const protocol = {
      ...openAIProtocol,
      sendStream: () =>
        Promise.resolve({
          body: asyncChunks([
            { id: 'msg-1', usage: { prompt_tokens: 5, completion_tokens: 2 } },
            openAIChunk({ content: 'ok' }, { finishReason: 'stop' }),
          ]),
          headers: {},
        }),
    };
    const result = await runGenerate(protocol, { module: testModule() });
    expect(doneOutcome(result.outcome).usage).toMatchObject({ inputOther: 5, output: 2 });
    expect(result.events.filter((event) => event.type === 'llm.delta.usage')).toHaveLength(1);
  });

  it('keeps the streamed delta and classifies an error raised after it', async () => {
    const protocol = {
      ...openAIProtocol,
      sendStream: () =>
        Promise.resolve({
          body: (async function* () {
            await Promise.resolve();
            yield openAIChunk({ content: 'partial' });
            throw new Error('stream exploded');
          })(),
          headers: {},
        }),
    };
    const result = await runGenerate(protocol, { module: testModule() });
    const failed = failedOutcome(result.outcome);
    expect(failed.error).toMatchObject({
      kind: 'provider',
      message: 'Error: stream exploded',
      retryable: true,
    });
    expect(result.events.filter((event) => event.type === 'llm.delta.part')).toHaveLength(1);
  });

  it('settles when the done marker lacks a trailing newline', async () => {
    const sse = [
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":0,"model":"test-model","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
    ].join('\n');
    const fetch = (() =>
      Promise.resolve(
        new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )) as unknown as typeof globalThis.fetch;
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: {
        baseUrl: 'https://example.test/v1',
        credentials: { resolve: () => ({ apiKey: 'test-key' }) },
        fetch,
      },
    });
    const done = doneOutcome(result.outcome);
    expect(done.message.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(done.finish).toEqual({ finishReason: 'completed', rawFinishReason: 'stop' });
  });

  it('ignores a repeated finish reason on the same stream', async () => {
    const protocol = {
      ...openAIProtocol,
      sendStream: () =>
        Promise.resolve({
          body: asyncChunks([
            openAIChunk({ content: 'x' }, { finishReason: 'stop' }),
            openAIChunk({}, { finishReason: 'stop' }),
          ]),
          headers: {},
        }),
    };
    const result = await runGenerate(protocol, { module: testModule() });
    const done = doneOutcome(result.outcome);
    expect(done.message.content).toEqual([{ type: 'text', text: 'x' }]);
    expect(done.finish).toEqual({ finishReason: 'completed', rawFinishReason: 'stop' });
  });
});
