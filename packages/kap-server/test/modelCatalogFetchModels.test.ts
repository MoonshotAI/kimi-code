import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IConfigService } from '@moonshot-ai/agent-core-v2';
import { FETCH_MODELS_MAX_BODY_BYTES } from '@moonshot-ai/kimi-code-product/provider-models';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

type WireModelsResult =
  | { ok: true; models: Array<{ id: string; owned_by?: string }> }
  | { ok: false; kind: string; status?: number; detail?: string };

type UpstreamHandler = (req: IncomingMessage, res: ServerResponse) => void;

async function listen(handler: UpstreamHandler): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { server, url: `http://127.0.0.1:${address.port}` };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

describe('POST /api/v1/providers:fetch_models', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;
  const upstreams: Server[] = [];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-kap-fetch-models-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await Promise.all(upstreams.map(closeServer));
    await server?.close();
    if (home !== undefined) await rm(home, { recursive: true, force: true });
  });

  async function upstream(handler: UpstreamHandler): Promise<string> {
    const started = await listen(handler);
    upstreams.push(started.server);
    return started.url;
  }

  async function boot(toml = ''): Promise<void> {
    await writeFile(join(home as string, 'config.toml'), toml, 'utf-8');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
  }

  async function postModels(body: unknown): Promise<{ status: number; body: Envelope<WireModelsResult> }> {
    const res = await fetch(`${base}/api/v1/providers:fetch_models`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Envelope<WireModelsResult> };
  }

  it('requires bearer authentication', async () => {
    const res = await fetch(`${base}/api/v1/providers:fetch_models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'openai', base_url: 'https://api.example.com' }),
    });
    expect(res.status).toBe(401);
  });

  it('fetches an OpenAI-compatible model list from the server host with bearer auth', async () => {
    await boot();
    let seenAuth: string | undefined;
    let seenAccept: string | undefined;
    const url = await upstream((req, res) => {
      seenAuth = req.headers.authorization;
      seenAccept = req.headers.accept;
      json(res, 200, {
        object: 'list',
        data: [
          { id: 'example-pro', owned_by: 'acme' },
          { id: 'example-lite' },
        ],
      });
    });

    const { status, body } = await postModels({ type: 'openai', base_url: url, api_key: 'sk-direct' });
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({
      ok: true,
      models: [{ id: 'example-lite' }, { id: 'example-pro', owned_by: 'acme' }],
    });
    expect(seenAuth).toBe('Bearer sk-direct');
    expect(seenAccept).toBe('application/json');
  });

  it('sends Anthropic auth and version headers for anthropic providers', async () => {
    await boot();
    let seen: Record<string, string | string[] | undefined> = {};
    const url = await upstream((req, res) => {
      seen = req.headers;
      json(res, 200, { data: [{ id: 'claude-sonnet-4.5' }] });
    });

    const { body } = await postModels({ type: 'anthropic', base_url: url, api_key: 'sk-ant-test' });
    expect(body.data).toEqual({ ok: true, models: [{ id: 'claude-sonnet-4.5' }] });
    expect(seen['x-api-key']).toBe('sk-ant-test');
    expect(seen['anthropic-version']).toBe('2023-06-01');
    expect(seen['authorization']).toBeUndefined();
  });

  it('falls back through compatibility-suffix candidates on 404', async () => {
    await boot();
    const paths: string[] = [];
    const url = await upstream((req, res) => {
      paths.push(req.url ?? '');
      if (req.url === '/anthropic/v1/models') {
        json(res, 404, { error: 'not here' });
        return;
      }
      json(res, 200, { data: [{ id: 'example-chat' }] });
    });

    const { body } = await postModels({ type: 'anthropic', base_url: `${url}/anthropic` });
    expect(body.data).toEqual({ ok: true, models: [{ id: 'example-chat' }] });
    expect(paths).toEqual(['/anthropic/v1/models', '/v1/models']);
  });

  it('resolves stored api_key_env and custom_headers for provider_id while filtering dangerous headers', async () => {
    vi.stubEnv('KIMI_TEST_FETCH_MODELS_KEY', 'sk-from-env');
    await boot(
      [
        '[providers.acme]',
        'type = "openai"',
        'api_key_env = "KIMI_TEST_FETCH_MODELS_KEY"',
        'custom_headers = { "X-Org" = "acme", "Host" = "spoofed.example.com", "Content-Length" = "1", "Connection" = "close" }',
        '',
      ].join('\n'),
    );
    let seen: Record<string, string | string[] | undefined> = {};
    const url = await upstream((req, res) => {
      seen = req.headers;
      json(res, 200, { data: [{ id: 'env-model' }] });
    });

    const { body } = await postModels({
      type: 'openai',
      base_url: url,
      provider_id: 'acme',
      headers: { 'X-Request-Source': 'web', 'Proxy-Authorization': 'Basic abc' },
    });
    expect(body.data).toEqual({ ok: true, models: [{ id: 'env-model' }] });
    expect(seen['authorization']).toBe('Bearer sk-from-env');
    expect(seen['x-org']).toBe('acme');
    expect(seen['x-request-source']).toBe('web');
    expect(seen['host']).toBe(new URL(url).host);
    expect(seen['connection']).not.toBe('close');
    expect(seen['proxy-authorization']).toBeUndefined();
  });

  it('uses a stored inline api_key and lets an explicit api_key override it', async () => {
    await boot('[providers.inline]\ntype = "openai"\napi_key = "sk-stored-inline"\n');
    const keys: Array<string | undefined> = [];
    const url = await upstream((req, res) => {
      keys.push(req.headers.authorization);
      json(res, 200, { data: [{ id: 'm-1' }] });
    });

    await postModels({ type: 'openai', base_url: url, provider_id: 'inline' });
    await postModels({ type: 'openai', base_url: url, provider_id: 'inline', api_key: 'sk-override' });
    expect(keys).toEqual(['Bearer sk-stored-inline', 'Bearer sk-override']);
  });

  it('returns an actionable auth detail when the stored api_key_env variable is missing', async () => {
    vi.stubEnv('KIMI_TEST_FETCH_MODELS_MISSING', '');
    await boot('[providers.missing]\ntype = "openai"\napi_key_env = "KIMI_TEST_FETCH_MODELS_MISSING"\n');

    const { status, body } = await postModels({
      type: 'openai',
      base_url: 'https://api.example.com',
      provider_id: 'missing',
    });
    expect(status).toBe(200);
    expect(body.data).toEqual({
      ok: false,
      kind: 'auth',
      detail:
        'Provider "missing" declares api_key_env = "KIMI_TEST_FETCH_MODELS_MISSING" in config.toml, but the environment variable is not set or is empty.',
    });
  });

  it('rejects unknown and OAuth-managed provider_id references', async () => {
    await boot(
      '[providers.managed]\ntype = "kimi"\noauth = { storage = "file", key = "oauth/kimi-code" }\n',
    );
    const unknown = await postModels({
      type: 'openai',
      base_url: 'https://api.example.com',
      provider_id: 'nope',
    });
    expect(unknown.body.code).toBe(40412);

    const managed = await postModels({
      type: 'kimi',
      base_url: 'https://api.example.com',
      provider_id: 'managed',
    });
    expect(managed.body.code).toBe(40003);
  });

  it('rejects non-http protocols, malformed URLs, and embedded credentials with 40001', async () => {
    await boot();
    for (const baseUrl of [
      'file:///etc/passwd',
      'ftp://example.com/v1',
      'not-a-url',
      'https://user:pass@example.com/v1',
    ]) {
      const { body } = await postModels({ type: 'openai', base_url: baseUrl });
      expect(body.code, baseUrl).toBe(40001);
      expect(body.data).toBeNull();
    }
  });

  it('maps upstream 401, 404, and 500 responses without leaking the API key', async () => {
    await boot();
    const url = await upstream((req, res) => {
      if (req.url?.startsWith('/auth')) return json(res, 401, { error: 'bad key' });
      if (req.url?.startsWith('/missing')) return json(res, 404, { error: 'gone' });
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('upstream rejected credential sk-super-secret-key');
    });

    const auth = await postModels({ type: 'openai', base_url: `${url}/auth`, api_key: 'sk-super-secret-key' });
    expect(auth.body.data).toMatchObject({ ok: false, kind: 'auth', status: 401 });

    const missing = await postModels({ type: 'openai', base_url: `${url}/missing`, api_key: 'sk-super-secret-key' });
    expect(missing.body.data).toMatchObject({ ok: false, kind: 'not_found', status: 404 });

    const serverError = await postModels({ type: 'openai', base_url: `${url}/err`, api_key: 'sk-super-secret-key' });
    expect(serverError.body.data).toEqual({
      ok: false,
      kind: 'http',
      status: 500,
      detail: 'upstream rejected credential [REDACTED]',
    });
    expect(JSON.stringify(serverError.body)).not.toContain('sk-super-secret-key');
  });

  it('maps invalid upstream payloads to parse errors with detail', async () => {
    await boot();
    const url = await upstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>sign in</html>');
    });
    const { body } = await postModels({ type: 'openai', base_url: url });
    expect(body.data).toEqual({
      ok: false,
      kind: 'parse',
      detail: 'Expected a JSON object with a data or models array',
    });
  });

  it('maps slow upstreams to the timeout kind', async () => {
    await boot();
    const url = await upstream((req, res) => {
      req.on('close', () => res.destroy());
    });
    const { body } = await postModels({ type: 'openai', base_url: url, timeout_ms: 150 });
    expect(body.data).toEqual({
      ok: false,
      kind: 'timeout',
      detail: 'Request timed out after 150ms',
    });
  });

  it('maps refused connections to network details', async () => {
    await boot();
    const closed = await listen(() => {});
    await closeServer(closed.server);
    const { body } = await postModels({ type: 'openai', base_url: closed.url });
    expect(body.data).toMatchObject({
      ok: false,
      kind: 'network',
      detail: expect.stringContaining('ECONNREFUSED'),
    });
  });

  it('aborts and reports responses over the 2 MiB limit', async () => {
    await boot();
    let sawAbort = false;
    const chunk = 'x'.repeat(64 * 1024);
    const url = await upstream((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"data":[');
      const writeMore = (): void => {
        while (!res.writableEnded && !res.destroyed) {
          if (!res.write(`{"id":"${chunk}"},`)) {
            res.once('drain', writeMore);
            return;
          }
        }
      };
      res.on('close', () => {
        sawAbort = true;
      });
      writeMore();
    });
    const { body } = await postModels({ type: 'openai', base_url: url });
    expect(body.data).toEqual({
      ok: false,
      kind: 'too_large',
      status: 200,
      detail: `Model list response exceeded the ${FETCH_MODELS_MAX_BODY_BYTES} byte limit`,
    });
    await vi.waitFor(() => expect(sawAbort).toBe(true));
  });

  it('follows same-origin redirects and strips credentials on cross-origin redirects', async () => {
    await boot();
    let crossAuth: string | undefined;
    const other = await upstream((req, res) => {
      crossAuth = req.headers.authorization;
      json(res, 200, { data: [{ id: 'cross-origin' }] });
    });
    let sameAuth: string | undefined;
    const url = await upstream((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(302, { location: `${other}/v1/models` });
        res.end();
        return;
      }
      if (req.url === '/local/v1/models') {
        res.writeHead(307, { location: '/same/v1/models' });
        res.end();
        return;
      }
      sameAuth = req.headers.authorization;
      json(res, 200, { data: [{ id: 'same-origin' }] });
    });

    const cross = await postModels({ type: 'openai', base_url: url, api_key: 'sk-redirect-secret' });
    expect(cross.body.data).toEqual({ ok: true, models: [{ id: 'cross-origin' }] });
    expect(crossAuth).toBeUndefined();

    const same = await postModels({ type: 'openai', base_url: `${url}/local`, api_key: 'sk-redirect-secret' });
    expect(same.body.data).toEqual({ ok: true, models: [{ id: 'same-origin' }] });
    expect(sameAuth).toBe('Bearer sk-redirect-secret');
  });
});
