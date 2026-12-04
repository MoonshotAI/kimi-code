import { describe, expect, it } from 'bun:test';

import '#/errors';
import { Error2 } from '#/_base/errors/errors';
import { fromErrorPayload, toErrorPayload } from '#/_base/errors/serialize';

describe('toErrorPayload', () => {
  it('passes a coded error through with registry retryability and details', () => {
    const payload = toErrorPayload(
      new Error2('provider.rate_limit', 'slow down', {
        name: 'APIStatusError',
        details: { requestId: 'req-1' },
      }),
    );
    expect(payload).toMatchObject({
      code: 'provider.rate_limit',
      message: 'slow down',
      name: 'APIStatusError',
      details: { requestId: 'req-1' },
      retryable: true,
    });
  });

  it('maps a 401 model status to provider.auth_error', () => {
    const payload = toErrorPayload({
      kind: 'status',
      message: 'invalid api key',
      statusCode: 401,
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: false,
    } as never);
    expect(payload).toMatchObject({
      code: 'provider.auth_error',
      message: 'invalid api key',
      details: { statusCode: 401 },
      retryable: false,
    });
  });

  it('serializes a plain LlmErrorMessage without collapsing it to [object Object]', () => {
    const payload = toErrorPayload({
      kind: 'status',
      message: 'stub error 500',
      statusCode: 500,
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: false,
    } as never);
    expect(payload).toMatchObject({
      code: 'provider.api_error',
      message: 'stub error 500',
      name: 'APIStatusError',
      details: { statusCode: 500, requestId: null },
      retryable: false,
    });
  });

  it('prefers explicit model retryability over registry metadata', () => {
    const retryable = Object.assign(new Error2('provider.api_error', 'retry'), {
      retryable: true,
    });
    const deterministic = Object.assign(new Error2('provider.rate_limit', 'stop'), {
      retryable: false,
    });

    expect(toErrorPayload(retryable).retryable).toBe(true);
    expect(toErrorPayload(deterministic).retryable).toBe(false);
  });

  it('keeps a status code only when it matches the direct model error status', () => {
    const modelError = Object.assign(
      new Error2('provider.api_error', 'model failure', {
        details: { statusCode: 503, requestId: 'req-model' },
      }),
      { statusCode: 503 },
    );

    expect(toErrorPayload(modelError).details).toEqual({ statusCode: 503, requestId: 'req-model' });
  });

  it('strips KAP-only or mismatched status codes and preserves other diagnostics', () => {
    const kapError = new Error2('internal', 'KAP request failed', {
      details: { statusCode: 503, operation: 'kap-request' },
    });
    const mismatched = Object.assign(
      new Error2('provider.api_error', 'model failure', {
        details: { statusCode: 503, requestId: 'req-model' },
      }),
      { statusCode: 502 },
    );

    expect(toErrorPayload(kapError).details).toEqual({ operation: 'kap-request' });
    expect(toErrorPayload(mismatched).details).toEqual({ requestId: 'req-model' });
  });

  it('tolerates a null details value at runtime', () => {
    const error = Object.assign(new Error2('internal', 'failure'), { details: null });
    expect(toErrorPayload(error).details).toBeUndefined();
  });

  it('collapses an uncoded Error to internal', () => {
    const payload = toErrorPayload(new Error('boom'));
    expect(payload.code).toBe('internal');
    expect(payload.message).toBe('boom');
  });

  it('stringifies non-error throws', () => {
    expect(toErrorPayload('nope').code).toBe('internal');
    expect(toErrorPayload(undefined).code).toBe('internal');
  });

  it('serializes the cause chain recursively', () => {
    const payload = toErrorPayload(
      new Error2('provider.api_error', 'translated', {
        cause: new Error2('provider.connection_error', 'socket reset'),
      }),
    );
    expect(payload.code).toBe('provider.api_error');
    expect(payload.cause).toMatchObject({
      code: 'provider.connection_error',
      message: 'socket reset',
    });
  });

  it('caps cause recursion for pathologically deep chains', () => {
    let error: Error2 | undefined;
    for (let i = 0; i < 20; i += 1) {
      error = new Error2(
        'internal',
        `layer ${i}`,
        error === undefined ? undefined : { cause: error },
      );
    }
    const payload = toErrorPayload(error!);
    let depth = 0;
    let current = payload;
    while (current.cause !== undefined) {
      depth += 1;
      current = current.cause;
    }
    expect(depth).toBeLessThanOrEqual(8);
  });
});

describe('fromErrorPayload', () => {
  it('rehydrates a Error2 with its cause chain', () => {
    const original = new Error2('provider.api_error', 'outer', {
      details: { requestId: 'req-outer' },
      cause: new Error2('provider.connection_error', 'inner'),
    });
    const revived = fromErrorPayload(toErrorPayload(original));
    expect(revived).toBeInstanceOf(Error2);
    expect(revived.code).toBe('provider.api_error');
    expect(revived.details).toMatchObject({ requestId: 'req-outer' });
    expect(revived.cause).toBeInstanceOf(Error2);
    expect((revived.cause as Error2).code).toBe('provider.connection_error');
  });

  it('preserves explicit retryability across repeated serialization', () => {
    for (const retryable of [true, false]) {
      const original = Object.assign(new Error2('provider.api_error', 'model failure'), {
        retryable,
      });
      const revived = fromErrorPayload(toErrorPayload(original));

      expect(toErrorPayload(revived).retryable).toBe(retryable);
    }
  });

  it('preserves a verified model HTTP status across repeated serialization', () => {
    const original = Object.assign(
      new Error2('provider.api_error', 'model failure', {
        name: 'APIStatusError',
        details: { statusCode: 503, requestId: 'req-model' },
      }),
      { statusCode: 503 },
    );
    const revived = fromErrorPayload(toErrorPayload(original));
    expect(revived).toMatchObject({ statusCode: 503 });
    expect(toErrorPayload(revived).details).toMatchObject({
      statusCode: 503,
      requestId: 'req-model',
    });
  });

  it('does not promote KAP details into a direct model HTTP status', () => {
    const revived = fromErrorPayload({
      code: 'internal',
      message: 'KAP failure',
      name: 'Error2',
      details: { statusCode: 503 },
      retryable: false,
    });
    expect(revived).not.toHaveProperty('statusCode');
  });

  it('round-trips an Error2 with no details', () => {
    const original = new Error2('internal', 'simple');
    const revived = fromErrorPayload(toErrorPayload(original));
    expect(revived).toBeInstanceOf(Error2);
    expect(revived.code).toBe('internal');
    expect(revived.message).toBe('simple');
  });

  it('round-trips an Error2 with cause: undefined (no cause key)', () => {
    const original = new Error2('internal', 'no cause', { cause: undefined });
    const payload = toErrorPayload(original);
    expect('cause' in payload).toBe(false);
    const revived = fromErrorPayload(payload);
    expect(revived.code).toBe('internal');
  });

  it('preserves upstream providerErrorCode on LLM auth errors', () => {
    const payload = toErrorPayload({
      kind: 'auth',
      message: 'removed from workspace',
      statusCode: 401,
      code: 'REASON_BUSINESS_MEMBER_REMOVED',
      requestId: 'req-401',
      retryAfterMs: null,
      headers: null,
      retryable: false,
    });
    expect(payload).toMatchObject({
      code: 'provider.auth_error',
      retryable: false,
      details: {
        statusCode: 401,
        requestId: 'req-401',
        providerErrorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      },
    });
  });

  it('normalizes LLM status errors even when upstream error.code collides with an internal ErrorCode', () => {
    const payload = toErrorPayload({
      kind: 'auth',
      message: 'upstream auth failed',
      statusCode: 401,
      code: 'internal',
      requestId: 'req-collision',
      retryAfterMs: null,
      headers: null,
      retryable: false,
    });
    expect(payload).toMatchObject({
      code: 'provider.auth_error',
      retryable: false,
      details: {
        statusCode: 401,
        requestId: 'req-collision',
        providerErrorCode: 'internal',
      },
    });
  });
});
