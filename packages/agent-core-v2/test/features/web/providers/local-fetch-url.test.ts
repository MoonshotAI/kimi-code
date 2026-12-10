import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { createFetchUrlDispatcher } from '#/features/web/app/providers/fetch-url-dispatcher';
import { LocalFetchURLProvider } from '#/features/web/app/providers/local-fetch-url';
import { extractHtmlMetadata, fetchUrlMetadata } from '#/features/web/app/urlMetadata';

const require = createRequire(import.meta.url);
const PROXY_ENV_KEYS = [
  'http_proxy',
  'HTTP_PROXY',
  'https_proxy',
  'HTTPS_PROXY',
  'all_proxy',
  'ALL_PROXY',
] as const;

function htmlResponse(body: string, contentType: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

function clearProxyEnv(): void {
  for (const key of PROXY_ENV_KEYS) vi.stubEnv(key, '');
}

describe('fetchUrlMetadata', () => {
  it('prefers og:title and decodes HTML entities', () => {
    const html = `<html><head>
      <meta property="og:title" content="Fix parser &amp; editor &lt;links&gt;" />
      <meta property="og:site_name" content="Example Docs" />
      <title>Fallback title</title>
    </head><body>ignored</body></html>`;
    expect(extractHtmlMetadata(html)).toEqual({
      title: 'Fix parser & editor <links>',
      siteName: 'Example Docs',
    });
    expect(extractHtmlMetadata('<title>Plain &amp; simple</title>')).toEqual({
      title: 'Plain & simple',
      siteName: null,
    });
  });

  it('follows redirects and stops after </head> without reading a huge body', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/final' } }))
      .mockResolvedValueOnce(htmlResponse('<head><title>Redirected</title></head><body>body</body>', 'text/html; charset=utf-8'));
    const result = await fetchUrlMetadata('http://127.0.0.1:1337/start', { fetchImpl });
    expect(result).toEqual({ url: 'http://127.0.0.1:1337/final', title: 'Redirected', siteName: null });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('drops the title when a redirect lands on a sign-in page', async () => {
    const loginByQuery = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: { location: 'https://accounts.example.test/page?redirect_uri=https%3A%2F%2Fdocs.example.test%2Fdoc%2Fabc' },
      }))
      .mockResolvedValueOnce(htmlResponse('<head><title>Welcome</title></head>', 'text/html'));
    expect((await fetchUrlMetadata('https://docs.example.test/doc/abc', { fetchImpl: loginByQuery })).title).toBeNull();

    const loginByPath = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://id.example.test/login' } }))
      .mockResolvedValueOnce(htmlResponse('<head><title>Log in</title></head>', 'text/html'));
    expect((await fetchUrlMetadata('https://wiki.example.test/page/1', { fetchImpl: loginByPath })).title).toBeNull();

    const direct = vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('<head><title>Login flow design</title></head>', 'text/html'));
    expect((await fetchUrlMetadata('https://example.test/docs/login', { fetchImpl: direct })).title).toBe('Login flow design');
  });

  it('returns null title for non-HTML responses and upstream errors', async () => {
    const nonHtml = await fetchUrlMetadata('http://127.0.0.1:1337/a.pdf', {
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('%PDF-1.7', 'application/pdf')),
    });
    expect(nonHtml.title).toBeNull();
    const missing = await fetchUrlMetadata('http://127.0.0.1:1337/missing', {
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('not found', { status: 404 })),
    });
    expect(missing.title).toBeNull();
  });

  it('rejects non-http(s) schemes before fetching', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(fetchUrlMetadata('file:///etc/passwd', { fetchImpl })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('LocalFetchURLProvider requests', () => {
  it('fetches a loopback IPv4 literal', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('local', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('http://127.0.0.1:1337/');

    expect(result.content).toBe('local');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fetches an IPv4-mapped IPv6 literal', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('local', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('http://[::ffff:127.0.0.1]/');

    expect(result.content).toBe('local');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fetches localhost and *.localhost aliases', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => htmlResponse('local', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    await provider.fetch('http://localhost:1337/');
    await provider.fetch('http://app.localhost/');

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('fetches a hostname without a separate DNS safety check', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('local', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('http://localtest.me/');

    expect(result.content).toBe('local');
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://localtest.me/',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('propagates fetch network errors', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('getaddrinfo ENOTFOUND b0rked.example'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    await expect(provider.fetch('http://b0rked.example/')).rejects.toThrow(
      'getaddrinfo ENOTFOUND b0rked.example',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects non-http(s) schemes before any network access', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = new LocalFetchURLProvider({ fetchImpl });

    await expect(provider.fetch('file:///etc/passwd')).rejects.toThrow('Unsupported URL scheme');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fetches public hosts normally', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('ok', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/');

    expect(result.content).toBe('ok');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('LocalFetchURLProvider connection safety', () => {
  it('uses the guarded dispatcher only for direct requests', async () => {
    clearProxyEnv();
    const directFetch = vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('ok', 'text/plain'));
    vi.stubGlobal('fetch', directFetch);
    const direct = new LocalFetchURLProvider();

    await direct.fetch('https://example.com/');

    expect(directFetch.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ dispatcher: expect.any(Object) }),
    );

    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:8080');
    const proxyFetch = vi.fn<typeof fetch>().mockResolvedValue(htmlResponse('ok', 'text/plain'));
    vi.stubGlobal('fetch', proxyFetch);
    const proxied = new LocalFetchURLProvider();

    await proxied.fetch('https://example.com/');

    expect(proxyFetch.mock.calls[0]?.[1]).not.toHaveProperty('dispatcher');
  });

  it('keeps IPv4 fallback before upgrading the connected socket to TLS', async () => {
    const server = createServer();
    const handshakeBytes: number[] = [];
    server.on('connection', (socket) => {
      socket.once('data', (chunk: Buffer) => {
        handshakeBytes.push(chunk[0]!);
        socket.destroy();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.address() as AddressInfo;
      const addresses = [
        { address: '::1', family: 6 },
        { address: '127.0.0.1', family: 4 },
      ];
      const dispatcher = createFetchUrlDispatcher({
        lookup: (_hostname, options, callback) => {
          const all = typeof options === 'object' && options.all;
          callback(null, all ? addresses : addresses[0]!.address, all ? undefined : 6);
        },
      });
      const results = await Promise.allSettled(
        Array.from({ length: 7 }, (_, index) =>
          fetch(`https://localhost:${String(port)}/${String(index)}`, {
            dispatcher,
          } as unknown as RequestInit),
        ),
      );
      await dispatcher.close();

      expect(results.every((result) => result.status === 'rejected')).toBe(true);
      expect(handshakeBytes).toHaveLength(7);
      expect(handshakeBytes.every((byte) => byte === 0x16)).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it('survives concurrent HTTPS connects when a losing TLS candidate emits a delayed error', () => {
    const tsxLoader = pathToFileURL(require.resolve('tsx')).href;
    const providerModule = new URL(
      '../../../../src/features/web/app/providers/local-fetch-url.ts',
      import.meta.url,
    ).href;
    const script = `
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';
import { LocalFetchURLProvider } from ${JSON.stringify(providerModule)};
const server = net.createServer((socket) => socket.destroy());
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
dns.lookup = (_hostname, _options, callback) => {
  callback(null, [{ address: '127.0.0.1', family: 4 }]);
};
const originalConnect = tls.connect;
let injected = false;
tls.connect = (options, callback) => {
  if (!injected && !options.socket) {
    injected = true;
    const candidate = new EventEmitter();
    process.nextTick(() => {
      candidate.emit(
        'error',
        Object.assign(new Error('connect ENETUNREACH 2001:db8::1:443'), {
          code: 'ENETUNREACH',
        }),
      );
    });
    throw Object.assign(new Error('candidate connection failed'), { code: 'ENETUNREACH' });
  }
  return originalConnect(options, callback);
};
const provider = new LocalFetchURLProvider();
const results = await Promise.allSettled(
  Array.from({ length: 7 }, (_, index) =>
    provider.fetch('https://localhost:' + String(port) + '/' + String(index)),
  ),
);
await new Promise((resolve) => server.close(resolve));
const rejected = results.filter((result) => result.status === 'rejected').length;
console.log('settled:' + String(results.length) + ':' + String(rejected) + ':' + String(injected));
`;
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_USE_ENV_PROXY: '' };
    for (const key of PROXY_ENV_KEYS) env[key] = '';
    const result = spawnSync(
      process.execPath,
      ['--import', tsxLoader, '--input-type=module', '-e', script],
      { encoding: 'utf8', env, timeout: 15_000 },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('settled:7:7:false');
  });
});

describe('LocalFetchURLProvider redirects', () => {
  it('follows a redirect manually', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.com/page' },
        }),
      )
      .mockResolvedValueOnce(htmlResponse('final body', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/start');

    expect(result.content).toBe('final body');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchImpl.mock.calls[0]!;
    expect((firstInit as RequestInit).redirect).toBe('manual');
  });

  it('resolves relative redirect targets against the current URL', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: '/final' } }))
      .mockResolvedValueOnce(htmlResponse('ok', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    await provider.fetch('https://example.com/start');

    const [secondUrl] = fetchImpl.mock.calls[1]!;
    expect(secondUrl).toBe('https://example.com/final');
  });

  it('follows a redirect to a private IP literal', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        }),
      )
      .mockResolvedValueOnce(htmlResponse('metadata', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/start');

    expect(result.content).toBe('metadata');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1]![0]).toBe('http://169.254.169.254/latest/meta-data');
  });

  it('follows a redirect to an internal hostname', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://internal.example.com/' },
        }),
      )
      .mockResolvedValueOnce(htmlResponse('internal', 'text/plain'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/');

    expect(result.content).toBe('internal');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('gives up after too many redirects', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: '/loop' } }),
    );
    const provider = new LocalFetchURLProvider({ fetchImpl });

    await expect(provider.fetch('https://example.com/loop')).rejects.toThrow(
      'Too many redirects',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(11);
  });

  it('treats a redirect response without a Location header as final', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('odd', { status: 302, headers: { 'content-type': 'text/plain' } }),
      );
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/odd');

    expect(result.content).toBe('odd');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('LocalFetchURLProvider responses', () => {
  it('rejects oversized responses by content-length', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('short', {
        status: 200,
        headers: {
          'content-type': 'text/plain',
          'content-length': String(11 * 1024 * 1024),
        },
      }),
    );
    const provider = new LocalFetchURLProvider({ fetchImpl });

    await expect(provider.fetch('https://example.com/big')).rejects.toThrow(
      'Response body too large',
    );
  });
});
