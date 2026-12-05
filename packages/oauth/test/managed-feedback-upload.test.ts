/* oxlint-disable eslint/require-await, typescript/require-await, jest/no-conditional-in-test, typescript/no-confusing-void-expression -- ported upstream suite; the fork's frozen test rules differ. */
import { afterEach, describe, expect, it, jest, mock, spyOn } from 'bun:test';

import {
  fetchCompleteFeedbackUpload,
  fetchCreateFeedbackUploadUrl,
  kimiCodeFeedbackUploadCompleteUrl,
  kimiCodeFeedbackUploadUrl,
  type CreateFeedbackUploadUrlBody,
} from '../src/managed-feedback-upload';
import { setGlobal, restoreEnvs, restoreGlobals } from './stubs';

afterEach(() => {
  restoreGlobals();
  restoreEnvs();
  jest.useRealTimers();});

const SAMPLE_BODY: CreateFeedbackUploadUrlBody = {
  file_hash: 'e4d649659ca70729a510ef58f4cd062890020a1038eead5f411451fce62df415',
  file_name: 'repo.zip',
  file_size: 123,
  feedback_id: 3,
};

describe('kimiCodeFeedbackUploadUrl', () => {
  it('uses the feedback upload_url path', () => {
    expect(kimiCodeFeedbackUploadUrl()).toBe('https://api.kimi.com/coding/v1/feedback/upload_url');
  });
});

describe('kimiCodeFeedbackUploadCompleteUrl', () => {
  it('uses the feedback upload_complete path', () => {
    expect(kimiCodeFeedbackUploadCompleteUrl()).toBe(
      'https://api.kimi.com/coding/v1/feedback/upload_complete',
    );
  });
});

describe('fetchCreateFeedbackUploadUrl', () => {
  it('POSTs JSON body with bearer auth and parses upload parts', async () => {
    const fetchMock = mock(
      async () =>
        new Response(
          JSON.stringify({
            code: 0,
            upload: {
              id: 28,
              upload_id: 'tos-multipart-id',
              part_size: 8,
              total_parts: 1,
              parts: [
                { part_number: 1, url: 'https://example.test/part1', method: 'PUT', size: 123 },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    setGlobal('fetch', fetchMock);

    const result = await fetchCreateFeedbackUploadUrl('access-token', SAMPLE_BODY);

    expect(result).toEqual({
      kind: 'ok',
      upload_id: 28,
      parts: [{ part_number: 1, url: 'https://example.test/part1', method: 'PUT', size: 123 }],
    });

    const calls = fetchMock.mock.calls as unknown as [string, RequestInit?][];
    const [calledUrl, init] = calls[0]!;
    expect(calledUrl).toBe('https://api.kimi.com/coding/v1/feedback/upload_url');
    expect(init?.method).toBe('POST');

    const headers = new Headers((init?.headers ?? {}) as Record<string, string>);
    expect(headers.get('authorization')).toBe('Bearer access-token');
    expect(JSON.parse(init?.body as string)).toEqual(SAMPLE_BODY);
  });

  it('returns an error when the response omits parts', async () => {
    setGlobal(
      'fetch',
      mock(
        async () =>
          new Response(JSON.stringify({ code: 0, upload: { id: 28 } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );

    const result = await fetchCreateFeedbackUploadUrl('access-token', SAMPLE_BODY);

    expect(result).toEqual({
      kind: 'error',
      message: 'Feedback upload request failed: missing upload id or parts.',
    });
  });

  it('returns an error when a part is missing required fields', async () => {
    setGlobal(
      'fetch',
      mock(
        async () =>
          new Response(
            JSON.stringify({
              code: 0,
              upload: { id: 28, parts: [{ part_number: 1 }] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );

    const result = await fetchCreateFeedbackUploadUrl('access-token', SAMPLE_BODY);

    expect(result).toEqual({
      kind: 'error',
      message: 'Feedback upload request failed: missing upload id or parts.',
    });
  });

  it('returns an error with status when the server responds 401', async () => {
    setGlobal(
      'fetch',
      mock(async () => new Response('', { status: 401 })),
    );

    const result = await fetchCreateFeedbackUploadUrl('access-token', SAMPLE_BODY);

    expect(result.kind).toBe('error');
    if (result.kind !== 'error') return;
    expect(result.status).toBe(401);
    expect(result.message).toMatch(/401/);
  });

  it('defaults upload_url to a 30s timeout and preserves the timeout cause', async () => {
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

      const result = await fetchCreateFeedbackUploadUrl('access-token', SAMPLE_BODY);

      expect(timeoutSpy).toHaveBeenCalledWith(30_000);
      expect(result.kind).toBe('error');
      if (result.kind !== 'error') return;
      expect(result.message).toBe('Feedback upload request timed out.');
      expect(result.cause).toMatchObject({ name: 'TimeoutError' });
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('passes an explicit dispatcher through to fetch', async () => {
    const dispatcher = { id: 'proxy-dispatcher' };
    const fetchMock = mock(async () =>
      new Response(
        JSON.stringify({
          upload: { id: 1, parts: [{ part_number: 1, url: 'https://example.test/p1', method: 'PUT', size: 123 }] },
        }),
        { status: 200 },
      ),
    );
    setGlobal('fetch', fetchMock);

    const result = await fetchCreateFeedbackUploadUrl('access-token', SAMPLE_BODY, { dispatcher });

    expect(result.kind).toBe('ok');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit & { dispatcher?: unknown }];
    expect(init.dispatcher as unknown).toBe(dispatcher);
  });
});

describe('fetchCompleteFeedbackUpload', () => {
  it('POSTs upload_id and parts with bearer auth', async () => {
    const fetchMock = mock(async () => new Response('{}', { status: 200 }));
    setGlobal('fetch', fetchMock);

    const result = await fetchCompleteFeedbackUpload('access-token', {
      upload_id: 28,
      parts: [
        { part_number: 1, etag: '"etag-1"' },
        { part_number: 2, etag: '"etag-2"' },
      ],
    });

    expect(result).toEqual({ kind: 'ok' });
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit?][];
    const [calledUrl, init] = calls[0]!;
    expect(calledUrl).toBe('https://api.kimi.com/coding/v1/feedback/upload_complete');
    expect(JSON.parse(init?.body as string)).toEqual({
      upload_id: 28,
      parts: [
        { part_number: 1, etag: '"etag-1"' },
        { part_number: 2, etag: '"etag-2"' },
      ],
    });
  });

  it('derives upload_url and upload_complete directly from an explicit feedbackUrl', async () => {
    const fetchMock = mock(async (url: string) => {
      if (url.endsWith('/upload_url')) {
        return new Response(
          JSON.stringify({
            upload: {
              id: 42,
              parts: [
                { part_number: 1, url: 'https://storage.example.test/p1', method: 'PUT', size: 10 },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    setGlobal('fetch', fetchMock);

    const created = await fetchCreateFeedbackUploadUrl('YOUR_API_KEY', SAMPLE_BODY, {
      feedbackUrl: 'https://registry.example.test/v1/feedback/',
      headers: { 'X-Custom-Gateway': 'internal' },
    });
    expect(created.kind).toBe('ok');

    const completed = await fetchCompleteFeedbackUpload(
      'YOUR_API_KEY',
      { upload_id: 42, parts: [{ part_number: 1, etag: '"e1"' }] },
      {
        feedbackUrl: 'https://registry.example.test/v1/feedback/',
        headers: { 'X-Custom-Gateway': 'internal' },
      },
    );
    expect(completed).toEqual({ kind: 'ok' });

    const calls = fetchMock.mock.calls as unknown as [string, RequestInit?][];
    expect(calls.map(([url]) => url)).toEqual([
      'https://registry.example.test/v1/feedback/upload_url',
      'https://registry.example.test/v1/feedback/upload_complete',
    ]);
    for (const [, init] of calls) {
      const headers = new Headers((init?.headers ?? {}) as Record<string, string>);
      expect(headers.get('x-custom-gateway')).toBe('internal');
    }
  });

  it('defaults upload_complete to a 60s timeout and preserves the timeout cause', async () => {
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

      const result = await fetchCompleteFeedbackUpload('access-token', {
        upload_id: 28,
        parts: [{ part_number: 1, etag: '"etag-1"' }],
      });

      expect(timeoutSpy).toHaveBeenCalledWith(60_000);
      expect(result.kind).toBe('error');
      if (result.kind !== 'error') return;
      expect(result.message).toBe('Feedback upload request timed out.');
      expect(result.cause).toMatchObject({ name: 'TimeoutError' });
    } finally {
      timeoutSpy.mockRestore();
    }
  });
});
