import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonApiError, DaemonNetworkError } from '../../../src/renderer/core/api/errors';
import {
  createWebModelsFetchImpl,
  fetchProviderModels,
  type ModelsFetchImpl,
} from '../../../src/renderer/core/lib/providerModelsFetch';

function implReturning(responses: { status: number; body: string }[]): {
  impl: ModelsFetchImpl;
  urls: string[];
} {
  const urls: string[] = [];
  const queue = [...responses];
  return {
    urls,
    impl: async ({ url }) => {
      urls.push(url);
      const next = queue.shift();
      if (next === undefined) throw new Error('unexpected request');
      return next;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchProviderModels', () => {
  const input = { type: 'openai', baseUrl: 'https://api.example.com', apiKey: 'sk-test' };

  it('returns parsed models from the first successful candidate', async () => {
    const { impl, urls } = implReturning([
      { status: 200, body: JSON.stringify({ data: [{ id: 'm-1' }] }) },
    ]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({ ok: true, models: [{ id: 'm-1' }] });
    expect(urls).toEqual(['https://api.example.com/v1/models']);
  });

  it('falls through to the next candidate only on 404/405', async () => {
    const { impl, urls } = implReturning([
      { status: 404, body: 'not found' },
      { status: 200, body: JSON.stringify({ data: [{ id: 'm-1' }] }) },
    ]);
    const result = await fetchProviderModels({
      ...input,
      baseUrl: 'https://api.deepseek.com/anthropic',
      type: 'anthropic',
      impl,
    });
    expect(result).toEqual({ ok: true, models: [{ id: 'm-1' }] });
    expect(urls).toEqual([
      'https://api.deepseek.com/anthropic/v1/models',
      'https://api.deepseek.com/v1/models',
    ]);
  });

  it('reports not-found after all candidates are exhausted', async () => {
    const { impl } = implReturning([
      { status: 404, body: '' },
      { status: 405, body: '' },
      { status: 404, body: '' },
    ]);
    const result = await fetchProviderModels({
      ...input,
      baseUrl: 'https://api.deepseek.com/anthropic',
      type: 'anthropic',
      impl,
    });
    expect(result).toEqual({ ok: false, kind: 'notFound' });
  });

  it('stops immediately on auth failures', async () => {
    const { impl, urls } = implReturning([{ status: 401, body: 'unauthorized' }]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({
      ok: false,
      kind: 'auth',
      status: 401,
      detail: 'Upstream returned HTTP 401 (Unauthorized)',
    });
    expect(urls).toHaveLength(1);
  });

  it('reports other http errors with a truncated detail', async () => {
    const { impl } = implReturning([{ status: 500, body: 'x'.repeat(600) }]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({ ok: false, kind: 'http', status: 500, detail: 'x'.repeat(512) });
  });

  it('redacts the api key from http error bodies', async () => {
    const { impl } = implReturning([{ status: 500, body: 'invalid key sk-test' }]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({
      ok: false,
      kind: 'http',
      status: 500,
      detail: 'invalid key [REDACTED]',
    });
  });

  it('redacts custom header secrets from http error bodies without mangling generic headers', async () => {
    const { impl } = implReturning([
      { status: 500, body: 'upstream echoed cf-bridge-secret-value for application/json' },
    ]);
    const result = await fetchProviderModels({
      ...input,
      headers: {
        'CF-Access-Client-Secret': 'cf-bridge-secret-value',
        accept: 'application/json',
      },
      impl,
    });
    expect(result).toEqual({
      ok: false,
      kind: 'http',
      status: 500,
      detail: 'upstream echoed [REDACTED] for application/json',
    });
  });

  it('reports parse failures on unrecognized success bodies', async () => {
    const { impl } = implReturning([{ status: 200, body: '<html>not found</html>' }]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({
      ok: false,
      kind: 'parse',
      detail: 'Expected a JSON object with a data or models array',
    });
  });

  it('classifies thrown errors as network or timeout', async () => {
    const network = await fetchProviderModels({
      ...input,
      impl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(network).toEqual({ ok: false, kind: 'network', detail: 'fetch failed' });

    const timeout = await fetchProviderModels({
      ...input,
      impl: async () => {
        throw new DOMException('signal timed out', 'TimeoutError');
      },
    });
    expect(timeout).toEqual({ ok: false, kind: 'timeout', detail: 'signal timed out' });
  });

  it('returns not-found when there are no candidates', async () => {
    const result = await fetchProviderModels({ ...input, baseUrl: '', impl: async () => {
      throw new Error('should not be called');
    } });
    expect(result).toEqual({ ok: false, kind: 'notFound' });
  });

  it('maps desktop bridge timeout results to the timeout kind', async () => {
    vi.stubGlobal('window', {
      kimiDesktop: { fetchProviderModels: async () => ({ ok: false, kind: 'timeout' }) },
    });
    const result = await fetchProviderModels(input);
    expect(result).toEqual({
      ok: false,
      kind: 'timeout',
      detail: 'desktop bridge fetch timed out',
    });
  });

  it('maps desktop bridge network and null results to the network kind', async () => {
    vi.stubGlobal('window', {
      kimiDesktop: { fetchProviderModels: async () => ({ ok: false, kind: 'network' }) },
    });
    const result = await fetchProviderModels(input);
    expect(result).toEqual({
      ok: false,
      kind: 'network',
      detail: 'desktop bridge fetch failed',
    });
  });

  it('returns parsed models through the desktop bridge', async () => {
    vi.stubGlobal('window', {
      kimiDesktop: {
        fetchProviderModels: async () => ({
          ok: true,
          status: 200,
          body: JSON.stringify({ data: [{ id: 'm-1' }] }),
        }),
      },
    });
    const result = await fetchProviderModels(input);
    expect(result).toEqual({ ok: true, models: [{ id: 'm-1' }] });
  });

  it('prefers the desktop bridge over the daemon api when both are present', async () => {
    const bridgeFetch = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      body: JSON.stringify({ data: [{ id: 'desktop-model' }] }),
    }));
    vi.stubGlobal('window', { kimiDesktop: { fetchProviderModels: bridgeFetch } });
    const daemonFetch = vi.fn();

    const result = await fetchProviderModels({
      ...input,
      api: { fetchProviderModels: daemonFetch },
    });
    expect(result).toEqual({ ok: true, models: [{ id: 'desktop-model' }] });
    expect(bridgeFetch).toHaveBeenCalledTimes(1);
    expect(daemonFetch).not.toHaveBeenCalled();
  });
});

describe('createWebModelsFetchImpl', () => {
  const input = {
    type: 'openai',
    baseUrl: 'http://127.0.0.1:11434',
    apiKey: 'sk-web-secret',
    providerId: 'local-llm',
    headers: { 'X-Org': 'acme' },
    timeoutMs: 12_000,
  };

  it('delegates to the daemon instead of fetching the provider origin from the browser', async () => {
    const browserFetch = vi.fn();
    vi.stubGlobal('fetch', browserFetch);
    vi.stubGlobal('window', {});
    const daemonFetch = vi.fn(async () => ({ ok: true as const, models: [{ id: 'example-pro' }] }));

    const result = await fetchProviderModels({
      ...input,
      api: { fetchProviderModels: daemonFetch },
    });

    expect(result).toEqual({ ok: true, models: [{ id: 'example-pro' }] });
    expect(daemonFetch).toHaveBeenCalledWith({
      type: 'openai',
      baseUrl: 'http://127.0.0.1:11434',
      apiKey: 'sk-web-secret',
      providerId: 'local-llm',
      headers: { 'X-Org': 'acme' },
      timeoutMs: 12_000,
    });
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it('omits blank api keys so the server can resolve stored provider credentials', async () => {
    vi.stubGlobal('window', {});
    const daemonFetch = vi.fn(async () => ({ ok: true as const, models: [] }));
    await createWebModelsFetchImpl({ fetchProviderModels: daemonFetch })({
      type: 'anthropic',
      baseUrl: 'https://api.example.com',
      apiKey: '   ',
      providerId: 'saved',
    });
    expect(daemonFetch).toHaveBeenCalledWith({
      type: 'anthropic',
      baseUrl: 'https://api.example.com',
      providerId: 'saved',
    });
  });

  it('passes through structured daemon errors unchanged', async () => {
    const tooLarge = { ok: false as const, kind: 'tooLarge' as const, detail: 'over 2 MiB' };
    const auth = {
      ok: false as const,
      kind: 'auth' as const,
      status: 401,
      detail: 'Upstream returned HTTP 401 (Unauthorized)',
    };
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi
        .fn()
        .mockResolvedValueOnce(tooLarge)
        .mockResolvedValueOnce(auth),
    });
    expect(await webFetch(input)).toEqual(tooLarge);
    expect(await webFetch(input)).toEqual(auth);
  });

  it('maps daemon validation and missing-provider rejections to notFound with the server detail', async () => {
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi.fn().mockRejectedValue(
        new DaemonApiError({
          code: 40001,
          msg: 'base_url must use http or https',
          requestId: 'req_1',
        }),
      ),
    });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: 'notFound',
      detail: 'base_url must use http or https',
    });
  });

  it('maps daemon http errors without leaking the api key or envelope codes as http status', async () => {
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi
        .fn()
        .mockRejectedValueOnce(
          new DaemonApiError({ code: 502, msg: 'Bad Gateway', requestId: 'req_2' }),
        )
        .mockRejectedValueOnce(
          new DaemonApiError({
            code: 50001,
            msg: 'proxy failed for sk-web-secret',
            requestId: 'req_3',
          }),
        ),
    });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: 'http',
      status: 502,
      detail: 'Bad Gateway',
    });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: 'http',
      detail: 'proxy failed for [REDACTED]',
    });
  });

  it('maps daemon transport timeouts and network failures', async () => {
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi
        .fn()
        .mockRejectedValueOnce(
          new DaemonNetworkError({
            message: 'Network error calling POST /providers:fetch_models',
            cause: new DOMException('timed out', 'TimeoutError'),
            method: 'POST',
            path: '/providers:fetch_models',
            url: 'http://daemon.local/api/v1/providers:fetch_models',
            requestId: 'req_4',
            phase: 'fetch',
            timeoutMs: 17_000,
          }),
        )
        .mockRejectedValueOnce(new Error('socket closed for sk-web-secret')),
    });
    expect(await webFetch(input)).toMatchObject({ ok: false, kind: 'timeout' });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: 'network',
      detail: 'socket closed for [REDACTED]',
    });
  });

  it('never falls back to raw browser fetch when neither bridge nor daemon is available', async () => {
    const browserFetch = vi.fn();
    vi.stubGlobal('fetch', browserFetch);
    vi.stubGlobal('window', {});
    const result = await fetchProviderModels(input);
    expect(result).toEqual({
      ok: false,
      kind: 'network',
      detail: 'Fetching provider models requires a server connection',
    });
    expect(browserFetch).not.toHaveBeenCalled();
  });
});
