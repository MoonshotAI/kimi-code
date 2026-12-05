/* oxlint-disable typescript/no-confusing-void-expression -- ported upstream suite; the fork's frozen test rules differ. */
import { afterEach, describe, expect, it, jest, mock, spyOn } from 'bun:test';

import {
  feedbackActionUrl,
  fetchSubmitFeedback,
  kimiCodeFeedbackUrl,
  type SubmitFeedbackBody,
} from '../src/managed-feedback';
import { setEnv, setGlobal, restoreEnvs, restoreGlobals } from './stubs';

afterEach(() => {
  restoreGlobals();
  restoreEnvs();
  jest.useRealTimers();});

const SAMPLE_BODY: SubmitFeedbackBody = {
  session_id: 'sess-123',
  content: 'great tool',
  version: 'kimi-code-0.1.1',
  os: 'Darwin 25.3.0',
  model: 'kimi-code/kimi-for-coding',
  contact: 'test@example.com',
  info: { tool: 'kimi-code-cli', env: 'test' },
};

describe('kimiCodeFeedbackUrl', () => {
  it('appends /feedback to the default base URL', () => {
    expect(kimiCodeFeedbackUrl()).toBe('https://api.kimi.com/coding/v1/feedback');
  });

  it('honours KIMI_CODE_BASE_URL and trims trailing slashes', () => {
    setEnv('KIMI_CODE_BASE_URL', 'https://example.test/v9///');
    expect(kimiCodeFeedbackUrl()).toBe('https://example.test/v9/feedback');
  });

  it('builds stage URLs from the feedback endpoint and trims trailing slashes', () => {
    expect(feedbackActionUrl('https://example.test/v9/feedback///', 'update')).toBe('https://example.test/v9/feedback/update');
    expect(feedbackActionUrl('https://example.test/v9/feedback', 'upload_url')).toBe('https://example.test/v9/feedback/upload_url');
    expect(feedbackActionUrl('https://example.test/v9/feedback/', 'upload_complete')).toBe('https://example.test/v9/feedback/upload_complete');
  });
});

describe('fetchSubmitFeedback', () => {
  it('POSTs JSON body with bearer auth and returns feedback_id on 200', async () => {
    const fetchMock = mock(
      async () =>
        new Response(JSON.stringify({ feedback_id: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    setGlobal('fetch', fetchMock);

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
    );

    expect(result).toEqual({ kind: 'ok', feedbackId: 3 });

    const calls = fetchMock.mock.calls as unknown as [string, RequestInit?][];
    const [calledUrl, init] = calls[0]!;
    expect(calledUrl).toBe('https://api.example/feedback');
    expect(init?.method).toBe('POST');

    const headers = new Headers((init?.headers ?? {}) as Record<string, string>);
    expect(headers.get('authorization')).toBe('Bearer access-token');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('accept')).toBe('application/json');

    expect(JSON.parse(init?.body as string)).toEqual(SAMPLE_BODY);
  });

  it('returns an error when the server omits feedback_id', async () => {
    setGlobal(
      'fetch',
      mock(
        async () =>
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
    );

    expect(result).toEqual({
      kind: 'error',
      message: 'Failed to submit feedback: missing feedback_id.',
    });
  });

  it('preserves the kimi-code- version prefix in the request body', async () => {
    const fetchMock = mock(
      async () =>
        new Response(JSON.stringify({ feedback_id: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    setGlobal('fetch', fetchMock);

    await fetchSubmitFeedback('https://api.example/feedback', 'tok', SAMPLE_BODY);

    const calls = fetchMock.mock.calls as unknown as [string, RequestInit?][];
    const sent = JSON.parse(calls[0]?.[1]?.body as string) as Record<string, unknown>;
    expect(sent['version']).toBe('kimi-code-0.1.1');
  });

  it('returns an error with status when the server responds 401', async () => {
    setGlobal(
      'fetch',
      mock(async () => new Response('', { status: 401 })),
    );

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
    );

    expect(result.kind).toBe('error');
    if (result.kind !== 'error') return;
    expect(result.status).toBe(401);
    expect(result.message).toMatch(/401/);
  });

  it('surfaces API error messages from failed submissions', async () => {
    setGlobal(
      'fetch',
      mock(
        async () =>
          new Response(JSON.stringify({ error: { message: 'feedback rejected' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
    );

    expect(result.kind).toBe('error');
    if (result.kind !== 'error') return;
    expect(result.status).toBe(400);
    expect(result.message).toBe('feedback rejected');
  });

  it('returns an error with status when the server responds 500', async () => {
    setGlobal(
      'fetch',
      mock(async () => new Response('', { status: 500 })),
    );

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
    );

    expect(result.kind).toBe('error');
    if (result.kind !== 'error') return;
    expect(result.status).toBe(500);
    expect(result.message).toBe('Failed to submit feedback: HTTP 500');
  });

  it('returns a timeout error when the request aborts', async () => {
    setGlobal(
      'fetch',
      mock(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      ),
    );

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
      { timeoutMs: 5 },
    );

    expect(result.kind).toBe('error');
    if (result.kind !== 'error') return;
    expect(result.status).toBeUndefined();
    expect(result.message).toMatch(/timed out/);
    expect(result.cause).toMatchObject({ name: 'AbortError' });
  });

  it('keeps the default submit timeout at 8s', async () => {
    const realTimeout = AbortSignal.timeout;
    const timeoutSpy = spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(5));
    try {
      setGlobal(
        'fetch',
        mock((_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation timed out.', 'TimeoutError')), { once: true });
          }),
        ),
      );

      const result = await fetchSubmitFeedback('https://api.example/feedback', 'access-token', SAMPLE_BODY);

      expect(timeoutSpy).toHaveBeenCalledWith(8_000);
      expect(result).toMatchObject({ kind: 'error', message: 'Failed to submit feedback: request timed out.' });
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('returns a generic error message on network failure and preserves its cause', async () => {
    const networkError = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    setGlobal(
      'fetch',
      mock(async () => {
        throw networkError;
      }),
    );

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
    );

    expect(result.kind).toBe('error');
    if (result.kind !== 'error') return;
    expect(result.status).toBeUndefined();
    expect(result.message).toMatch(/fetch failed/);
    expect(result.cause).toBe(networkError);
  });

  it('merges custom headers when provided', async () => {
    const fetchMock = mock(
      async () =>
        new Response(JSON.stringify({ feedback_id: 9 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    setGlobal('fetch', fetchMock);

    const result = await fetchSubmitFeedback(
      'https://api.example/feedback',
      'access-token',
      SAMPLE_BODY,
      { headers: { 'X-Custom-Gateway': 'internal' } },
    );

    expect(result).toEqual({ kind: 'ok', feedbackId: 9 });
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit?][];
    const headers = new Headers((calls[0]?.[1]?.headers ?? {}) as Record<string, string>);
    expect(headers.get('authorization')).toBe('Bearer access-token');
    expect(headers.get('x-custom-gateway')).toBe('internal');
  });
});
