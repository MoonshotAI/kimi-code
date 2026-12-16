import { MCP_OAUTH_AUTHORIZATION_URL_TOOL_UPDATE, createMcpAuthTool } from '#/features/mcp/agent/tools/auth';
import { describe, expect, it } from 'vitest';

import { AlreadyAuthorizedError, type BeginAuthorizationResult, type McpOAuthService } from '#/mcpCore/oauth/service';
import { settledToolIsError, settledToolNote } from '#/agent/toolExecutor/toolPrepared';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import { runNativeTool } from '../../../../tools/fixtures/execute-tool';

function fakeOAuthService(
  begin: (
    serverName: string,
    serverUrl: string | URL,
  ) => Promise<BeginAuthorizationResult> | BeginAuthorizationResult,
): McpOAuthService {
  return {
    beginAuthorization: async (serverName: string, serverUrl: string | URL) =>
      begin(serverName, serverUrl),
  } as unknown as McpOAuthService;
}

function runTool(opts: {
  oauthService: McpOAuthService;
  reconnect: (signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
}) {
  const tool = createMcpAuthTool({
    serverName: 'notion',
    serverUrl: 'https://example.com/mcp',
    oauthService: opts.oauthService,
    reconnect: opts.reconnect,
    timeoutMs: 100,
  });
  const handler = new ToolExecutor([tool]).execute(
    { type: 'function', id: 'tc', name: tool.name, arguments: '{}' },
    { origin: 'loop', turnId: 0 },
  );
  const snapshots: Array<Readonly<Record<string, unknown>>> = [];
  handler.observe((event) => {
    if (event.type === 'change') snapshots.push(event.snapshot.fields);
  });
  const result = handler.wait().then((final) => {
    const snapshot = handler.snapshot();
    const note = settledToolNote(snapshot);
    const output = final.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    const isError = final.outcome.type === 'success' ? settledToolIsError(snapshot) : true;
    return {
      output,
      ...(note === undefined ? {} : { note }),
      ...(isError === undefined ? {} : { isError }),
    };
  });
  return { result, snapshots, handler, tool };
}

describe('createMcpAuthTool', () => {
  it('returns the authorization URL via status updates and final output on success', async () => {
    let reconnectCalls = 0;
    const oauthService = fakeOAuthService(async () => ({
      waitId: 'auth-wait',
      authorizationUrl: new URL('https://example.com/authorize?state=abc'),
      complete: async () => undefined,
      cancel: async () => undefined,
    }));
    const { result, snapshots, handler } = runTool({
      oauthService,
      reconnect: async () => {
        reconnectCalls += 1;
      },
    });
    const final = await result;
    expect(final.isError).toBeUndefined();
    expect(final.output).toMatch(/authenticated successfully/);
    expect(reconnectCalls).toBe(1);
    expect(snapshots.some((fields) => {
      const status = fields['status'];
      return typeof status === 'string' && status.includes('https://example.com/authorize');
    })).toBe(true);
    const authUpdate = handler.fields()[MCP_OAUTH_AUTHORIZATION_URL_TOOL_UPDATE];
    expect(authUpdate).toMatchObject({
      waitId: 'auth-wait',
      serverName: 'notion',
      authorizationUrl: 'https://example.com/authorize?state=abc',
    });
    const { expiresAt } = authUpdate as { expiresAt?: number };
    expect(expiresAt).toBeGreaterThan(Date.now());
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);
  });

  it('falls through to reconnect when the provider reports already-authorized', async () => {
    let reconnectCalls = 0;
    const oauthService = fakeOAuthService(async () => {
      throw new AlreadyAuthorizedError('notion');
    });
    const { result } = runTool({
      oauthService,
      reconnect: async () => {
        reconnectCalls += 1;
      },
    });
    const final = await result;
    expect(final.isError).toBeUndefined();
    expect(final.output).toMatch(/already had valid OAuth credentials/);
    expect(reconnectCalls).toBe(1);
  });

  it('returns isError when beginAuthorization fails outright', async () => {
    const oauthService = fakeOAuthService(async () => {
      throw new Error('DCR unsupported');
    });
    const { result } = runTool({
      oauthService,
      reconnect: async () => undefined,
    });
    const final = await result;
    expect(final.isError).toBe(true);
    expect(final.output).toMatch(/DCR unsupported/);
  });

  it('returns the error without saving the authorization URL when complete rejects', async () => {
    const oauthService = fakeOAuthService(async () => ({
      waitId: 'auth-wait',
      authorizationUrl: new URL('https://example.com/authorize?state=abc'),
      complete: async () => {
        throw new Error('OAuth callback timed out');
      },
      cancel: async () => undefined,
    }));
    const { result } = runTool({
      oauthService,
      reconnect: async () => undefined,
    });
    const final = await result;
    expect(final.isError).toBe(true);
    expect(final.output).toMatch(/timed out/);
    expect(final.output).not.toContain('https://example.com/authorize');
  });

  it.each(['new grant', 'existing grant'] as const)('reports cancellation during reconnect (%s)', async (grant) => {
    const controller = new AbortController();
    const tool = createMcpAuthTool({
      serverName: 'example',
      serverUrl: 'https://example.com/mcp',
      oauthService: fakeOAuthService(() => {
        if (grant === 'existing grant') throw new AlreadyAuthorizedError('example');
        return {
          waitId: 'auth-wait',
          authorizationUrl: new URL('https://example.com/authorize'),
          complete: async () => undefined,
          cancel: async () => undefined,
        };
      }),
      reconnect: async (signal) => {
        controller.abort();
        signal?.throwIfAborted();
      },
    });
    const result = runNativeTool(tool, { turnId: 0, toolCallId: 'tc', args: {}, signal: controller.signal });
    await expect(result).resolves.toMatchObject({ isError: true, note: 'mcp.oauth.cancelled' });
  });

  it('returns isError when reconnect after success fails', async () => {
    const oauthService = fakeOAuthService(async () => ({
      waitId: 'auth-wait',
      authorizationUrl: new URL('https://example.com/authorize?state=abc'),
      complete: async () => undefined,
      cancel: async () => undefined,
    }));
    const { result } = runTool({
      oauthService,
      reconnect: async () => {
        throw new Error('reconnect failed');
      },
    });
    const final = await result;
    expect(final.isError).toBe(true);
    expect(final.output).toMatch(/reconnect failed/);
    expect(final.note).toBe('mcp.oauth.reconnect_failed');
  });
});
