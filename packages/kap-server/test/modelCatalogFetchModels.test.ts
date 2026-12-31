import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IConfigService } from '@moonshot-ai/agent-core-v2';
import { FETCH_MODELS_MAX_BODY_BYTES } from '@moonshot-ai/kimi-code-product/provider-models';
import { startHttpFixture, type HttpEndpoint } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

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

function json(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

describe('POST /api/v1/providers:fetch_models', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;
  const upstreams: HttpEndpoint[] = [];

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
    await Promise.all(upstreams.map((endpoint) => endpoint.close()));
    await server?.close();
    if (home !== undefined) await rm(home, { recursive: true, force: true });
  });

  async function upstream(handler: UpstreamHandler): Promise<string> {
    const started = await startHttpFixture(handler);
    upstreams.push(started);
    return started.origin;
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

  it('falls back through candidates when 404 and 405 bodies exceed 64 KiB', async () => {
    await boot();
    const paths: string[] = [];
    const html = `<html>${'x'.repeat(70 * 1024)}</html>`;
    const url = await upstream((req, res) => {
      paths.push(req.url ?? '');
      if (req.url === '/anthropic/v1/models') {
        res.writeHead(404, { 'content-type': 'text/html', 'content-length': String(Buffer.byteLength(html)) });
        res.end(html);
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(405, { 'content-type': 'text/html' });
        res.write(html.slice(0, 40 * 1024));
        res.end(html.slice(40 * 1024));
        return;
      }
      json(res, 200, { data: [{ id: 'example-chat' }] });
    });

    const { body } = await postModels({ type: 'anthropic', base_url: `${url}/anthropic` });
    expect(body.data).toEqual({ ok: true, models: [{ id: 'example-chat' }] });
    expect(paths).toEqual(['/anthropic/v1/models', '/v1/models', '/models']);
  });

  it('reports the 64 KiB diagnostic limit when a non-fallback error body is too large', async () => {
    await boot();
    const url = await upstream((_req, res) => {
      res.writeHead(500, { 'content-type': 'text/html' });
      res.end(`<html>${'x'.repeat(70 * 1024)}</html>`);
    });

    const { body } = await postModels({ type: 'openai', base_url: url });
    expect(body.data).toEqual({
      ok: false,
      kind: 'too_large',
      status: 500,
      detail: `Model list response exceeded the ${64 * 1024} byte limit`,
    });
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

  it('refuses a saved provider that names two credentials instead of picking one', async () => {
    vi.stubEnv('KIMI_TEST_FETCH_MODELS_KEY', 'sk-from-env');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    await boot('[providers.both]\ntype = "openai"\napi_key = "sk-inline"\napi_key_env = "KIMI_TEST_FETCH_MODELS_KEY"\n');
    const requests: Array<string | undefined> = [];
    const url = await upstream((req, res) => {
      requests.push(req.headers.authorization);
      json(res, 200, { data: [{ id: 'm' }] });
    });

    const refused = await postModels({ type: 'openai', base_url: url, provider_id: 'both' });
    expect(refused.body.code).toBe(40001);
    expect(refused.body.msg).toMatch(/both.*apiKey.*apiKeyEnv/);
    expect(refused.body.msg).not.toContain('sk-');
    expect(requests).toEqual([]);

    const chosen = await postModels({ type: 'openai', base_url: url, provider_id: 'both', api_key: 'sk-typed' });
    expect(chosen.body.data).toEqual({ ok: true, models: [{ id: 'm' }] });
    expect(requests).toEqual(['Bearer sk-typed']);
  });

  it.each([
    ['without a target', undefined, { kind: 'http', status: 302, detail: 'Redirect response is missing a Location header' }, 1],
    ['in a loop', '/v1/models', { kind: 'http', status: 302, detail: 'Too many redirects (more than 3)' }, 4],
    ['to a local file', 'file:///etc/passwd', { kind: 'network', detail: 'Upstream redirected to an invalid or non-http(s) URL' }, 1],
  ])('explains a provider that redirects %s', async (_case, location, problem, requests) => {
    await boot();
    let seen = 0;
    const url = await upstream((_req, res) => {
      seen += 1;
      res.writeHead(302, location === undefined ? {} : { location });
      res.end();
    });

    const { body } = await postModels({ type: 'openai', base_url: `${url}/v1` });

    expect(body.data).toEqual({ ok: false, ...problem });
    expect(seen).toBe(requests);
  });

  it('refuses a model list whose announced size is over the limit without reading it', async () => {
    await boot();
    const url = await upstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(FETCH_MODELS_MAX_BODY_BYTES + 1) });
      res.write('{"data":[');
    });

    const { body } = await postModels({ type: 'openai', base_url: url });

    expect(body.data).toEqual({
      ok: false,
      kind: 'too_large',
      status: 200,
      detail: `Model list response exceeded the ${FETCH_MODELS_MAX_BODY_BYTES} byte limit`,
    });
  });

  it('says that Vertex AI has no model list to fetch', async () => {
    await boot();
    const { body } = await postModels({ type: 'vertexai', base_url: 'https://vertex.example.test' });
    expect(body.data).toEqual({ ok: false, kind: 'not_found', detail: 'Vertex AI does not support fetching model lists' });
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

  it('redacts stored custom_headers secrets echoed in upstream 500 diagnostics', async () => {
    const secret = 'cf-stored-secret-value-0123456789abcdef';
    await boot(
      [
        '[providers.gateway]',
        'type = "openai"',
        'api_key = "sk-gateway-key"',
        `custom_headers = { "CF-Access-Client-Secret" = "${secret}", "Accept" = "application/json", "X-Short" = "abc" }`,
        '',
      ].join('\n'),
    );
    const url = await upstream((req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(
        `${req.headers.accept} ${'a'.repeat(480)}${JSON.stringify({ echoed: req.headers['cf-access-client-secret'], short: req.headers['x-short'] })}`,
      );
    });

    const { status, body } = await postModels({
      type: 'openai',
      base_url: url,
      provider_id: 'gateway',
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({ ok: false, kind: 'http', status: 500 });
    if (body.data.ok || body.data.detail === undefined) throw new Error('expected error detail');
    expect(body.data.detail).toBe(
      `application/json ${'a'.repeat(480)}{"echoed":"[REDACTED]","short":"abc"}`.slice(0, 512),
    );
    expect(JSON.stringify(body.data)).not.toContain(secret.slice(0, 16));
    expect(body.data.detail.length).toBeLessThanOrEqual(512);
  });

  it('redacts KIMI_CODE_CUSTOM_HEADERS and explicit header secrets echoed in upstream 500 diagnostics', async () => {
    const envSecret = 'cf-env-secret-value-0123456789abcdef';
    const explicitSecret = 'explicit-header-secret-0123456789';
    vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', `CF-Access-Client-Secret: ${envSecret}`);
    await boot();
    const url = await upstream((req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(
        `${req.headers.accept} ${'a'.repeat(480)}${JSON.stringify({ cf: req.headers['cf-access-client-secret'], key: req.headers['x-api-key'] })}`,
      );
    });

    const { body } = await postModels({
      type: 'openai',
      base_url: url,
      headers: { 'X-Api-Key': explicitSecret },
    });
    expect(body.data).toMatchObject({ ok: false, kind: 'http', status: 500 });
    if (body.data.ok || body.data.detail === undefined) throw new Error('expected error detail');
    expect(body.data.detail).toBe(
      `application/json ${'a'.repeat(480)}{"cf":"[REDACTED]","key":"[REDACTED]"}`.slice(0, 512),
    );
    expect(JSON.stringify(body.data)).not.toContain(envSecret.slice(0, 16));
    expect(JSON.stringify(body.data)).not.toContain(explicitSecret.slice(0, 16));
    expect(body.data.detail.length).toBeLessThanOrEqual(512);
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
    const closed = await startHttpFixture(() => {});
    await closed.close();
    const { body } = await postModels({ type: 'openai', base_url: closed.origin });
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

  it('strips configured and caller custom headers on cross-origin redirects while keeping them on same-origin redirects', async () => {
    vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', 'X-Env-Gateway: env-secret');
    await boot(
      [
        '[providers.gateway]',
        'type = "anthropic"',
        'api_key = "sk-ant-redirect"',
        'custom_headers = { "CF-Access-Client-Id" = "cf-client-id", "CF-Access-Client-Secret" = "cf-super-secret", "X-Org" = "acme" }',
        '',
      ].join('\n'),
    );
    let crossSeen: Record<string, string | string[] | undefined> = {};
    const other = await upstream((req, res) => {
      crossSeen = req.headers;
      json(res, 200, { data: [{ id: 'cross-origin' }] });
    });
    let sameSeen: Record<string, string | string[] | undefined> = {};
    const url = await upstream((req, res) => {
      if (req.url === '/cross/v1/models') {
        res.writeHead(302, { location: `${other}/v1/models` });
        res.end();
        return;
      }
      if (req.url === '/local/v1/models') {
        res.writeHead(307, { location: '/same/v1/models' });
        res.end();
        return;
      }
      sameSeen = req.headers;
      json(res, 200, { data: [{ id: 'same-origin' }] });
    });

    const cross = await postModels({
      type: 'anthropic',
      base_url: `${url}/cross`,
      provider_id: 'gateway',
      headers: { 'X-Caller-Secret': 'caller-secret' },
    });
    expect(cross.body.data).toEqual({ ok: true, models: [{ id: 'cross-origin' }] });
    expect(crossSeen['x-api-key']).toBeUndefined();
    expect(crossSeen['cf-access-client-id']).toBeUndefined();
    expect(crossSeen['cf-access-client-secret']).toBeUndefined();
    expect(crossSeen['x-org']).toBeUndefined();
    expect(crossSeen['x-env-gateway']).toBeUndefined();
    expect(crossSeen['x-caller-secret']).toBeUndefined();
    expect(crossSeen['accept']).toBe('application/json');
    expect(crossSeen['anthropic-version']).toBe('2023-06-01');

    const same = await postModels({
      type: 'anthropic',
      base_url: `${url}/local`,
      provider_id: 'gateway',
      headers: { 'X-Caller-Secret': 'caller-secret' },
    });
    expect(same.body.data).toEqual({ ok: true, models: [{ id: 'same-origin' }] });
    expect(sameSeen['x-api-key']).toBe('sk-ant-redirect');
    expect(sameSeen['cf-access-client-id']).toBe('cf-client-id');
    expect(sameSeen['cf-access-client-secret']).toBe('cf-super-secret');
    expect(sameSeen['x-org']).toBe('acme');
    expect(sameSeen['x-env-gateway']).toBe('env-secret');
    expect(sameSeen['x-caller-secret']).toBe('caller-secret');
  });

  it('resolves a saved api_key_command and retries once with a fresh run on HTTP 401', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-kap-command-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const helper = join(dir, 'helper.cjs');
    const runs = join(dir, 'runs.txt');
    await writeFile(
      helper,
      [
        "const fs = require('node:fs');",
        'const f = process.argv[2];',
        "const prev = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(',').filter(Boolean) : [];",
        "const key = 'test-secret-key-' + (prev.length + 1);",
        "fs.writeFileSync(f, [...prev, key].join(','));",
        "process.stdout.write(key + '\\n');",
      ].join('\n'),
      'utf8',
    );
    const command = `"${process.execPath}" "${helper}" "${runs}"`;
    const seen: Array<string | undefined> = [];
    const url = await upstream((req, res) => {
      seen.push(req.headers.authorization);
      if (req.headers.authorization === 'Bearer test-secret-key-2') {
        json(res, 200, { data: [{ id: 'example-rotated' }] });
        return;
      }
      json(res, 401, { error: { message: 'unauthorized' } });
    });
    await boot(
      [
        '[providers.example-api]',
        'type = "openai"',
        `base_url = "${url}/v1"`,
        `api_key_command = '${command}'`,
        '',
      ].join('\n'),
    );

    const { status, body } = await postModels({
      type: 'openai',
      base_url: `${url}/v1`,
      provider_id: 'example-api',
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({ ok: true, models: [{ id: 'example-rotated' }] });
    expect(seen).toEqual(['Bearer test-secret-key-1', 'Bearer test-secret-key-2']);

    const disk = await readFile(join(home as string, 'config.toml'), 'utf-8');
    expect(disk).toContain('api_key_command');
    expect(disk).not.toContain('test-secret-key-2');
  });

  it('reports command failures as an auth result without echoing stderr', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-kap-command-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const marker = 'kap-stderr-leak-marker-52d1';
    const helper = join(dir, 'fail.cjs');
    await writeFile(
      helper,
      `process.stderr.write(${JSON.stringify(marker)});process.exit(4);\n`,
      'utf8',
    );
    await boot(
      [
        '[providers.example-api]',
        'type = "openai"',
        'base_url = "https://api.example.test/v1"',
        `api_key_command = '"${process.execPath}" "${helper}"'`,
        '',
      ].join('\n'),
    );

    const { body } = await postModels({
      type: 'openai',
      base_url: 'https://api.example.test/v1',
      provider_id: 'example-api',
    });
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({ ok: false, kind: 'auth' });
    const detail = body.data.ok ? '' : (body.data.detail ?? '');
    expect(detail).toContain('exited with code 4');
    expect(detail).not.toContain(marker);
  });

  it('fails validation when api_key and api_key_command conflict on a saved provider', async () => {
    await boot(
      [
        '[providers.example-api]',
        'type = "openai"',
        'base_url = "https://api.example.test/v1"',
        'api_key = "sk-inline"',
        'api_key_command = "exit 0"',
        '',
      ].join('\n'),
    );

    const { body } = await postModels({
      type: 'openai',
      base_url: 'https://api.example.test/v1',
      provider_id: 'example-api',
    });
    expect(body.code).not.toBe(0);
    expect(body.msg).toContain('apiKeyCommand');
  });
});
