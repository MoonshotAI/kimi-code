import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Error2 } from '#/errors';
import { ReplaceableHttpMcpClient } from '#/mcpCore/client-http-replaceable';
import {
  KIMI_MCP_CLIENT_NAME,
  McpReplacedConnectionTimeoutError,
  McpToolListChangeSource,
  McpToolOutcomeUnknownError,
  type SessionEvidenceListener,
} from '#/mcpCore/client-shared';
import { McpConnectionManager, type McpConnectionManagerOptions, type McpServerEntry } from '#/mcpCore/connection-manager';
import { subscribeMcpOAuthEvents } from '#/mcpCore/oauth/connectionBinding';
import { McpOAuthService } from '#/mcpCore/oauth/service';
import type { StoredMcpOAuthTokens } from '#/mcpCore/oauth/provider';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { EnvironmentBinding } from '#/environment/environment';
import { HostProcessError, HostProcessErrorCode } from '#/os/interface/hostProcess';

const testEnvironmentBinding: EnvironmentBinding = { environmentId: 'local' };
const testProcess = new HostProcessService();
const testEnvironment = Object.assign(
  new FakeEnvironment({ ...testEnvironmentBinding, generation: 'test-generation' }, {
    capabilities: ['process'],
    pathClass: hostPathClass,
  }),
  { process: testProcess },
);
const testEnvironmentResolver = {
  _serviceBrand: undefined,
  inspect: () => testEnvironment,
  acquire: () => ({
    environment: testEnvironment,
    track: <T extends { dispose(): void | Promise<void> }>(resource: T): T => resource,
    dispose: () => {},
  }),
  acquireWhenReady: async () => ({
    environment: testEnvironment,
    track: <T extends { dispose(): void | Promise<void> }>(resource: T): T => resource,
    dispose: () => {},
  }),
};

function createManager(options: McpConnectionManagerOptions = {}): McpConnectionManager {
  return new McpConnectionManager({
    environmentResolver: testEnvironmentResolver,
    environmentId: testEnvironmentBinding.environmentId,
    stdioCwd: process.cwd(),
    ...options,
  });
}

import { stubLogger } from '../_base/log/stubs';
import { deferred, fakeMcpServer, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';

import {
  crashAfterConnectServer,
  createMemoryMcpOAuthStore,
  cwdStdioServer,
  hostPathClass,
  mockStdioServer,
  slowStdioServer,
  slowToolStdioServer,
  startAnonymousDiscoveryHttpMcpServer,
  startEchoHttpMcpServer,
  stderrThenExitServer,
  UNREACHABLE_SERVER_ORIGIN,
  type StdioServerCommand,
} from './stubs';

const MOCK_FOUR_TOOLS = [
  { name: 'echo', description: 'Echoes input text', inputSchema: { type: 'object' as const } },
  { name: 'boom', description: 'Always returns an error result', inputSchema: { type: 'object' as const } },
  { name: 'read_env', description: 'Returns env var value', inputSchema: { type: 'object' as const } },
  { name: 'whoami', description: 'Returns client name', inputSchema: { type: 'object' as const } },
];

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function mockSdkClient(
  tools: readonly { name: string; description?: string; inputSchema: { type: 'object' } }[] = MOCK_FOUR_TOOLS,
) {
  const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
  const listTools = vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools } as never);
  const close = vi.spyOn(Client.prototype, 'close').mockResolvedValue();
  return { connect, listTools, close };
}

function stdioConfig(server: StdioServerCommand = mockStdioServer()) {
  return { transport: 'stdio' as const, ...server };
}

function fixedReplyStdioServer(replyBytes: number): StdioServerCommand {
  const server = fakeMcpServer('fixed-reply', {
    tools: [{ name: 'fixed', description: 'Returns a fixed-size text', reply: { text: { asciiBytes: replyBytes } } }],
  });
  return { command: server.command, args: [...server.args] };
}

async function dropAndReconnect(
  cm: McpConnectionManager,
  connect: { readonly mock: { readonly instances: readonly unknown[] } },
  name: string,
): Promise<number> {
  (connect.mock.instances.at(-1) as Client | undefined)?.onclose?.();
  const retryAt = cm.get(name)?.nextRetryAt;
  expect(retryAt).toBeDefined();
  const delay = retryAt! - Date.now();
  await vi.advanceTimersByTimeAsync(Math.ceil(delay) + 1);
  expect(cm.get(name)?.status).toBe('connected');
  return delay;
}

const OAUTH_CHALLENGE = {
  status: 401,
  headers: { 'www-authenticate': 'Bearer realm="mcp", resource_metadata="http://x/.well-known/oauth-protected-resource"' },
  json: { error: 'unauthorized' },
} as const;

describe('McpConnectionManager', () => {
  it('connects servers in parallel and exposes connected entries with their tool count', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({ alpha: stdioConfig(), beta: stdioConfig() });
      const entries = cm.list();
      expect(entries.map((e) => e.name).toSorted()).toEqual(['alpha', 'beta']);
      for (const entry of entries) {
        expect(entry.status).toBe('connected');
        expect(entry.toolCount).toBe(4);
        expect(entry.transport).toBe('stdio');
      }
    } finally {
      await cm.shutdown();
    }
  }, 20000);

  it('refreshes a connected server after tool additions, updates, and removals', async () => {
    const server = await startEchoHttpMcpServer();
    const cm = createManager();
    try {
      await cm.connect('remote', { transport: 'http', url: server.url });
      expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual(['echo']);

      const statuses: McpServerEntry[] = [];
      cm.onStatusChange((entry) => {
        if (entry.name === 'remote') statuses.push(entry);
      });
      server.addTool({ name: 'added', description: 'Initial description', reply: 'added' });
      await vi.waitFor(() => {
        expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual(['echo', 'added']);
        expect(cm.get('remote')?.toolCount).toBe(2);
        expect(statuses).toHaveLength(1);
      });

      statuses.length = 0;
      server.updateTool('added', { description: 'Updated description' });
      await vi.waitFor(() => {
        expect(
          cm.resolved('remote')?.tools.find((tool) => tool.name === 'added')?.description,
        ).toBe('Updated description');
        expect(statuses).toHaveLength(1);
      });

      statuses.length = 0;
      server.removeTool('added');
      await vi.waitFor(() => {
        expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual(['echo']);
        expect(cm.get('remote')?.toolCount).toBe(1);
        expect(statuses).toHaveLength(1);
      });
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('refreshes tools when a notification arrives during initial discovery', async () => {
    let notify: (() => void) | undefined;
    const subscribe = vi
      .spyOn(McpToolListChangeSource.prototype, 'onToolsChanged')
      .mockImplementation((listener) => {
        notify = listener;
      });
    const connect = vi.spyOn(ReplaceableHttpMcpClient.prototype, 'connect').mockResolvedValue();
    const echo = { name: 'echo', description: 'Echo', inputSchema: { type: 'object' as const } };
    const added = { name: 'added', description: 'Added', inputSchema: { type: 'object' as const } };
    let currentTools = [echo];
    const listTools = vi.spyOn(ReplaceableHttpMcpClient.prototype, 'listTools').mockImplementation(async () => {
      const discovered = currentTools;
      if (discovered.length > 1) return discovered;
      currentTools = [...discovered, added];
      notify?.();
      return discovered;
    });
    const cm = createManager();
    try {
      await cm.connect('remote', { transport: 'http', url: 'https://example.test/mcp' });
      await vi.waitFor(() => {
        expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual(['echo', 'added']);
      });
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(listTools).toHaveBeenCalledTimes(2);
    } finally {
      await cm.shutdown();
      connect.mockRestore();
      listTools.mockRestore();
      subscribe.mockRestore();
    }
  });

  it('retains refreshed tools when weak session evidence arrives during tool discovery', async () => {
    let notify: (() => void) | undefined;
    let emitEvidence: SessionEvidenceListener | undefined;
    const subscribe = vi
      .spyOn(McpToolListChangeSource.prototype, 'onToolsChanged')
      .mockImplementation((listener) => {
        notify = listener;
      });
    const sessionEvidence = vi
      .spyOn(ReplaceableHttpMcpClient.prototype, 'onSessionEvidence')
      .mockImplementation((listener) => {
        emitEvidence = listener;
      });
    const connect = vi.spyOn(ReplaceableHttpMcpClient.prototype, 'connect').mockResolvedValue();
    let releaseProbe = (): void => {};
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const ping = vi.spyOn(ReplaceableHttpMcpClient.prototype, 'ping').mockImplementation(() => probeGate);
    const echo = { name: 'echo', description: 'Echo', inputSchema: { type: 'object' as const } };
    const added = { name: 'added', description: 'Added', inputSchema: { type: 'object' as const } };
    let currentTools = [echo];
    let releaseRefresh = (): void => {};
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let markRefreshStarted = (): void => {};
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });
    let listCalls = 0;
    const listTools = vi.spyOn(ReplaceableHttpMcpClient.prototype, 'listTools').mockImplementation(async () => {
      listCalls += 1;
      if (listCalls === 1) return currentTools;
      markRefreshStarted();
      await refreshGate;
      return currentTools;
    });
    const cm = createManager();
    const tails = (cm as unknown as { operationTails: Map<string, Promise<void>> }).operationTails;
    try {
      await cm.connect('remote', { transport: 'http', url: 'https://example.test/mcp' });
      expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual(['echo']);

      currentTools = [echo, added];
      notify?.();
      await refreshStarted;
      emitEvidence?.({ kind: 'weak', reason: { error: new Error('stream reconnect exhausted') } });
      releaseRefresh();
      await vi.waitFor(() => {
        expect(ping).toHaveBeenCalledTimes(1);
      });
      const drain = tails.get('remote');
      releaseProbe();
      await drain;

      expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual(['echo', 'added']);
      expect(cm.get('remote')?.toolCount).toBe(2);
      expect(ping).toHaveBeenCalledTimes(1);
      expect(listTools).toHaveBeenCalledTimes(2);
    } finally {
      releaseRefresh();
      releaseProbe();
      await cm.shutdown();
      connect.mockRestore();
      ping.mockRestore();
      listTools.mockRestore();
      sessionEvidence.mockRestore();
      subscribe.mockRestore();
    }
  });

  it('coalesces burst tool change notifications into at most one trailing refresh', async () => {
    let notify: (() => void) | undefined;
    const subscribe = vi
      .spyOn(McpToolListChangeSource.prototype, 'onToolsChanged')
      .mockImplementation((listener) => {
        notify = listener;
      });
    const connect = vi.spyOn(ReplaceableHttpMcpClient.prototype, 'connect').mockResolvedValue();
    const echo = { name: 'echo', description: 'Echo', inputSchema: { type: 'object' as const } };
    const added = { name: 'added', description: 'Added', inputSchema: { type: 'object' as const } };
    const third = { name: 'third', description: 'Third', inputSchema: { type: 'object' as const } };
    let currentTools = [echo];
    let releaseRefresh = (): void => {};
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let markRefreshStarted = (): void => {};
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });
    let releaseTrailing = (): void => {};
    const trailingGate = new Promise<void>((resolve) => {
      releaseTrailing = resolve;
    });
    let markTrailingStarted = (): void => {};
    const trailingStarted = new Promise<void>((resolve) => {
      markTrailingStarted = resolve;
    });
    let listCalls = 0;
    const listTools = vi.spyOn(ReplaceableHttpMcpClient.prototype, 'listTools').mockImplementation(async () => {
      listCalls += 1;
      if (listCalls === 1) return currentTools;
      if (listCalls === 2) {
        markRefreshStarted();
        await refreshGate;
        return currentTools;
      }
      markTrailingStarted();
      await trailingGate;
      return currentTools;
    });
    const cm = createManager();
    const tails = (cm as unknown as { operationTails: Map<string, Promise<void>> }).operationTails;
    const statuses: McpServerEntry[] = [];
    cm.onStatusChange((entry) => {
      if (entry.name === 'remote') statuses.push(entry);
    });
    try {
      await cm.connect('remote', { transport: 'http', url: 'https://example.test/mcp' });
      expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual(['echo']);
      statuses.length = 0;

      currentTools = [echo, added];
      notify?.();
      await refreshStarted;
      currentTools = [echo, added, third];
      notify?.();
      notify?.();
      notify?.();
      releaseRefresh();
      await trailingStarted;
      const drain = tails.get('remote');
      releaseTrailing();
      await drain;

      expect(cm.resolved('remote')?.tools.map((tool) => tool.name)).toEqual([
        'echo',
        'added',
        'third',
      ]);
      expect(listTools).toHaveBeenCalledTimes(3);
      expect(statuses).toHaveLength(2);
    } finally {
      releaseRefresh();
      releaseTrailing();
      await cm.shutdown();
      connect.mockRestore();
      listTools.mockRestore();
      subscribe.mockRestore();
    }
  });

  it('isolates permanent startup and discovery failures without retry or blocking the rest', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const statuses: string[] = [];
    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
    });
    cm.onStatusChange((entry) => statuses.push(`${entry.name}:${entry.status}`));
    try {
      await cm.connectAll({
        good: stdioConfig(),
        bad: { transport: 'stdio', command: '/this/path/does/not/exist/anywhere' },
      });
      expect(cm.get('good')?.status).toBe('connected');
      expect(cm.get('bad')?.status).toBe('failed');
      expect(cm.get('bad')?.error).toBeDefined();
      expect(cm.get('bad')?.nextRetryAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(cm.get('bad')?.status).toBe('failed');
      expect(statuses.filter((s) => s.startsWith('bad:'))).toEqual(['bad:pending', 'bad:failed']);
    } finally {
      vi.useRealTimers();
      await cm.shutdown();
    }

    vi.useFakeTimers();
    const connectSpy = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
    const listTools = vi.spyOn(Client.prototype, 'listTools');
    const discovery = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
    });
    try {
      listTools.mockRejectedValue(new McpError(ErrorCode.MethodNotFound, 'tools/list is unavailable'));
      await discovery.connectAll({
        method: { transport: 'http', url: 'https://example.test/mcp' },
      });
      expect(discovery.get('method')).toMatchObject({ status: 'failed', nextRetryAt: undefined });

      for (const statusCode of [401, 403]) {
        listTools.mockRejectedValue(new StreamableHTTPError(statusCode, 'Forbidden'));
        await discovery.connect(`auth${statusCode}`, {
          transport: 'http',
          url: 'https://example.test/mcp',
          headers: { Authorization: 'Bearer static-key' },
        });
        expect(discovery.get(`auth${statusCode}`)).toMatchObject({
          status: 'failed',
          nextRetryAt: undefined,
        });
      }

      listTools.mockResolvedValue({
        tools: [{ name: 'invalid', inputSchema: null }],
      } as never);
      await discovery.connect('schema', { transport: 'http', url: 'https://example.test/mcp' });
      expect(discovery.get('schema')).toMatchObject({ status: 'failed', nextRetryAt: undefined });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(listTools).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
      await discovery.shutdown();
      connectSpy.mockRestore();
      listTools.mockRestore();
    }
  }, 20000);

  it('markRemoved tombstones the entry: client closed, entry kept, reconnect rejected, in-flight connects invalidated, re-connect revives', async () => {
    const slowListStarted = deferred();
    const slowListGate = deferred();
    let listCalls = 0;
    const { listTools } = mockSdkClient();
    listTools.mockImplementation(async () => {
      listCalls += 1;
      if (listCalls === 3) {
        slowListStarted.resolve();
        await slowListGate.promise;
      }
      return { tools: MOCK_FOUR_TOOLS } as never;
    });
    const cm = createManager();
    try {
      await cm.connectAll({ alpha: stdioConfig() });
      expect(cm.get('alpha')?.status).toBe('connected');

      const statuses: string[] = [];
      cm.onStatusChange((entry) => statuses.push(`${entry.name}:${entry.status}`));

      expect(await cm.markRemoved('alpha')).toBe(true);
      const entry = cm.get('alpha');
      expect(entry?.status).toBe('removed');
      expect(entry?.toolCount).toBe(0);
      expect(cm.resolved('alpha')).toBeUndefined();
      expect(cm.list().map((e) => e.name)).toEqual(['alpha']);
      expect(statuses).toContain('alpha:removed');
      await expect(cm.reconnect('alpha')).rejects.toThrow('Unknown MCP server: alpha');

      expect(await cm.markRemoved('missing')).toBe(false);

      await cm.connect('alpha', stdioConfig());
      expect(cm.get('alpha')?.status).toBe('connected');
      expect(cm.resolved('alpha')).toBeDefined();

      const connecting = cm.connect('slow', {
        ...stdioConfig(),
        startupTimeoutMs: 5_000,
      });
      await slowListStarted.promise;
      const removing = cm.markRemoved('slow');
      slowListGate.resolve();
      expect(await removing).toBe(true);
      await connecting;
      await flushMicrotasks();
      expect(cm.get('slow')?.status).toBe('removed');
      expect(cm.resolved('slow')).toBeUndefined();
      expect(statuses.filter((s) => s.startsWith('slow:'))).toEqual([
        'slow:pending',
        'slow:removed',
      ]);
    } finally {
      slowListGate.resolve();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  }, 20000);

  it('connect with the identical config is a no-op for a live entry', async () => {
    const { connect } = mockSdkClient();
    const cm = createManager();
    const statuses: string[] = [];
    cm.onStatusChange((entry) => statuses.push(`${entry.name}:${entry.status}`));
    try {
      await cm.connect('alpha', stdioConfig());
      expect(cm.get('alpha')?.status).toBe('connected');
      expect(connect).toHaveBeenCalledTimes(1);
      statuses.length = 0;

      await cm.connect('alpha', stdioConfig());
      expect(cm.get('alpha')?.status).toBe('connected');
      expect(connect).toHaveBeenCalledTimes(1);
      expect(statuses).toEqual([]);

      await cm.connect('alpha', { ...stdioConfig(), startupTimeoutMs: 5_000 });
      expect(cm.get('alpha')?.status).toBe('connected');
      expect(connect).toHaveBeenCalledTimes(2);
      expect(statuses).toEqual(['alpha:pending', 'alpha:connected']);
    } finally {
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  }, 20000);

  it('marks remote servers failed without retry when the configured bearer token env var is missing', async () => {
    const cases = [
      { transport: 'http' as const, url: 'https://example.invalid/mcp', envVar: 'REMOTE_MCP_TOKEN' },
      { transport: 'sse' as const, url: 'https://example.invalid/sse', envVar: 'LEGACY_MCP_TOKEN' },
    ];
    for (const { transport, url, envVar } of cases) {
      vi.useFakeTimers();
      const statuses: string[] = [];
      const cm = createManager({
        envLookup: () => undefined,
        reconnectRetryEnabled: true,
        resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
      });
      cm.onStatusChange((entry) => statuses.push(`${entry.name}:${entry.status}`));
      try {
        await cm.connectAll({
          remote: { transport, url, bearerTokenEnvVar: envVar },
        });
        const entry = cm.get('remote');
        expect(entry?.transport).toBe(transport);
        expect(entry?.status).toBe('failed');
        expect(entry?.error).toContain(`"${envVar}" is not set or is empty`);
        expect(entry?.nextRetryAt).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(cm.get('remote')?.status).toBe('failed');
        expect(statuses).toEqual(['remote:pending', 'remote:failed']);
      } finally {
        vi.useRealTimers();
        await cm.shutdown();
      }
    }
  });

  it('marks disabled servers without attempting a connection', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({
        off: { ...stdioConfig(), enabled: false },
      });
      const entry = cm.get('off');
      expect(entry?.status).toBe('disabled');
      expect(entry?.toolCount).toBe(0);
    } finally {
      await cm.shutdown();
    }
  });

  it('withholds only the tools listed in disabledTools', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({ filtered: { ...stdioConfig(), disabledTools: ['boom'] } });
      expect([...cm.resolved('filtered')!.enabledNames]).toEqual(['echo', 'read_env', 'whoami']);
    } finally {
      await cm.shutdown();
    }
  });

  it('applies enabledTools / disabledTools filters to the resolved tool set', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({
        filtered: { ...stdioConfig(), enabledTools: ['echo'], disabledTools: ['boom'] },
      });
      const resolved = cm.resolved('filtered');
      expect([...(resolved?.enabledNames ?? [])]).toEqual(['echo']);
      expect(cm.get('filtered')?.toolCount).toBe(1);
    } finally {
      await cm.shutdown();
    }
  }, 15000);

  it('reflects the per-server deferred field and the resolved default in the resolved view', async () => {
    mockSdkClient();
    const cm = createManager();
    try {
      await cm.connectAll({
        plain: stdioConfig(),
        optedOut: { ...stdioConfig(), deferred: false },
      });
      expect(cm.resolved('plain')?.deferred).toBe(true);
      expect(cm.resolved('optedOut')?.deferred).toBe(false);
    } finally {
      await cm.shutdown();
    }

    const inlineDefault = createManager({
      resolveDefaults: () => ({ defaultDeferred: false }),
    });
    try {
      await inlineDefault.connectAll({
        plain: stdioConfig(),
        pinned: { ...stdioConfig(), deferred: true },
      });
      expect(inlineDefault.resolved('plain')?.deferred).toBe(false);
      expect(inlineDefault.resolved('pinned')?.deferred).toBe(true);
    } finally {
      await inlineDefault.shutdown();
    }

    const defaulted = createManager({
      resolveDefaults: () => ({ defaultDeferred: true }),
    });
    try {
      await defaulted.connectAll({
        plain: stdioConfig(),
        optedOut: { ...stdioConfig(), deferred: false },
      });
      expect(defaulted.resolved('plain')?.deferred).toBe(true);
      expect(defaulted.resolved('optedOut')?.deferred).toBe(false);
      expect(defaulted.deferredOf('plain')).toBe(true);
      expect(defaulted.deferredOf('optedOut')).toBe(false);
    } finally {
      await defaulted.shutdown();
    }

    let liveDefault = true;
    const captured = createManager({
      resolveDefaults: () => ({ defaultDeferred: liveDefault }),
    });
    try {
      await captured.connectAll({ plain: stdioConfig() });
      expect(captured.resolved('plain')?.deferred).toBe(true);
      liveDefault = false;
      expect(captured.resolved('plain')?.deferred).toBe(true);
      await captured.reconnect('plain');
      expect(captured.resolved('plain')?.deferred).toBe(false);
    } finally {
      await captured.shutdown();
      vi.restoreAllMocks();
    }
  }, 15000);

  it('resolves stdioCwd for every stdio connection', async () => {
    const first = mkdtempSync(join(tmpdir(), 'kimi-mcp-manager-cwd-first-'));
    const next = mkdtempSync(join(tmpdir(), 'kimi-mcp-manager-cwd-next-'));
    let cwd = first;
    const cm = createManager({ stdioCwd: () => cwd });
    const readCwd = async (): Promise<string> => {
      const resolved = cm.resolved('cwd');
      if (resolved === undefined) throw new Error('Expected cwd MCP server to connect');
      const result = await resolved.client.callTool('get_cwd', {});
      return (result.content[0] as { type: 'text'; text: string }).text;
    };
    try {
      await cm.connectAll({ cwd: stdioConfig(cwdStdioServer()) });
      expect(realpathSync(await readCwd())).toBe(realpathSync(first));

      cwd = next;
      await cm.reconnect('cwd');
      expect(realpathSync(await readCwd())).toBe(realpathSync(next));
    } finally {
      await cm.shutdown();
      await Promise.all([
        rm(first, { recursive: true, force: true }),
        rm(next, { recursive: true, force: true }),
      ]);
    }
  }, 15000);


  it('announces the resolved custom identity as the MCP client name', async () => {
    const cm = createManager({ resolveClientName: () => 'acme-dev' });
    try {
      await cm.connectAll({ mock: stdioConfig() });
      const resolved = cm.resolved('mock');
      if (resolved === undefined) throw new Error('Expected mock MCP server to connect');
      const result = await resolved.client.callTool('whoami', {});
      expect((result.content[0] as { type: 'text'; text: string }).text).toBe('acme-dev');
    } finally {
      await cm.shutdown();
    }
  }, 15000);

  it('keeps the builtin MCP client name when no identity is configured', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({ mock: stdioConfig() });
      const resolved = cm.resolved('mock');
      if (resolved === undefined) throw new Error('Expected mock MCP server to connect');
      const result = await resolved.client.callTool('whoami', {});
      expect((result.content[0] as { type: 'text'; text: string }).text).toBe(
        KIMI_MCP_CLIENT_NAME,
      );
    } finally {
      await cm.shutdown();
    }
  }, 15000);

  it('emits status transitions in order per server', async () => {
    const cm = createManager();
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((e) => seen.push({ name: e.name, status: e.status }));
    try {
      await cm.connectAll({ alpha: stdioConfig() });
      expect(seen.filter((s) => s.name === 'alpha').map((s) => s.status)).toEqual([
        'pending',
        'connected',
      ]);
    } finally {
      await cm.shutdown();
    }
  }, 15000);

  it('reconnect cycles a failed server back through pending and into connected when fixed', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({
        flaky: { transport: 'stdio', command: '/no/such/binary' },
      });
      expect(cm.get('flaky')?.status).toBe('failed');

      await cm.shutdown();
      await cm.connectAll({ flaky: stdioConfig() });
      await cm.reconnect('flaky');
      expect(cm.get('flaky')?.status).toBe('connected');
    } finally {
      await cm.shutdown();
    }
  }, 20000);

  it('joins in-flight startup and repeated initial loads without stale overwrites', async () => {
    const connectStarted = deferred();
    const connectGate = deferred();
    const { connect: sdkConnect } = mockSdkClient();
    sdkConnect.mockImplementation(async () => {
      connectStarted.resolve();
      await connectGate.promise;
    });
    const cm = createManager();
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((entry) => {
      seen.push({ name: entry.name, status: entry.status });
    });
    const config = {
      ...stdioConfig(),
      startupTimeoutMs: 2_000,
    };

    const connect = cm.connectAll({ slow: config });
    let repeatedSettled = false;
    const repeated = cm.connectAll({ slow: config }).then(() => {
      repeatedSettled = true;
    });

    try {
      await connectStarted.promise;
      await flushMicrotasks();
      expect(repeatedSettled).toBe(false);
      const reconnecting = cm.reconnect('slow');
      connectGate.resolve();
      await Promise.all([connect, repeated, reconnecting]);

      expect(sdkConnect).toHaveBeenCalledTimes(1);
      expect(cm.get('slow')).toMatchObject({
        status: 'connected',
        toolCount: 4,
      });
      expect(seen.filter((event) => event.name === 'slow').map((event) => event.status)).toEqual([
        'pending',
        'connected',
      ]);
    } finally {
      connectGate.resolve();
      vi.restoreAllMocks();
      await cm.shutdown();
      await Promise.allSettled([connect, repeated]);
    }
  }, 7000);

  it('reconnect throws a coded Error2 when the server name is unknown', async () => {
    const cm = createManager();
    try {
      await expect(cm.reconnect('nope')).rejects.toBeInstanceOf(Error2);
      await expect(cm.reconnect('nope')).rejects.toMatchObject({ code: 'mcp.server_not_found' });
    } finally {
      await cm.shutdown();
    }
  });

  it('reconnect rejects disabled servers without connecting them', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({
        off: { ...stdioConfig(), enabled: false },
      });

      await expect(cm.reconnect('off')).rejects.toBeInstanceOf(Error2);
      await expect(cm.reconnect('off')).rejects.toMatchObject({ code: 'mcp.server_disabled' });
      expect(cm.get('off')).toMatchObject({
        status: 'disabled',
        toolCount: 0,
      });
    } finally {
      await cm.shutdown();
    }
  });

  it('reconnectAndJoin joins an in-flight reconnect instead of starting a second one', async () => {
    const secondStarted = deferred();
    const secondGate = deferred();
    let connectCalls = 0;
    const { connect } = mockSdkClient();
    connect.mockImplementation(async () => {
      connectCalls += 1;
      if (connectCalls === 2) {
        secondStarted.resolve();
        await secondGate.promise;
      }
    });
    const cm = createManager();
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((entry) => {
      seen.push({ name: entry.name, status: entry.status });
    });

    try {
      await cm.connectAll({
        slow: {
          ...stdioConfig(),
          startupTimeoutMs: 5_000,
        },
      });
      seen.length = 0;

      const first = cm.reconnectAndJoin('slow');
      await secondStarted.promise;
      const second = cm.reconnectAndJoin('slow');
      await flushMicrotasks();
      expect(connect).toHaveBeenCalledTimes(2);
      secondGate.resolve();
      await Promise.all([first, second]);

      expect(cm.get('slow')?.status).toBe('connected');
      expect(connect).toHaveBeenCalledTimes(2);
      expect(seen.filter((event) => event.name === 'slow').map((event) => event.status)).toEqual([
        'pending',
        'connected',
      ]);
    } finally {
      secondGate.resolve();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  }, 20000);

  it('reconnectAndJoin rejects for unknown servers', async () => {
    const cm = createManager();
    try {
      await expect(cm.reconnectAndJoin('nope')).rejects.toBeInstanceOf(Error2);
      await expect(cm.reconnectAndJoin('nope')).rejects.toMatchObject({
        code: 'mcp.server_not_found',
      });
    } finally {
      await cm.shutdown();
    }
  });

  it('closes the previous stdio client when replaced by an HTTP server config', async () => {
    const server = await startFakeMcpHttpServer({ tools: [], intercept: () => ({ status: 401 }) });
    const cm = createManager();
    try {
      await cm.connectAll({ alpha: stdioConfig() });
      const close = vi.spyOn(Client.prototype, 'close');

      await cm.connect('alpha', {
        transport: 'http',
        url: server.url,
        startupTimeoutMs: 5_000,
      });

      expect(close).toHaveBeenCalled();
      expect(cm.get('alpha')).toMatchObject({ transport: 'http', status: 'failed' });
    } finally {
      vi.restoreAllMocks();
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('serializes replacement close and tracks disabled or removed clients through shutdown', async () => {
    const { close } = mockSdkClient();
    const cm = createManager();
    const replacementGate = deferred();
    const disableGate = deferred();
    const removalGate = deferred();
    try {
      await cm.connectAll({ alpha: stdioConfig() });
      expect(cm.list()).toHaveLength(1);
      await cm.shutdown();
      expect(cm.list()).toEqual([]);

      const replacementStarted = deferred();
      close.mockImplementation(() => {
        replacementStarted.resolve();
        return replacementGate.promise;
      });
      await cm.connectAll({ alpha: stdioConfig() });
      let reconnectSettled = false;
      const reconnect = cm.reconnect('alpha').then(() => {
        reconnectSettled = true;
      });
      await replacementStarted.promise;
      await flushMicrotasks();
      expect(reconnectSettled).toBe(false);
      expect(cm.get('alpha')?.status).toBe('pending');
      close.mockResolvedValue();
      replacementGate.resolve();
      await reconnect;
      expect(cm.get('alpha')?.status).toBe('connected');

      const disableStarted = deferred();
      close.mockImplementation(() => {
        disableStarted.resolve();
        return disableGate.promise;
      });
      let disableSettled = false;
      const disabling = cm.connect('alpha', { ...stdioConfig(), enabled: false }).then(() => {
        disableSettled = true;
      });
      await disableStarted.promise;
      await flushMicrotasks();
      expect(disableSettled).toBe(false);
      close.mockResolvedValue();
      disableGate.resolve();
      await disabling;
      expect(cm.get('alpha')?.status).toBe('disabled');
      await cm.connect('alpha', stdioConfig());
      expect(cm.get('alpha')?.status).toBe('connected');

      const removalStarted = deferred();
      close.mockImplementation(() => {
        removalStarted.resolve();
        return removalGate.promise;
      });
      let removeSettled = false;
      let shutdownSettled = false;
      const removing = cm.remove('alpha').then(() => {
        removeSettled = true;
      });
      const shutting = cm.shutdown().then(() => {
        shutdownSettled = true;
      });
      await removalStarted.promise;
      await flushMicrotasks();
      expect(removeSettled).toBe(false);
      expect(shutdownSettled).toBe(false);
      close.mockResolvedValue();
      removalGate.resolve();
      await Promise.all([removing, shutting]);
      expect(cm.list()).toEqual([]);
      await cm.shutdown();
    } finally {
      replacementGate.resolve();
      disableGate.resolve();
      removalGate.resolve();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  }, 15000);

  it('starts no server once disposed', async () => {
    const cm = createManager();
    const spawn = vi.spyOn(testProcess, 'spawn');
    const seen: string[] = [];
    cm.onStatusChange((entry) => {
      seen.push(`${entry.name}:${entry.status}`);
    });
    try {
      await cm.dispose();

      await cm.connectAll({ late: stdioConfig() });
      await cm.connect('later', stdioConfig());

      expect(spawn).not.toHaveBeenCalled();
      expect(cm.list()).toEqual([]);
      expect(seen).toEqual([]);
    } finally {
      spawn.mockRestore();
      await cm.shutdown();
    }
  });

  it('shutdown cancels in-flight startup without late status updates', async () => {
    const listStarted = deferred();
    const listGate = deferred();
    const { listTools, close } = mockSdkClient();
    listTools.mockImplementation(async () => {
      listStarted.resolve();
      await listGate.promise;
      return { tools: [] } as never;
    });
    close.mockImplementation(async () => {
      listGate.reject(new Error('client closed'));
    });
    const cm = createManager();
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((entry) => {
      seen.push({ name: entry.name, status: entry.status });
    });

    const connectPromise = cm.connectAll({
      slowList: {
        ...stdioConfig(),
        startupTimeoutMs: 5_000,
      },
    });

    try {
      await listStarted.promise;
      await cm.shutdown();
      await connectPromise;
      expect(close).toHaveBeenCalled();
      expect(cm.list()).toEqual([]);
      expect(seen).toEqual([{ name: 'slowList', status: 'pending' }]);
    } finally {
      listGate.reject(new Error('cleanup'));
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  }, 2000);

  it('honors startupTimeoutMs from the entry or the resolved default by marking slow servers failed', async () => {
    const variants: Array<{
      options?: McpConnectionManagerOptions;
      startupTimeoutMs?: number;
    }> = [
      { startupTimeoutMs: 100 },
      { options: { resolveDefaults: () => ({ startupTimeoutMs: 100 }) } },
    ];
    for (const variant of variants) {
      const cm = createManager(variant.options);
      try {
        await cm.connectAll({
          slow: {
            transport: 'stdio',
            ...slowStdioServer(),
            startupTimeoutMs: variant.startupTimeoutMs,
          },
        });
        const entry = cm.get('slow');
        expect(entry?.status).toBe('failed');
        expect(entry?.error?.toLowerCase()).toContain('timed out');
      } finally {
        await cm.shutdown();
      }
    }
  }, 15000);

  it('honors startupTimeoutMs while discovering tools', async () => {
    vi.useFakeTimers();
    const { listTools } = mockSdkClient();
    listTools.mockReturnValue(new Promise(() => {}));
    const cm = createManager();
    const connectPromise = cm.connectAll({
      slowList: {
        ...stdioConfig(),
        startupTimeoutMs: 100,
      },
    });
    try {
      await vi.advanceTimersByTimeAsync(100);
      await connectPromise;

      const entry = cm.get('slowList');
      expect(entry?.status).toBe('failed');
      expect(entry?.error?.toLowerCase()).toContain('timed out');
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  }, 7000);

  it.each([
    ['stdio', stdioConfig()],
    ['http', { transport: 'http' as const, url: 'https://example.test/mcp' }],
    ['sse', { transport: 'sse' as const, url: 'https://example.test/sse' }],
  ])(
    'applies the built-in 30s startup timeout without narrowing tool calls or liveness pings over %s',
    async (_transport, config) => {
      const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
      const listTools = vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
      const callTool = vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
      const ping = vi.spyOn(Client.prototype, 'ping').mockResolvedValue({});
      const cm = createManager();
      try {
        await cm.connectAll({ server: config });
        expect(connect).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ timeout: 30_000 }),
        );
        expect(listTools).toHaveBeenCalledWith(
          undefined,
          expect.objectContaining({ timeout: 30_000 }),
        );

        const client = cm.resolved('server')?.client;
        if (client === undefined) throw new Error('expected a connected client');
        await client.callTool('echo', { text: 'hi' });
        await client.ping();
        expect(callTool).toHaveBeenCalledWith(
          { name: 'echo', arguments: { text: 'hi' } },
          undefined,
          undefined,
        );
        expect(ping).toHaveBeenCalledWith(expect.objectContaining({ timeout: 5_000 }));
      } finally {
        await cm.shutdown();
        vi.restoreAllMocks();
      }
    },
  );

  it.each(['connect', 'listTools'] as const)(
    'keeps an unconfigured server hanging in %s pending past 2s until the 30s startup deadline',
    async (phase) => {
      vi.useFakeTimers();
      const connect = vi.spyOn(Client.prototype, 'connect');
      const listTools = vi.spyOn(Client.prototype, 'listTools');
      if (phase === 'connect') {
        connect.mockReturnValue(new Promise<void>(() => {}));
      } else {
        connect.mockResolvedValue();
        listTools.mockReturnValue(new Promise(() => {}));
      }
      const close = vi.spyOn(Client.prototype, 'close').mockResolvedValue();
      const cm = createManager({ reconnectRetryEnabled: true });
      try {
        const connecting = cm.connect('slow', {
          transport: 'http',
          url: 'https://example.test/mcp',
        });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(cm.get('slow')?.status).toBe('pending');
        expect(close).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(28_000);
        await connecting;
        const entry = cm.get('slow');
        expect(entry?.status).toBe('failed');
        expect(entry?.error).toContain('Timed out after 30000ms');
        expect(entry?.nextRetryAt).toBeDefined();
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
        await cm.shutdown();
      }
    },
  );

  it('marks a stdio startup timeout as failed without background retries until manually reconnected', async () => {
    vi.useFakeTimers();
    let failNext = true;
    const connect = vi.spyOn(Client.prototype, 'connect').mockImplementation(() =>
      failNext ? new Promise<void>(() => {}) : Promise.resolve(),
    );
    vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
    vi.spyOn(Client.prototype, 'close').mockResolvedValue();
    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 1_000, reconnectMaxDelayMs: 5_000 }),
    });
    try {
      const connecting = cm.connect('slow', { ...stdioConfig(), startupTimeoutMs: 3_000 });
      await vi.advanceTimersByTimeAsync(3_000);
      await connecting;
      expect(cm.get('slow')?.status).toBe('failed');
      expect(cm.get('slow')?.error).toContain('Timed out after 3000ms');
      expect(cm.get('slow')?.nextRetryAt).toBeUndefined();
      expect(connect).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(cm.get('slow')?.status).toBe('failed');
      expect(connect).toHaveBeenCalledTimes(1);

      failNext = false;
      await cm.reconnect('slow');
      expect(cm.get('slow')?.status).toBe('connected');
      expect(connect).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  });

  it('still auto-reconnects an established stdio server after it drops', async () => {
    vi.useFakeTimers();
    const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
    vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
    vi.spyOn(Client.prototype, 'close').mockResolvedValue();
    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 1_000, reconnectMaxDelayMs: 2_000 }),
    });
    try {
      await cm.connectAll({ live: stdioConfig() });
      const sdkClient = connect.mock.instances[0] as Client | undefined;
      sdkClient?.onclose?.();

      const dropped = cm.get('live');
      expect(dropped?.status).toBe('failed');
      expect(dropped?.nextRetryAt).toBeDefined();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(cm.get('live')?.status).toBe('connected');
      expect(connect).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  });

  it('backs off when an stdio server keeps dropping right after it connects', async () => {
    vi.useFakeTimers();
    const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
    vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
    vi.spyOn(Client.prototype, 'close').mockResolvedValue();
    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 1_000, reconnectMaxDelayMs: 100_000 }),
    });
    try {
      await cm.connectAll({ flapping: stdioConfig() });
      const delays: number[] = [];
      for (let drop = 0; drop < 4; drop++) delays.push(await dropAndReconnect(cm, connect, 'flapping'));
      delays.forEach((delay, drop) => {
        expect(delay).toBeGreaterThanOrEqual(1_000 * 2 ** drop * 0.5);
        expect(delay).toBeLessThanOrEqual(1_000 * 2 ** drop);
      });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  });

  it('starts over from the first reconnect delay once a connection stayed up', async () => {
    vi.useFakeTimers();
    const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
    vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
    vi.spyOn(Client.prototype, 'close').mockResolvedValue();
    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 1_000, reconnectMaxDelayMs: 100_000 }),
    });
    try {
      await cm.connectAll({ steady: stdioConfig() });
      for (let drop = 0; drop < 3; drop++) await dropAndReconnect(cm, connect, 'steady');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await dropAndReconnect(cm, connect, 'steady')).toBeLessThanOrEqual(1_000);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await cm.shutdown();
    }
  });

  it.each([
    ['stdio', stdioConfig()],
    ['http', { transport: 'http' as const, url: 'https://example.test/mcp' }],
    ['sse', { transport: 'sse' as const, url: 'https://example.test/sse' }],
  ])(
    'forwards the resolved default startup timeout above the SDK default over %s',
    async (_transport, config) => {
      const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
      const listTools = vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
      const cm = createManager({
        resolveDefaults: () => ({ startupTimeoutMs: 120_000 }),
      });
      try {
        await cm.connectAll({ server: config });
        expect(connect).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ timeout: 120_000 }),
        );
        expect(listTools).toHaveBeenCalledWith(
          undefined,
          expect.objectContaining({ timeout: 120_000 }),
        );
      } finally {
        await cm.shutdown();
        connect.mockRestore();
        listTools.mockRestore();
      }
    },
  );

  it.each([
    ['stdio', stdioConfig()],
    ['http', { transport: 'http' as const, url: 'https://example.test/mcp' }],
    ['sse', { transport: 'sse' as const, url: 'https://example.test/sse' }],
  ])(
    'forwards per-server startupTimeoutMs above the SDK default over %s',
    async (_transport, config) => {
      const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
      const listTools = vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
      const cm = createManager({
        resolveDefaults: () => ({ startupTimeoutMs: 120_000 }),
      });
      try {
        await cm.connectAll({
          server: { ...config, startupTimeoutMs: 180_000 },
        });
        expect(connect).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ timeout: 180_000 }),
        );
        expect(listTools).toHaveBeenCalledWith(
          undefined,
          expect.objectContaining({ timeout: 180_000 }),
        );
      } finally {
        await cm.shutdown();
        connect.mockRestore();
        listTools.mockRestore();
      }
    },
  );

  it('applies the resolved default tool timeout when the server entry omits toolTimeoutMs', async () => {
    const cm = createManager({
      resolveDefaults: () => ({ toolTimeoutMs: 100 }),
    });
    try {
      await cm.connectAll({
        slowTool: {
          transport: 'stdio',
          ...slowToolStdioServer(),
        },
      });
      const client = cm.resolved('slowTool')?.client;
      if (client === undefined) throw new Error('expected a connected client');
      await expect(client.callTool('slow_echo', { text: 'hi' })).rejects.toThrow(/timed out/i);
    } finally {
      await cm.shutdown();
    }
  }, 15000);

  it('lets a per-server toolTimeoutMs override the resolved default tool timeout', async () => {
    const cm = createManager({
      resolveDefaults: () => ({ toolTimeoutMs: 50 }),
    });
    try {
      await cm.connectAll({
        slowTool: {
          transport: 'stdio',
          ...slowToolStdioServer(250),
          toolTimeoutMs: 10_000,
        },
      });
      const client = cm.resolved('slowTool')?.client;
      if (client === undefined) throw new Error('expected a connected client');
      const result = await client.callTool('slow_echo', { text: 'hi' });
      expect(result.content).toEqual([{ type: 'text', text: 'hi' }]);
    } finally {
      await cm.shutdown();
    }
  }, 20000);

  it('threads the resolved maxStdioMessageBytes override into stdio clients', async () => {
    const overDefaultBytes = 32 * 1024 * 1024;
    const defaultCm = createManager();
    const raisedCm = createManager({
      resolveDefaults: () => ({ maxStdioMessageBytes: 64 * 1024 * 1024 }),
    });
    const tightenedCm = createManager({
      resolveDefaults: () => ({ maxStdioMessageBytes: 4 * 1024 }),
    });
    try {
      await defaultCm.connectAll({ fixed: stdioConfig(fixedReplyStdioServer(overDefaultBytes)) });
      const defaultClient = defaultCm.resolved('fixed')?.client;
      if (defaultClient === undefined) throw new Error('expected default client to connect');
      await expect(defaultClient.callTool('fixed', {})).rejects.toThrow(/Connection closed/);

      await raisedCm.connectAll({ fixed: stdioConfig(fixedReplyStdioServer(overDefaultBytes)) });
      const raisedClient = raisedCm.resolved('fixed')?.client;
      if (raisedClient === undefined) throw new Error('expected raised client to connect');
      const raisedResult = await raisedClient.callTool('fixed', {});
      expect(raisedResult.content).toEqual([{ type: 'text', text: 'a'.repeat(overDefaultBytes) }]);

      await tightenedCm.connectAll({ fixed: stdioConfig(fixedReplyStdioServer(16 * 1024)) });
      const tightenedClient = tightenedCm.resolved('fixed')?.client;
      if (tightenedClient === undefined) throw new Error('expected tightened client to connect');
      await expect(tightenedClient.callTool('fixed', {})).rejects.toThrow(/Connection closed/);
      await vi.waitFor(() => {
        expect(tightenedCm.get('fixed')?.error).toContain('MCP stdio message exceeds the 4 KiB limit');
      });
    } finally {
      await Promise.all([defaultCm.shutdown(), raisedCm.shutdown(), tightenedCm.shutdown()]);
    }
  }, 20000);

  it('flips HTTP servers into needs-auth when the server returns 401 and no static token is set', async () => {
    const server = await startFakeMcpHttpServer({ tools: [], intercept: () => OAUTH_CHALLENGE });
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const cm = createManager({
      oauthService,
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
    });
    const statuses: string[] = [];
    cm.onStatusChange((entry) => statuses.push(`${entry.name}:${entry.status}`));
    try {
      await cm.connectAll({
        gated: {
          transport: 'http',
          url: server.url,
          startupTimeoutMs: 5_000,
        },
      });
      const entry = cm.get('gated');
      expect(entry?.status).toBe('needs-auth');
      expect(entry?.error).toContain('run /mcp-config login gated');
      expect(entry?.toolCount).toBe(0);
      expect(entry?.nextRetryAt).toBeUndefined();
      expect((cm as unknown as { reconcileTimer?: unknown }).reconcileTimer).toBeUndefined();
      expect(statuses).toEqual(['gated:pending', 'gated:needs-auth']);
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('marks an explicitly OAuth HTTP server as needs-auth when non-auth headers accompany a 401', async () => {
    const server = await startFakeMcpHttpServer({ tools: [], intercept: () => OAUTH_CHALLENGE });
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const cm = createManager({ oauthService });
    try {
      await cm.connectAll({
        gated: {
          transport: 'http',
          url: server.url,
          headers: { 'X-Tenant': 'example' },
          auth: 'oauth',
          startupTimeoutMs: 5_000,
        },
      });
      const entry = cm.get('gated');
      expect(entry?.status).toBe('needs-auth');
      expect(entry?.error).toContain('run /mcp-config login gated');
      expect(entry?.toolCount).toBe(0);
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('retries transient startup failures and reschedules existing waits with new tunables', async () => {
    let hits = 0;
    const server = await startEchoHttpMcpServer({
      name: 'cm-retry',
      intercept: () => {
        hits += 1;
        return hits <= 2 ? { status: 500 } : undefined;
      },
    });

    let retryDefaults = { reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 };
    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => retryDefaults,
    });
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((e) => seen.push({ name: e.name, status: e.status }));
    try {
      await cm.connectAll({
        remote: {
          transport: 'http',
          url: server.url,
          startupTimeoutMs: 5_000,
        },
      });
      expect(cm.get('remote')?.status).toBe('failed');
      const initialRetryAt = cm.get('remote')?.nextRetryAt;
      expect(initialRetryAt).toBeDefined();
      retryDefaults = { reconnectInitialDelayMs: 1, reconnectMaxDelayMs: 1 };
      cm.rescheduleRetries();
      expect(cm.get('remote')?.nextRetryAt).toBeLessThan(initialRetryAt!);

      await vi.waitFor(() => {
        expect(cm.get('remote')?.status).toBe('connected');
      });
      const entry = cm.get('remote');
      expect(entry?.status).toBe('connected');
      expect(entry?.toolCount).toBe(1);
      expect(cm.resolved('remote')).toBeDefined();
      expect(seen.filter((s) => s.name === 'remote').map((s) => s.status)).toEqual([
        'pending',
        'failed',
        'failed',
        'connected',
      ]);
    } finally {
      await cm.shutdown();
      await server.close();
    }

    const spawn = vi.spyOn(testProcess, 'spawn').mockRejectedValueOnce(
      new HostProcessError(HostProcessErrorCode.SpawnFailed, 'temporary resource pressure', {
        details: { errno: 'EAGAIN' },
        cause: Object.assign(new Error('resource pressure'), { code: 'EAGAIN' }),
      }),
    );
    const stdio = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
    });
    try {
      await stdio.connectAll({ resource: stdioConfig() });
      expect(stdio.get('resource')?.status).toBe('failed');
      expect(stdio.get('resource')?.nextRetryAt).toBeUndefined();
      expect(spawn).toHaveBeenCalledTimes(1);
      await stdio.reconnect('resource');
      expect(stdio.get('resource')?.status).toBe('connected');
      expect(spawn).toHaveBeenCalledTimes(2);
    } finally {
      spawn.mockRestore();
      await stdio.shutdown();
    }
  }, 15000);

  it('joins manual reconnects to an automatic handshake already in flight', async () => {
    let hits = 0;
    const thirdHit = deferred();
    const thirdGate = deferred();
    const server = await startEchoHttpMcpServer({
      name: 'cm-coord',
      intercept: async () => {
        hits += 1;
        if (hits <= 2) return { status: 500 };
        if (hits === 3) {
          thirdHit.resolve();
          await thirdGate.promise;
        }
        return undefined;
      },
    });

    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 10, reconnectMaxDelayMs: 20 }),
    });
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((e) => seen.push({ name: e.name, status: e.status }));
    try {
      await cm.connectAll({
        remote: {
          transport: 'http',
          url: server.url,
          startupTimeoutMs: 5_000,
        },
      });
      expect(cm.get('remote')?.status).toBe('failed');

      await thirdHit.promise;
      expect(hits).toBe(3);
      expect(cm.get('remote')?.status).toBe('pending');
      let joinedSettled = false;
      const joined = cm.reconnectAndJoin('remote').then(() => {
        joinedSettled = true;
      });
      await flushMicrotasks();
      expect(hits).toBe(3);
      expect(joinedSettled).toBe(false);
      thirdGate.resolve();
      await joined;

      expect(cm.get('remote')?.status).toBe('connected');
      expect(cm.resolved('remote')).toBeDefined();
      expect(seen.filter((s) => s.name === 'remote').map((s) => s.status)).toEqual([
        'pending',
        'failed',
        'connected',
      ]);
    } finally {
      thirdGate.resolve();
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('marks HTTP servers with pinned static headers failed (not needs-auth) on 401/403 without retry', async () => {
    const headerSets: Array<Record<string, string>> = [
      { Authorization: 'Bearer static-key' },
      { 'X-API-Key': 'wrong' },
    ];
    for (const headers of headerSets) {
      for (const statusCode of [401, 403]) {
        const server = await startFakeMcpHttpServer({ tools: [], intercept: () => ({ status: statusCode, json: { error: 'unauthorized' } }) });
        const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
        const cm = createManager({
          oauthService,
          reconnectRetryEnabled: true,
          resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
        });
        const statuses: string[] = [];
        cm.onStatusChange((entry) => statuses.push(`${entry.name}:${entry.status}`));
        try {
          await cm.connectAll({
            keyed: {
              transport: 'http',
              url: server.url,
              headers,
              startupTimeoutMs: 5_000,
            },
          });
          expect(cm.get('keyed')?.status).toBe('failed');
          expect(cm.get('keyed')?.nextRetryAt).toBeUndefined();
          expect(statuses).toEqual(['keyed:pending', 'keyed:failed']);
        } finally {
          await cm.shutdown();
          await server.close();
        }
      }
    }
  }, 15000);

  it('flips SSE servers into needs-auth when the server returns 401 and no static token is set', async () => {
    const server = await startFakeMcpHttpServer({
      tools: [],
      intercept: () => ({ status: 401, headers: { 'content-type': 'text/plain', 'www-authenticate': OAUTH_CHALLENGE.headers['www-authenticate'] }, text: 'unauthorized' }),
    });
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const cm = createManager({ oauthService });
    try {
      await cm.connectAll({
        legacy: {
          transport: 'sse',
          url: `${server.origin}/sse`,
          startupTimeoutMs: 5_000,
        },
      });
      const entry = cm.get('legacy');
      expect(entry?.transport).toBe('sse');
      expect(entry?.status).toBe('needs-auth');
      expect(entry?.error).toContain('run /mcp-config login legacy');
      expect(entry?.toolCount).toBe(0);
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('flips cached OAuth credentials that require reauth into needs-auth', async () => {
    const server = await startFakeMcpHttpServer({
      tools: [],
      intercept: (request) =>
        request.path === '/token'
          ? { status: 400, json: { error: 'invalid_grant' } }
          : { status: 401, headers: { 'www-authenticate': 'Bearer realm="mcp"' }, json: { error: 'unauthorized' } },
    });
    const serverUrl = server.url;
    const authServerUrl = server.origin;
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const provider = oauthService.getProvider('notion', serverUrl);
    await provider.saveDiscoveryState({
      authorizationServerUrl: authServerUrl,
      authorizationServerMetadata: {
        issuer: authServerUrl,
        authorization_endpoint: `${authServerUrl}/authorize`,
        token_endpoint: `${authServerUrl}/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
      },
    });
    await provider.saveClientInformation({
      client_id: 'cached-client',
      redirect_uris: ['http://127.0.0.1:45678/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    } satisfies OAuthClientInformationFull);
    await provider.saveTokens({
      access_token: 'stale-access-token',
      refresh_token: 'stale-refresh-token',
      token_type: 'Bearer',
    } satisfies OAuthTokens);

    const cm = createManager({ oauthService });
    try {
      await cm.connectAll({
        notion: {
          transport: 'http',
          url: serverUrl,
          startupTimeoutMs: 5_000,
        },
      });
      const entry = cm.get('notion');
      expect(entry).toMatchObject({
        status: 'needs-auth',
        error: expect.stringContaining('run /mcp-config login notion'),
      });
      expect(entry?.error).not.toContain('redirectUrl must be set');
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('connects with the new sign-in when the user signs in while the server is still answering', async () => {
    const firstAnswer = deferred();
    const asked = deferred();
    const server = await startFakeMcpHttpServer({
      tools: [{ name: 'search' }],
      intercept: async (request) => {
        if (request.headers['authorization'] === 'Bearer fresh-token') return undefined;
        asked.resolve();
        await firstAnswer.promise;
        return { status: 401, headers: { 'www-authenticate': 'Bearer realm="mcp"' }, json: { error: 'unauthorized' } };
      },
    });
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const cm = createManager({ oauthService });
    const unsubscribe = subscribeMcpOAuthEvents(oauthService, stubLogger(), cm);
    try {
      const connected = cm.connectAll({ notion: { transport: 'http', url: server.url, startupTimeoutMs: 5_000 } });
      await asked.promise;
      expect(cm.get('notion')?.status).toBe('pending');

      await oauthService.getProvider('notion', server.url).saveTokens({ access_token: 'fresh-token', token_type: 'Bearer' });
      firstAnswer.resolve();
      await connected;

      await vi.waitFor(() => {
        expect(cm.get('notion')).toMatchObject({ status: 'connected', toolCount: 1 });
      });
    } finally {
      unsubscribe();
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('marks HTTP 401 as failed when no OAuth service is configured', async () => {
    const server = await startFakeMcpHttpServer({ tools: [], intercept: () => ({ status: 401, text: 'nope' }) });
    const cm = createManager();
    try {
      await cm.connectAll({
        gated: {
          transport: 'http',
          url: server.url,
          startupTimeoutMs: 5_000,
        },
      });
      expect(cm.get('gated')?.status).toBe('failed');
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('flips connected stdio servers to failed when the child exits unexpectedly', async () => {
    const cm = createManager();
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((e) => seen.push({ name: e.name, status: e.status }));
    const signalDir = mkdtempSync(join(tmpdir(), 'kimi-mcp-exit-signal-'));
    const exitSignal = join(signalDir, 'exit');
    try {
      await cm.connectAll({
        crashy: {
          transport: 'stdio',
          ...crashAfterConnectServer({ whenFile: exitSignal, stderr: 'fatal: out of memory' }),
          startupTimeoutMs: 4_000,
        },
      });
      expect(cm.get('crashy')?.status).toBe('connected');
      writeFileSync(exitSignal, '');

      await vi.waitFor(() => {
        expect(cm.get('crashy')?.status).toBe('failed');
      });
      const entry = cm.get('crashy');
      expect(entry?.status).toBe('failed');
      expect(entry?.toolCount).toBe(0);
      expect(entry?.error?.toLowerCase()).toContain('closed');
      expect(entry?.error).toContain('fatal: out of memory');
      expect(seen.filter((s) => s.name === 'crashy').map((s) => s.status)).toEqual([
        'pending',
        'connected',
        'failed',
      ]);
    } finally {
      await cm.shutdown();
      await rm(signalDir, { recursive: true, force: true });
    }
  }, 10000);

  it('includes captured stderr in the error when stdio connect fails before handshake', async () => {
    const cm = createManager();
    try {
      await cm.connectAll({
        nope: {
          transport: 'stdio',
          ...stderrThenExitServer('fatal: missing API token KIMI_X'),
          startupTimeoutMs: 4_000,
        },
      });
      const entry = cm.get('nope');
      expect(entry?.status).toBe('failed');
      expect(entry?.error).toContain('fatal: missing API token KIMI_X');
    } finally {
      await cm.shutdown();
    }
  }, 10000);

  it('does not flip to failed when the manager intentionally closes the client', async () => {
    const cm = createManager();
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((e) => seen.push({ name: e.name, status: e.status }));
    try {
      await cm.connectAll({ alpha: stdioConfig() });
      expect(cm.get('alpha')?.status).toBe('connected');
      await cm.shutdown();
      await flushMicrotasks();
      expect(seen.filter((s) => s.name === 'alpha').map((s) => s.status)).toEqual([
        'pending',
        'connected',
      ]);
    } finally {
      await cm.shutdown();
    }
  }, 10000);

  it('probes healthy weak evidence silently and waits for probes during shutdown', async () => {
    const server = await startEchoHttpMcpServer({ name: 'cm-weak-ok' });

    const ping = vi.spyOn(Client.prototype, 'ping');
    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
    });
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    let releaseProbe = (): void => {};
    cm.onStatusChange((e) => seen.push({ name: e.name, status: e.status }));
    try {
      await cm.connectAll({
        remote: {
          transport: 'http',
          url: server.url,
          startupTimeoutMs: 5_000,
        },
      });
      expect(cm.get('remote')?.status).toBe('connected');
      const clientBefore = cm.resolved('remote')?.client;
      expect(clientBefore).toBeDefined();
      seen.length = 0;
      ping.mockClear();

      const internalClient = (cm as unknown as {
        entries: Map<string, { client?: { client: { onerror?: (e: Error) => void } } }>;
      }).entries.get('remote')?.client?.client;
      const tails = (cm as unknown as { operationTails: Map<string, Promise<void>> }).operationTails;
      internalClient?.onerror?.(new Error('Maximum reconnection attempts (3) exceeded.'));

      await tails.get('remote');
      expect(ping.mock.calls.length).toBeGreaterThan(0);
      expect(cm.get('remote')?.status).toBe('connected');
      expect(cm.get('remote')?.toolCount).toBe(1);
      expect(cm.resolved('remote')?.client).toBe(clientBefore);
      expect(seen).toEqual([]);

      const probeStarted = deferred();
      const probeGate = new Promise<void>((resolve) => {
        releaseProbe = resolve;
      });
      ping.mockClear();
      ping.mockImplementation(() => {
        probeStarted.resolve();
        return probeGate.then(() => ({}));
      });
      internalClient?.onerror?.(new Error('Maximum reconnection attempts (3) exceeded.'));
      await probeStarted.promise;
      expect(ping).toHaveBeenCalled();
      expect(cm.resolved('remote')?.client).toBe(clientBefore);
      let shutdownSettled = false;
      const shutting = cm.shutdown().then(() => {
        shutdownSettled = true;
      });
      await flushMicrotasks();
      expect(shutdownSettled).toBe(false);
      releaseProbe();
      await shutting;
      expect(cm.list()).toEqual([]);
    } finally {
      releaseProbe();
      ping.mockRestore();
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('reconnects automatically when weak session evidence proves the session dead', async () => {
    let healthy = true;
    const server = await startEchoHttpMcpServer({
      name: 'cm-weak-dead',
      intercept: () => (healthy ? undefined : { status: 500 }),
    });

    const cm = createManager({
      reconnectRetryEnabled: true,
      resolveDefaults: () => ({ reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 100 }),
    });
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    const failedEvent = deferred<McpServerEntry>();
    let waitForRecovery = false;
    const recoveredEvent = deferred<McpServerEntry>();
    cm.onStatusChange((e) => {
      seen.push({ name: e.name, status: e.status });
      if (e.name === 'remote' && e.status === 'failed') failedEvent.resolve(e);
      if (waitForRecovery && e.name === 'remote' && e.status === 'connected') {
        recoveredEvent.resolve(e);
      }
    });
    try {
      await cm.connectAll({
        remote: {
          transport: 'http',
          url: server.url,
          startupTimeoutMs: 5_000,
        },
      });
      expect(cm.get('remote')?.status).toBe('connected');

      const internalClient = (cm as unknown as {
        entries: Map<string, { client?: { client: { onerror?: (e: Error) => void } } }>;
      }).entries.get('remote')?.client?.client;
      healthy = false;
      internalClient?.onerror?.(new Error('Maximum reconnection attempts (3) exceeded.'));

      const entry = await failedEvent.promise;
      expect(entry.status).toBe('failed');
      expect(entry.toolCount).toBe(0);
      expect(entry.error).toContain('Maximum reconnection attempts');
      expect(entry.nextRetryAt).toBeDefined();

      waitForRecovery = true;
      healthy = true;
      await recoveredEvent.promise;
      const recovered = cm.get('remote');
      expect(recovered?.status).toBe('connected');
      expect(recovered?.toolCount).toBe(1);
      expect(recovered?.nextRetryAt).toBeUndefined();
      const client = cm.resolved('remote')?.client;
      if (client === undefined) throw new Error('expected a reconnected client');
      const result = await client.callTool('echo', { text: 'recovered' });
      expect(result.content).toEqual([{ type: 'text', text: 'recovered' }]);

      const remoteStatuses = seen.filter((s) => s.name === 'remote').map((s) => s.status);
      expect(remoteStatuses).toEqual(['pending', 'connected', 'failed', 'connected']);
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  describe('when a connection with a tool call in flight is replaced', () => {
    const STREAM_GAVE_UP = new Error('Maximum reconnection attempts (3) exceeded.');

    function reportDeadStream(cm: McpConnectionManager): void {
      const sdkClient = (cm as unknown as {
        entries: Map<string, { client?: { client: { onerror?: (e: Error) => void } } }>;
      }).entries.get('remote')?.client?.client;
      sdkClient?.onerror?.(STREAM_GAVE_UP);
    }

    function nextStatus(cm: McpConnectionManager, status: McpServerEntry['status']): Promise<void> {
      return new Promise((resolve) => {
        const stop = cm.onStatusChange((entry) => {
          if (entry.status !== status) return;
          stop();
          resolve();
        });
      });
    }

    async function connectWithHeldCalls(heldCalls: number) {
      const held = Array.from({ length: heldCalls }, () => ({ arrived: deferred(), answer: deferred() }));
      let calls = 0;
      let next: { readonly method: string; readonly arrived: ReturnType<typeof deferred<void>>; readonly answer: ReturnType<typeof deferred<void>> } | undefined;
      const server = await startEchoHttpMcpServer({
        name: 'cm-replaced',
        intercept: async (request) => {
          if (next !== undefined && request.rpcMethods.includes(next.method)) {
            const stuck = next;
            next = undefined;
            stuck.arrived.resolve();
            await stuck.answer.promise;
            return undefined;
          }
          if (!request.rpcMethods.includes('tools/call')) return undefined;
          const hold = held[calls++];
          hold?.arrived.resolve();
          await hold?.answer.promise;
          return undefined;
        },
      });
      const cm = createManager({
        reconnectRetryEnabled: true,
        oauthService: new McpOAuthService({ store: createMemoryMcpOAuthStore() }),
        resolveDefaults: () => ({ reconnectInitialDelayMs: 20, reconnectMaxDelayMs: 20 }),
      });
      await cm.connectAll({ remote: { transport: 'http', url: server.url, startupTimeoutMs: 5_000 } });
      const client = cm.resolved('remote')?.client;
      if (client === undefined) throw new Error('expected a connected client');
      const stuckRequests: { readonly answer: ReturnType<typeof deferred<void>> }[] = [];
      const holdNext = (method: string) => {
        next = { method, arrived: deferred(), answer: deferred() };
        stuckRequests.push(next);
        return next;
      };
      const close = async () => {
        for (const hold of [...held, ...stuckRequests]) hold.answer.resolve();
        await cm.shutdown();
        await server.close();
      };
      return { cm, server, client, held, holdNext, calls: () => calls, close };
    }

    it('lets the call hear that the session is gone, connects again without waiting for it, and sends nothing more on the old connection', async () => {
      const { cm, server, client, held, calls, close } = await connectWithHeldCalls(1);
      try {
        const outcome = client.callTool('echo', { text: 'first' }).catch((error: unknown) => error);
        await held[0]!.arrived.promise;
        await server.disconnect();
        const reconnected = nextStatus(cm, 'connected');
        reportDeadStream(cm);
        await reconnected;
        expect(cm.resolved('remote')?.client).not.toBe(client);

        await expect(client.callTool('echo', { text: 'second' })).rejects.toMatchObject({ code: ErrorCode.ConnectionClosed });
        expect(calls()).toBe(1);

        held[0]!.answer.resolve();
        const error = await outcome;
        expect(error).not.toBeInstanceOf(McpToolOutcomeUnknownError);
        expect(error).toMatchObject({ code: ErrorCode.ConnectionClosed, message: expect.stringContaining('MCP session expired') });
      } finally {
        await close();
      }
    }, 15000);

    it('does not cut a parallel call when another call finds the session gone and reconnects', async () => {
      const { cm, server, client, held, close } = await connectWithHeldCalls(2);
      try {
        const first = client.callTool('echo', { text: 'first' }).catch((error: unknown) => error);
        await held[0]!.arrived.promise;
        const second = client.callTool('echo', { text: 'second' }).catch((error: unknown) => error);
        await held[1]!.arrived.promise;
        await server.disconnect();
        held[0]!.answer.resolve();
        await first;
        await cm.reconnectAndJoin('remote');
        held[1]!.answer.resolve();
        expect(await second).not.toBeInstanceOf(McpToolOutcomeUnknownError);
      } finally {
        await close();
      }
    }, 15000);

    it('returns the result of a call that the server still finishes', async () => {
      const { cm, client, held, close } = await connectWithHeldCalls(1);
      try {
        const outcome = client.callTool('echo', { text: 'kept' });
        await held[0]!.arrived.promise;
        await cm.reconnect('remote');
        held[0]!.answer.resolve();
        expect((await outcome).content).toEqual([{ type: 'text', text: 'kept' }]);
      } finally {
        await close();
      }
    }, 15000);

    it.each(['remove', 'markRemoved', 'shutdown', 'changing the config', 'needing a sign-in'] as const)('%s cuts the call at once even while the old connection waits for it', async (end) => {
      const { cm, server, client, held, close } = await connectWithHeldCalls(1);
      try {
        let outcome: unknown = 'still waiting';
        void client.callTool('echo', { text: 'cut' }).catch((error: unknown) => {
          outcome = error;
        });
        await held[0]!.arrived.promise;
        await cm.reconnect('remote');
        await flushMicrotasks();
        expect(outcome).toBe('still waiting');
        if (end === 'shutdown') await cm.shutdown();
        else if (end === 'changing the config') await cm.connect('remote', { transport: 'http', url: server.url, toolTimeoutMs: 1_234 });
        else if (end === 'needing a sign-in') await cm.markNeedsAuth('remote', new StreamableHTTPError(401, 'Unauthorized'));
        else await cm[end]('remote');
        await flushMicrotasks();
        expect(outcome).toBeInstanceOf(McpToolOutcomeUnknownError);
        expect((outcome as Error).cause).not.toBeInstanceOf(McpReplacedConnectionTimeoutError);
      } finally {
        await close();
      }
    }, 15000);

    it.each(['ping', 'tools/list'])('connects again at once when the server also leaves a %s unanswered', async (method) => {
      const { cm, server, client, held, holdNext, close } = await connectWithHeldCalls(1);
      try {
        const outcome = client.callTool('echo', { text: 'kept' });
        await held[0]!.arrived.promise;
        const stuck = holdNext(method);
        if (method === 'ping') reportDeadStream(cm);
        else server.addTool({ name: 'added', description: 'Added later', reply: 'added' });
        await stuck.arrived.promise;
        let callEnded = false;
        void outcome.finally(() => {
          callEnded = true;
        });
        await cm.reconnect('remote');
        expect(cm.get('remote')?.status).toBe('connected');
        await flushMicrotasks();
        expect(callEnded).toBe(false);
        held[0]!.answer.resolve();
        expect((await outcome).content).toEqual([{ type: 'text', text: 'kept' }]);
      } finally {
        await close();
      }
    }, 15000);

    describe('with a mocked connection', () => {
      let sdk: ReturnType<typeof mockSdkClient>;
      let answer: ReturnType<typeof deferred<unknown>>;
      let cm: McpConnectionManager;

      beforeEach(() => {
        vi.useFakeTimers();
        sdk = mockSdkClient();
        sdk.connect.mockImplementation(async function (this: Client) {
          (this as unknown as { _transport: object })._transport = {};
        });
        answer = deferred<unknown>();
        vi.spyOn(Client.prototype, 'callTool').mockReturnValue(answer.promise as never);
        sdk.close.mockImplementation(async () => {
          answer.reject(new McpError(ErrorCode.ConnectionClosed, 'Connection closed'));
        });
        cm = createManager({ reconnectRetryEnabled: true });
      });

      afterEach(async () => {
        await cm.shutdown();
        vi.restoreAllMocks();
        vi.useRealTimers();
      });

      async function replaceDuringCall(): Promise<{ readonly outcome: Promise<unknown> }> {
        await cm.connectAll({ remote: { transport: 'http', url: UNREACHABLE_SERVER_ORIGIN } });
        const client = cm.resolved('remote')?.client;
        const outcome = client!.callTool('echo', { text: 'x' }).catch((error: unknown) => error);
        await cm.reconnect('remote');
        expect(cm.get('remote')?.status).toBe('connected');
        expect(cm.resolved('remote')?.client).not.toBe(client);
        return { outcome };
      }

      const waiting = (): number => (cm as unknown as { finishingClients: Map<unknown, unknown> }).finishingClients.size;

      it('cuts a call that gets no answer after five seconds and says so in its error', async () => {
        const { outcome } = await replaceDuringCall();
        await vi.advanceTimersByTimeAsync(4_999);
        expect(sdk.close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(sdk.close).toHaveBeenCalledTimes(1);
        const error = await outcome;
        expect(error).toBeInstanceOf(McpToolOutcomeUnknownError);
        expect((error as Error).cause).toMatchObject({ name: 'McpReplacedConnectionTimeoutError', code: ErrorCode.ConnectionClosed });
        expect(waiting()).toBe(0);
      });

      it('closes the old connection as soon as the call is answered and leaves nothing behind', async () => {
        const timers = vi.getTimerCount();
        const { outcome } = await replaceDuringCall();
        expect(vi.getTimerCount()).toBe(timers + 1);
        expect(waiting()).toBe(1);
        answer.resolve({ content: [{ type: 'text', text: 'done' }] });
        expect(await outcome).toMatchObject({ content: [{ type: 'text', text: 'done' }] });
        await flushMicrotasks();
        expect(sdk.close).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(timers);
        expect(waiting()).toBe(0);
      });
    });
  });

  it('flips a connected server into needs-auth when a tool call fails with 401', async () => {
    const server = await startAnonymousDiscoveryHttpMcpServer();
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const cm = createManager({ oauthService });
    const seen: Array<{ name: string; status: McpServerEntry['status'] }> = [];
    cm.onStatusChange((e) => seen.push({ name: e.name, status: e.status }));
    try {
      await cm.connectAll({
        hyper: { transport: 'http', url: server.url, startupTimeoutMs: 5_000 },
      });
      expect(cm.get('hyper')?.status).toBe('connected');
      const client = cm.resolved('hyper')?.client;
      if (client === undefined) throw new Error('expected a connected client');
      const callError = await client.callTool('echo', { text: 'hi' }).then(
        () => {
          throw new Error('expected the call to fail with 401');
        },
        (error: unknown) => error,
      );

      await expect(cm.markNeedsAuth('hyper', callError)).resolves.toBe(true);
      const entry = cm.get('hyper');
      expect(entry?.status).toBe('needs-auth');
      expect(entry?.error).toContain('run /mcp-config login hyper');
      expect(cm.resolved('hyper')).toBeUndefined();
      expect(seen.filter((s) => s.name === 'hyper').map((s) => s.status)).toEqual([
        'pending',
        'connected',
        'needs-auth',
      ]);

      await expect(cm.markNeedsAuth('hyper', callError)).resolves.toBe(true);
      expect(seen.filter((s) => s.name === 'hyper').map((s) => s.status)).toEqual([
        'pending',
        'connected',
        'needs-auth',
      ]);
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);

  it('joins concurrent runtime 401 invalidation and makes old clients unusable immediately', async () => {
    const server = await startAnonymousDiscoveryHttpMcpServer({ tokenEndpoint: 'invalid_grant' });
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const provider = oauthService.getProvider('hyper', server.url);
    await provider.saveDiscoveryState({
      authorizationServerUrl: server.origin,
      authorizationServerMetadata: {
        issuer: server.origin,
        authorization_endpoint: `${server.origin}/authorize`,
        token_endpoint: `${server.origin}/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
      },
    });
    await provider.saveClientInformation({
      client_id: 'cached-client',
      redirect_uris: ['http://127.0.0.1:45678/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    } satisfies OAuthClientInformationFull);
    const revokedTokens: StoredMcpOAuthTokens = {
      access_token: 'revoked-access-token',
      refresh_token: 'revoked-refresh-token',
      token_type: 'Bearer',
      obtained_at: Date.now() - 60_000,
    };
    await provider.saveTokens(revokedTokens);
    const cm = createManager({ oauthService });
    let replacement: typeof server | undefined;
    let releaseInvalidation = (): void => {};
    try {
      expect(await oauthService.hasTokens('hyper', server.url)).toBe(true);
      await cm.connectAll({
        hyper: { transport: 'http', url: server.url, startupTimeoutMs: 5_000 },
      });
      expect(cm.get('hyper')?.status).toBe('connected');
      const client = cm.resolved('hyper')?.client;
      if (client === undefined) throw new Error('expected a connected client');
      const callError = new StreamableHTTPError(401, 'Unauthorized');
      expect(await oauthService.hasTokens('hyper', server.url)).toBe(true);
      const invalidate = oauthService.invalidateTokensIfCurrent.bind(oauthService);
      const invalidationGate = new Promise<boolean>((resolve) => {
        releaseInvalidation = () => {
          resolve(true);
        };
      });
      const invalidation = vi
        .spyOn(oauthService, 'invalidateTokensIfCurrent')
        .mockImplementation(async (serverName, serverUrl, expected) => {
          await invalidationGate;
          return invalidate(serverName, serverUrl, expected);
        });
      const peek = vi.spyOn(oauthService, 'peekRejectedGrant');
      const first = cm.markNeedsAuth('hyper', callError, client);
      const second = cm.markNeedsAuth('hyper', callError, client);
      expect(second).toBe(first);
      let firstSettled = false;
      let secondSettled = false;
      void first.then(() => {
        firstSettled = true;
      });
      void second.then(() => {
        secondSettled = true;
      });
      await vi.waitFor(() => {
        expect(cm.get('hyper')?.status).toBe('needs-auth');
        expect(invalidation).toHaveBeenCalled();
      });
      expect(cm.get('hyper')?.status).toBe('needs-auth');
      expect((await peek.mock.results[0]?.value)?.tokens).toBeDefined();
      expect(invalidation).toHaveBeenCalled();
      expect(firstSettled).toBe(false);
      expect(secondSettled).toBe(false);
      expect(cm.resolved('hyper')).toBeUndefined();
      const late = cm.markNeedsAuth('hyper', callError, client);
      expect(late).toBe(first);
      let lateSettled = false;
      void late.then(() => {
        lateSettled = true;
      });

      replacement = await startAnonymousDiscoveryHttpMcpServer({ tokenEndpoint: 'invalid_grant' });
      const replacementProvider = oauthService.getProvider('hyper', replacement.url);
      await replacementProvider.saveTokens(revokedTokens);
      await cm.connect('hyper', { transport: 'http', url: replacement.url, startupTimeoutMs: 5000 });
      expect(cm.get('hyper')?.status).toBe('connected');
      const nextClient = cm.resolved('hyper')?.client;
      if (nextClient === undefined) throw new Error('expected a replacement client');
      const third = cm.markNeedsAuth('hyper', callError, nextClient);
      expect(third).not.toBe(first);
      let thirdSettled = false;
      void third.then(() => {
        thirdSettled = true;
      });
      await vi.waitFor(() => {
        expect(invalidation.mock.calls.length).toBeGreaterThanOrEqual(2);
      });
      expect(thirdSettled).toBe(false);
      const connectSpy = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
      const listSpy = vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
      await cm.reconnect('hyper');
      expect(cm.get('hyper')?.status).toBe('connected');
      const finalClient = cm.resolved('hyper')?.client;
      if (finalClient === undefined) throw new Error('expected a connected client');
      const fourth = cm.markNeedsAuth('hyper', callError, finalClient);
      expect(fourth).not.toBe(third);
      const applicationError = new McpError(ErrorCode.InvalidRequest, 'application-level failure');
      const nonAuth = cm.markNeedsAuth('hyper', applicationError, finalClient);
      let fourthSettled = false;
      void fourth.then(() => {
        fourthSettled = true;
      });
      await vi.waitFor(() => {
        expect(invalidation.mock.calls.length).toBeGreaterThanOrEqual(3);
      });
      expect(fourthSettled).toBe(false);
      expect(
        (cm as unknown as { pendingNeedsAuthTransitions: Set<Promise<boolean>> })
          .pendingNeedsAuthTransitions.size,
      ).toBe(3);
      releaseInvalidation();
      await expect(Promise.all([first, second, late, third, fourth, nonAuth])).resolves.toEqual([
        false,
        false,
        false,
        false,
        true,
        false,
      ]);
      expect(invalidation).toHaveBeenCalledTimes(3);
      connectSpy.mockRestore();
      listSpy.mockRestore();
      invalidation.mockRestore();
      expect(await oauthService.hasTokens('hyper', replacement.url)).toBe(false);
    } finally {
      releaseInvalidation();
      vi.restoreAllMocks();
      await cm.shutdown();
      await server.close();
      await replacement?.close();
    }
  }, 15000);

  it('signs in with the saved token when it connects', async () => {
    const server = await startEchoHttpMcpServer({ bearerToken: 'saved-token' });
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    await oauthService.getProvider('hyper', server.url).saveTokens({ access_token: 'saved-token', token_type: 'Bearer' });
    const cm = createManager({ oauthService });
    try {
      await cm.connectAll({ hyper: { transport: 'http', url: server.url } });
      expect(cm.get('hyper')).toMatchObject({ status: 'connected', toolCount: 1 });
    } finally {
      await cm.shutdown();
      await server.close();
    }
  });

  it.each([
    ['rejects a key from the config', 401, { headers: { 'x-api-key': 'expired' } }],
    ['rejects a token from the environment', 401, { bearerTokenEnvVar: 'EXAMPLE_TOKEN' }],
    ['fails for another reason', 500, {}],
  ])('does not ask for a login when a tool call %s', async (_reason, status, credentials) => {
    const server = await startEchoHttpMcpServer({
      intercept: (request) => (request.rpcMethods.includes('tools/call') ? { status, text: 'refused' } : undefined),
    });
    const cm = createManager({
      oauthService: new McpOAuthService({ store: createMemoryMcpOAuthStore() }),
      envLookup: () => 'expired',
    });
    try {
      await cm.connectAll({ hyper: { transport: 'http', url: server.url, ...credentials } });
      const { client } = cm.resolved('hyper')!;
      const callError: unknown = await client.callTool('echo', { text: 'hi' }).catch((error: unknown) => error);
      expect(callError).toBeInstanceOf(McpToolOutcomeUnknownError);
      const { cause } = callError as McpToolOutcomeUnknownError;
      expect(cause).toMatchObject({ code: status });
      await expect(cm.markNeedsAuth('hyper', cause, client)).resolves.toBe(false);
      expect(cm.get('hyper')?.status).toBe('connected');
    } finally {
      await cm.shutdown();
      await server.close();
    }
  });

  it('ignores application-level errors that merely mention unauthorized', async () => {
    const server = await startAnonymousDiscoveryHttpMcpServer();
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const cm = createManager({ oauthService });
    try {
      await cm.connectAll({
        hyper: { transport: 'http', url: server.url, startupTimeoutMs: 5_000 },
      });
      expect(cm.get('hyper')?.status).toBe('connected');
      await oauthService.getProvider('hyper', server.url).saveTokens({
        access_token: 'valid-access-token',
        token_type: 'Bearer',
        obtained_at: Date.now() - 60_000,
      } as StoredMcpOAuthTokens);
      const client = cm.resolved('hyper')?.client;
      if (client === undefined) throw new Error('expected a connected client');
      const appError = new McpError(ErrorCode.InvalidRequest, 'Unauthorized to edit this project');
      await expect(cm.markNeedsAuth('hyper', appError, client)).resolves.toBe(false);
      expect(cm.get('hyper')?.status).toBe('connected');
      expect(await oauthService.hasTokens('hyper', server.url)).toBe(true);
      expect(cm.resolved('hyper')?.client).toBe(client);
    } finally {
      await cm.shutdown();
      await server.close();
    }
  }, 15000);
});
