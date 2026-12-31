import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { FAKE_MCP_OAUTH_PATHS, startFakeMcpHttpServer, startMcpIssuer, type FakeMcpHttpServer, type FakeMcpHttpServerOptions } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base } from 'vitest';

import { createKimiHarness, type KimiHarness, type McpServerConfig } from '#/index';

import { TEST_IDENTITY } from './test-identity';

type StartServer = (options?: Partial<FakeMcpHttpServerOptions>) => Promise<FakeMcpHttpServer>;

interface Fixtures extends HomeFixtures {
  harness: KimiHarness;
  startServer: StartServer;
}

const test = base.extend<Fixtures>({
  ...homeFixtures(),
  harness: async ({ testHome }, use) => {
    const harness = createKimiHarness({ homeDir: testHome.dataDir, identity: TEST_IDENTITY });
    await use(harness);
    await harness.close();
  },
  startServer: async ({ task: _task }, use) => {
    const servers: FakeMcpHttpServer[] = [];
    await use(async (options = {}) => {
      const server = await startFakeMcpHttpServer({ name: 'notes', tools: [{ name: 'find_note', reply: 'found' }], ...options });
      servers.push(server);
      return server;
    });
    await Promise.all(servers.map((server) => server.close()));
  },
});

async function approveInBrowser(authorizationUrl: string): Promise<void> {
  const consent = await fetch(authorizationUrl);
  const page = await consent.text();
  const request = /name="request" value="([^"]+)"/u.exec(page)?.[1] ?? '';
  const answer = await fetch(new URL(FAKE_MCP_OAUTH_PATHS.approve, authorizationUrl), {
    method: 'POST',
    body: new URLSearchParams({ request }),
    redirect: 'follow',
  });
  await answer.text();
}

async function authState(harness: KimiHarness, name: string): Promise<string | undefined> {
  const statuses = await harness.listMcpServerAuthStatuses({ verify: true });
  return statuses.find((status) => status.name === name)?.authStatus;
}

describe('managing the MCP servers of a home directory', () => {
  test('adds, reads, tests, changes and removes a server, and mcp.json follows every step', async ({ harness, startServer, testHome }) => {
    const server = await startServer();
    const saved = async () => JSON.parse(await readFile(join(testHome.dataDir, 'mcp.json'), 'utf8')) as unknown;
    await harness.addMcpServer({ name: 'local', transport: 'stdio', command: 'my-server', args: ['--quiet'] });

    const added = await harness.addMcpServer({ name: ' notes ', transport: 'http', url: server.url });

    expect(added.map(({ name, source, mutable }) => ({ name, source, mutable }))).toEqual([
      { name: 'local', source: 'global', mutable: true },
      { name: 'notes', source: 'global', mutable: true },
    ]);
    expect(await saved()).toEqual({
      mcpServers: {
        local: { transport: 'stdio', command: 'my-server', args: ['--quiet'] },
        notes: { transport: 'http', url: server.url },
      },
    });
    expect(await harness.getMcpServer('notes')).toMatchObject({ name: 'notes', transport: 'http', url: server.url, mutable: true });
    expect(await harness.testMcpServer('notes')).toMatchObject({ success: true, output: expect.stringContaining('find_note') });

    await harness.updateMcpServer({ name: 'notes', transport: 'http', url: server.url, enabled: false });
    expect(await saved()).toMatchObject({ mcpServers: { notes: { enabled: false } } });
    const left = await harness.removeMcpServer('notes');

    expect(left.map(({ name }) => name)).toEqual(['local']);
    expect(await harness.listMcpServers()).toEqual(left);
    expect(await saved()).toEqual({ mcpServers: { local: { transport: 'stdio', command: 'my-server', args: ['--quiet'] } } });
  });

  test('tries a server that is not saved, and says why it failed', async ({ harness, startServer }) => {
    const server = await startServer({ bearerToken: 'let-me-in' });
    const config: McpServerConfig = { name: 'trial', transport: 'http', url: server.url };

    expect(await harness.testMcpServerConfig({ ...config, headers: { authorization: 'Bearer let-me-in' } })).toMatchObject({
      success: true,
      output: expect.stringContaining('find_note'),
    });
    expect(await harness.testMcpServerConfig({ ...config, headers: { authorization: 'Bearer wrong' } })).toMatchObject({ success: false });
    expect(await harness.listMcpServers()).toEqual([]);
  });

  test('rejects an unknown or invalid server with a usable code and saves nothing', async ({ harness }) => {
    await expect(harness.getMcpServer('missing')).rejects.toMatchObject({ code: 'mcp.server_not_found' });
    await expect(harness.testMcpServer('missing')).rejects.toMatchObject({ code: 'mcp.server_not_found' });
    await expect(harness.addMcpServer({ name: '  ', transport: 'stdio', command: 'x' })).rejects.toMatchObject({ code: 'request.invalid' });
    await expect(harness.testMcpServerConfig({ name: 'bad', transport: 'http', url: 'not a url' })).rejects.toMatchObject({ code: 'config.invalid' });
    expect(await harness.listMcpServers()).toEqual([]);
  });
});

describe('signing in to an MCP server', () => {
  test('saves the sign-in once the user approves and forgets it on reset', async ({ harness, startServer }) => {
    const server = await startServer({ oauth: true });
    await harness.addMcpServer({ name: 'notes', transport: 'http', url: server.url, auth: 'oauth' });
    expect(await authState(harness, 'notes')).toBe('oauth-required');

    await harness.authenticateMcpServer('notes', { onAuthorizationUrl: approveInBrowser });

    expect(server.oauth?.approvals).toBe(1);
    expect(await authState(harness, 'notes')).toBe('oauth-authorized');
    expect(await harness.testMcpServer('notes')).toMatchObject({ success: true });
    const [inspected] = await harness.inspectAppMcpServers();
    expect(inspected).toMatchObject({ runtimeName: 'notes', authStatus: 'oauth-authorized' });

    await harness.resetMcpServerAuth('notes');
    expect(await authState(harness, 'notes')).toBe('oauth-required');
    await harness.authenticateAppMcpServer(inspected!.locator, { onAuthorizationUrl: approveInBrowser });
    expect(await authState(harness, 'notes')).toBe('oauth-authorized');
    await harness.resetAppMcpServerAuth(inspected!.locator);
    expect(await authState(harness, 'notes')).toBe('oauth-required');
  });

  test('does not open the browser again while the sign-in can be renewed', async ({ harness }) => {
    const issuer = await startMcpIssuer({ token: { accessToken: 'issued-token', refreshToken: 'renewal-token' } });
    try {
      await harness.addMcpServer({ name: 'notes', transport: 'http', url: `${issuer.url}/mcp`, auth: 'oauth' });
      const opened: string[] = [];
      const answerCallback = async (authorizationUrl: string): Promise<void> => {
        opened.push(authorizationUrl);
        const { searchParams } = new URL(authorizationUrl);
        const callback = new URL(searchParams.get('redirect_uri') ?? '');
        callback.searchParams.set('code', 'approved');
        callback.searchParams.set('state', searchParams.get('state') ?? '');
        await (await fetch(callback)).text();
      };
      await harness.authenticateMcpServer('notes', { onAuthorizationUrl: answerCallback });
      const [inspected] = await harness.inspectAppMcpServers();

      await harness.authenticateMcpServer('notes', { onAuthorizationUrl: answerCallback });
      await harness.authenticateAppMcpServer(inspected!.locator, { onAuthorizationUrl: answerCallback });

      expect(opened).toHaveLength(1);
      expect(issuer.counts).toMatchObject({ exchange: 1 });
    } finally {
      await issuer.close();
    }
  });

  test('can be cancelled by the program or fail to open, and leaves the server signed out', async ({ harness, startServer }) => {
    const server = await startServer({ oauth: true });
    await harness.addMcpServer({ name: 'notes', transport: 'http', url: server.url, auth: 'oauth' });
    const [inspected] = await harness.inspectAppMcpServers();

    await expect(harness.authenticateMcpServer('notes', { onAuthorizationUrl: () => false })).rejects.toMatchObject({ code: 'request.invalid' });
    await expect(harness.authenticateAppMcpServer(inspected!.locator, { onAuthorizationUrl: () => false })).rejects.toMatchObject({ code: 'request.invalid' });
    const abandoned: string[] = [];
    await expect(
      harness.authenticateMcpServer('notes', {
        onAuthorizationUrl: (url) => {
          abandoned.push(url);
          throw new Error('no browser here');
        },
      }),
    ).rejects.toThrow('no browser here');

    const callback = new URL(abandoned[0]!).searchParams.get('redirect_uri') ?? '';
    await expect(fetch(callback)).rejects.toThrow();
    expect(server.oauth?.approvals).toBe(0);
    expect(await authState(harness, 'notes')).toBe('oauth-required');
  });
});
