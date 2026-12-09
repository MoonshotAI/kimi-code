import { describe, expect, it } from 'vitest';

import { errorRulesPatch, type ErrorRule } from '#/llm/protocol/rules/error-rules';
import type { DecodeSink, Decoder } from '#/llm/protocol/protocol';
import type { LlmRemoteErrorMessage } from '#/llm/response';

function fakeBase(
  decoded: LlmRemoteErrorMessage,
  overrides?: {
    readonly decodeError?: (error: unknown, source?: 'stream') => LlmRemoteErrorMessage;
    readonly onPush?: (sink: DecodeSink) => void;
  },
) {
  return {
    decodeError: overrides?.decodeError ?? (() => decoded),
    decoder: (_module: unknown, sink: DecodeSink): Decoder => ({
      push: () => overrides?.onPush?.(sink),
      end: () => {},
    }),
  };
}

describe('errorRulesPatch', () => {
  it('refines errors matching all given conditions and preserves decoded metadata', () => {
    const rules = [
      {
        when: {
          kinds: ['rate_limit'],
          statusCode: [429],
          codes: ['quota_code'],
          message: [/usage limit/],
        },
        to: { kind: 'quota_exhausted', retryable: false },
      },
    ] as const satisfies readonly ErrorRule[];
    const decoded: LlmRemoteErrorMessage = {
      kind: 'rate_limit',
      message: '5-Hour Usage Limit',
      statusCode: 429,
      requestId: 'req-1',
      retryAfterMs: 2500,
      headers: { 'x-trace-id': 'trace-1' },
      retryable: true,
    };
    const { decodeError } = errorRulesPatch(rules, () => ['quota_code'])(fakeBase(decoded));

    expect(decodeError({ status: 429 })).toMatchObject({
      kind: 'quota_exhausted',
      message: '5-Hour Usage Limit',
      statusCode: 429,
      requestId: 'req-1',
      retryAfterMs: 2500,
      headers: { 'x-trace-id': 'trace-1' },
      retryable: false,
    });
  });

  it('refines stream onError by decoded code using the first matching rule', () => {
    const rules = [
      { when: { codes: ['busy_code'] }, to: { kind: 'overloaded', retryable: true } },
      { when: { codes: ['busy_code'] }, to: { kind: 'quota_exhausted', retryable: false } },
    ] as const satisfies readonly ErrorRule[];
    const decoded: LlmRemoteErrorMessage = {
      kind: 'status',
      message: 'busy',
      statusCode: 503,
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: false,
      code: 'busy_code',
    };
    const errors: LlmRemoteErrorMessage[] = [];
    const patched = errorRulesPatch(rules)(
      fakeBase(decoded, { onPush: (sink) => sink.onError(decoded) }),
    );
    const streamDecoder = patched.decoder({}, {
      onDelta: () => {},
      onFinish: () => {},
      onMessageId: () => {},
      onUsage: () => {},
      onError: (error) => errors.push(error),
      onToolCallEnd: () => {},
    });

    streamDecoder.push({});
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      kind: 'overloaded',
      message: 'busy',
      statusCode: 503,
      retryable: true,
    });
  });

  it('forwards source and matches rawError status without fabricating decoded statusCode', () => {
    const rules = [
      {
        when: { statusCode: [403] },
        to: { kind: 'rate_limit', retryable: true },
      },
    ] as const satisfies readonly ErrorRule[];
    const decoded: LlmRemoteErrorMessage = {
      kind: 'status',
      message: 'concurrent request limit',
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: false,
    };
    const sources: Array<string | undefined> = [];
    const { decodeError } = errorRulesPatch(rules)(
      fakeBase(decoded, {
        decodeError: (_error, source) => {
          sources.push(source);
          return decoded;
        },
      }),
    );

    const result = decodeError({ status: 403 }, 'stream');
    expect(sources).toEqual(['stream']);
    expect(result).toMatchObject({ kind: 'rate_limit', message: 'concurrent request limit', retryable: true });
    expect(result).not.toHaveProperty('statusCode');
  });

  it('returns unmatched status errors by reference', () => {
    const rules = [
      { when: { kinds: ['rate_limit'], message: [/quota/] }, to: { kind: 'quota_exhausted', retryable: false } },
    ] as const satisfies readonly ErrorRule[];
    const decoded: LlmRemoteErrorMessage = {
      kind: 'rate_limit',
      message: 'too many requests',
      statusCode: 429,
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: true,
    };
    const { decodeError } = errorRulesPatch(rules, () => ['quota_code'])(fakeBase(decoded));

    expect(decodeError({ status: 429 })).toBe(decoded);
  });

  it.each([
    { kind: 'abort', message: 'quota limit', retryable: false },
    { kind: 'connection', message: 'quota limit', retryable: false },
    { kind: 'timeout', message: 'quota limit', retryable: false },
    { kind: 'unknown', message: 'quota limit', retryable: false },
    { kind: 'provider', message: 'quota limit', retryable: false },
  ] satisfies readonly LlmRemoteErrorMessage[])(
    'never rewrites $kind errors even when codes and message match',
    (decoded) => {
      const rules = [
        {
          when: { codes: ['limit_code'], message: [/limit/] },
          to: { kind: 'overloaded', retryable: true },
        },
      ] as const satisfies readonly ErrorRule[];
      const { decodeError } = errorRulesPatch(rules, () => ['limit_code'])(fakeBase(decoded));

      expect(decodeError(new Error('quota limit'))).toBe(decoded);
    },
  );
});
