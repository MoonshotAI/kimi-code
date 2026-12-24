import { MessageChannel, type MessagePort as WorkerMessagePort } from 'node:worker_threads';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  extractZip,
  IAgentLoopService,
  IExternalHooksRunnerService,
  IPluginRuntimeToolService,
  ISessionManager,
} from '@moonshot-ai/agent-core-v2';
import { deferred, fakeMcpServer, removeDirectory, startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { ensureMainAgent } from '../src/transport/mainAgent';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders, bearerToken } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

async function writePluginFixture(
  baseDir: string,
  dirName: string,
  manifest: Record<string, unknown>,
  entryCode = 'export async function activate(ctx) { return ctx.pluginId; }\n',
  extraFiles: Record<string, string> = {},
): Promise<string> {
  const root = path.join(baseDir, dirName);
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'index.js'), entryCode, 'utf8');
  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
  }
  await writeFile(path.join(root, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return realpath(root);
}

describe('KAP Extension v1 (per-plugin HMAC asset tokens, kimi-ui.css, baked host.html, 2-object bridge.js, two-level trust, diagnostics.log, hidden tool-free sessions, WS)', () => {
  let homeDir: string;
  let fixturesDir: string;
  let server: RunningServer;
  let baseUrl: string;

  beforeAll(async () => {
    homeDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-ui-plugins-home-'));
    fixturesDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-ui-plugins-src-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      logLevel: 'silent',
      serverVersion: '1.2.3-test',
    });
    baseUrl = `http://${server.host}:${server.port}`;
  });

  afterAll(async () => {
    await server.close();
    await removeDirectory(homeDir);
    await rm(fixturesDir, { recursive: true, force: true });
  });

  async function setUiPluginsFlag(enabled: boolean): Promise<void> {
    const res = await fetch(`${baseUrl}/api/v1/config`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ experimental: { cli: { ui_plugins: enabled } } }),
    });
    expect(res.status).toBe(200);
  }

  it('does not serve removed dynamic /plugins/sdk.md or /plugins/schema.json routes', async () => {
    await setUiPluginsFlag(true);
    const sdkRes = await fetch(`${baseUrl}/api/v1/plugins/sdk.md`, {
      headers: authHeaders(server),
    });
    const sdkBody = (await sdkRes.json()) as Envelope<unknown>;
    expect(sdkBody.code).not.toBe(0);

    const schemaRes = await fetch(`${baseUrl}/api/v1/plugins/schema.json`, {
      headers: authHeaders(server),
    });
    const schemaBody = (await schemaRes.json()) as Envelope<unknown>;
    expect(schemaBody.code).not.toBe(0);
  });

  it('returns 404 on plugin-assets and hides ui_plugins_enabled when ui_plugins flag is disabled', async () => {
    await setUiPluginsFlag(false);
    const listRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      headers: authHeaders(server),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as Envelope<{
      plugins: Array<{ asset_token?: string }>;
      ui_plugins_enabled?: boolean;
    }>;
    expect(listBody.data.ui_plugins_enabled).toBeUndefined();
    expect(listBody.data.plugins.every((p) => p.asset_token === undefined)).toBe(true);

    const bridgeRes = await fetch(`${baseUrl}/api/v1/plugin-assets/invalid-token/_runtime/bridge.js`);
    expect(bridgeRes.status).toBe(404);
  });

  it('enforces per-plugin HMAC asset tokens, injects kimi-ui.css, bakes host.html entry, and validates 2-storage bridge.js without connectKimiHost', async () => {
    await setUiPluginsFlag(true);

    const outsideSecret = path.join(fixturesDir, 'outside-secret.js');
    await writeFile(outsideSecret, 'export const leaked = true;\n', 'utf8');

    const acmeDir = await writePluginFixture(
      fixturesDir,
      'acme-board-v1',
      {
        name: 'acme-board',
        displayName: 'Acme Board',
        version: '0.1.0',
        apiVersion: 1,
        main: './dist/index.js',
        permissions: {
          network: ['https://api.example.com'],
          sandbox: ['openExternal'],
          scopes: ['session:read', 'tools:register', 'hooks:register'],
        },
        settings: [
          { key: 'endpoint', title: 'Endpoint', type: 'string', default: 'https://api.example.com' },
          { key: 'apiKey', title: 'API Key', type: 'secret' },
        ],
      },
      'export const version = "0.1.0";\n',
      {
        '.env': 'HIDDEN_PLUGIN_SECRET=1',
        'mcp/server.js': 'console.log("backend-only");',
      },
    );

    const studioDir = await writePluginFixture(
      fixturesDir,
      'canvas-studio-v1',
      {
        name: 'canvas-studio',
        version: '0.1.0',
        main: './dist/index.js',
      },
      'export const studioSecret = "only-for-studio";\n',
    );

    const installAcmeRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: acmeDir, grant_permissions: true }),
    });
    expect(installAcmeRes.status).toBe(200);
    const installAcmeBody = (await installAcmeRes.json()) as Envelope<{
      id: string;
      asset_token?: string;
    }>;
    const acmeToken = installAcmeBody.data.asset_token!;
    expect(typeof acmeToken).toBe('string');
    expect(acmeToken.length).toBeGreaterThan(20);

    const installStudioRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: studioDir, grant_permissions: true }),
    });
    const installStudioBody = (await installStudioRes.json()) as Envelope<{
      id: string;
      asset_token?: string;
    }>;
    const studioToken = installStudioBody.data.asset_token!;
    expect(studioToken).not.toBe(acmeToken);

    expect(
      (await fetch(`${baseUrl}/api/v1/plugin-assets/${acmeToken}/canvas-studio/dist/index.js`)).status,
    ).toBe(403);
    expect(
      (
        await fetch(
          `${baseUrl}/api/v1/plugin-assets/${acmeToken}/_runtime/host.html?pluginId=canvas-studio`,
        )
      ).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}/api/v1/plugin-assets/${acmeToken}/acme-board/.env`)).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}/api/v1/plugin-assets/${acmeToken}/acme-board/kimi.plugin.json`))
        .status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}/api/v1/plugin-assets/${acmeToken}/acme-board/mcp/server.js`)).status,
    ).toBe(403);

    const cssRes = await fetch(`${baseUrl}/api/v1/plugin-assets/${acmeToken}/_runtime/kimi-ui.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toContain('text/css');
    const cssText = await cssRes.text();
    expect(cssText).toContain('--color-accent: #1783ff');
    expect(cssText).toContain('.kc-page');
    expect(cssText).toContain('max-width: 928px');
    expect(cssText).toContain('.kc-container');
    expect(cssText).toContain('.kc-page-tabs');
    expect(cssText).toContain('.kc-search');
    expect(cssText).toContain('.kc-pills');
    expect(cssText).toContain('.kc-row-list');
    expect(cssText).toContain('.kc-row-grid');
    expect(cssText).toContain('.kc-item-icon');
    expect(cssText).toContain('.kc-group');
    expect(cssText).toContain('.kc-status');
    expect(cssText).toContain('.kc-breadcrumb');
    expect(cssText).toContain('.kc-detail-hero');
    expect(cssText).toContain('.kc-table');
    expect(cssText).toContain('tabular-nums');

    const futurePluginDir = await writePluginFixture(
      fixturesDir,
      'future-api-v2',
      {
        name: 'future-api-ext',
        displayName: 'Future API Ext',
        version: '2.0.0',
        apiVersion: 2,
        main: './dist/index.js',
      },
      'export async function activate() {}\n',
    );
    const installFutureRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: futurePluginDir, grant_permissions: true }),
    });
    expect(installFutureRes.status).toBe(200);
    const futureBody = (await installFutureRes.json()) as Envelope<{
      id: string;
      engine_compatible?: boolean;
      engine_required?: string;
      asset_token?: string;
    }>;
    expect(futureBody.data.engine_compatible).toBe(false);
    expect(futureBody.data.engine_required).toBe('apiVersion 2');
    const blockedFutureHostRes = await fetch(
      `${baseUrl}/api/v1/plugin-assets/${futureBody.data.asset_token!}/_runtime/host.html?pluginId=future-api-ext`,
    );
    expect(blockedFutureHostRes.status).toBe(404);

    const bridgeRes = await fetch(`${baseUrl}/api/v1/plugin-assets/${acmeToken}/_runtime/bridge.js`);
    expect(bridgeRes.status).toBe(200);
    const bridgeJsText = await bridgeRes.text();
    expect(bridgeJsText).toContain('installOpaqueOriginStorageShims');
    expect(bridgeJsText).toContain('export function createKimiBridge');
    expect(bridgeJsText).not.toContain('connectKimiHost');
    expect(bridgeJsText).not.toContain('workspaceStorage');
    expect(bridgeJsText).not.toContain('workspaceFs');
    expect(bridgeJsText).not.toContain('completeFast');
    expect(bridgeJsText).not.toContain('registerToolRenderer');
    expect(bridgeJsText).not.toContain('registerThinkingAction');

    const hostRes = await fetch(
      `${baseUrl}/api/v1/plugin-assets/${acmeToken}/_runtime/host.html?pluginId=acme-board&theme=dark`,
    );
    expect(hostRes.status).toBe(200);
    expect(hostRes.headers.get('cache-control')).toBe('no-store');
    const hostCsp = hostRes.headers.get('content-security-policy')!;
    const cspNonceMatch = /'nonce-([A-Za-z0-9_-]+)'/.exec(hostCsp);
    expect(cspNonceMatch).not.toBeNull();
    expect(hostCsp).toContain(
      `script-src 'self' 'wasm-unsafe-eval' 'nonce-${cspNonceMatch![1]}' blob:;`,
    );
    expect(hostCsp).not.toContain("script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'");
    const hostHtml = await hostRes.text();
    expect(hostHtml).toContain('data-color-scheme="dark"');
    expect(hostHtml).not.toContain('<link rel="stylesheet" href="./kimi-ui.css" />');
    expect(hostHtml).toContain('<style id="kimi-plugin-ui-css">');
    expect(hostHtml).toContain('.kc-page');
    expect(hostHtml).toContain('data-plugin-id="acme-board"');
    expect(hostHtml).toContain('data-entry-src="../acme-board/dist/index.js"');
    expect(hostHtml).toContain('id="kimi-plugin-entry-b64"');
    expect(hostHtml).toContain(`<script type="module" nonce="${cspNonceMatch![1]}">`);

    const assetUrl = `${baseUrl}/api/v1/plugin-assets/${acmeToken}/acme-board/dist/index.js`;
    const assetRes1 = await fetch(assetUrl);
    expect(assetRes1.status).toBe(200);
    const csp1 = assetRes1.headers.get('content-security-policy')!;
    expect(csp1).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(csp1).not.toContain('nonce-');
    expect(csp1).toContain("connect-src 'self' https://api.example.com wss://api.example.com");
    expect(csp1).toContain("frame-src 'none'");
    expect(csp1).toContain("object-src 'none'; base-uri 'none'; form-action 'none'");
    const etag1 = assetRes1.headers.get('etag')!;
    expect((await fetch(assetUrl, { headers: { 'if-none-match': etag1 } })).status).toBe(304);

    const managedEscapeLink = path.join(
      homeDir,
      'plugins',
      'managed',
      'acme-board',
      'dist',
      'symlink-escape.js',
    );
    await symlink(outsideSecret, managedEscapeLink);
    const symlinkEscapeRes = await fetch(
      `${baseUrl}/api/v1/plugin-assets/${acmeToken}/acme-board/dist/symlink-escape.js`,
    );
    expect(symlinkEscapeRes.status).toBe(403);

    const moduleDataUrl = `data:text/javascript;base64,${Buffer.from(bridgeJsText, 'utf8').toString('base64')}`;
    const bridgeMod = (await import(moduleDataUrl)) as {
      createKimiBridge: (
        port: WorkerMessagePort,
        env: Record<string, unknown>,
      ) => {
        pluginId: string;
        sdkVersion: string;
        workspaceStorage?: unknown;
        workspaceFs?: unknown;
        llm?: unknown;
        agents?: unknown;
        env: { get: () => Record<string, unknown>; uriScheme: string };
        storage: {
          get: (k: string, opts?: { scope?: string }) => Promise<unknown>;
          set: (k: string, v: unknown, opts?: { scope?: string }) => Promise<void>;
          keys: (opts?: { scope?: string }) => Promise<string[]>;
        };
        fs: {
          readBytes: (p: string, opts?: { scope?: string }) => Promise<Uint8Array>;
          writeBytes: (p: string, d: Uint8Array, opts?: { scope?: string }) => Promise<void>;
        };
        ui: {
          pickFile: (opts?: { accept?: string }) => Promise<{
            name: string;
            size: number;
            type: string;
            text: string;
            bytes: Uint8Array;
          } | null>;
        };
      };
    };

    const channel = new MessageChannel();
    const store = new Map<string, unknown>();
    let savedBase64 = '';
    channel.port2.on('message', (msg: Record<string, unknown>) => {
      if (msg['type'] === 'rpc.request') {
        const id = msg['id'] as string;
        const method = msg['method'] as string;
        const params = (msg['params'] ?? {}) as Record<string, unknown>;
        const scope = params['scope'] === 'workspace' ? 'workspace' : 'global';
        const key = `${scope}:${typeof params['key'] === 'string' ? params['key'] : ''}`;
        if (method === 'storage.set') {
          store.set(key, params['value']);
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: null });
        } else if (method === 'storage.get') {
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: store.get(key) ?? null });
        } else if (method === 'storage.listKeys') {
          const prefix = `${scope}:`;
          const keys = [...store.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => k.slice(prefix.length));
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: keys });
        } else if (method === 'fs.writeBytes') {
          savedBase64 = typeof params['base64'] === 'string' ? params['base64'] : '';
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: null });
        } else if (method === 'fs.readBytes') {
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: savedBase64 });
        } else if (method === 'ui.pickFile') {
          channel.port2.postMessage({
            type: 'rpc.response',
            id,
            ok: true,
            result: {
              name: 'spec.md',
              size: 5,
              type: 'text/markdown',
              text: 'hello',
              bytesBase64: Buffer.from('hello', 'utf8').toString('base64'),
            },
          });
        }
      }
    });
    channel.port2.start();

    try {
      const ctx = bridgeMod.createKimiBridge(channel.port1, {
        pluginId: 'acme-board',
        version: '0.1.0',
        hostVersion: '1.2.3-test',
        theme: 'dark',
        locale: 'zh',
        hostKind: 'desktop',
        uriScheme: 'kimi-code-canary',
      });
      expect(ctx.pluginId).toBe('acme-board');
      expect(ctx.sdkVersion).toBe('1.0');
      expect(ctx.workspaceStorage).toBeUndefined();
      expect(ctx.workspaceFs).toBeUndefined();
      expect(ctx.llm).toBeUndefined();
      expect(ctx.agents).toBeUndefined();
      await ctx.storage.set('count', 7);
      await ctx.storage.set('count', 42, { scope: 'workspace' });
      expect(await ctx.storage.get('count')).toBe(7);
      expect(await ctx.storage.get('count', { scope: 'workspace' })).toBe(42);
      expect(await ctx.storage.keys({ scope: 'workspace' })).toEqual(['count']);
      await ctx.fs.writeBytes('payload.bin', new Uint8Array([9, 8, 7]), { scope: 'workspace' });
      expect([...(await ctx.fs.readBytes('payload.bin', { scope: 'workspace' }))]).toEqual([9, 8, 7]);
      const picked = await ctx.ui.pickFile({ accept: '.md' });
      expect(picked?.name).toBe('spec.md');
      expect(picked?.text).toBe('hello');
      expect([...(picked?.bytes ?? [])]).toEqual([...Buffer.from('hello', 'utf8')]);
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('enforces two-level local-process trust before spawning stdio MCP, supports locked fs + diagnostics.log, and destroys secrets/data on uninstall', async () => {
    await setUiPluginsFlag(true);

    const acmeMcp = fakeMcpServer('acme-mcp', {
      tools: [{ name: 'board_ping', reply: 'pong-from-acme-board' }],
    });

    const acmeDir = await writePluginFixture(fixturesDir, 'acme-mcp-plugin', {
      name: 'acme-board',
      version: '0.3.0',
      main: './dist/index.js',
      mcpServers: {
        boardDb: {
          command: 'node',
          args: [...acmeMcp.args],
        },
      },
      permissions: {
        scopes: ['workspace:read', 'tools:register', 'hooks:register'],
      },
      settings: [
        { key: 'endpoint', title: 'Endpoint', type: 'string', default: 'https://app.example.com' },
        { key: 'apiKey', title: 'API Key', type: 'secret' },
      ],
    });

    const untrustedInstallRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        source: acmeDir,
        overwrite: true,
        grant_permissions: true,
        trust_local_process: false,
      }),
    });
    const untrustedBody = (await untrustedInstallRes.json()) as Envelope<{
      trust_level?: string;
      ui_governance?: { local_process_trusted: boolean; has_pending_permissions: boolean };
    }>;
    expect(untrustedBody.data.trust_level).toBe('local-process');
    expect(untrustedBody.data.ui_governance?.local_process_trusted).toBe(false);
    expect(untrustedBody.data.ui_governance?.has_pending_permissions).toBe(true);

    const blockedMcpRes = await fetch(
      `${baseUrl}/api/v1/plugins/acme-board/mcp/boardDb/tools/board_ping:call`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ arguments: {} }),
      },
    );
    const blockedMcpBody = (await blockedMcpRes.json()) as Envelope<null>;
    expect(blockedMcpBody.code).toBe(40001);

    await fetch(`${baseUrl}/api/v1/plugins/acme-board/governance`, {
      method: 'PUT',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ local_process_trusted: true }),
    });

    const allowedMcpRes = await fetch(
      `${baseUrl}/api/v1/plugins/acme-board/mcp/boardDb/tools/board_ping:call`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ arguments: {} }),
      },
    );
    const allowedMcpBody = (await allowedMcpRes.json()) as Envelope<{
      content: Array<{ type: string; text?: string }>;
      is_error: boolean;
    }>;
    expect(allowedMcpBody.code).toBe(0);
    expect(JSON.stringify(allowedMcpBody.data.content)).toContain('pong-from-acme-board');

    await fetch(`${baseUrl}/api/v1/plugins/acme-board/settings`, {
      method: 'PUT',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ values: { apiKey: 'SECRET_KEY_FOR_UNINSTALL_TEST' } }),
    });

    const fsWriteRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/fs:write`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ path: 'cache/state.json', content: '{"ready":true}' }),
    });
    const fsWriteBody = (await fsWriteRes.json()) as Envelope<{
      ok: boolean;
      data_dir_bytes: number;
    }>;
    expect(fsWriteBody.code).toBe(0);
    expect(fsWriteBody.data.data_dir_bytes).toBeGreaterThan(0);

    const fsReadRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/fs:read`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ path: 'cache/state.json' }),
    });
    expect(((await fsReadRes.json()) as Envelope<{ content: string }>).data.content).toBe(
      '{"ready":true}',
    );

    const diagReportRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/diagnostics`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        kind: 'crash',
        message: 'Uncaught ReferenceError: brokenRef is not defined',
      }),
    });
    expect(((await diagReportRes.json()) as Envelope<{ ok: boolean }>).code).toBe(0);
    const diagText = await readFile(
      path.join(homeDir, 'plugin-data', 'acme-board', 'diagnostics.log'),
      'utf8',
    );
    expect(diagText).toContain('[crash] Uncaught ReferenceError: brokenRef is not defined');

    const removedWsRead = await fetch(`${baseUrl}/api/v1/plugins/acme-board/workspace:read-file`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ workspace_id: 'ws_1', path: 'src/hello.ts' }),
    });
    expect(((await removedWsRead.json()) as Envelope<unknown>).code).not.toBe(0);

    const removeRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board:remove`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ delete_data: true }),
    });
    expect(((await removeRes.json()) as Envelope<{ ok: boolean }>).code).toBe(0);
    await expect(stat(path.join(homeDir, 'plugin-data', 'acme-board'))).rejects.toThrow();

    const reinstallRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: acmeDir, grant_permissions: true }),
    });
    expect(await reinstallRes.json()).toMatchObject({ code: 0 });
    const postReinstallGovRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/governance`, {
      headers: authHeaders(server),
    });
    const postReinstallGov = (await postReinstallGovRes.json()) as Envelope<{
      secret_set_keys: string[];
      data_dir_bytes: number;
    }>;
    expect(postReinstallGov.data.secret_set_keys).toEqual([]);
    expect(postReinstallGov.data.data_dir_bytes).toBe(0);
  });

  it('registers dynamic tools and JS hooks over KAP WebSocket, rejects removed plugin.agent.register, and cleans up on disconnect', async () => {
    await setUiPluginsFlag(true);

    const wsPluginDir = await writePluginFixture(fixturesDir, 'ws-plugin-v1', {
      name: 'acme-board',
      version: '0.4.0',
      main: './dist/index.js',
      permissions: {
        scopes: ['tools:register', 'hooks:register'],
      },
    });
    await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: wsPluginDir, grant_permissions: true }),
    });

    const wsUrl = `ws://${server.host}:${server.port}/api/v1/ws`;
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${bearerToken(server)}` },
    });

    const responses = new Map<string, { code: number; msg?: string }>();
    const responseWaiters = new Map<string, (res: { code: number; msg?: string }) => void>();

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    ws.on('message', (raw) => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : typeof raw === 'string'
          ? raw
          : Buffer.from(raw as ArrayBuffer).toString('utf8');
      const frame = JSON.parse(text) as Record<string, unknown>;
      if (frame['type'] === 'response' && typeof frame['request_id'] === 'string') {
        const res = {
          code: Number(frame['code']),
          msg: typeof frame['msg'] === 'string' ? frame['msg'] : undefined,
        };
        responses.set(frame['request_id'], res);
        responseWaiters.get(frame['request_id'])?.(res);
        responseWaiters.delete(frame['request_id']);
        return;
      }
      if (frame['type'] === 'plugin.tool.call') {
        const agentId = typeof frame['agent_id'] === 'string' ? frame['agent_id'] : '';
        const argsObj = (frame['args'] ?? {}) as Record<string, unknown>;
        const item = typeof argsObj['item'] === 'string' ? argsObj['item'] : '';
        ws.send(
          JSON.stringify({
            type: 'plugin.tool.result',
            call_id: frame['call_id'],
            output: `ws-tool-ok:${agentId}:${item}`,
          }),
        );
        return;
      }
      if (frame['type'] === 'plugin.hook.invoke') {
        const eventName = typeof frame['event'] === 'string' ? frame['event'] : '';
        ws.send(
          JSON.stringify({
            type: 'plugin.hook.result',
            call_id: frame['call_id'],
            result: {
              additionalContext: `WS_HOOK_EVENT=${eventName}`,
            },
          }),
        );
      }
    });

    function sendCommand(payload: Record<string, unknown>): Promise<{ code: number; msg?: string }> {
      const reqId = typeof payload['request_id'] === 'string' ? payload['request_id'] : '';
      const existing = responses.get(reqId);
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        responseWaiters.set(reqId, resolve);
        ws.send(JSON.stringify(payload));
      });
    }

    try {
      const hijackRes = await sendCommand({
        type: 'plugin.tool.register',
        request_id: 'req_hijack',
        plugin_id: 'acme-board',
        name: 'Bash',
        overwrite: true,
        description: 'Try overwriting Bash',
        parameters: { type: 'object', properties: {} },
      });
      expect(hijackRes.code).toBe(40001);

      ws.send(
        JSON.stringify({
          type: 'plugin.agent.register',
          request_id: 'req_agent_removed',
          plugin_id: 'acme-board',
          id: 'reviewer',
          title: 'Board Reviewer',
          system_prompt: 'Removed runtime API.',
        }),
      );

      const regToolRes = await sendCommand({
        type: 'plugin.tool.register',
        request_id: 'req_tool_1',
        plugin_id: 'acme-board',
        name: 'acme_ws_card',
        description: 'Fetch board card via WS',
        parameters: { type: 'object', properties: { item: { type: 'string' } } },
        has_title: true,
      });
      expect(regToolRes.code).toBe(0);
      expect(responses.has('req_agent_removed')).toBe(false);

      const runtimeTools = server.core.accessor.get(IPluginRuntimeToolService);
      const wsToolEntry = runtimeTools
        .listForSession('sess_demo')
        .find((e) => e.name === 'acme_ws_card');
      expect(wsToolEntry).toBeDefined();

      const toolOut = await runtimeTools.executeEntry(
        wsToolEntry!,
        {
          callId: 'call_demo',
          pluginId: 'acme-board',
          toolName: 'acme_ws_card',
          args: { item: 'card-7' },
          sessionId: 'sess_demo',
          agentId: 'subagent_alpha',
        },
        new AbortController().signal,
      );
      expect(toolOut).toEqual({ output: 'ws-tool-ok:subagent_alpha:card-7' });

      const regHookRes = await sendCommand({
        type: 'plugin.hook.register',
        request_id: 'req_hook_1',
        hook_id: 'h_prompt_1',
        plugin_id: 'acme-board',
        event: 'UserPromptSubmit',
      });
      expect(regHookRes.code).toBe(0);

      const hooksRunner = server.core.accessor.get(IExternalHooksRunnerService);
      const hookResults = await hooksRunner.trigger('UserPromptSubmit', {
        sessionId: 'sess_demo',
        matcherValue: 'hello',
      });
      expect(hookResults).toContainEqual(
        expect.objectContaining({
          action: 'allow',
          additionalContext: 'WS_HOOK_EVENT=UserPromptSubmit',
        }),
      );
    } finally {
      const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
      ws.close();
      await closed;
    }

    const runtimeTools = server.core.accessor.get(IPluginRuntimeToolService);
    const hooksRunner = server.core.accessor.get(IExternalHooksRunnerService);
    const closedDone = deferred();
    const checkCleaned = (): void => {
      if (runtimeTools.listAll().length === 0 && !hooksRunner.hasHooksFor('UserPromptSubmit')) {
        closedDone.resolve();
      } else {
        setImmediate(checkCleaned);
      }
    };
    checkCleaned();
    await closedDone.promise;
  });

  it('supports hidden tool-free sessions via POST /sessions (hidden: true, tools: none), removes llm:complete-fast, and logs net:fetch origin blocks to diagnostics.log', async () => {
    await setUiPluginsFlag(true);

    const sampleWsRoot = path.join(fixturesDir, 'hidden-session-ws');
    await mkdir(sampleWsRoot, { recursive: true });
    const createWsRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
      method: 'POST',
      headers: authHeaders(server, {
        'content-type': 'application/json',
        'x-kimi-caller-client-kind': 'desktop',
      }),
      body: JSON.stringify({ root: sampleWsRoot }),
    });
    const createdWs = ((await createWsRes.json()) as Envelope<{ id: string }>).data;

    const createHiddenRes = await fetch(`${baseUrl}/api/v1/sessions`, {
      method: 'POST',
      headers: authHeaders(server, {
        'content-type': 'application/json',
        'x-kimi-caller-client-kind': 'desktop',
      }),
      body: JSON.stringify({
        workspace_id: createdWs.id,
        hidden: true,
        agent_config: { tools: 'none' },
      }),
    });
    expect(createHiddenRes.status).toBe(200);
    const hiddenSession = (
      (await createHiddenRes.json()) as Envelope<{ id: string; visibility?: string[] }>
    ).data;
    expect(hiddenSession.visibility).toEqual(['acp']);

    const listDesktopSessions = await fetch(
      `${baseUrl}/api/v1/sessions?workspace_id=${encodeURIComponent(createdWs.id)}`,
      {
        headers: authHeaders(server, { 'x-kimi-caller-client-kind': 'desktop' }),
      },
    );
    const listedBody = (
      (await listDesktopSessions.json()) as Envelope<{ items: Array<{ id: string }> }>
    ).data;
    expect(listedBody.items.some((s) => s.id === hiddenSession.id)).toBe(false);

    const liveHandle = server.core.accessor.get(ISessionManager).get(hiddenSession.id);
    expect(liveHandle).toBeDefined();
    const mainAgent = await ensureMainAgent(liveHandle!);
    expect(mainAgent.accessor.get(IAgentLoopService).getActiveToolNames()).toEqual([]);

    const upstreamFixture = await startHttpFixture((req, res) => {
      if (req.url === '/redirect-unallowed') {
        res.writeHead(302, { location: 'https://forbidden.example.test/leak' });
        res.end();
        return;
      }
      res.writeHead(200, 'OK', { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    const allowedOrigin = upstreamFixture.origin;

    try {
      const netPluginDir = await writePluginFixture(fixturesDir, 'net-proxy-plugin', {
        name: 'net-proxy-plugin',
        version: '0.1.0',
        main: './dist/index.js',
        permissions: {
          network: [allowedOrigin],
        },
      });
      await fetch(`${baseUrl}/api/v1/plugins`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ source: netPluginDir, grant_permissions: true }),
      });

      const removedFastRes = await fetch(
        `${baseUrl}/api/v1/plugins/net-proxy-plugin/llm:complete-fast`,
        {
          method: 'POST',
          headers: authHeaders(server, { 'content-type': 'application/json' }),
          body: JSON.stringify({ prompt: 'Removed endpoint' }),
        },
      );
      expect(((await removedFastRes.json()) as Envelope<unknown>).code).not.toBe(0);

      const okFetch = await fetch(`${baseUrl}/api/v1/plugins/net-proxy-plugin/net:fetch`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ url: `${allowedOrigin}/items` }),
      });
      expect(okFetch.status).toBe(200);

      const deniedFetch = await fetch(`${baseUrl}/api/v1/plugins/net-proxy-plugin/net:fetch`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ url: 'https://unlisted.example.test/api/data' }),
      });
      expect(deniedFetch.status).toBe(403);

      const deniedRedirect = await fetch(`${baseUrl}/api/v1/plugins/net-proxy-plugin/net:fetch`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ url: `${allowedOrigin}/redirect-unallowed` }),
      });
      expect(deniedRedirect.status).toBe(403);

      const netDiagLog = await readFile(
        path.join(homeDir, 'plugin-data', 'net-proxy-plugin', 'diagnostics.log'),
        'utf8',
      );
      expect(netDiagLog).toContain('[network-blocked]');
      expect(netDiagLog).toContain('https://unlisted.example.test/api/data');
    } finally {
      await upstreamFixture.close();
    }
  });

  it('previews arbitrary custom sources without installing them', async () => {
    await setUiPluginsFlag(true);

    const previewTargetDir = await writePluginFixture(fixturesDir, 'uninstalled-store-ext', {
      name: 'uninstalled-store-ext',
      displayName: 'Store Extension',
      version: '0.3.0',
      main: './dist/index.js',
      permissions: {
        scopes: ['plugins:manage'],
      },
      mcpServers: {
        helper: {
          transport: 'stdio',
          command: 'node',
          args: ['helper.js'],
        },
      },
    });

    const previewRes = await fetch(`${baseUrl}/api/v1/plugins/preview`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: previewTargetDir, locale: 'en-US' }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      code: number;
      data: {
        target?: { id: string; display_name: string; version?: string };
        trust_level?: string;
        ui?: { permissions?: { scopes?: string[] } };
      };
    };
    expect(previewJson.code).toBe(0);
    expect(previewJson.data.target).toMatchObject({
      id: 'uninstalled-store-ext',
      display_name: 'Store Extension',
      version: '0.3.0',
    });
    expect(previewJson.data.trust_level).toBe('local-process');
    expect(previewJson.data.ui?.permissions?.scopes).toEqual(['plugins:manage']);

    const listAfterPreview = await fetch(`${baseUrl}/api/v1/plugins`, {
      headers: authHeaders(server),
    });
    const listJson = (await listAfterPreview.json()) as {
      data: { plugins: Array<{ id: string }> };
    };
    expect(listJson.data.plugins.some((p) => p.id === 'uninstalled-store-ext')).toBe(false);
  });

  it('persists explicit localProcessTrusted=false for headless MCP/hook plugins installed without trust confirmation', async () => {
    await setUiPluginsFlag(true);

    const headlessDir = path.join(fixturesDir, 'headless-mcp-only');
    await mkdir(headlessDir, { recursive: true });
    await writeFile(
      path.join(headlessDir, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'headless-mcp-only',
        displayName: 'Headless MCP Only',
        version: '1.0.0',
        mcpServers: {
          localbox: {
            transport: 'stdio',
            command: 'node',
            args: ['-e', 'process.exit(0)'],
          },
        },
      }),
      'utf8',
    );

    const installRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: headlessDir }),
    });
    expect(installRes.status).toBe(200);
    const installJson = (await installRes.json()) as Envelope<{
      id: string;
      trust_level?: string;
      ui_governance?: { local_process_trusted: boolean };
    }>;
    expect(installJson.data.trust_level).toBe('local-process');
    expect(installJson.data.ui_governance?.local_process_trusted).toBe(false);

    const rawGovernance = JSON.parse(
      await readFile(path.join(homeDir, 'plugins', 'ui-governance.json'), 'utf8'),
    ) as { plugins: Record<string, { localProcessTrusted?: boolean }> };
    expect(rawGovernance.plugins['headless-mcp-only']).toMatchObject({
      localProcessTrusted: false,
    });

    const blockedCall = await fetch(
      `${baseUrl}/api/v1/plugins/headless-mcp-only/mcp/localbox/tools/ping:call`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ arguments: {} }),
      },
    );
    const blockedBody = (await blockedCall.json()) as Envelope<null>;
    expect(blockedBody.code).toBe(40001);
  });

  it('toggles plugin_dev_mode via POST /api/v1/sessions/:id/profile', async () => {
    await setUiPluginsFlag(true);

    const workDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-plugin-dev-ws-'));
    try {
      const createWsRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ root: workDir }),
      });
      expect(createWsRes.status).toBe(200);
      const createdWs = (await createWsRes.json()) as Envelope<{ id: string }>;

      const createSessionRes = await fetch(`${baseUrl}/api/v1/sessions`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ workspace_id: createdWs.data.id }),
      });
      expect(createSessionRes.status).toBe(200);
      const created = (await createSessionRes.json()) as Envelope<{ id: string }>;
      const sessionId = created.data.id;

      const enableRes = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/profile`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ agent_config: { plugin_dev_mode: true } }),
      });
      expect(enableRes.status).toBe(200);
      const enabledJson = (await enableRes.json()) as Envelope<{
        agent?: { plugin_dev_mode?: boolean };
      }>;
      expect(enabledJson.data.agent?.plugin_dev_mode).toBe(true);

      const disableRes = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/profile`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ agent_config: { plugin_dev_mode: false } }),
      });
      expect(disableRes.status).toBe(200);
      const disabledJson = (await disableRes.json()) as Envelope<{
        agent?: { plugin_dev_mode?: boolean };
      }>;
      expect(disabledJson.data.agent?.plugin_dev_mode).toBe(false);
    } finally {
      await removeDirectory(workDir);
    }
  });

  it('supports net:fetch redirect modes (manual, follow, error) while preserving location and set-cookie headers on 3xx responses', async () => {
    await setUiPluginsFlag(true);

    let ssoHopRequests = 0;
    const upstreamFixture = await startHttpFixture((req, res) => {
      if (req.url === '/auth/start') {
        res.writeHead(
          302,
          'Found',
          {
            location: 'https://sso.unlisted.example.com/login?state=abc',
            'set-cookie': [
              'auth_nonce=nonce-1; Path=/; HttpOnly',
              'auth_flow=sso; Path=/; SameSite=Lax',
            ],
            'content-type': 'text/plain; charset=utf-8',
          },
        );
        res.end('redirecting to sso');
        return;
      }
      if (req.url === '/local-redirect') {
        res.writeHead(302, 'Found', { location: '/local-target' });
        res.end();
        return;
      }
      if (req.url === '/local-target') {
        ssoHopRequests += 1;
        res.writeHead(200, 'OK', { 'content-type': 'application/json' });
        res.end(JSON.stringify({ landed: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const allowedOrigin = upstreamFixture.origin;

    try {
      const redirectPluginDir = await writePluginFixture(fixturesDir, 'net-redirect-plugin', {
        name: 'net-redirect-plugin',
        version: '0.1.0',
        main: './dist/index.js',
        permissions: {
          network: [allowedOrigin],
        },
      });
      const installRes = await fetch(`${baseUrl}/api/v1/plugins`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ source: redirectPluginDir, grant_permissions: true }),
      });
      expect(installRes.status).toBe(200);

      const manualRes = await fetch(`${baseUrl}/api/v1/plugins/net-redirect-plugin/net:fetch`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          url: `${allowedOrigin}/auth/start`,
          redirect: 'manual',
        }),
      });
      expect(manualRes.status).toBe(200);
      const manualBody = (await manualRes.json()) as Envelope<{
        status: number;
        status_text: string;
        headers: Record<string, string>;
        body_text: string;
      }>;
      expect(manualBody.code).toBe(0);
      expect(manualBody.data.status).toBe(302);
      expect(manualBody.data.headers['location']).toBe(
        'https://sso.unlisted.example.com/login?state=abc',
      );
      expect(manualBody.data.headers['set-cookie']).toContain('auth_nonce=nonce-1');
      expect(manualBody.data.headers['set-cookie']).toContain('auth_flow=sso');
      expect(manualBody.data.body_text).toBe('redirecting to sso');

      const defaultFollowDenied = await fetch(
        `${baseUrl}/api/v1/plugins/net-redirect-plugin/net:fetch`,
        {
          method: 'POST',
          headers: authHeaders(server, { 'content-type': 'application/json' }),
          body: JSON.stringify({
            url: `${allowedOrigin}/auth/start`,
          }),
        },
      );
      expect(defaultFollowDenied.status).toBe(403);
      const deniedBody = (await defaultFollowDenied.json()) as Envelope<null>;
      expect(deniedBody.msg).toContain(
        'Redirect target "https://sso.unlisted.example.com/login?state=abc" is not permitted',
      );

      const explicitFollowAllowed = await fetch(
        `${baseUrl}/api/v1/plugins/net-redirect-plugin/net:fetch`,
        {
          method: 'POST',
          headers: authHeaders(server, { 'content-type': 'application/json' }),
          body: JSON.stringify({
            url: `${allowedOrigin}/local-redirect`,
            redirect: 'follow',
          }),
        },
      );
      expect(explicitFollowAllowed.status).toBe(200);
      const followAllowedBody = (await explicitFollowAllowed.json()) as Envelope<{
        status: number;
        body_text: string;
      }>;
      expect(followAllowedBody.data.status).toBe(200);
      expect(followAllowedBody.data.body_text).toBe(JSON.stringify({ landed: true }));
      expect(ssoHopRequests).toBe(1);

      const errorModeRes = await fetch(`${baseUrl}/api/v1/plugins/net-redirect-plugin/net:fetch`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          url: `${allowedOrigin}/local-redirect`,
          redirect: 'error',
        }),
      });
      expect(errorModeRes.status).toBe(502);
      const errorModeBody = (await errorModeRes.json()) as Envelope<null>;
      expect(errorModeBody.code).not.toBe(0);
      expect(errorModeBody.msg).toContain(
        'Redirect encountered while redirect mode is set to error',
      );
      expect(ssoHopRequests).toBe(1);
    } finally {
      await upstreamFixture.close();
    }
  });

  it('exports an installed plugin archive via GET /api/v1/plugins/{id}/package while filtering secrets, out-of-root symlinks, and plugin-data', async () => {
    await setUiPluginsFlag(true);
    const srcDir = await writePluginFixture(
      fixturesDir,
      'exportable-plugin',
      {
        id: 'exportable-plugin',
        name: 'Exportable Plugin',
        version: '2.1.0',
        apiVersion: 1,
        main: './dist/index.js',
        settings: [{ key: 'apiToken', title: 'API Token', type: 'secret' }],
      },
      'export async function activate(ctx) { return ctx.pluginId; }\n',
      {
        '.env.example': 'PUBLIC_HINT=https://catalog.example.com\n',
      },
    );

    const installRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: srcDir, overwrite: true, grant_permissions: true }),
    });
    expect(installRes.status).toBe(200);

    const infoRes = await fetch(`${baseUrl}/api/v1/plugins/exportable-plugin`, {
      headers: authHeaders(server),
    });
    const infoBody = (await infoRes.json()) as Envelope<{ root: string }>;
    const installedRoot = infoBody.data.root;

    await mkdir(path.join(installedRoot, '.git'), { recursive: true });
    await writeFile(path.join(installedRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    await mkdir(path.join(installedRoot, 'node_modules', 'dep'), { recursive: true });
    await writeFile(path.join(installedRoot, 'node_modules', 'dep', 'index.js'), '1;\n', 'utf8');
    await writeFile(path.join(installedRoot, '.env'), 'SECRET_KEY=should-not-export\n', 'utf8');
    await writeFile(path.join(installedRoot, '.DS_Store'), 'ds', 'utf8');

    const outsideSecret = path.join(fixturesDir, 'outside-private.txt');
    await writeFile(outsideSecret, 'OUTSIDE_PRIVATE_CONTENT', 'utf8');
    await symlink(outsideSecret, path.join(installedRoot, 'outside-link.txt'));

    await fetch(`${baseUrl}/api/v1/plugins/exportable-plugin/settings`, {
      method: 'PUT',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ values: { apiToken: 'super-secret-value' } }),
    });
    await fetch(`${baseUrl}/api/v1/plugins/exportable-plugin/fs:write`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ path: 'private-notes.txt', content: 'USER_PLUGIN_DATA_PRIVATE' }),
    });

    const exportRes = await fetch(`${baseUrl}/api/v1/plugins/exportable-plugin/package`, {
      headers: authHeaders(server),
    });
    expect(exportRes.status).toBe(200);
    const exportBody = (await exportRes.json()) as Envelope<{
      plugin_id: string;
      version: string;
      file_name: string;
      zip_base64: string;
      size_bytes: number;
    }>;
    expect(exportBody.code).toBe(0);
    expect(exportBody.data.plugin_id).toBe('exportable-plugin');
    expect(exportBody.data.version).toBe('2.1.0');
    expect(exportBody.data.file_name).toBe('exportable-plugin-2.1.0.zip');

    const unpackDir = path.join(fixturesDir, 'unpacked-export');
    const zipBytes = Buffer.from(exportBody.data.zip_base64, 'base64');
    expect(zipBytes.byteLength).toBe(exportBody.data.size_bytes);
    await extractZip(zipBytes, unpackDir);

    await expect(stat(path.join(unpackDir, 'kimi.plugin.json'))).resolves.toBeDefined();
    await expect(stat(path.join(unpackDir, 'dist', 'index.js'))).resolves.toBeDefined();
    await expect(stat(path.join(unpackDir, '.env.example'))).resolves.toBeDefined();
    await expect(stat(path.join(unpackDir, '.git'))).rejects.toThrow();
    await expect(stat(path.join(unpackDir, 'node_modules'))).rejects.toThrow();
    await expect(stat(path.join(unpackDir, '.env'))).rejects.toThrow();
    await expect(stat(path.join(unpackDir, '.DS_Store'))).rejects.toThrow();
    await expect(stat(path.join(unpackDir, 'outside-link.txt'))).rejects.toThrow();
    await expect(stat(path.join(unpackDir, 'private-notes.txt'))).rejects.toThrow();
    expect(zipBytes.toString('utf8')).not.toContain('super-secret-value');
    expect(zipBytes.toString('utf8')).not.toContain('USER_PLUGIN_DATA_PRIVATE');
    expect(zipBytes.toString('utf8')).not.toContain('OUTSIDE_PRIVATE_CONTENT');

    const missingRes = await fetch(`${baseUrl}/api/v1/plugins/non-existent-plugin/package`, {
      headers: authHeaders(server),
    });
    const missingBody = (await missingRes.json()) as Envelope<null>;
    expect(missingBody.code).not.toBe(0);
  });

  it('bootstraps self-contained host.html with inline .kc-* CSS, per-response CSP nonce, and zero subresource requests when Origin: null subrequests return 401', async () => {
    await setUiPluginsFlag(true);

    const quotaDir = await writePluginFixture(
      fixturesDir,
      'sample-quota-rc',
      {
        name: 'sample-quota',
        displayName: 'Sample Quota',
        version: '0.2.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'overview', title: 'Quota Overview' }],
        sessionCards: [{ id: 'quota-card', title: 'Quota Summary' }],
      },
      [
        'const literalClosingTag = "</script><script>window.__broken = true;</script>";',
        'export async function activate(ctx) {',
        '  ctx.ui.registerPage({',
        '    id: "overview",',
        '    title: "Quota Overview",',
        '    mount(container) {',
        '      container.textContent = "Quota 80% · 配额正常 · " + literalClosingTag.slice(0, 9);',
        '    },',
        '  });',
        '  const card = ctx.ui.registerSessionCard({ id: "quota-card", title: "Quota Summary" });',
        '  card.update({ badge: "80%", rows: [{ label: "Remaining", value: "80%" }] });',
        '}',
      ].join('\n'),
    );

    const multiChunkDir = await writePluginFixture(
      fixturesDir,
      'sample-multi-chunk-rc',
      {
        name: 'sample-multi-chunk',
        displayName: 'Sample Multi Chunk',
        version: '0.1.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'board', title: 'Chunk Board' }],
      },
      [
        "import { formatBanner } from './chunks/banner.js';",
        'export async function activate(ctx) {',
        '  ctx.ui.registerPage({',
        '    id: "board",',
        '    title: "Chunk Board",',
        '    mount(container) {',
        '      container.textContent = formatBanner(ctx.pluginId);',
        '    },',
        '  });',
        '}',
      ].join('\n'),
      {
        'dist/chunks/banner.js':
          'export function formatBanner(id) { return "Loaded chunk for " + id; }\n',
      },
    );

    const installQuotaRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: quotaDir, grant_permissions: true }),
    });
    expect(installQuotaRes.status).toBe(200);
    const quotaToken = ((await installQuotaRes.json()) as Envelope<{ asset_token?: string }>).data
      .asset_token!;

    const installMultiRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: multiChunkDir, grant_permissions: true }),
    });
    expect(installMultiRes.status).toBe(200);
    const multiToken = ((await installMultiRes.json()) as Envelope<{ asset_token?: string }>).data
      .asset_token!;

    const unauthenticatedSubrequests: string[] = [];
    const relayFixture = await startHttpFixture((req, res) => {
      void (async () => {
        const reqUrl = req.url ?? '/';
        const cookie = req.headers.cookie ?? '';
        if (!cookie.includes('rc_session=valid-relay-cookie')) {
          unauthenticatedSubrequests.push(reqUrl);
          res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Unauthorized');
          return;
        }
        const upstream = await fetch(`${baseUrl}${reqUrl}`);
        const headersRecord: Record<string, string> = {};
        upstream.headers.forEach((value, key) => {
          headersRecord[key] = value;
        });
        res.writeHead(upstream.status, headersRecord);
        res.end(Buffer.from(await upstream.arrayBuffer()));
      })();
    });

    try {
      const directSubrequestRes = await fetch(
        `${relayFixture.origin}/api/v1/plugin-assets/${quotaToken}/sample-quota/dist/index.js`,
      );
      expect(directSubrequestRes.status).toBe(401);
      unauthenticatedSubrequests.length = 0;

      const firstHostRes = await fetch(
        `${relayFixture.origin}/api/v1/plugin-assets/${quotaToken}/_runtime/host.html?pluginId=sample-quota&nonce=hs-quota-1&theme=dark&v=1`,
        { headers: { cookie: 'rc_session=valid-relay-cookie' } },
      );
      const secondHostRes = await fetch(
        `${relayFixture.origin}/api/v1/plugin-assets/${quotaToken}/_runtime/host.html?pluginId=sample-quota&nonce=hs-quota-2&theme=light&v=2`,
        { headers: { cookie: 'rc_session=valid-relay-cookie' } },
      );
      expect(firstHostRes.status).toBe(200);
      expect(secondHostRes.status).toBe(200);

      const firstCsp = firstHostRes.headers.get('content-security-policy')!;
      const secondCsp = secondHostRes.headers.get('content-security-policy')!;
      const firstNonce = /'nonce-([A-Za-z0-9_-]+)'/.exec(firstCsp)?.[1];
      const secondNonce = /'nonce-([A-Za-z0-9_-]+)'/.exec(secondCsp)?.[1];
      expect(firstNonce).toBeTruthy();
      expect(secondNonce).toBeTruthy();
      expect(firstNonce).not.toBe(secondNonce);

      const hostHtml = await firstHostRes.text();
      expect(hostHtml).toContain('<style id="kimi-plugin-ui-css">');
      expect(hostHtml).toContain('.kc-card');
      expect(hostHtml).not.toContain('<link rel="stylesheet"');
      expect(hostHtml).not.toContain('src="./bridge.js"');

      const entryB64Match =
        /<script id="kimi-plugin-entry-b64" type="application\/octet-stream" data-mime="([^"]+)">([^<]+)<\/script>/.exec(
          hostHtml,
        );
      expect(entryB64Match).not.toBeNull();

      const inlineBridgeMatch = new RegExp(
        `<script type="module" nonce="${firstNonce}">([\\s\\S]*?)<\\/script>`,
      ).exec(hostHtml);
      expect(inlineBridgeMatch).not.toBeNull();
      const inlineBridgeCode = inlineBridgeMatch![1]!;
      expect(inlineBridgeCode).toContain('loadSandboxedPluginModule');

      const bridgeDataUrl = `data:text/javascript;base64,${Buffer.from(inlineBridgeCode, 'utf8').toString('base64')}`;
      const bridgeMod = (await import(bridgeDataUrl)) as {
        createKimiBridge: (
          port: unknown,
          env: Record<string, unknown>,
          rootContainer?: unknown,
        ) => Record<string, unknown>;
        loadSandboxedPluginModule: (opts: {
          document: {
            getElementById: (id: string) => {
              textContent: string;
              getAttribute: (name: string) => string | null;
            } | null;
          };
          entrySrc: string;
          locationHref: string;
          bootVersion: string;
        }) => Promise<{ activate?: (ctx: unknown) => Promise<void> }>;
      };

      const fakeDoc = {
        getElementById(id: string) {
          if (id === 'kimi-plugin-entry-b64') {
            return {
              textContent: entryB64Match![2]!,
              getAttribute(name: string) {
                return name === 'data-mime' ? entryB64Match![1]! : null;
              },
            };
          }
          return null;
        },
      };

      let createdBlobCount = 0;
      let revokedBlobCount = 0;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      URL.createObjectURL = ((obj: Blob) => {
        createdBlobCount += 1;
        return origCreateObjectUrl(obj);
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = ((url: string) => {
        revokedBlobCount += 1;
        origRevokeObjectUrl(url);
      }) as typeof URL.revokeObjectURL;

      let loadedQuotaMod: { activate?: (ctx: unknown) => Promise<void> };
      try {
        loadedQuotaMod = await bridgeMod.loadSandboxedPluginModule({
          document: fakeDoc,
          entrySrc: '../sample-quota/dist/index.js',
          locationHref: `${relayFixture.origin}/api/v1/plugin-assets/${quotaToken}/_runtime/host.html?pluginId=sample-quota`,
          bootVersion: '1',
        });
      } finally {
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
      }

      expect(createdBlobCount).toBe(1);
      expect(revokedBlobCount).toBe(1);
      expect(unauthenticatedSubrequests).toEqual([]);

      const channel = new MessageChannel();
      const registeredPages: Array<Record<string, unknown>> = [];
      const cardUpdates: Array<Record<string, unknown>> = [];
      const pageRegistered = deferred();
      const cardUpdated = deferred();
      const mountDone = deferred<unknown>();

      channel.port2.on('message', (msg: Record<string, unknown>) => {
        if (msg['type'] === 'rpc.request') {
          const id = msg['id'] as string;
          const method = msg['method'] as string;
          const params = (msg['params'] ?? {}) as Record<string, unknown>;
          if (method === 'ui.registerPage') {
            registeredPages.push(params);
            pageRegistered.resolve();
          } else if (method === 'ui.updateSessionCard') {
            cardUpdates.push(params);
            cardUpdated.resolve();
          }
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: null });
          return;
        }
        if (msg['type'] === 'callback.result' && msg['id'] === 'cb-mount-1') {
          mountDone.resolve(msg['result']);
        }
      });
      channel.port2.start();

      const fakeRootContainer = {
        textContent: '',
        innerHTML: '',
        replaceChildren() {
          this.textContent = '';
          this.innerHTML = '';
        },
      };
      const adaptedPort = {
        postMessage(payload: unknown) {
          channel.port1.postMessage(payload);
        },
        addEventListener(_type: string, fn: (ev: { data: unknown }) => void) {
          channel.port1.on('message', (data) => fn({ data }));
        },
        start() {
          channel.port1.start();
        },
      };

      try {
        const ctx = bridgeMod.createKimiBridge(
          adaptedPort,
          { pluginId: 'sample-quota', version: '0.2.0', theme: 'dark' },
          fakeRootContainer,
        );
        await loadedQuotaMod.activate!(ctx);
        await pageRegistered.promise;
        await cardUpdated.promise;
        expect(registeredPages[0]?.['id']).toBe('overview');
        expect((cardUpdates[0]?.['data'] as { badge?: string })?.badge).toBe('80%');

        channel.port2.postMessage({
          type: 'callback.invoke',
          id: 'cb-mount-1',
          kind: 'ui.mount',
          targetId: 'overview',
          args: { viewKind: 'page' },
        });
        expect(await mountDone.promise).toBe(true);
        expect(fakeRootContainer.textContent).toBe('Quota 80% · 配额正常 · </script>');
        expect(unauthenticatedSubrequests).toEqual([]);
      } finally {
        channel.port1.close();
        channel.port2.close();
      }

      const multiHostRes = await fetch(
        `${relayFixture.origin}/api/v1/plugin-assets/${multiToken}/_runtime/host.html?pluginId=sample-multi-chunk&theme=light`,
        { headers: { cookie: 'rc_session=valid-relay-cookie' } },
      );
      expect(multiHostRes.status).toBe(200);
      const multiHtml = await multiHostRes.text();
      const multiEntryMatch =
        /<script id="kimi-plugin-entry-b64" type="application\/octet-stream" data-mime="([^"]+)">([^<]+)<\/script>/.exec(
          multiHtml,
        );
      const multiModulesMatch =
        /<script id="kimi-plugin-modules-json" type="application\/json">([\s\S]*?)<\/script>/.exec(
          multiHtml,
        );
      expect(multiEntryMatch).not.toBeNull();
      expect(multiModulesMatch).not.toBeNull();

      const loadedMultiMod = await bridgeMod.loadSandboxedPluginModule({
        document: {
          getElementById(id: string) {
            if (id === 'kimi-plugin-entry-b64') {
              return {
                textContent: multiEntryMatch![2]!,
                getAttribute: (name: string) =>
                  name === 'data-mime' ? multiEntryMatch![1]! : null,
              };
            }
            if (id === 'kimi-plugin-modules-json') {
              return {
                textContent: multiModulesMatch![1]!,
                getAttribute: () => null,
              };
            }
            return null;
          },
        },
        entrySrc: '../sample-multi-chunk/dist/index.js',
        locationHref: `${relayFixture.origin}/api/v1/plugin-assets/${multiToken}/_runtime/host.html?pluginId=sample-multi-chunk`,
        bootVersion: '1',
      });

      const multiChannel = new MessageChannel();
      const multiMountDone = deferred<unknown>();
      multiChannel.port2.on('message', (msg: Record<string, unknown>) => {
        if (msg['type'] === 'rpc.request') {
          multiChannel.port2.postMessage({
            type: 'rpc.response',
            id: msg['id'],
            ok: true,
            result: null,
          });
          return;
        }
        if (msg['type'] === 'callback.result' && msg['id'] === 'cb-mount-multi') {
          multiMountDone.resolve(msg['result']);
        }
      });
      multiChannel.port2.start();
      const multiRoot = {
        textContent: '',
        innerHTML: '',
        replaceChildren() {
          this.textContent = '';
          this.innerHTML = '';
        },
      };
      try {
        const multiCtx = bridgeMod.createKimiBridge(
          {
            postMessage: (p: unknown) => multiChannel.port1.postMessage(p),
            addEventListener: (_t: string, fn: (ev: { data: unknown }) => void) =>
              multiChannel.port1.on('message', (d) => fn({ data: d })),
            start: () => multiChannel.port1.start(),
          },
          { pluginId: 'sample-multi-chunk', version: '0.1.0' },
          multiRoot,
        );
        await loadedMultiMod.activate!(multiCtx);
        multiChannel.port2.postMessage({
          type: 'callback.invoke',
          id: 'cb-mount-multi',
          kind: 'ui.mount',
          targetId: 'board',
          args: { viewKind: 'page' },
        });
        expect(await multiMountDone.promise).toBe(true);
        expect(multiRoot.textContent).toBe('Loaded chunk for sample-multi-chunk');
        expect(unauthenticatedSubrequests).toEqual([]);
      } finally {
        multiChannel.port1.close();
        multiChannel.port2.close();
      }

      const outsideTarget = path.join(fixturesDir, 'outside-entry.js');
      await writeFile(outsideTarget, 'export const bad = 1;\n', 'utf8');
      const managedEntryPath = path.join(
        homeDir,
        'plugins',
        'managed',
        'sample-quota',
        'dist',
        'index.js',
      );
      await rm(managedEntryPath, { force: true });
      await symlink(outsideTarget, managedEntryPath);
      const escapedHostRes = await fetch(
        `${baseUrl}/api/v1/plugin-assets/${quotaToken}/_runtime/host.html?pluginId=sample-quota`,
      );
      expect(escapedHostRes.status).toBe(403);
    } finally {
      await relayFixture.close();
    }
  });

  it('transmits non-UTF-8 binary request and response payloads (>5 MB up to 25 MB) losslessly via net:fetch and bridge Response', async () => {
    await setUiPluginsFlag(true);

    const pngLikeHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0x9f,
    ]);
    const sixMegabytes = Buffer.alloc(6 * 1024 * 1024);
    pngLikeHeader.copy(sixMegabytes, 0);
    for (let i = pngLikeHeader.byteLength; i < sixMegabytes.byteLength; i += 4093) {
      sixMegabytes[i] = (i * 73) & 0xff;
    }

    let receivedUploadBytes: Buffer = Buffer.alloc(0);
    const binaryUpstream = await startHttpFixture((req, res) => {
      if (req.url === '/binary-echo' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          receivedUploadBytes = Buffer.concat(chunks);
          res.writeHead(200, 'OK', { 'content-type': 'application/octet-stream' });
          res.end(pngLikeHeader);
        });
        return;
      }
      if (req.url === '/large-6mb') {
        res.writeHead(200, 'OK', { 'content-type': 'image/png' });
        res.end(sixMegabytes);
        return;
      }
      if (req.url === '/oversized-26mb') {
        res.writeHead(200, 'OK', { 'content-type': 'application/octet-stream' });
        res.end(Buffer.alloc(25 * 1024 * 1024 + 1024, 0xab));
        return;
      }
      if (req.url === '/manual-302') {
        res.writeHead(302, 'Found', {
          location: 'https://auth.example.com/oauth/authorize?client_id=sample',
        });
        res.end();
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const sampleDir = await writePluginFixture(fixturesDir, 'sample-binary-plugin', {
        name: 'sample-binary-plugin',
        version: '0.1.0',
        main: './dist/index.js',
        permissions: {
          network: [binaryUpstream.origin],
        },
      });
      const installRes = await fetch(`${baseUrl}/api/v1/plugins`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ source: sampleDir, overwrite: true, grant_permissions: true }),
      });
      expect(installRes.status).toBe(200);
      const installBody = (await installRes.json()) as Envelope<{ asset_token?: string }>;
      const bridgeRes = await fetch(
        `${baseUrl}/api/v1/plugin-assets/${installBody.data.asset_token!}/_runtime/bridge.js`,
      );
      const bridgeJs = await bridgeRes.text();
      const bridgeMod = (await import(
        `data:text/javascript;base64,${Buffer.from(bridgeJs, 'utf8').toString('base64')}`
      )) as {
        createKimiBridge: (
          port: {
            postMessage: (msg: unknown) => void;
            addEventListener: (type: string, fn: (ev: { data: unknown }) => void) => void;
            start: () => void;
          },
          env: Record<string, unknown>,
        ) => {
          net: {
            fetch: (input: unknown, init?: Record<string, unknown>) => Promise<Response>;
          };
        };
      };

      const channel = new MessageChannel();
      channel.port2.on('message', (msg: Record<string, unknown>) => {
        if (msg['type'] !== 'rpc.request' || msg['method'] !== 'net.fetch') return;
        const rpcId = msg['id'] as string;
        const params = (msg['params'] ?? {}) as Record<string, unknown>;
        void fetch(`${baseUrl}/api/v1/plugins/sample-binary-plugin/net:fetch`, {
          method: 'POST',
          headers: authHeaders(server, { 'content-type': 'application/json' }),
          body: JSON.stringify({
            url: params['url'],
            ...(typeof params['method'] === 'string' ? { method: params['method'] } : {}),
            ...(params['headers'] ? { headers: params['headers'] } : {}),
            ...(typeof params['body'] === 'string' ? { body: params['body'] } : {}),
            ...(typeof params['bodyBase64'] === 'string'
              ? { body_base64: params['bodyBase64'] }
              : {}),
            ...(typeof params['redirect'] === 'string' ? { redirect: params['redirect'] } : {}),
          }),
        })
          .then(async (proxyRes) => {
            const env = (await proxyRes.json()) as Envelope<Record<string, unknown>>;
            if (env.code === 0) {
              channel.port2.postMessage({
                type: 'rpc.response',
                id: rpcId,
                ok: true,
                result: env.data,
              });
            } else {
              channel.port2.postMessage({
                type: 'rpc.response',
                id: rpcId,
                ok: false,
                error: { message: env.msg, code: env.code },
              });
            }
          })
          .catch((err: unknown) => {
            channel.port2.postMessage({
              type: 'rpc.response',
              id: rpcId,
              ok: false,
              error: { message: String(err) },
            });
          });
      });
      channel.port2.start();

      try {
        const ctx = bridgeMod.createKimiBridge(
          {
            postMessage: (p: unknown) => channel.port1.postMessage(p),
            addEventListener: (_t: string, fn: (ev: { data: unknown }) => void) =>
              channel.port1.on('message', (d) => fn({ data: d })),
            start: () => channel.port1.start(),
          },
          { pluginId: 'sample-binary-plugin', version: '0.1.0' },
        );

        const uploadBytes = new Uint8Array(pngLikeHeader);
        const echoRes = await ctx.net.fetch(`${binaryUpstream.origin}/binary-echo`, {
          method: 'POST',
          body: uploadBytes,
        });
        expect(echoRes.status).toBe(200);
        expect(Buffer.compare(receivedUploadBytes, pngLikeHeader)).toBe(0);
        const echoedBuffer = Buffer.from(await echoRes.arrayBuffer());
        expect(Buffer.compare(echoedBuffer, pngLikeHeader)).toBe(0);

        const largeRes = await ctx.net.fetch(`${binaryUpstream.origin}/large-6mb`);
        expect(largeRes.status).toBe(200);
        const largeBlob = await largeRes.blob();
        expect(largeBlob.type).toBe('image/png');
        const largeBytes = Buffer.from(await largeBlob.arrayBuffer());
        expect(largeBytes.byteLength).toBe(sixMegabytes.byteLength);
        expect(Buffer.compare(largeBytes, sixMegabytes)).toBe(0);

        await expect(
          ctx.net.fetch(`${binaryUpstream.origin}/oversized-26mb`),
        ).rejects.toThrow('Plugin net:fetch response exceeded 25 MB limit');

        const manualRedirectRes = await ctx.net.fetch(`${binaryUpstream.origin}/manual-302`, {
          redirect: 'manual',
        });
        expect(manualRedirectRes.status).toBe(302);
        expect(manualRedirectRes.redirected).toBe(false);
        expect(manualRedirectRes.headers.get('location')).toBe(
          'https://auth.example.com/oauth/authorize?client_id=sample',
        );
        expect(await manualRedirectRes.text()).toBe('');
      } finally {
        channel.port1.close();
        channel.port2.close();
      }
    } finally {
      await binaryUpstream.close();
    }
  });

  it('completes RFC 8252 one-shot 127.0.0.1 loopback external auth flows, verifies state, and immediately closes the temporary port', async () => {
    await setUiPluginsFlag(true);

    const openExtDir = await writePluginFixture(fixturesDir, 'sample-auth-plugin', {
      name: 'sample-auth-plugin',
      version: '0.1.0',
      main: './dist/index.js',
      permissions: {
        sandbox: ['openExternal'],
      },
    });
    const noPermDir = await writePluginFixture(fixturesDir, 'sample-noperm-auth', {
      name: 'sample-noperm-auth',
      version: '0.1.0',
      main: './dist/index.js',
    });

    for (const source of [openExtDir, noPermDir]) {
      const res = await fetch(`${baseUrl}/api/v1/plugins`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ source, overwrite: true, grant_permissions: true }),
      });
      expect(res.status).toBe(200);
    }

    const forbiddenRes = await fetch(
      `${baseUrl}/api/v1/plugins/sample-noperm-auth/auth:begin`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ auth_url: 'https://auth.example.com/oauth/authorize' }),
      },
    );
    expect(forbiddenRes.status).toBe(403);

    const insecureHttpRes = await fetch(
      `${baseUrl}/api/v1/plugins/sample-auth-plugin/auth:begin`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ auth_url: 'http://auth.example.com/oauth/authorize' }),
      },
    );
    expect(insecureHttpRes.status).toBe(400);

    const beginRes = await fetch(`${baseUrl}/api/v1/plugins/sample-auth-plugin/auth:begin`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        auth_url:
          'https://auth.example.com/oauth/authorize?client_id=sample&redirect_uri={redirect_uri}&state={state}',
        callback_path: '/oauth/callback',
      }),
    });
    expect(beginRes.status).toBe(200);
    const beginBody = (await beginRes.json()) as Envelope<{
      flow_id: string;
      auth_url: string;
      redirect_uri: string;
      state: string;
    }>;
    expect(beginBody.code).toBe(0);
    const { flow_id: flowId, auth_url: finalAuthUrl, redirect_uri: redirectUri, state } =
      beginBody.data;
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
    expect(state.length).toBeGreaterThanOrEqual(24);
    const parsedAuthUrl = new URL(finalAuthUrl);
    expect(parsedAuthUrl.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(parsedAuthUrl.searchParams.get('state')).toBe(state);

    const completePromise = fetch(
      `${baseUrl}/api/v1/plugins/sample-auth-plugin/auth:complete`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ flow_id: flowId }),
      },
    );

    const browserCallbackRes = await fetch(
      `${redirectUri}?code=sample_code_789&state=${encodeURIComponent(state)}&scope=read`,
    );
    expect(browserCallbackRes.status).toBe(200);
    const html = await browserCallbackRes.text();
    expect(html).toContain('Authentication complete');

    const completedRes = await completePromise;
    expect(completedRes.status).toBe(200);
    const completedBody = (await completedRes.json()) as Envelope<{
      callback_url: string;
      params: Record<string, string>;
      code?: string;
      state: string;
    }>;
    expect(completedBody.code).toBe(0);
    expect(completedBody.data).toEqual({
      callback_url: `${redirectUri}?code=sample_code_789&state=${encodeURIComponent(state)}&scope=read`,
      params: {
        code: 'sample_code_789',
        state,
        scope: 'read',
      },
      code: 'sample_code_789',
      state,
    });

    await expect(fetch(redirectUri)).rejects.toThrow();

    const beginBadStateRes = await fetch(
      `${baseUrl}/api/v1/plugins/sample-auth-plugin/auth:begin`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          auth_url: 'https://auth.example.com/oauth/authorize?client_id=sample',
        }),
      },
    );
    const badFlow = ((await beginBadStateRes.json()) as Envelope<{
      flow_id: string;
      redirect_uri: string;
      state: string;
    }>).data;

    const badCompletePromise = fetch(
      `${baseUrl}/api/v1/plugins/sample-auth-plugin/auth:complete`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ flow_id: badFlow.flow_id }),
      },
    );

    const badBrowserRes = await fetch(
      `${badFlow.redirect_uri}?code=forged_code&state=tampered_wrong_state`,
    );
    expect(badBrowserRes.status).toBe(400);

    const badCompletedRes = await badCompletePromise;
    expect(badCompletedRes.status).toBe(400);
    const badCompletedBody = (await badCompletedRes.json()) as Envelope<null>;
    expect(badCompletedBody.code).not.toBe(0);
    expect(badCompletedBody.msg).toContain('state verification');

    await expect(fetch(badFlow.redirect_uri)).rejects.toThrow();
  });
});
