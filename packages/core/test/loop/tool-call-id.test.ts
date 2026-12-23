import { describe, expect, it } from 'vitest';

import { openAIProtocol, type OpenAIRawChunk } from '#/llm/builtin/protocol/openai/index';
import { createUserMessage, type ToolCallPart } from '#/llm/message';
import { createLlmRequesterExecution } from '#/llm/policy/policy';
import { createRequester } from '#/llm/requester';
import type { LlmRemoteErrorMessage } from '#/llm/response';
import type { LoopToolContext } from '#/loop/create-loop';
import { createLoop, type LoopEmitted } from '#/loop/index';
import { ToolExecutor } from '#/tool/tool-executor';

function chunk(delta: Record<string, unknown>, finishReason: string | null = null): OpenAIRawChunk {
  return { id: 'chatcmpl-loop', choices: [{ delta, finish_reason: finishReason }] };
}

async function* streamOf(chunks: readonly OpenAIRawChunk[]): AsyncGenerator<OpenAIRawChunk> {
  yield* chunks;
}

describe('streamed toolCallId through the real llm pipeline into loop events', () => {
  it('carries normalized toolCallId across interleaved tools, steps, and mid-stream retries', async () => {
    const executed: { name: string; args: unknown }[] = [];
    let requestCount = 0;
    const protocol = openAIProtocol.with({
      sendStream: async () => {
        requestCount += 1;
        if (requestCount === 1) {
          return {
            headers: { 'x-request-id': 'req-step-1' },
            body: streamOf([
              chunk({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'alpha', arguments: '{"v":' } }] }),
              chunk({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'beta', arguments: '' } }] }),
              chunk({ tool_calls: [{ index: 1, function: { arguments: '{"w":2}' } }] }),
              chunk({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] }),
              chunk({}, 'tool_calls'),
            ]),
          };
        }
        if (requestCount === 2) {
          return {
            headers: { 'x-request-id': 'req-step-2-failed' },
            body: (async function* () {
              yield chunk({ tool_calls: [{ index: 0, id: 'call_old', type: 'function', function: { name: 'alpha', arguments: '{"v":' } }] });
              yield chunk({ tool_calls: [{ index: 0, function: { arguments: '99' } }] });
              throw new Error('stream reset mid-tool-call');
            })(),
          };
        }
        if (requestCount === 3) {
          return {
            headers: { 'x-request-id': 'req-step-2-retried' },
            body: streamOf([
              chunk({ tool_calls: [{ index: 0, id: 'call_new', type: 'function', function: { name: 'alpha', arguments: '' } }] }),
              chunk({ tool_calls: [{ index: 0, function: { arguments: '{"v":3}' } }] }),
              chunk({}, 'tool_calls'),
            ]),
          };
        }
        return {
          headers: { 'x-request-id': 'req-step-3' },
          body: streamOf([chunk({ content: 'all done' }, 'stop')]),
        };
      },
      decodeError: (error): LlmRemoteErrorMessage => ({
        kind: 'rate_limit',
        message: error instanceof Error ? error.message : String(error),
        statusCode: 429,
        requestId: null,
        retryAfterMs: 0,
        headers: null,
        retryable: true,
      }),
    });
    const requester = createRequester(createLlmRequesterExecution()).with({
      protocol: { base: protocol, stream: true },
      endpoint: {},
      model: { spec: { provider: 'openai', name: 'test-model' } },
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });
    const declarations = [
      { name: 'alpha', description: 'alpha', parameters: { type: 'object' } },
      { name: 'beta', description: 'beta', parameters: { type: 'object' } },
    ];
    const executor = new ToolExecutor<LoopToolContext>(declarations.map((tool) => ({
      ...tool,
      execute: async ({ args }) => {
        executed.push({ name: tool.name, args });
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    })));
    const loop = createLoop({ requester, executor, input: { profile: { tools: declarations } } });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const outcome = await loop.runTurn(createUserMessage('run tools'));
    await loop.close();

    expect(outcome.type).toBe('done');
    expect(requestCount).toBe(4);
    expect(executed).toEqual([
      { name: 'alpha', args: { v: 1 } },
      { name: 'beta', args: { w: 2 } },
      { name: 'alpha', args: { v: 3 } },
    ]);

    const fragments = events.flatMap((event) =>
      event.type === 'llm.delta.part' && event.part.type === 'tool_call_part'
        ? [{ turnId: event.turnId, step: event.step, part: event.part satisfies ToolCallPart }]
        : []);
    expect(fragments).toEqual([
      {
        turnId: 0,
        step: 1,
        part: { type: 'tool_call_part', argumentsPart: '{"w":2}', index: 1, toolCallId: 'call_b' },
      },
      {
        turnId: 0,
        step: 1,
        part: { type: 'tool_call_part', argumentsPart: '1}', index: 0, toolCallId: 'call_a' },
      },
      {
        turnId: 0,
        step: 2,
        part: { type: 'tool_call_part', argumentsPart: '99', index: 0, toolCallId: 'call_old' },
      },
      {
        turnId: 0,
        step: 2,
        part: { type: 'tool_call_part', argumentsPart: '{"v":3}', index: 0, toolCallId: 'call_new' },
      },
    ]);
  });
});
