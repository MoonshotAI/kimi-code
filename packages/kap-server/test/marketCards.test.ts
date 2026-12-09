import { randomUUID } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHome, deferred, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { IHostClock, IMarketDataSource, IPluginService, IProjectService, IProjectTrustStore, type MarketDataSource, type MarketSecurityBinding } from '@moonshot-ai/agent-core-v2';
import { expect, it, vi } from 'vitest';
import { startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

it('isolates workspace runs, checks trust for writes and serves committed evidence across requests', async () => {
  const home = await createTestHome('market-routes');
  const held = deferred();
  const binding: MarketSecurityBinding = {
    securityCode: 'EX', marketTimezone: 'Asia/Shanghai', currency: 'CNY', unit: 'share',
    adjustment: 'unadjusted', adapterId: 'example', dataSourceName: 'example', actualSource: 'example',
  };
  const rawCsv = Buffer.from('证券,close\r\nEX,10.00\r\n');
  const source: MarketDataSource = {
    resolveSecurity: async () => binding,
    query: async (_workspace, _binding, tradeDate) => {
      await held.promise;
      const record = { ...binding, tradeDate, close: '10.00', finalized: true };
      return { rawCsv, responseText: 'response', queryParameters: { tradeDate }, candidates: [{
        ...record, evidence: Object.fromEntries(Object.keys(record).map((field) => [field, { kind: 'record', reference: field }])),
      }] };
    },
  };
  const server = await startServer({ host: '127.0.0.1', port: 0, hostIdentity: TEST_HOST_IDENTITY,
    homeDir: home.home, logLevel: 'silent', seeds: [[IMarketDataSource, source]] });
  try {
    const projects = server.core.accessor.get(IProjectService);
    const specification = await (await fetch('http://127.0.0.1:' + server.port + '/openapi.json', { headers: authHeaders(server) })).json() as { paths: Record<string, unknown> };
    expect(Object.keys(specification.paths).filter((path) => path.includes('market-cards'))).toContain('/api/v1/workspaces/{workspace_id}/market-cards/{card_id}:refresh');
    const project = await projects.create({ root: home.workspace });
    const second = join(home.workspace, 'second');
    await mkdir(second);
    const other = await projects.create({ root: second });
    const base = 'http://127.0.0.1:' + server.port + '/api/v1/workspaces/';
    const url = base + project.id + '/market-cards';
    const input = { security_code: 'EX', requested_date: '2026-12-07', adjustment: 'unadjusted', idempotency_key: 'create' };
    const headers = authHeaders(server);
    const get = async <T = unknown>(path: string) => (await fetch(path, { headers })).json() as Promise<{ code: number; data: T }>;
    const post = async (path: string, body: unknown, signal?: AbortSignal) => (await fetch(path, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
    })).json() as Promise<{ code: number; data: { run_id: string; card: { card_id: string } } }>;
    expect(((await (await fetch(url)).json()) as { code: number }).code).not.toBe(0);
    const trust = server.core.accessor.get(IProjectTrustStore).forProject(project);
    await trust.untrust();
    expect((await post(url, input)).code).toBe(40303);
    await trust.trust();
    for (const key of ['path', 'api_name', 'source_session_id']) {
      expect((await post(url, { ...input, [key]: 'injected' })).code).toBe(40001);
    }
    const controller = new AbortController();
    const accepted = await post(url, input, controller.signal);
    expect(accepted.code).toBe(0);
    controller.abort();
    const card = url + '/' + accepted.data.card.card_id;
    const run = card + '/runs/' + accepted.data.run_id;
    expect((await get<{ state: string }>(run)).data.state).toBe('running');
    held.resolve();
    await vi.waitFor(async () => expect((await get<{ state: string }>(run)).data.state).toBe('success'));
    expect((await post(card + ':refresh', { idempotency_key: 'again', path: 'injected' })).code).toBe(40001);
    expect((await fetch(card + ':other', { method: 'POST', headers })).status).toBe(404);
    const refreshed = await post(card + ':refresh', { idempotency_key: 'again' });
    expect(refreshed.code).toBe(0);
    await vi.waitFor(async () => expect((await get<{ last_success: { run_id: string } }>(card)).data.last_success.run_id).toBe(refreshed.data.run_id));
    await trust.untrust();
    expect((await post(card + ':refresh', { idempotency_key: 'denied' })).code).toBe(40303);
    expect((await get<{ items: unknown[] }>(url)).data.items).toHaveLength(1);
    const artifact = await fetch(run + '/artifacts/raw', { headers });
    expect(artifact.headers.get('content-type')).toContain('text/csv');
    expect(artifact.headers.get('content-disposition')).toContain('raw.csv');
    expect(Buffer.from(await artifact.arrayBuffer())).toEqual(rawCsv);
    expect((await fetch(run + '/artifacts/raw?path=injected', { headers })).status).toBe(400);
    const missing = await fetch(card + '/runs/' + randomUUID() + '/artifacts/table', { headers });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 40424, request_id: expect.any(String) });
    expect((await fetch(run + '/artifacts/path', { headers })).status).toBe(400);
    expect((await get(base + 'absent/market-cards')).code).toBe(40410);
    expect((await get(base + other.id + '/market-cards/' + accepted.data.card.card_id)).code).toBe(40424);
    expect((await get(card + '/runs/' + randomUUID())).code).toBe(40424);
  } finally {
    held.resolve();
    await server.close();
    await home.remove();
  }
});

it('creates and refreshes a traceable quote through the installed datasource without a source override', async () => {
  const home = await createTestHome('market-production-routes');
  const allowedRoot = await realpath(tmpdir());
  const csv = (day: string, price: string) =>
    `thscode,stock_code,listed_mkt,security_type,listed_status,time,currency,close\r\nEX.O,EX,美国NASDAQ证券交易所,海外普通股,正常上市,${day},USD,${price}\r\n`;
  const reply = (day: string, price: string) => ({
    text: '[kimi-datasource] request-id: example-request · tool-call-id: example-call',
    files: [{ pathArgument: ['params', 'file_path'], allowedRoot, content: csv(day, price) }],
  });
  let emptyPrice = false;
  const mcp = await startFakeMcpHttpServer({
    tools: [{ name: 'call_data_source_tool', reply: reply('20261207', '10.00') }],
    intercept: (request) => {
      if (!emptyPrice || !request.rpcMethods.includes('tools/call')) return;
      const call = JSON.parse(request.body) as { id: string | number; params: { arguments: { api_name: string } } };
      if (call.params.arguments.api_name !== 'stock_finance_data_get_price') return;
      return { status: 200, json: { jsonrpc: '2.0', id: call.id, result: { isError: true, content: [{
        type: 'text', text: 'Tool API returned an error: EMPTY_DATA - Response data is empty\n\n[kimi-datasource] tool-call-id: example-empty',
      }] } } };
    },
  });
  const server = await startServer({
    host: '127.0.0.1', port: 0, hostIdentity: TEST_HOST_IDENTITY, homeDir: home.home, logLevel: 'silent',
    seeds: [[IHostClock, { _serviceBrand: undefined, now: () => new Date('2026-12-09T02:00:00Z'), timeZone: () => 'America/New_York' }]],
  });
  const realFetch = globalThis.fetch;
  const verifier = vi.fn(async (_url: URL, _init?: RequestInit) => Response.json({ spark: { error: null, result: [{ symbol: 'EX', response: [{ meta: {
    symbol: 'EX', currency: 'USD', instrumentType: 'EQUITY', exchangeName: 'NMS', fullExchangeName: 'NasdaqGS',
    exchangeTimezoneName: 'America/New_York', regularMarketPrice: 10.25,
    regularMarketTime: Date.parse('2026-12-08T21:00:01Z') / 1000,
    currentTradingPeriod: { regular: {
      start: Date.parse('2026-12-08T14:30:00Z') / 1000, end: Date.parse('2026-12-08T21:00:00Z') / 1000,
    } },
  } }] }] } }));
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'query1.finance.yahoo.com') {
      return Promise.resolve(verifier(url, init));
    }
    return realFetch(input, init);
  });
  try {
    const project = await server.core.accessor.get(IProjectService).create({ root: home.workspace });
    await server.core.accessor.get(IProjectTrustStore).forProject(project).trust();
    const url = `http://127.0.0.1:${server.port}/api/v1/workspaces/${project.id}/market-cards`;
    const headers = { ...authHeaders(server), 'content-type': 'application/json' };
    const post = async (path: string, body: unknown) => (await fetch(path, {
      method: 'POST', headers, body: JSON.stringify(body),
    })).json() as Promise<{ code: number; msg: string; data: { run_id: string; card: { card_id: string } } }>;
    const get = async (path: string) => (await fetch(path, { headers })).json() as Promise<{
      code: number;
      data: { state: string; last_attempt: { state: string }; last_success: { run_id: string; quote: { close: string; trade_date: string } } };
    }>;
    const input = { security_code: 'EX.O', requested_date: '2026-12-07', adjustment: 'unadjusted', idempotency_key: 'production-create' };
    expect(await post(url, input)).toMatchObject({ code: 60001, msg: expect.stringContaining('plugin is unavailable') });
    const pluginRoot = join(home.root, 'datasource-plugin');
    await mkdir(pluginRoot);
    await writeFile(join(pluginRoot, 'kimi.plugin.json'), JSON.stringify({
      name: 'kimi-datasource', mcpServers: { data: { url: mcp.url } },
    }));
    await server.core.accessor.get(IPluginService).installPlugin({ source: pluginRoot });
    const created = await post(url, input);
    expect(created.code).toBe(0);
    const cardUrl = `${url}/${created.data.card.card_id}`;
    const firstRun = `${cardUrl}/runs/${created.data.run_id}`;
    await vi.waitFor(async () => expect((await get(firstRun)).data.state).toBe('success'));
    expect((await get(cardUrl)).data.last_success.quote).toMatchObject({ close: '10.00', trade_date: '2026-12-07' });
    expect(verifier).not.toHaveBeenCalled();

    mcp.updateTool('call_data_source_tool', { reply: reply('20261208', '10.25') });
    const refreshed = await post(`${cardUrl}:refresh`, { idempotency_key: 'production-refresh' });
    expect(refreshed.code).toBe(0);
    const refreshedRun = `${cardUrl}/runs/${refreshed.data.run_id}`;
    await vi.waitFor(async () => expect((await get(refreshedRun)).data.state).toBe('success'));
    expect((await get(cardUrl)).data.last_success).toMatchObject({
      run_id: refreshed.data.run_id, quote: { close: '10.25', trade_date: '2026-12-08' },
    });
    expect(verifier).toHaveBeenCalledTimes(1);
    expect(verifier.mock.calls[0]?.[0].pathname).toBe('/v7/finance/spark');
    expect(verifier.mock.calls[0]?.[0].searchParams.get('symbols')).toBe('EX');
    expect(verifier.mock.calls[0]?.[1]?.redirect).toBe('error');
    expect(await (await fetch(`${refreshedRun}/artifacts/raw`, { headers })).text()).toBe(csv('20261208', '10.25'));
    expect(await (await fetch(`${refreshedRun}/artifacts/table`, { headers })).text()).toContain('EX.O,2026-12-08,10.25,USD,share,unadjusted,stock_finance_data');
    const evidence = await (await fetch(`${refreshedRun}/artifacts/response`, { headers })).text();
    expect(evidence).toContain('example-request');
    expect(evidence).toContain('query1.finance.yahoo.com');
    expect(evidence).toContain('currentTradingPeriod');
    const calls = mcp.requests.filter((request) => request.rpcMethods.includes('tools/call')).map((request) =>
      JSON.parse(request.body) as { params: { arguments: { api_name: string; params: Record<string, unknown> } } });
    expect(calls.map((call) => call.params.arguments)).toContainEqual(expect.objectContaining({
      api_name: 'stock_finance_data_get_price',
      params: expect.objectContaining({ ticker: 'EX.O', start_date: '2026-12-08', end_date: '2026-12-08', interval: 'D', adjust: 'none' }),
    }));

    mcp.updateTool('call_data_source_tool', { reply: reply('20261207', '10.00') });
    const failed = await post(`${cardUrl}:refresh`, { idempotency_key: 'production-wrong-date' });
    expect(failed.code).toBe(0);
    await vi.waitFor(async () => expect((await get(`${cardUrl}/runs/${failed.data.run_id}`)).data.state).not.toBe('running'));
    expect((await get(cardUrl)).data.last_success).toMatchObject({
      run_id: refreshed.data.run_id, quote: { close: '10.25', trade_date: '2026-12-08' },
    });
    expect((await get(cardUrl)).data.last_attempt.state).not.toBe('success');

    emptyPrice = true;
    const empty = await post(`${cardUrl}:refresh`, { idempotency_key: 'production-empty' });
    expect(empty.code).toBe(0);
    await vi.waitFor(async () => expect((await get(`${cardUrl}/runs/${empty.data.run_id}`)).data.state).toBe('empty'));
    expect((await get(cardUrl)).data.last_success.run_id).toBe(refreshed.data.run_id);

    emptyPrice = false;
    mcp.updateTool('call_data_source_tool', { reply: reply('20261208', '10.25') });
    const entered = deferred();
    const release = deferred();
    const verify = verifier.getMockImplementation()!;
    verifier.mockImplementationOnce(async (...args) => {
      entered.resolve();
      await release.promise;
      return verify(...args);
    });
    try {
      const revoked = await post(`${cardUrl}:refresh`, { idempotency_key: 'production-revoked' });
      expect(revoked.code).toBe(0);
      await entered.promise;
      const plugins = server.core.accessor.get(IPluginService);
      await plugins.setPluginEnabled({ id: 'kimi-datasource', enabled: false });
      expect((await plugins.listPlugins()).find((plugin) => plugin.id === 'kimi-datasource')?.enabled).toBe(false);
      release.resolve();
      await vi.waitFor(async () => expect((await get(`${cardUrl}/runs/${revoked.data.run_id}`)).data.state).toBe('error'));
      expect((await get(cardUrl)).data.last_success.run_id).toBe(refreshed.data.run_id);
    } finally {
      release.resolve();
    }
  } finally {
    vi.unstubAllGlobals();
    await server.close();
    await mcp.close();
    await home.remove();
  }
});
