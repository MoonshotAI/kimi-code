import { describe, expect, it, vi } from 'vitest';
import { DaemonKimiWebApi } from '../src/api/daemon/client';

function makeApi() {
  return new DaemonKimiWebApi({
    origin: 'http://test.local',
    identity: { clientId: 'web_t', clientName: 't', clientVersion: '0', clientUiMode: 'web' },
  });
}

function envelope(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, msg: '', data, request_id: 'req_t' }), { status: 200 });
}

const wireServer = {
  name: 'docs-api',
  config: { transport: 'http', url: 'http://127.0.0.1:18765/mcp' },
  source: 'global',
  origin: '/repo/.mcp.json',
  mutable: false,
  definition_layer: 'project-root',
};

describe('DaemonKimiWebApi MCP management', () => {
  it('lists catalog and runtime entries with an encoded cwd', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(envelope([wireServer]))
      .mockResolvedValueOnce(
        envelope([
          {
            name: 'docs-api',
            transport: 'http',
            status: 'connected',
            tool_count: 1,
            tools: [{ name: 'search_docs', description: 'Search docs' }],
          },
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);
    const api = makeApi();

    const servers = await api.listMcpServers({ cwd: '/repo/acme app' });
    const runtime = await api.listMcpRuntime({ cwd: '/repo/acme app' });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://test.local/api/v1/mcp/servers?cwd=%2Frepo%2Facme%20app',
      'http://test.local/api/v1/mcp/runtime?cwd=%2Frepo%2Facme%20app',
    ]);
    expect(servers[0]).toMatchObject({ name: 'docs-api', definitionLayer: 'project-root' });
    expect(runtime[0]).toMatchObject({ status: 'connected', toolCount: 1 });
  });

  it('adds a workspace-scoped stdio server with snake_case wire fields', async () => {
    const fetchMock = vi.fn().mockResolvedValue(envelope([wireServer]));
    vi.stubGlobal('fetch', fetchMock);

    await makeApi().addMcpServer(
      {
        name: 'local-fs',
        transport: 'stdio',
        command: 'node',
        args: ['server.mjs'],
        env: { API_KEY: 'secret' },
        deferred: true,
      },
      { cwd: '/repo', scope: 'workspace' },
    );

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://test.local/api/v1/mcp/servers?cwd=%2Frepo');
    expect(JSON.parse(init.body as string)).toEqual({
      name: 'local-fs',
      scope: 'workspace',
      transport: 'stdio',
      command: 'node',
      args: ['server.mjs'],
      env: { API_KEY: 'secret' },
      deferred: true,
    });
  });

  it('calls the single-colon action endpoints used by Fastify routes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(envelope([wireServer]))
      .mockResolvedValueOnce(envelope({ success: true, output: 'ok', status: 'connected', tools: [] }))
      .mockResolvedValueOnce(envelope({ success: true, output: 'ok', status: 'connected', tools: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const api = makeApi();

    await api.setMcpServerEnabled('docs-api', false, { cwd: '/repo' });
    await api.testMcpServer({
      server: { name: 'probe', transport: 'stdio', command: 'node', args: ['s.mjs'] },
      cwd: '/repo',
    });
    await api.reconnectMcpServer('docs-api', { cwd: '/repo' });

    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(calls.map(([url]) => url)).toEqual([
      'http://test.local/api/v1/mcp/servers/docs-api:set-enabled',
      'http://test.local/api/v1/mcp/servers:test',
      'http://test.local/api/v1/mcp/servers/docs-api:reconnect',
    ]);
    expect(JSON.parse(calls[0]![1].body as string)).toEqual({ enabled: false, cwd: '/repo' });
  });
});
