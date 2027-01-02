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

  it('passes through application/json with charset verbatim', async () => {
    const body = '{"标题":"中文内容","snippet":"<tr><td>单元格</td></tr>","quote":"他说\\"你好\\""}';
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(htmlResponse(body, 'application/json; charset=utf-8'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/data.json');

    expect(result.content).toBe(body);
    expect(result.kind).toBe('passthrough');
  });

  it('passes through +json media types verbatim', async () => {
    const body = '{"data":[{"id":"1","type":"article","attributes":{"title":"Hello"}}]}';
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(htmlResponse(body, 'application/vnd.api+json'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/api/articles');

    expect(result.content).toBe(body);
    expect(result.kind).toBe('passthrough');
  });

  it('passes through an empty JSON object verbatim', async () => {
    const body = '{}';
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(htmlResponse(body, 'application/json'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/empty-object');

    expect(result.content).toBe(body);
    expect(result.kind).toBe('passthrough');
  });

  it('passes through an empty JSON array verbatim', async () => {
    const body = '[]';
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(htmlResponse(body, 'application/json'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/empty-array');

    expect(result.content).toBe(body);
    expect(result.kind).toBe('passthrough');
  });

  it('passes through JSON over 50,000 characters without truncation', async () => {
    const body = JSON.stringify(
      Array.from({ length: 3000 }, (_, index) => ({
        id: index,
        label: `row-${String(index).padStart(6, '0')}`,
      })),
    );
    expect(body.length).toBeGreaterThan(60000);
    expect(body).not.toContain('\n');
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(htmlResponse(body, 'application/json'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/large.json');

    expect(result.content).toBe(body);
    expect(result.kind).toBe('passthrough');
  });
});

describe('LocalFetchURLProvider html extraction', () => {
  function htmlPage(
    body: string,
    status = 200,
    contentType = 'text/html; charset=utf-8',
  ): Response {
    return new Response(body, { status, headers: { 'content-type': contentType } });
  }

  it('separates table cells so columns do not concatenate', async () => {
    const html =
      '<table><tr><th>名称</th><th>超时</th><th>次数</th></tr>' +
      '<tr><td>甲</td><td>30</td><td>5</td></tr>' +
      '<tr><td>乙</td><td></td><td>2</td></tr>' +
      '<tr><td>linux|macos</td><td>60</td><td>3</td></tr></table>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/table');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('30');
    expect(result.content).toContain('5');
    expect(result.content).toContain('|');
    expect(result.content).toContain('| 名称 | 超时 | 次数 |');
    expect(result.content).toContain('| 甲 | 30 | 5 |');
    expect(result.content).toMatch(/\| 乙 \| *\| 2 \|/);
    expect(result.content).toContain('| linux\\|macos | 60 | 3 |');
    expect(result.content).not.toContain('305');
  });

  it('separates colspan cells without losing merged cell text', async () => {
    const html =
      '<table><tr><th colspan="2">合并</th></tr><tr><td>值A</td><td>值B</td></tr></table>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/colspan-table');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('合并');
    expect(result.content).toContain('值A');
    expect(result.content).toContain('值B');
    expect(result.content).toContain('值A | 值B');
    expect(result.content).toContain('|');
  });

  it('separates non-rectangular rows without losing cells', async () => {
    const html =
      '<table><tr><th>列一</th><th>列二</th></tr><tr><td>值A</td><td>值B</td></tr><tr><td>单格</td></tr></table>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/ragged-table');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('值A');
    expect(result.content).toContain('值B');
    expect(result.content).toContain('单格');
    expect(result.content).toContain('值A | 值B');
    expect(result.content).toContain('|');
  });

  it('omits bare URLs for empty-text links while keeping named links', async () => {
    const html =
      '<article><p>正文内容若干字，足够长避免空。</p><a href="/vote?id=1"><img src="arrow.gif" alt=""></a><a href="/item?id=1">真实条目</a></article>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/list');

    expect(result.content).not.toContain('vote?id=1');
    expect(result.content).toContain('[真实条目](https://example.com/item?id=1)');
  });

  it('renders tables nested inside layout tables on separate lines', async () => {
    const html =
      '<center><table id="layout"><tr><td><table class="data"><tr><td>Alpha</td><td>10</td></tr><tr><td>Beta</td><td>20</td></tr></table></td></tr></table></center>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/nested-table');

    const lines = result.content.split('\n');
    const alphaLine = lines.findIndex((line) => line.includes('Alpha'));
    const betaLine = lines.findIndex((line) => line.includes('Beta'));
    expect(alphaLine).toBeGreaterThanOrEqual(0);
    expect(betaLine).toBeGreaterThan(alphaLine);
    expect(result.content).toContain('10');
    expect(result.content).toContain('20');
    expect(result.content).not.toContain('Alpha10');
  });

  it('resolves relative links against the page URL and keeps href', async () => {
    const html =
      '<article><p>正文内容若干字，足够长避免空。</p><a href="./detail/1.html">查看详情</a></article>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/docs/guide/index.html');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain(
      '[查看详情](https://example.com/docs/guide/detail/1.html)',
    );
  });

  it('resolves relative links against the post-redirect final URL', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.com/new/dir/' },
        }),
      )
      .mockResolvedValueOnce(
        htmlPage(
          '<article><p>正文内容若干字，足够长避免空</p><a href="item.html">条目</a></article>',
        ),
      );
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/start');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('https://cdn.example.com/new/dir/item.html');
    expect(result.content).toContain('[条目](https://cdn.example.com/new/dir/item.html)');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('prefers base href when resolving relative links', async () => {
    const html =
      '<html><head><base href="https://static.example.com/root/"></head><body><article><p>正文内容若干字，足够长避免空</p><a href="a.html">链接A</a></article></body></html>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/origin/page.html');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('https://static.example.com/root/a.html');
    expect(result.content).toContain('[链接A](https://static.example.com/root/a.html)');
  });

  it('escapes parentheses and whitespace in markdown link targets', async () => {
    const html =
      '<article><p>正文内容若干字，足够长避免空</p><a href="/a(b)c">括号链接</a> <a href="/a b">空格链接</a></article>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/links');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('a\\(b\\)c');
    expect(result.content).toContain('a%20b');
    expect(result.content).toContain('[括号链接](https://example.com/a\\(b\\)c)');
    expect(result.content).toContain('[空格链接](https://example.com/a%20b)');
  });

  it('preserves pre line breaks, indentation and a non-closing code fence', async () => {
    const code = 'line1\n\n\n  indented: 2\n```\nafter: 3';
    const html = `<article><p>正文内容若干字，足够长避免空</p><pre><code class="language-ts">${code}</code></pre></article>`;
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/code');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('line1\n\n\n  indented: 2');
    expect(result.content).toContain('after: 3');
    expect(result.content).toContain('````');
    expect(result.content).toMatch(
      /`{4,}[^\n]*\nline1\n\n\n {2}indented: 2\n```\nafter: 3\n`{4,}/,
    );
  });

  it('keeps role=alert once and keeps role=status text outside the Alerts block', async () => {
    const html =
      '<html><body><div role="alert">同步超时，仅展示部分数据</div><div role="status">本周六系统维护公告</div><article><h1>报告</h1><p>正文内容若干字，足够长避免空，这里是完整的同步报告正文段落。</p></article></body></html>';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(htmlPage(html));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/report');

    expect(result.kind).toBe('extracted');
    expect(result.content).toContain('同步超时，仅展示部分数据');
    expect(result.content.split('同步超时，仅展示部分数据').length - 1).toBe(1);
    expect(result.content).toContain('本周六系统维护公告');
    const alertsSection = result.content.includes('Alerts:\n')
      ? result.content.split('Alerts:\n')[1]!.split('\n\n')[0]!
      : '';
    expect(alertsSection).not.toContain('本周六系统维护公告');
  });

  it('rejects empty shell pages with the existing extraction error', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(htmlPage('<html><body><div id="app"></div></body></html>'));
    const provider = new LocalFetchURLProvider({ fetchImpl });

    await expect(provider.fetch('https://example.com/shell')).rejects.toThrow(
      /Failed to extract meaningful content/,
    );
  });

  it('rejects a stream exceeding maxBytes without content-length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(200));
        c.close();
      },
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/plain' } }),
    );
    const provider = new LocalFetchURLProvider({ fetchImpl, maxBytes: 100 });

    await expect(provider.fetch('https://example.com/stream-big')).rejects.toThrow(
      'exceeds maxBytes',
    );
  });

  it('cancels oversized streams early instead of reading all chunks', async () => {
    let pulls = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulls += 1;
        c.enqueue(new Uint8Array(200));
        if (pulls >= 50) c.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/plain' } }),
    );
    const provider = new LocalFetchURLProvider({ fetchImpl, maxBytes: 100 });

    await expect(provider.fetch('https://example.com/stream-cancel')).rejects.toThrow(
      'exceeds maxBytes',
    );
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(50);
  });

  it('reads chunked text/plain streams completely within maxBytes', async () => {
    const text = '第一段，中文内容完整拼接；第二段结束。';
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.subarray(0, 5));
        c.enqueue(bytes.subarray(5, 19));
        c.enqueue(bytes.subarray(19));
        c.close();
      },
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/plain' } }),
    );
    const provider = new LocalFetchURLProvider({ fetchImpl });

    const result = await provider.fetch('https://example.com/chunked-text');

    expect(result.kind).toBe('passthrough');
    expect(result.content).toBe(text);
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
