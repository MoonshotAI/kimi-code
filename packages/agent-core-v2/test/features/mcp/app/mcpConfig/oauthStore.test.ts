import { chmod, mkdir, mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startOAuthServer } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMcpOAuthStore } from '#/features/mcp/app/mcpConfig/oauthStore';
import type { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

describe('createMcpOAuthStore', () => {
  it('round-trips JSON data through the credentials/mcp scope', async () => {
    const calls: Array<{ op: string; scope: string; key: string; value?: unknown }> = [];
    const docs: Pick<IAtomicDocumentStore, 'get' | 'set' | 'delete'> = {
      async get<T>(scope: string, key: string): Promise<T | undefined> {
        calls.push({ op: 'get', scope, key });
        return { hello: 'world' } as T;
      },
      async set(scope, key, value) {
        calls.push({ op: 'set', scope, key, value });
      },
      async delete(scope, key) {
        calls.push({ op: 'delete', scope, key });
      },
    };
    const store = createMcpOAuthStore(docs as unknown as IAtomicDocumentStore);

    await expect(store.read('foo.json')).resolves.toEqual({ hello: 'world' });
    await store.write('foo.json', { token: 'abc' });
    await store.remove('foo.json');

    expect(calls).toEqual([
      { op: 'get', scope: 'credentials/mcp', key: 'foo.json' },
      { op: 'set', scope: 'credentials/mcp', key: 'foo.json', value: { token: 'abc' } },
      { op: 'delete', scope: 'credentials/mcp', key: 'foo.json' },
    ]);
  });

  it('returns undefined when the underlying document store read fails', async () => {
    const store = createMcpOAuthStore({
      get: async () => {
        throw new Error('corrupt json');
      },
      set: async () => {},
      delete: async () => {},
    } as unknown as IAtomicDocumentStore);

    await expect(store.read('bad.json')).resolves.toBeUndefined();
  });
});

describe('McpOAuthStoreAdapter shared by several processes', () => {
  const SERVER = 'notion';
  const SERVER_URL = 'https://mcp.example.test/mcp';
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'mcp-oauth-processes-'));
  });

  afterEach(async () => {
    vi.resetModules();
    await rm(home, { recursive: true, force: true });
  });

  async function startProcess() {
    vi.resetModules();
    const [{ McpOAuthStoreAdapter }, { JsonAtomicDocumentStore }, { FileStorageService }, { McpOAuthClientProvider }] =
      await Promise.all([
        import('#/features/mcp/app/mcpConfig/oauthStore'),
        import('#/persistence/backends/node-fs/atomicDocumentStore'),
        import('#/persistence/backends/node-fs/fileStorageService'),
        import('#/mcpCore/oauth/provider'),
      ]);
    const storage = new FileStorageService(home);
    const store = new McpOAuthStoreAdapter(new JsonAtomicDocumentStore(storage), storage);
    return new McpOAuthClientProvider({ serverName: SERVER, serverUrl: SERVER_URL, store });
  }

  async function issuerAcceptingOneRefresh() {
    const issuer = await startOAuthServer();
    issuer.enqueue('/token', {
      status: 200,
      body: { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3600 },
    });
    return issuer;
  }

  const refreshRequest = (): RequestInit => ({
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'refresh-0' }),
  });

  it('spends a single-use refresh token once and keeps every process logged in', async () => {
    const processes = [await startProcess(), await startProcess(), await startProcess()];
    await processes[0]!.saveTokens({ access_token: 'access-0', refresh_token: 'refresh-0', token_type: 'Bearer' });
    const issuer = await issuerAcceptingOneRefresh();

    const responses = await Promise.all(
      processes.map((provider) => provider.createOAuthFetch(fetch)(`${issuer.host}/token`, refreshRequest())),
    );

    expect(issuer.recorded).toHaveLength(1);
    for (const response of responses) {
      expect(await response.json()).toMatchObject({ access_token: 'access-1', refresh_token: 'refresh-1' });
    }
    for (const provider of processes) {
      expect(await provider.tokens()).toMatchObject({ refresh_token: 'refresh-1' });
    }
    await issuer.close();
  });

  const client = (clientId: string) => ({ client_id: clientId, redirect_uris: ['http://127.0.0.1:1/callback'] });

  it('refreshes with the client of the newest login when another process logged in again', async () => {
    const early = await startProcess();
    await early.saveClientInformation(client('client-old'));
    await early.saveTokens({ access_token: 'access-0', refresh_token: 'refresh-0', token_type: 'Bearer' });
    const later = await startProcess();
    later.setRedirectUrl(new URL('http://127.0.0.1:2/callback'));
    await later.saveClientInformation(client('client-new'));

    expect(await early.clientInformation()).toMatchObject({ client_id: 'client-old' });

    await later.saveTokens({ access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer' });

    expect(await early.clientInformation()).toMatchObject({ client_id: 'client-new' });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('fails at once when the lock cannot be created', async () => {
    const provider = await startProcess();
    const lockDir = join(home, 'oauth');
    await mkdir(lockDir);
    await chmod(lockDir, 0o555);
    try {
      await expect(
        provider.saveTokens({ access_token: 'access-0', refresh_token: 'refresh-0', token_type: 'Bearer' }),
      ).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      await chmod(lockDir, 0o755);
    }
  });

  it('takes over from a process that died while refreshing', async () => {
    const provider = await startProcess();
    await provider.saveTokens({ access_token: 'access-0', refresh_token: 'refresh-0', token_type: 'Bearer' });
    const abandoned = join(home, 'oauth', `mcp-${provider.storeKey}.lock`);
    await mkdir(abandoned, { recursive: true });
    const longAgo = new Date(Date.now() - 60_000);
    await utimes(abandoned, longAgo, longAgo);

    const issuer = await issuerAcceptingOneRefresh();
    const response = await provider.createOAuthFetch(fetch)(`${issuer.host}/token`, refreshRequest());

    expect(await response.json()).toMatchObject({ refresh_token: 'refresh-1' });
    await issuer.close();
  });
});
