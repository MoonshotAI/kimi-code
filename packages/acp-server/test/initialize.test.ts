import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';

import { ndJsonStream } from '@agentclientprotocol/sdk';
import { IBootstrapService } from '@moonshot-ai/agent-core-v2';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, vi } from 'vitest';

import { runAcpServerWithStream } from '../src/start';
import { CURRENT_VERSION, MIN_PROTOCOL_VERSION, negotiateVersion } from '../src/version';

interface JsonRpcMessage {
  readonly jsonrpc?: string;
  readonly id?: number | string;
  readonly method?: string;
  readonly result?: unknown;
  readonly error?: unknown;
}

async function readOneMessage(readable: Readable): Promise<JsonRpcMessage> {
  let buf = '';
  for await (const chunk of readable) {
    buf += (chunk as Buffer).toString('utf8');
    const idx = buf.indexOf('\n');
    if (idx >= 0) {
      return JSON.parse(buf.slice(0, idx)) as JsonRpcMessage;
    }
  }
  throw new Error('stream closed before a full JSON-RPC message was received');
}

describe('negotiateVersion', () => {
  it('returns CURRENT_VERSION when the client version is below MIN_PROTOCOL_VERSION', () => {
    const result = negotiateVersion(0);
    expect(result).toBe(CURRENT_VERSION);
    expect(result.protocolVersion).toBe(1);
  });

  it('returns the matching spec when the client requests the current version', () => {
    const result = negotiateVersion(1);
    expect(result).toBe(CURRENT_VERSION);
    expect(result.protocolVersion).toBe(1);
    expect(result.specTag).toBe('v0.10.x');
    expect(result.sdkVersion).toBe('0.23.0');
  });

  it('returns the highest supported version when the client advertises a newer one', () => {
    const result = negotiateVersion(99);
    expect(result).toBe(CURRENT_VERSION);
    expect(result.protocolVersion).toBe(1);
  });

  it('exposes MIN_PROTOCOL_VERSION = 1', () => {
    expect(MIN_PROTOCOL_VERSION).toBe(1);
  });
});

describe('acp-server initialize handshake', () => {
  it('boots agent-core-v2 and answers the ACP initialize request', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'acp-server-init-'));
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    try {
      const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
      const server = await runAcpServerWithStream(stream, { homeDir });

      const request = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: 1, clientCapabilities: {} },
      };
      toAgent.write(`${JSON.stringify(request)}\n`);

      const response = await readOneMessage(toClient);
      expect(response.id).toBe(1);
      expect(response.error).toBeUndefined();
      expect(response.result).toMatchObject({
        agentCapabilities: {
          loadSession: true,
          auth: { logout: {} },
          mcpCapabilities: { http: true, sse: true },
          sessionCapabilities: {
            additionalDirectories: {},
            delete: {},
            fork: {},
          },
        },
      });

      await server.close();
      toAgent.end();
      toClient.end();
    } finally {
      await removeDirectory(homeDir);
    }
  }, 30_000);

  it('answers an initialize request sent before startup completes', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'acp-server-early-init-'));
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    try {
      const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
      const serverPromise = runAcpServerWithStream(stream, { homeDir });
      toAgent.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: 1, clientCapabilities: {} },
        })}\n`,
      );

      const response = await readOneMessage(toClient);
      const server = await serverPromise;
      await server.close();
      toAgent.end();
      toClient.end();

      expect(response.id).toBe(1);
      expect(response.error).toBeUndefined();
      expect(response.result).toMatchObject({ protocolVersion: 1 });
    } finally {
      await removeDirectory(homeDir);
    }
  }, 30_000);

  it('negotiates down to the highest supported version when the client advertises a newer one', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'acp-server-neg-'));
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    try {
      const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
      const server = await runAcpServerWithStream(stream, { homeDir });

      toAgent.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: 99, clientCapabilities: {} },
        })}\n`,
      );

      const response = await readOneMessage(toClient);
      expect(response.error).toBeUndefined();
      expect((response.result as { protocolVersion?: number })?.protocolVersion).toBe(1);

      await server.close();
      toAgent.end();
      toClient.end();
    } finally {
      await removeDirectory(homeDir);
    }
  }, 30_000);

  it('advertises terminal-auth with forwarded env and the legacy _meta fallback', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'acp-server-auth-'));
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    try {
      const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
      const server = await runAcpServerWithStream(stream, {
        homeDir,
        terminalAuthEnv: { KIMI_CODE_HOME: '/tmp/sandbox' },
        terminalAuthLegacyCommand: '/opt/kimi/bin/kimi',
      });

      toAgent.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: 1, clientCapabilities: {} },
        })}\n`,
      );

      const response = await readOneMessage(toClient);
      const authMethods = (response.result as { authMethods?: unknown[] })?.authMethods;
      expect(Array.isArray(authMethods)).toBe(true);
      const method = authMethods?.[0] as {
        type: string;
        args: string[];
        env: Record<string, string>;
        _meta?: {
          'terminal-auth'?: {
            command: string;
            args: string[];
            env: Record<string, string>;
          };
        };
      };
      expect(method.type).toBe('terminal');
      expect(method.args).toEqual(['--login']);
      expect(method.env).toEqual({ KIMI_CODE_HOME: '/tmp/sandbox' });
      expect(method._meta?.['terminal-auth']).toMatchObject({
        command: '/opt/kimi/bin/kimi',
        args: ['login'],
        env: { KIMI_CODE_HOME: '/tmp/sandbox' },
      });

      await server.close();
      toAgent.end();
      toClient.end();
    } finally {
      await removeDirectory(homeDir);
    }
  }, 30_000);

  it('forwards ASCII device identity headers by default even with localized agentInfo', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'acp-server-headers-'));
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    try {
      const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
      const server = await runAcpServerWithStream(stream, {
        homeDir,
        agentInfo: { name: 'Кими Код', version: '2.4.1' },
      });

      const bootstrap = server.core.accessor.get(IBootstrapService);
      expect(bootstrap.clientIdentity.productName).toBe('kimi-code-acp');
      expect(bootstrap.clientIdentity.version).toBe('2.4.1');

      const headers = bootstrap.args.requestHeaders;
      expect(headers['X-Msh-Platform']).toBe('kimi_code_cli');
      expect(headers['X-Msh-Version']).toBe('2.4.1');
      expect(headers['X-Msh-Device-Id']).toBeDefined();
      expect(headers['User-Agent']).toBe('kimi-code-acp/2.4.1');

      await server.close();
      toAgent.end();
      toClient.end();
    } finally {
      await removeDirectory(homeDir);
    }
  }, 30_000);

  it('preserves custom hostIdentity and requestHeaders overrides', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'acp-server-custom-headers-'));
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    try {
      const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
      const server = await runAcpServerWithStream(stream, {
        homeDir,
        hostIdentity: {
          productName: 'custom-client',
          version: '1.0.0',
          platform: 'kimi_code_cli',
        },
        requestHeaders: {
          'X-Custom-Header': 'test-value',
        },
      });

      const bootstrap = server.core.accessor.get(IBootstrapService);
      expect(bootstrap.clientIdentity.productName).toBe('custom-client');
      expect(bootstrap.args.requestHeaders).toEqual({
        'X-Custom-Header': 'test-value',
      });

      await server.close();
      toAgent.end();
      toClient.end();
    } finally {
      await removeDirectory(homeDir);
    }
  }, 30_000);

  it('applies KIMI_CODE_ACP_LLM_TIMEOUT_MS and restores across throws and out-of-order closes', async () => {
    const homeDir1 = await mkdtemp(join(tmpdir(), 'acp-server-timeout-1-'));
    const homeDir2 = await mkdtemp(join(tmpdir(), 'acp-server-timeout-2-'));
    const homeDirFail = await mkdtemp(join(tmpdir(), 'acp-server-timeout-fail-'));
    const s1In = new PassThrough();
    const s1Out = new PassThrough();
    const s2In = new PassThrough();
    const s2Out = new PassThrough();
    const sFailIn = new PassThrough();
    const sFailOut = new PassThrough();

    vi.stubEnv('KIMI_CODE_LLM_HEADERS_TIMEOUT_MS', undefined);
    vi.stubEnv('KIMI_CODE_ACP_LLM_TIMEOUT_MS', '12345');

    try {
      await expect(
        runAcpServerWithStream(ndJsonStream(Writable.toWeb(sFailOut), Readable.toWeb(sFailIn)), {
          homeDir: homeDirFail,
          hostIdentity: {
            productName: '',
            version: '1.0.0',
            platform: 'kimi_code_cli',
          },
        }),
      ).rejects.toThrow();
      expect(process.env['KIMI_CODE_LLM_HEADERS_TIMEOUT_MS']).toBeUndefined();

      const server1 = await runAcpServerWithStream(
        ndJsonStream(Writable.toWeb(s1Out), Readable.toWeb(s1In)),
        { homeDir: homeDir1 },
      );
      expect(process.env['KIMI_CODE_LLM_HEADERS_TIMEOUT_MS']).toBe('12345');

      vi.stubEnv('KIMI_CODE_ACP_LLM_TIMEOUT_MS', '67890');
      const server2 = await runAcpServerWithStream(
        ndJsonStream(Writable.toWeb(s2Out), Readable.toWeb(s2In)),
        { homeDir: homeDir2 },
      );
      expect(process.env['KIMI_CODE_LLM_HEADERS_TIMEOUT_MS']).toBe('67890');

      await server1.close();
      expect(process.env['KIMI_CODE_LLM_HEADERS_TIMEOUT_MS']).toBe('67890');

      await server2.close();
      expect(process.env['KIMI_CODE_LLM_HEADERS_TIMEOUT_MS']).toBeUndefined();

      s1In.end();
      s1Out.end();
      s2In.end();
      s2Out.end();
      sFailIn.end();
      sFailOut.end();
    } finally {
      await Promise.all([
        removeDirectory(homeDir1),
        removeDirectory(homeDir2),
        removeDirectory(homeDirFail),
      ]);
    }
  }, 30_000);
});
