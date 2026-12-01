import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import {
  GITHUB_DEFAULT_BASE_URL,
  GITHUB_NO_TOKEN_ERROR,
  githubRequest,
  resetGitHubResponseCacheForTest,
} from '#/agent/tools/github/github-request';
import { setEnv, restoreEnvs } from '#test/helpers/stubs';

const TOKEN = 'ghp_token';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

beforeEach(() => {
  resetGitHubResponseCacheForTest();
});

afterEach(() => {
  restoreEnvs();
  resetGitHubResponseCacheForTest();
});

describe('githubRequest', () => {
  it('sends the caller-supplied token as a bearer header', async () => {
    const fetchImpl = mock().mockResolvedValue(jsonResponse({ id: 1 }));

    const res = await githubRequest('GET', '/user', { token: TOKEN }, { fetchImpl });

    expect(res).toEqual({ status: 200, ok: true, body: '{"id":1}', rateRemaining: undefined });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${GITHUB_DEFAULT_BASE_URL}/user`);
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'kimi-code',
    });
  });

  it('never reads the environment for credentials', async () => {
    const fetchImpl = mock();
    setEnv('GITHUB_TOKEN', 'ghp_from_env');
    setEnv('GH_TOKEN', 'ghp_from_env_alt');

    const res = await githubRequest('GET', '/user', {}, { fetchImpl });

    expect(res).toEqual({ status: 0, ok: false, body: '', error: GITHUB_NO_TOKEN_ERROR });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never reads the environment for the base URL', async () => {
    const fetchImpl = mock().mockResolvedValue(jsonResponse({}));
    setEnv('GITHUB_API_URL', 'https://from-env.example.com/api/v3');

    await githubRequest('GET', '/user', { token: TOKEN }, { fetchImpl });

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${GITHUB_DEFAULT_BASE_URL}/user`);
  });

  it('returns the no-token error without calling fetch', async () => {
    const fetchImpl = mock();

    const res = await githubRequest('GET', '/user', {}, { fetchImpl });

    expect(res).toEqual({ status: 0, ok: false, body: '', error: GITHUB_NO_TOKEN_ERROR });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('names both the config section and the env vars in the no-token error', () => {
    expect(GITHUB_NO_TOKEN_ERROR).toContain('[github]');
    expect(GITHUB_NO_TOKEN_ERROR).toContain('GITHUB_TOKEN');
    expect(GITHUB_NO_TOKEN_ERROR).toContain('GH_TOKEN');
  });

  it('treats an empty token as unset', async () => {
    const fetchImpl = mock();

    const res = await githubRequest('GET', '/user', { token: '' }, { fetchImpl });

    expect(res.error).toBe(GITHUB_NO_TOKEN_ERROR);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('honors an explicit base URL and trims its trailing slash', async () => {
    const fetchImpl = mock().mockResolvedValue(jsonResponse({}));

    await githubRequest(
      'GET',
      '/user',
      { token: TOKEN, baseUrl: 'https://ghe.example.com/api/v3/' },
      { fetchImpl },
    );

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://ghe.example.com/api/v3/user');
  });

  it('builds the query string from scalars and drops null/undefined', async () => {
    const fetchImpl = mock().mockResolvedValue(jsonResponse([]));

    await githubRequest(
      'GET',
      '/repos/o/r/issues',
      {
        token: TOKEN,
        query: { state: 'open', per_page: 100, draft: true, skip: null, absent: undefined },
      },
      { fetchImpl },
    );

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `${GITHUB_DEFAULT_BASE_URL}/repos/o/r/issues?state=open&per_page=100&draft=true`,
    );
  });

  it('serializes a JSON body with the content-type header', async () => {
    const fetchImpl = mock().mockResolvedValue(jsonResponse({}));

    await githubRequest(
      'POST',
      '/repos/o/r/issues',
      { token: TOKEN, body: { title: 'hi', draft: false } },
      { fetchImpl },
    );

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe('{"title":"hi","draft":false}');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
  });

  it('normalizes non-2xx responses to GitHub API error with the raw body', async () => {
    const fetchImpl = mock().mockResolvedValue(
      jsonResponse({ message: 'Not Found' }, 404, { 'x-ratelimit-remaining': '4998' }),
    );

    const res = await githubRequest('GET', '/repos/o/r', { token: TOKEN }, { fetchImpl });

    expect(res).toEqual({
      status: 404,
      ok: false,
      body: '{"message":"Not Found"}',
      error: 'GitHub API error 404',
      rateRemaining: 4998,
    });
  });

  it('parses the rate-limit header on success', async () => {
    const fetchImpl = mock().mockResolvedValue(
      jsonResponse({ full_name: 'o/r' }, 200, { 'x-ratelimit-remaining': '1234' }),
    );

    const res = await githubRequest('GET', '/repos/o/r', { token: TOKEN }, { fetchImpl });

    expect(res.rateRemaining).toBe(1234);
  });

  it('maps transport failures to network errors', async () => {
    const fetchImpl = mock().mockRejectedValue(new Error('ECONNREFUSED'));

    const res = await githubRequest('GET', '/user', { token: TOKEN }, { fetchImpl });

    expect(res).toEqual({ status: 0, ok: false, body: '', error: 'network error: ECONNREFUSED' });
  });

  it('retries a 503 once and honors retry-after', async () => {
    const fetchImpl = mock()
      .mockResolvedValueOnce(jsonResponse({ message: 'unavailable' }, 503, { 'retry-after': '0' }))
      .mockResolvedValueOnce(jsonResponse({ id: 1 }));
    const sleeps: number[] = [];

    const res = await githubRequest(
      'GET',
      '/user',
      { token: TOKEN },
      {
        fetchImpl,
        sleep: (delayMs) => {
          sleeps.push(delayMs);
          return Promise.resolve();
        },
      },
    );

    expect(res).toEqual({ status: 200, ok: true, body: '{"id":1}', rateRemaining: undefined });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([0]);
  });

  it('does not retry when retry-after exceeds the cap', async () => {
    const fetchImpl = mock().mockResolvedValue(
      jsonResponse({ message: 'slow down' }, 429, { 'retry-after': '60' }),
    );
    const sleeps: number[] = [];

    const res = await githubRequest(
      'GET',
      '/user',
      { token: TOKEN },
      {
        fetchImpl,
        sleep: (delayMs) => {
          sleeps.push(delayMs);
          return Promise.resolve();
        },
      },
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('retries a 429 without retry-after after one second', async () => {
    const fetchImpl = mock()
      .mockResolvedValueOnce(jsonResponse({ message: 'rate limited' }, 429))
      .mockResolvedValueOnce(jsonResponse({ id: 2 }));
    const sleeps: number[] = [];

    const res = await githubRequest(
      'GET',
      '/user',
      { token: TOKEN },
      {
        fetchImpl,
        sleep: (delayMs) => {
          sleeps.push(delayMs);
          return Promise.resolve();
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1000]);
  });

  it('does not retry a client error', async () => {
    const fetchImpl = mock().mockResolvedValue(jsonResponse({ message: 'Not Found' }, 404));

    const res = await githubRequest('GET', '/repos/o/r', { token: TOKEN }, { fetchImpl });

    expect(res.status).toBe(404);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('revalidates a cached GET with its etag and reuses the body on 304', async () => {
    const fetchImpl = mock()
      .mockResolvedValueOnce(jsonResponse({ id: 1 }, 200, { etag: 'W/"abc"' }))
      .mockImplementationOnce((_url: string, init: RequestInit) => {
        expect((init.headers as Record<string, string>)['If-None-Match']).toBe('W/"abc"');
        return Promise.resolve(new Response(null, { status: 304 }));
      });

    const first = await githubRequest('GET', '/repos/o/r', { token: TOKEN }, { fetchImpl });
    const second = await githubRequest('GET', '/repos/o/r', { token: TOKEN }, { fetchImpl });

    expect(first.body).toBe('{"id":1}');
    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never sends a conditional header for a mutation', async () => {
    const fetchImpl = mock().mockResolvedValue(jsonResponse({ id: 1 }, 200, { etag: 'W/"abc"' }));

    await githubRequest('POST', '/repos/o/r/issues', { token: TOKEN, body: {} }, { fetchImpl });
    await githubRequest('POST', '/repos/o/r/issues', { token: TOKEN, body: {} }, { fetchImpl });

    for (const call of fetchImpl.mock.calls) {
      expect((call[1] as RequestInit).headers).not.toHaveProperty('If-None-Match');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('re-throws when the caller signal is aborted', async () => {
    const controller = new AbortController();
    const fetchImpl = mock().mockRejectedValue(new DOMException('aborted', 'AbortError'));
    controller.abort();

    let threw = false;
    try {
      await githubRequest('GET', '/user', { token: TOKEN }, { fetchImpl, signal: controller.signal });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });

  it('rejects as soon as the caller aborts during the retry backoff', async () => {
    const controller = new AbortController();
    const reason = new DOMException('caller aborted', 'AbortError');
    const fetchImpl = mock().mockResolvedValue(
      jsonResponse({ message: 'rate limited' }, 429, { 'retry-after': '2' }),
    );

    const pending = githubRequest(
      'GET',
      '/user',
      { token: TOKEN },
      { fetchImpl, signal: controller.signal },
    );
    controller.abort(reason);

    let rejection: unknown;
    try {
      await pending;
    } catch (error) {
      rejection = error;
    }

    expect(rejection).toBe(reason);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects when the caller aborts while the retry backoff timer is pending', async () => {
    const controller = new AbortController();
    const reason = new DOMException('caller aborted', 'AbortError');
    const fetchImpl = mock().mockImplementation(() => {
      setTimeout(() => {
        controller.abort(reason);
      }, 0);
      return Promise.resolve(
        jsonResponse({ message: 'rate limited' }, 429, { 'retry-after': '1' }),
      );
    });

    const startedAt = Date.now();
    let rejection: unknown;
    try {
      await githubRequest('GET', '/user', { token: TOKEN }, { fetchImpl, signal: controller.signal });
    } catch (error) {
      rejection = error;
    }
    const elapsed = Date.now() - startedAt;

    expect(rejection).toBe(reason);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(500);
  });
});
