import { describe, expect, it } from 'vitest';

import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { runLlmRequest } from '@moonshot-ai/core/llm/policy/policy';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import type { Protocol } from '@moonshot-ai/core/llm/protocol/protocol';
import type { FinishInfo, LlmRemoteErrorMessage } from '@moonshot-ai/core/llm/response';

import { createOAuthCredentialProvider } from '../../credentials/credentials';

interface FakeChunk {
  readonly text?: string;
  readonly finish?: FinishInfo;
}

async function* streamOf(chunks: readonly FakeChunk[]): AsyncGenerator<FakeChunk> {
  for (const chunk of chunks) yield chunk;
}

async function runCase(decodedError: LlmRemoteErrorMessage) {
  const tokenOptions: Array<boolean | undefined> = [];
  const retryReasons: string[] = [];
  let llmAttempts = 0;

  const okChunks: readonly FakeChunk[] = [
    { text: 'recovered', finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
  ];
  const protocol: Protocol = {
    media: { kinds: {} },
    encode: (module) => module.content.messages,
    client: () => null,
    send: async () => ({ body: okChunks, headers: { 'x-request-id': 'req-ok' } }),
    sendStream: async () => {
      llmAttempts += 1;
      if (llmAttempts === 1) throw new Error('llm rejected');
      return { body: streamOf(okChunks), headers: { 'x-request-id': 'req-ok' } };
    },
    decoder: (_module, sink) => ({
      push: (chunk: FakeChunk) => {
        if (chunk.text !== undefined) sink.onDelta({ type: 'text', text: chunk.text });
        if (chunk.finish !== undefined) sink.onFinish(chunk.finish);
      },
      end: () => {},
    }),
    replay: (response) => response,
    requestId: (headers) => headers['x-request-id'],
    decodeError: () => decodedError,
  };

  const provider = createOAuthCredentialProvider(async (options) => {
    tokenOptions.push(options?.force);
    return `token-${tokenOptions.length}`;
  });

  const outcome = await runLlmRequest(
    {
      protocol: { base: protocol, stream: true },
      model: { spec: { provider: 'kimi', name: 'test-model' } },
      content: { messages: [createUserMessage('hi')] },
      endpoint: { credentials: provider },
      policy: { recoveries: [credentialRecovery], retry: { maxAttemptsPerStep: 4 } },
    },
    {
      signal: new AbortController().signal,
      onEvent: (event) => {
        if (event.type === 'llm.retry') retryReasons.push(event.reason);
      },
    },
  );

  const forceTokenCalls = tokenOptions.filter((value) => value === true).length;
  return { outcome, forceTokenCalls, llmAttempts, retryReasons };
}

describe('createOAuthCredentialProvider with credentialRecovery policy', () => {
  it('does not force-refresh tokens when a 401 response is classified as rate_limit', async () => {
    const result = await runCase({
      kind: 'rate_limit',
      message: 'rate limited',
      statusCode: 401,
      retryable: true,
      requestId: null,
      retryAfterMs: null,
      headers: null,
    });

    expect(result.outcome.type).toBe('done');
    expect(result.forceTokenCalls).toBe(0);
    expect(result.llmAttempts).toBe(2);
    expect(result.retryReasons).toEqual(['backoff']);
  });

  it('still force-refreshes tokens once for an auth-classified 401 response', async () => {
    const result = await runCase({
      kind: 'auth',
      message: 'unauthorized',
      statusCode: 401,
      retryable: false,
      requestId: null,
      retryAfterMs: null,
      headers: null,
    });

    expect(result.outcome.type).toBe('done');
    expect(result.forceTokenCalls).toBe(1);
    expect(result.llmAttempts).toBe(2);
    expect(result.retryReasons).toEqual(['recovery']);
  });
});
