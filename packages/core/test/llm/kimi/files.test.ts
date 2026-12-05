import { describe, expect, it } from 'bun:test';

import { kimiFiles } from '#/llm/builtin/provider/kimi/files';
import { MediaUploadFailedError } from '@moonshot-ai/core/llm/request';

function statusFetch(seen: string[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as unknown as Request, init);
    if (request.url === 'data:,') return new Response();
    const { pathname } = new URL(request.url);
    seen.push(`${request.method} ${pathname}`);
    const id = pathname.slice('/v1/files/'.length);
    if (id === 'bad-status') return Response.json({ id, status: 'error' });
    if (id === 'bad-extract') return Response.json({ id, status: 'ready', extract_status: 'error' });
    if (id === 'missing') {
      return Response.json(
        { error: { message: `File '${id}' was not found.`, type: 'resource_not_found_error' } },
        { status: 404 },
      );
    }
    if (id === 'unauthorized') {
      return Response.json(
        { error: { message: 'Unauthorized', type: 'invalid_authentication_error' } },
        { status: 401 },
      );
    }
    return Response.json({ id, status: 'ready' });
  }) as unknown as typeof fetch;
}

describe('Kimi file uploads', () => {
  it('rejects failed or incomplete extraction and returns ready file references', async () => {
    const failures = [
      {
        body: {
          id: 'img-1',
          extract_status: 'error',
          extract_error: 'Formula image could not be decoded',
        },
        expected: /img-1.*extract_status=error.*Formula image could not be decoded/,
      },
      {
        body: { id: 'img-2', status: 'error', status_details: 'Invalid image format' },
        expected: /img-2.*status=error.*Invalid image format/,
      },
      {
        body: { id: 'img-3', extract_status: 'error', error: { message: 'Unsupported color profile' } },
        expected: /img-3.*extract_status=error.*Unsupported color profile/,
      },
      {
        body: { id: 'img-4', extract_status: 'processing' },
        expected: /img-4.*not ready.*extract_status=processing/,
      },
      {
        body: { id: 'img-5', status: 'uploaded' },
        expected: /img-5.*not ready.*status=uploaded/,
      },
      {
        body: { id: ' ', extract_status: 'ready' },
        expected: /empty file id/,
      },
    ];
    const responses = [
      ...failures.map(({ body }) => Response.json(body)),
      Response.json({ id: 'img-ready', extract_status: 'ready', status: 'uploaded' }),
    ];
    const mockFetch = (async (input: string | URL | Request) => {
      if (new Request(input as unknown as Request).url === 'data:,') return new Response();
      return responses.shift()!;
    }) as unknown as typeof fetch;
    const upload = () =>
      kimiFiles.upload(
        { data: new Uint8Array([1]), kind: 'image', mimeType: 'image/png' },
        {
          endpoint: { baseUrl: 'https://example.test/v1', fetch: mockFetch },
          signal: new AbortController().signal,
        },
      );

    for (const { expected } of failures) {
      await expect(upload()).rejects.toThrow(expected);
    }
    await expect(upload()).resolves.toEqual({ url: 'ms://img-ready', id: 'img-ready' });
    expect(responses).toHaveLength(0);
  });

  it('reports definitive upload failures as MediaUploadFailedError and keeps intermediate states ordinary', async () => {
    const responses = [
      Response.json({ id: 'img-1', status: 'error', status_details: 'Invalid image format' }),
      Response.json({ id: 'img-2', extract_status: 'error', extract_error: 'decode failed' }),
      Response.json({ id: 'img-3', extract_status: 'processing' }),
    ];
    const mockFetch = (async (input: string | URL | Request) => {
      if (new Request(input as unknown as Request).url === 'data:,') return new Response();
      return responses.shift()!;
    }) as unknown as typeof fetch;
    const upload = () =>
      kimiFiles.upload(
        { data: new Uint8Array([1]), kind: 'image', mimeType: 'image/png' },
        {
          endpoint: { baseUrl: 'https://example.test/v1', fetch: mockFetch },
          signal: new AbortController().signal,
        },
      );

    const statusFailure = await upload().catch((error: unknown) => error);
    expect(statusFailure).toBeInstanceOf(MediaUploadFailedError);
    expect((statusFailure as Error).message).toMatch(/img-1.*status=error.*Invalid image format/);
    const extractFailure = await upload().catch((error: unknown) => error);
    expect(extractFailure).toBeInstanceOf(MediaUploadFailedError);
    expect((extractFailure as Error).message).toMatch(/img-2.*extract_status=error.*decode failed/);
    const pendingFailure = await upload().catch((error: unknown) => error);
    expect(pendingFailure).toBeInstanceOf(Error);
    expect(pendingFailure).not.toBeInstanceOf(MediaUploadFailedError);
    expect(responses).toHaveLength(0);
  });

  it('queries file status through the upload endpoint and credentials', async () => {
    const seen: string[] = [];
    const mockFetch = statusFetch(seen);
    const hasFailed = kimiFiles.hasFailed;
    if (hasFailed === undefined) throw new Error('kimiFiles.hasFailed is not implemented');
    const ctx = {
      endpoint: { baseUrl: 'https://example.test/v1', fetch: mockFetch },
      signal: new AbortController().signal,
    };

    await expect(hasFailed('bad-status', ctx)).resolves.toBe(true);
    await expect(hasFailed('bad-extract', ctx)).resolves.toBe(true);
    expect(await hasFailed('missing', ctx)).toBe(true);
    const unauthorized = await hasFailed('unauthorized', ctx).catch((error: unknown) => error);
    expect(unauthorized).toMatchObject({ status: 401 });
    await expect(hasFailed('ok', ctx)).resolves.toBe(false);
    expect(seen).toEqual([
      'GET /v1/files/bad-status',
      'GET /v1/files/bad-extract',
      'GET /v1/files/missing',
      'GET /v1/files/unauthorized',
      'GET /v1/files/ok',
    ]);
  });
});
