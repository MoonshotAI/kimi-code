import { afterEach, describe, expect, it } from 'bun:test';
/**
 * Scenario: a host manages and checks user-global MCP servers without a session.
 * Responsibilities: global-only CRUD, safe malformed-file handling, standalone
 * connection checks, and host-driven OAuth URL/cancellation orchestration.
 * Wiring: real KimiHarness/Core/filesystem and stdio transport; only the OAuth
 * RPC boundary is stubbed so no external authorization service is contacted.
 * Run: bun test packages/node-sdk/test/mcp-config.test.ts
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mcpOAuthStoreKey } from '@moonshot-ai/agent-core-v2/mcpCore/oauth/store';
import { fakeMcpServer } from '@moonshot-ai/testkit/fixtures';

import { createKimiHarness, KimiHarness, SDKRpcClientBase } from '#/index';

import { startMcpAuthStatusServer } from './mcp-auth-status-server';
import { TEST_IDENTITY } from './test-identity';

const tempDirs: string[] = [];
const stdioServer = fakeMcpServer('mock', {
  tools: [
    {
      name: 'echo',
      description: 'Echoes input text',
      inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] },
      reply: { text: { argument: 'text' } },
    },
    { name: 'boom', description: 'Always returns an error result', reply: { text: 'boom!', isError: true } },
    {
      name: 'read_env',
      description: 'Returns the value of process.env[name], or empty string',
      inputSchema: { properties: { name: { type: 'string' } }, required: ['name'] },
      reply: { text: { envNamedBy: 'name' } },
    },
    { name: 'whoami', description: 'Returns the client name announced during initialize', reply: { text: { clientName: true } } },
  ],
});

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(async (dir) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await rm(dir, { recursive: true, force: true });
          return;
        } catch {
          // Windows: a just-killed stdio server process may still hold the
          // directory for a few hundred ms; retry instead of leaking it.
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    }),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-mcp-'));
  tempDirs.push(dir);
  return dir;
}

async function writeMcpConfig(homeDir: string, value: unknown): Promise<void> {
  await mkdir(homeDir, { recursive: true });
  await writeFile(join(homeDir, 'mcp.json'), JSON.stringify(value), 'utf-8');
}

/**
 * Pre-write an OAuth token record for a user-global MCP server, mirroring the
 * v2 engine's `<homeDir>/credentials/mcp/<key>-tokens.json` layout. Plain-text
 * records are still readable by the engine's store (legacy compatibility), so
 * no encryption key derivation is needed here.
 */
async function writeOAuthToken(
  homeDir: string,
  serverName: string,
  serverUrl: string,
  token: { access_token: string; token_type: string },
): Promise<void> {
  const key = mcpOAuthStoreKey(serverName, serverUrl);
  const dir = join(homeDir, 'credentials', 'mcp');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${key}-tokens.json`), JSON.stringify(token), 'utf-8');
}

function definePrototypeNamedMcpServer(
  servers: Record<string, unknown>,
  url: string,
): Record<string, unknown> {
  Object.defineProperty(servers, '__proto__', {
    value: { transport: 'http', url },
    enumerable: true,
  });
  return servers;
}

async function readMcpConfig(homeDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(homeDir, 'mcp.json'), 'utf-8')) as Record<string, unknown>;
}

describe('global MCP configuration (persisted user entries)', () => {
  it('lists only user-global servers when project config also exists', async () => {
    const homeDir = await makeTempDir();
    const projectDir = await makeTempDir();
    await writeMcpConfig(homeDir, {
      mcpServers: { global: { command: 'global-command' } },
    });
    await writeFile(
      join(projectDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { project: { command: 'project-command' } } }),
      'utf-8',
    );
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await expect(harness.listMcpServers()).resolves.toMatchObject([
        { name: 'global', transport: 'stdio', command: 'global-command' },
      ]);
    } finally {
      await harness.close();
    }
  });

  it('preserves unrelated file content when a server is added', async () => {
    const homeDir = await makeTempDir();
    await writeMcpConfig(homeDir, {
      custom: { keep: true },
      mcpServers: { existing: { command: 'existing-command' } },
    });
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await harness.addMcpServer({
        name: 'added',
        transport: 'stdio',
        command: 'added-command',
      });

      await expect(readMcpConfig(homeDir)).resolves.toEqual({
        custom: { keep: true },
        mcpServers: {
          existing: { command: 'existing-command' },
          added: { transport: 'stdio', command: 'added-command' },
        },
      });
    } finally {
      await harness.close();
    }
  });

  it('replaces the named entry when an existing server is updated', async () => {
    const homeDir = await makeTempDir();
    await writeMcpConfig(homeDir, {
      mcpServers: { docs: { command: 'old-command', args: ['old'] } },
    });
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await harness.updateMcpServer({
        name: 'docs',
        transport: 'http',
        url: 'https://example.test/mcp',
        auth: 'oauth',
      });

      await expect(harness.listMcpServers()).resolves.toMatchObject([
        {
          name: 'docs',
          transport: 'http',
          url: 'https://example.test/mcp',
          auth: 'oauth',
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it('removes only the named entry when a server is deleted', async () => {
    const homeDir = await makeTempDir();
    await writeMcpConfig(homeDir, {
      mcpServers: {
        remove: { command: 'remove-command' },
        keep: { command: 'keep-command' },
      },
    });
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await harness.removeMcpServer('remove');

      await expect(harness.listMcpServers()).resolves.toMatchObject([
        { name: 'keep', transport: 'stdio', command: 'keep-command' },
      ]);
    } finally {
      await harness.close();
    }
  });

  it('rejects a mutation when mcp.json is malformed without changing its bytes', async () => {
    const homeDir = await makeTempDir();
    const malformed = '{ not valid json';
    await writeFile(join(homeDir, 'mcp.json'), malformed, 'utf-8');
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await expect(
        harness.addMcpServer({
          name: 'unsafe',
          transport: 'stdio',
          command: 'unsafe-command',
        }),
      ).rejects.toMatchObject({ code: 'config.invalid' });
      await expect(readFile(join(homeDir, 'mcp.json'), 'utf-8')).resolves.toBe(malformed);
    } finally {
      await harness.close();
    }
  });
});

describe('standalone MCP check (connection result)', () => {
  it('reports discovered tools when a stdio server connects', async () => {
    const homeDir = await makeTempDir();
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await harness.addMcpServer({
        name: 'working',
        transport: 'stdio',
        command: stdioServer.command,
        args: [...stdioServer.args],
      });

      await expect(harness.testMcpServer('working')).resolves.toMatchObject({
        success: true,
        output: expect.stringContaining('Available tools: 4'),
      });
    } finally {
      await harness.close();
    }
  }, 15_000);

  it('returns a failed result when the stdio executable is missing', async () => {
    const homeDir = await makeTempDir();
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await harness.addMcpServer({
        name: 'missing',
        transport: 'stdio',
        command: '/definitely/not/a/real/mcp-executable',
      });

      const result = await harness.testMcpServer('missing');

      expect(result.success).toBe(false);
      // The engine's probe surfaces the spawn failure text (ENOENT on POSIX;
      // the localized system message on Windows); only the failed outcome is
      // part of the contract.
      expect(result.output.length).toBeGreaterThan(0);
    } finally {
      await harness.close();
    }
  });
});

describe('MCP OAuth facade (host-controlled browser flow)', () => {
  it('reports authorization from real connections while preserving legacy status values', async () => {
    const homeDir = await makeTempDir();
    const statusServer = await startMcpAuthStatusServer();
    const authorizedUrl = 'https://authorized.example.test/mcp';
    await writeOAuthToken(homeDir, 'oauth-authorized', statusServer.oauthUrl, {
      access_token: statusServer.authToken,
      token_type: 'Bearer',
    });
    await writeOAuthToken(homeDir, 'oauth-stale', statusServer.oauthUrl, {
      access_token: 'stale-test-access-token',
      token_type: 'Bearer',
    });
    await writeOAuthToken(homeDir, 'sse', statusServer.unavailableUrl, {
      access_token: 'stale-sse-token',
      token_type: 'Bearer',
    });
    await writeMcpConfig(homeDir, {
      mcpServers: definePrototypeNamedMcpServer(
        {
          stdio: { command: 'local-command' },
          plain: { transport: 'http', url: statusServer.plainUrl },
          detected: { transport: 'http', url: statusServer.oauthUrl },
          sse: { transport: 'sse', url: statusServer.unavailableUrl },
          'sse-bearer': {
            transport: 'sse',
            url: statusServer.unavailableUrl,
            bearerTokenEnvVar: 'EXAMPLE_SSE_TOKEN',
          },
          'sse-oauth': { transport: 'sse', url: statusServer.oauthUrl, auth: 'oauth' },
          bearer: {
            transport: 'http',
            url: 'https://bearer.example.test/mcp',
            bearerTokenEnvVar: 'EXAMPLE_MCP_TOKEN',
          },
          'oauth-required': {
            transport: 'http',
            url: statusServer.unavailableUrl,
            auth: 'oauth',
          },
          'oauth-authorized': {
            transport: 'http',
            url: statusServer.oauthUrl,
            auth: 'oauth',
          },
          'oauth-stale': {
            transport: 'http',
            url: statusServer.oauthUrl,
            auth: 'oauth',
          },
        },
        statusServer.oauthUrl,
      ),
    });
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await expect(harness.listMcpServerAuthStatuses({ verify: true })).resolves.toEqual([
        { name: 'stdio', authStatus: 'not-applicable' },
        { name: 'plain', authStatus: 'not-applicable' },
        { name: 'detected', authStatus: 'oauth-required' },
        { name: 'sse', authStatus: 'not-applicable' },
        { name: 'sse-bearer', authStatus: 'bearer-token' },
        { name: 'sse-oauth', authStatus: 'oauth-required' },
        { name: 'bearer', authStatus: 'bearer-token' },
        { name: 'oauth-required', authStatus: 'oauth-required' },
        { name: 'oauth-authorized', authStatus: 'oauth-authorized' },
        // Stored grant exists but the server challenges: the credential is
        // dead (oauth-expired), matching v1's needs-auth classification.
        { name: 'oauth-stale', authStatus: 'oauth-expired' },
        { name: '__proto__', authStatus: 'oauth-required' },
      ]);
      // v2's verify pass opens a real connection per remote entry, so the
      // token-less oauth entry is probed once even though the classification
      // ('oauth-required') is forced either way — v1 skipped that probe.
      expect(statusServer.requestCount('/unavailable')).toBe(1);
    } finally {
      await harness.close();
      await statusServer.close();
    }
  }, 15_000);

  it('resets authorization for a configured remote server', async () => {
    const homeDir = await makeTempDir();
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await harness.addMcpServer({
        name: 'remote',
        transport: 'http',
        url: 'https://mcp.example.test/mcp',
        auth: 'oauth',
      });

      await expect(harness.resetMcpServerAuth('remote')).resolves.toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  it('rejects authorization when the configured server uses stdio', async () => {
    const homeDir = await makeTempDir();
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await harness.addMcpServer({
        name: 'local',
        transport: 'stdio',
        command: process.execPath,
      });

      await expect(
        harness.authenticateMcpServer('local', { onAuthorizationUrl: () => {} }),
      ).rejects.toMatchObject({ code: 'request.invalid' });
    } finally {
      await harness.close();
    }
  });

  it('completes the flow after the host receives the authorization URL', async () => {
    const rpc = new OAuthRpc();
    const harness = oauthHarness(rpc);
    const urls: string[] = [];

    try {
      await harness.authenticateMcpServer('remote', {
        onAuthorizationUrl: (url) => {
          urls.push(url);
        },
      });

      expect(urls).toEqual(['https://auth.example.test/authorize?state=test']);
      expect(rpc.completedFlowIds).toEqual(['flow_test']);
    } finally {
      await harness.close();
    }
  });

  it('cancels the core flow when the host aborts OAuth authorization', async () => {
    const rpc = new OAuthRpc();
    const harness = oauthHarness(rpc);
    const controller = new AbortController();

    try {
      await expect(
        harness.authenticateMcpServer('remote', {
          onAuthorizationUrl: () => {
            controller.abort(new Error('OAuth authorization cancelled by user'));
          },
          signal: controller.signal,
        }),
      ).rejects.toThrow('OAuth authorization cancelled by user');
      expect(rpc.cancelledFlowIds).toEqual(['flow_test']);
    } finally {
      await harness.close();
    }
  });
});

/**
 * Minimal OAuth RPC stand-in: only the auth-flow members the harness calls.
 * The base class is abstract, so the stub is cast on the way in.
 */
class OAuthRpc {
  readonly completedFlowIds: string[] = [];
  readonly cancelledFlowIds: string[] = [];

  async beginGlobalMcpServerAuth() {
    return {
      status: 'authorization-required' as const,
      flowId: 'flow_test',
      authorizationUrl: 'https://auth.example.test/authorize?state=test',
    };
  }

  async completeGlobalMcpServerAuth(
    input: { readonly flowId: string },
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    this.completedFlowIds.push(input.flowId);
  }

  async cancelGlobalMcpServerAuth(flowId: string): Promise<void> {
    this.cancelledFlowIds.push(flowId);
  }

  asRpc(): SDKRpcClientBase {
    return this as unknown as SDKRpcClientBase;
  }
}

function oauthHarness(rpc: OAuthRpc): KimiHarness {
  return new KimiHarness(rpc.asRpc(), {
    homeDir: '/tmp/kimi-sdk-mcp-oauth-home',
    configPath: '/tmp/kimi-sdk-mcp-oauth-home/config.toml',
    auth: {} as never,
    telemetry: { track: () => {} },
    ensureConfigFile: async () => {},
    onClose: async () => {},
  });
}
