import { describe, expect, it, vi } from 'vitest';

import {
  fetchRemoteImage,
  isHttpUrl,
  RemoteImageFetchError,
} from '#/features/media/remoteImage';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x01]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function binaryResponse(bytes: Uint8Array, headers: Record<string, string> = {}): Response {
  return new Response(bytes, { status: 200, headers });
}

describe('isHttpUrl', () => {
  it.each([
    ['https://media.example.test/a.png', true],
    ['http://127.0.0.1:8080/a.png', true],
    ['HTTPS://media.example.test/a.png', true],
    ['data:image/png;base64,AAAA', false],
    ['kimi-file://f_abc', false],
    ['ms://blob', false],
    ['file:///tmp/a.png', false],
  ])('classifies %s as %s', (url, expected) => {
    expect(isHttpUrl(url)).toBe(expected);
  });
});

describe('fetchRemoteImage', () => {
  it('sniffs the real image format from magic bytes even when Content-Type is generic', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      binaryResponse(PNG_BYTES, { 'content-type': 'application/octet-stream' }),
    );

    const image = await fetchRemoteImage('https://media.example.test/generated/123', { fetchImpl });

    expect(image.mimeType).toBe('image/png');
    expect(image.filename).toBe('remote-image.png');
    expect(image.bytes).toEqual(PNG_BYTES);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://media.example.test/generated/123',
      expect.objectContaining({ method: 'GET', redirect: 'manual' }),
    );
  });

  it('keeps the URL filename when its extension matches the sniffed image format', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      binaryResponse(JPEG_BYTES, { 'content-type': 'text/html' }),
    );

    const image = await fetchRemoteImage('https://media.example.test/pet.jpg?token=abc', { fetchImpl });

    expect(image).toEqual({ bytes: JPEG_BYTES, mimeType: 'image/jpeg', filename: 'pet.jpg' });
  });

  it('follows http(s) redirects and validates every hop', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/real.png' } }))
      .mockResolvedValueOnce(binaryResponse(PNG_BYTES));

    const image = await fetchRemoteImage('https://media.example.test/redirect', { fetchImpl });

    expect(image.mimeType).toBe('image/png');
    expect(fetchImpl).toHaveBeenNthCalledWith(2, 'https://media.example.test/real.png', expect.anything());
  });

  it('rejects a redirect to a non-http(s) scheme without fetching it', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } }),
    );

    await expect(fetchRemoteImage('https://media.example.test/redirect', { fetchImpl }))
      .rejects.toThrow('unsupported URL scheme "file:"');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects initial non-http(s) schemes without fetching', async () => {
    const fetchImpl = vi.fn<typeof fetch>();

    await expect(fetchRemoteImage('file:///tmp/a.png', { fetchImpl }))
      .rejects.toThrow('unsupported URL scheme "file:"');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    { failure: 'a redirect that leads nowhere', respond: async () => new Response(null, { status: 302 }), reason: 'HTTP 302 redirect missing Location' },
    { failure: 'a connection that breaks', respond: async () => { throw new TypeError('fetch failed'); }, reason: 'fetch failed' },
    { failure: 'an address that is not a URL', url: 'https://', respond: async () => new Response('unused'), reason: 'invalid URL' },
  ])('says why the image could not be downloaded after $failure', async ({ url = 'https://example.test/pet.png', respond, reason }) => {
    const failure = fetchRemoteImage(url, { fetchImpl: vi.fn<typeof fetch>(respond) });

    await expect(failure).rejects.toBeInstanceOf(RemoteImageFetchError);
    await expect(failure).rejects.toThrow(reason);
  });

  it('bounds redirect hops', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) =>
      new Response(null, {
        status: 302,
        headers: { location: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url },
      }),
    );

    await expect(fetchRemoteImage('https://media.example.test/loop', { fetchImpl }))
      .rejects.toThrow('too many redirects');
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it.each([403, 404, 500])('fails with HTTP %s without returning bytes', async (status) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('nope', { status }));

    await expect(fetchRemoteImage('https://media.example.test/a.png', { fetchImpl }))
      .rejects.toThrow(`HTTP ${String(status)}`);
  });

  it('rejects a 200 HTML viewer page as non-image content', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      binaryResponse(Buffer.from('<!DOCTYPE html><html><body>login</body></html>'), { 'content-type': 'text/html' }),
    );

    const error = await fetchRemoteImage('https://media.example.test/view', { fetchImpl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RemoteImageFetchError);
    expect((error as RemoteImageFetchError).invalidContent).toBe(true);
    expect((error as Error).message).toContain('not an image');
  });

  it('rejects an empty body as non-image content', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));

    const error = await fetchRemoteImage('https://media.example.test/empty', { fetchImpl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RemoteImageFetchError);
    expect((error as RemoteImageFetchError).invalidContent).toBe(true);
  });

  it('rejects a declared Content-Length above maxBytes before reading the body', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      binaryResponse(PNG_BYTES, { 'content-length': String(1024 * 1024) }),
    );

    await expect(fetchRemoteImage('https://media.example.test/big.png', { fetchImpl, maxBytes: 1024 }))
      .rejects.toThrow('image exceeds the 1024 bytes limit');
  });

  it('rejects a chunked stream that exceeds maxBytes without Content-Length', async () => {
    const chunk = new Uint8Array(600);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream, { status: 200 }));

    await expect(fetchRemoteImage('https://media.example.test/chunked.png', { fetchImpl, maxBytes: 1024 }))
      .rejects.toThrow('image exceeds the 1024 bytes limit');
  });

  it('turns an internal timeout into a RemoteImageFetchError', async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const reason: unknown = init.signal?.reason;
          reject(reason instanceof Error ? reason : new Error('Aborted'));
        }, { once: true });
      });

    await expect(fetchRemoteImage('https://media.example.test/slow.png', { fetchImpl, timeoutMs: 5 }))
      .rejects.toThrow('download timed out after 5ms');
  });

  it('rethrows caller cancellation instead of wrapping it as a download failure', async () => {
    const controller = new AbortController();
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const reason: unknown = init.signal?.reason;
          reject(reason instanceof Error ? reason : new Error('Aborted'));
        }, { once: true });
      });
    const pending = fetchRemoteImage('https://media.example.test/slow.png', {
      fetchImpl,
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
