import { describe, expect, it } from 'vitest';

import { startFakeMcpHttpServer, startMcpIssuer } from '#/fixtures/index';
import { createFakeModel } from '#/model/fake-model';
import { createGitHubSource, createKimiServices, createWebbridge, serviceError, startOAuthServer } from '#/services/index';

const headers = { authorization: 'Bearer sk-test' };
const models = 'https://api.test/v1/models';
const files = 'https://api.test/v1/files';

describe('scripted service behavior', () => {
  it('holds the exact catalog response and verifies unconsumed account replies', async ({ onTestFinished }) => {
    const account = createKimiServices({
      accessToken: 'sk-test',
      managedModels: [{ id: 'managed', limit: { context: 1024 }, display_name: 'Managed' }],
    });
    onTestFinished(() => account.close());
    account.accountReply('models', { status: 402, body: { error: { message: 'expired' } } });
    expect(() => account.verify()).toThrow(/models.*never requested/);
    const gate = account.holdNext('models');
    const first = account.fetch(models, { headers });
    expect((await gate.reached()).accessToken).toBe('sk-test');
    const second = await account.fetch(models, { headers });
    expect(await second.json()).toEqual({ data: [{ id: 'managed', limit: { context: 1024 }, display_name: 'Managed' }] });
    expect(account.modelName).toBe('managed');
    expect(account.modelDisplayName).toBe('Managed');
    gate.release();
    expect((await first).status).toBe(402);
    expect(await (await first).json()).toEqual({ error: { message: 'expired' } });
    account.verify();
  });

  it('refreshes the configured pair once and refuses a replay of the old refresh token', async () => {
    const account = createKimiServices({
      accessToken: 'old',
      refreshToken: 'previous',
      nextTokens: { access: 'new', refresh: 'next', scope: '' },
    });
    const refresh = (value: string) => account.fetch('https://auth.test/api/oauth/token', {
      method: 'POST', body: `grant_type=refresh_token&refresh_token=${value}`,
    });
    expect(await (await refresh('previous')).json()).toMatchObject({ access_token: 'new', refresh_token: 'next', scope: '' });
    expect((await refresh('previous')).status).toBe(401);
    expect((await account.fetch(models, { headers: { authorization: 'Bearer old' } })).status).toBe(401);
    expect((await account.fetch(models, { headers: { authorization: 'Bearer new' } })).status).toBe(200);
    const renewed = await refresh('next');
    expect(renewed.status).toBe(200);
    expect(await renewed.json()).toMatchObject({ scope: 'kimi-code' });
    expect(account.accessToken).not.toBe('new');
    account.verify();
  });

  it('can omit optional device authorization fields while keeping the approval URL usable', async () => {
    const account = createKimiServices({ deviceCode: { userCode: 'A-B', interval: 2, omitOptionalFields: true } });
    const response = await account.fetch('https://auth.test/api/oauth/device_authorization', { method: 'POST', body: 'client_id=cli' });
    const grant = await response.json() as Record<string, string>;
    expect(grant).toEqual({
      user_code: 'A-B', interval: 2, device_code: expect.any(String), verification_uri_complete: expect.any(String),
    });
    expect((await account.fetch(grant['verification_uri_complete']!)).status).toBe(200);
    const token = await account.fetch('https://auth.test/api/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: grant['device_code']! }),
    });
    expect(token.status).toBe(200);
    account.verify();
  });

  it('keeps empty and non-JSON error responses distinct from JSON strings', async () => {
    const account = createKimiServices();
    for (const text of ['', 'not found']) {
      account.accountReply('user-info', { status: 401, text });
      const response = await account.fetch('https://api.test/v1/me');
      expect(response.status).toBe(401);
      expect(response.headers.get('content-type')).toContain('text/plain');
      expect(await response.text()).toBe(text);
    }
    account.verify();
  });

  it('clears unused failures on reset and restricts search to an opted-in POST', async () => {
    const account = createKimiServices({ searchResults: [] });
    account.failNextStorage(serviceError(503));
    account.accountReply('workspaces', { disconnect: true });
    expect(() => account.verify()).toThrow(/storage failure/);
    await account.reset();
    account.verify();
    const search = 'https://api.test/v1/search';
    expect(await (await account.fetch(search, { method: 'POST' })).json()).toEqual({ search_results: [] });
    expect((await account.fetch(search)).status).toBe(404);
    expect(() => account.verify()).toThrow(/unexpected request GET/);
    const other = createKimiServices();
    expect((await other.fetch(search, { method: 'POST' })).status).toBe(404);
    expect(() => other.verify()).toThrow(/unexpected request POST/);
  });

  it('serves declared pages to an opted-in fetch and reports any other address', async () => {
    const url = 'https://docs.test/guide';
    const fetchPage = (account: ReturnType<typeof createKimiServices>, page: string) =>
      account.fetch('https://api.test/v1/fetch', { method: 'POST', body: JSON.stringify({ url: page }) });
    const account = createKimiServices({ webPages: { [url]: '# Guide\n' } });
    const page = await fetchPage(account, url);
    expect(page.headers.get('content-type')).toContain('text/markdown');
    expect(await page.text()).toBe('# Guide\n');
    expect(account.requests('fetch')).toHaveLength(1);
    account.verify();
    expect((await fetchPage(account, 'https://docs.test/other')).status).toBe(404);
    expect(() => account.verify()).toThrow(/docs\.test\/other/);
    const other = createKimiServices();
    expect((await fetchPage(other, url)).status).toBe(404);
    expect(() => other.verify()).toThrow(/unexpected request POST/);
  });

  it('preserves the wire body and rejects unexpected OAuth endpoints', async () => {
    const server = await startOAuthServer();
    server.enqueue('/token', { status: 200, body: '{broken' });
    const result = await fetch(`${server.host}/token`, { method: 'POST', body: 'a=b%2Fc' });
    expect(await result.text()).toBe('{broken');
    expect(server.recorded[0]).toMatchObject({ path: '/token', body: 'a=b%2Fc', method: 'POST' });
    expect((await fetch(`${server.host}/token`)).status).toBe(404);
    await expect(server.close()).rejects.toThrow(/GET \/token/);
  });

  it('records MCP scopes and grants, holds exchange, and returns the scripted refresh error', async ({ onTestFinished }) => {
    const issuer = await startMcpIssuer({ hold: 'exchange', clientId: 'registered' });
    onTestFinished(() => issuer.close());
    const registered = await fetch(`${issuer.url}/register`, { method: 'POST', body: JSON.stringify({ scope: 'read' }) });
    expect(registered.status).toBe(201);
    expect(await registered.json()).toMatchObject({ client_id: 'registered' });
    const exchange = fetch(`${issuer.url}/token`, { method: 'POST', body: 'grant_type=authorization_code' });
    await issuer.exchangeStarted;
    expect(issuer.registerScopes).toEqual(['read']);
    expect(issuer.counts).toMatchObject({ register: 1, exchange: 1, refresh: 0 });
    issuer.releaseExchange();
    expect(await (await exchange).json()).toMatchObject({ access_token: 'fresh-token' });
    const broken = await startMcpIssuer({ refresh: 'invalid_grant', registration: false });
    onTestFinished(() => broken.close());
    const refresh = await fetch(`${broken.url}/token`, { method: 'POST', body: 'grant_type=refresh_token' });
    expect(refresh.status).toBe(400);
    expect(await refresh.json()).toEqual({ error: 'invalid_grant' });
    expect(broken.counts.refresh).toBe(1);
    expect((await fetch(`${broken.url}/register`, { method: 'POST' })).status).toBe(404);
  });

  it('sets no idle limit on MCP connections, so a stalled process cannot lose a call to one', async ({ onTestFinished }) => {
    const server = await startFakeMcpHttpServer({ tools: [] });
    onTestFinished(() => server.close());

    const response = await fetch(server.url, { method: 'POST', body: '{}' });

    expect(response.headers.get('connection')).toBe('keep-alive');
    expect(response.headers.get('keep-alive')).toBeNull();
  });

  it('keeps custom file ids and never exposes failed uploads to reads', async ({ onTestFinished }) => {
    const model = createFakeModel({
      files: {
        upload: ({ filename }) => filename === 'ok.png'
          ? { status: 201, body: { id: 'picture' } }
          : filename === 'missing.png' ? { status: 404, body: {} } : { disconnect: true },
        read: (id) => ({ status: 200, body: { id, status: 'pending' } }),
      },
    });
    onTestFinished(() => model.close());
    const send = (filename: string) => {
      const body = new FormData();
      body.set('file', new File(['image'], filename));
      return model.fetch(files, { method: 'POST', headers, body });
    };
    expect((await send('ok.png')).status).toBe(201);
    expect(await (await model.fetch(`${files}/picture`, { headers })).json()).toEqual({ id: 'picture', status: 'pending' });
    expect((await send('missing.png')).status).toBe(404);
    await expect(send('reset.png')).rejects.toThrow();
    expect(model.uploads().map(({ state }) => state)).toEqual(['stored', 'rejected', 'aborted']);
    model.verify();
    expect((await model.fetch(`${files}/file-1`, { headers })).status).toBe(404);
    expect(() => model.verify()).toThrow(/never uploaded/);
  });

  it('reads a successful retry even when a rejected upload had the same id', async ({ onTestFinished }) => {
    const model = createFakeModel({
      files: { upload: ({ filename }) => ({ status: filename === 'retry.png' ? 200 : 503, body: { id: 'same' } }) },
    });
    onTestFinished(() => model.close());
    for (const name of ['initial.png', 'retry.png']) {
      const body = new FormData();
      body.set('file', new File(['image'], name));
      await model.fetch(files, { method: 'POST', headers, body });
    }
    expect(model.uploads().map(({ state }) => state)).toEqual(['rejected', 'stored']);
    const response = await model.fetch(`${files}/same`, { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: 'same', filename: 'retry.png' });
    model.verify();
  });

  it('keeps the last Webbridge status and records binary downloads separately', async () => {
    const bridge = createWebbridge({ statusSequence: ['error', { running: true }], binary: new Uint8Array([1, 2, 3]) });
    const status = 'http://127.0.0.1:10086/status';
    await expect(bridge.fetch(status)).rejects.toThrow(/connection refused/);
    expect(await (await bridge.fetch(status)).json()).toEqual({ running: true });
    const url = 'https://cdn.kimi.com/webbridge/example';
    const binary = await bridge.fetch(url);
    expect(binary.headers.get('content-length')).toBe('3');
    expect([...new Uint8Array(await binary.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(await (await bridge.fetch(status)).json()).toEqual({ running: true });
    expect(bridge.statusCalls).toBe(3);
    expect(bridge.downloads).toEqual([url]);
    await expect(bridge.fetch('https://unrelated.test/')).rejects.toThrow(/Unexpected/);
  });

  it('checks GitHub repository, ref and archive consumption', async () => {
    const github = createGitHubSource({ repository: 'org/plugin', commits: ['sha'], ref: 'main', archive: new Uint8Array([7]) });
    expect(() => github.verify()).toThrow(/commit/);
    expect(await (await github.fetch('https://github.com/org/plugin/commits/main.atom')).text()).toContain('Commit/sha');
    const url = 'https://codeload.github.com/org/plugin/zip/sha';
    expect((await github.fetch(url, { method: 'HEAD' })).status).toBe(200);
    expect(() => github.verify()).toThrow(/archive/);
    expect(new Uint8Array(await (await github.fetch(url)).arrayBuffer())).toEqual(new Uint8Array([7]));
    github.verify();
    await expect(github.fetch('https://github.com/other/repo/commits/main.atom')).rejects.toThrow(/Unexpected/);
    expect(() => github.verify()).toThrow(/Unexpected/);
  });
});
