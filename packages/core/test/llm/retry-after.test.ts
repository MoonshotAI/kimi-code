import { describe, expect, it } from 'bun:test';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { parseRetryAfterMs } from '#/llm/protocol/kit/http';
import { clampRetryDelayMs, readRetryAfterMs } from '#/llm/policy/retry';
import type { LlmRemoteErrorMessage } from '@moonshot-ai/core/llm/response';

import { runGenerate, testModule } from './harness';

const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

describe('retry-after bounds', () => {
  it('clamps a retry-after header to the maximum timer delay', () => {
    expect(parseRetryAfterMs({ 'retry-after': '1' })).toBe(1_000);
    expect(parseRetryAfterMs({ 'retry-after': '9999999999' })).toBe(MAX_TIMER_DELAY_MS);
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '2147483648' }))).toBe(MAX_TIMER_DELAY_MS);
  });

  it('clamps a retry-after carried on a status error', () => {
    const error: LlmRemoteErrorMessage = {
      kind: 'rate_limit',
      message: 'slow down',
      statusCode: 429,
      requestId: null,
      retryAfterMs: 2 ** 40,
      headers: null,
      retryable: true,
    };
    expect(readRetryAfterMs(error)).toBe(MAX_TIMER_DELAY_MS);
  });

  it('never produces a delay outside the timer range', () => {
    expect(clampRetryDelayMs(2 ** 31)).toBe(MAX_TIMER_DELAY_MS);
    expect(clampRetryDelayMs(Number.NaN)).toBe(0);
    expect(clampRetryDelayMs(-5)).toBe(0);
    expect(clampRetryDelayMs(1_500)).toBe(1_500);
  });

  it('does not retry immediately when the provider asks for an out-of-range delay', async () => {
    let sends = 0;
    const protocol = {
      ...openAIProtocol,
      sendStream: async () => {
        sends += 1;
        throw Object.assign(new Error('rate limited'), { status: 429 });
      },
      decodeError: (): LlmRemoteErrorMessage => ({
        kind: 'rate_limit',
        message: 'rate limited',
        statusCode: 429,
        requestId: null,
        retryAfterMs: 2 ** 31,
        headers: null,
        retryable: true,
      }),
    };

    const controller = new AbortController();
    const pending = runGenerate(protocol, {
      module: testModule(),
      signal: controller.signal,
      maxAttemptsPerStep: 2,
    });
    await Bun.sleep(150);
    expect(sends).toBe(1);
    controller.abort();
    await pending;
    expect(sends).toBe(1);
  });
});
