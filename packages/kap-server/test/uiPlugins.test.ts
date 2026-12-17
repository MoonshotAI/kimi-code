import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MessageChannel, type MessagePort as WorkerMessagePort } from 'node:worker_threads';
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  IExternalHooksRunnerService,
  IPluginRuntimeToolService,
} from '@moonshot-ai/agent-core-v2';
import { deferred, fakeMcpServer, removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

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
  entryCode = 'export async function activate(kimi) { return kimi.env.pluginId; }\n',
): Promise<string> {
  const root = path.join(baseDir, dirName);
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'index.js'), entryCode, 'utf8');
  await writeFile(path.join(root, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return realpath(root);
}

describe('KAP UI Plugins v1 (assets, CSP, bridge.js, sdk.md/schema.json, governance, KV, MCP isolation, WS)', () => {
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

  it('serves dynamic sdk.md and schema.json from the live Zod contract', async () => {
    const sdkRes = await fetch(`${baseUrl}/api/v1/plugins/sdk.md`, {
      headers: authHeaders(server),
    });
    expect(sdkRes.status).toBe(200);
    expect(sdkRes.headers.get('content-type')).toContain('text/markdown');
    const sdkText = await sdkRes.text();
    expect(sdkText).toContain('1.2.3-test');
    expect(sdkText).toContain('ui:session-card');
    expect(sdkText).toContain('process:node');
    expect(sdkText).toContain('PostToolBatch');
    expect(sdkText).toContain('CwdChanged');
    expect(sdkText).toContain('connectKimiHost');

    const schemaRes = await fetch(`${baseUrl}/api/v1/plugins/schema.json`, {
      headers: authHeaders(server),
    });
    expect(schemaRes.status).toBe(200);
    expect(schemaRes.headers.get('content-type')).toContain('application/json');
    const schemaJson = (await schemaRes.json()) as {
      $schema?: string;
      properties?: Record<string, unknown>;
    };
    expect(schemaJson.$schema).toBe('http://json-schema.org/draft-07/schema#');
    expect(schemaJson.properties).toHaveProperty('ui');
    expect(JSON.stringify(schemaJson)).toContain('tools:register');
    expect(JSON.stringify(schemaJson)).toContain('PostToolBatch');
  });

  it('returns 404 on plugin-assets and hides asset_token when ui_plugins flag is disabled', async () => {
    await setUiPluginsFlag(false);
    const listRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      headers: authHeaders(server),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as Envelope<{
      plugins: unknown[];
      asset_token?: string;
      ui_plugins_enabled?: boolean;
    }>;
    expect(listBody.data.asset_token).toBeUndefined();
    expect(listBody.data.ui_plugins_enabled).toBeUndefined();

    const bridgeRes = await fetch(`${baseUrl}/api/v1/plugin-assets/invalid-token/_runtime/bridge.js`);
    expect(bridgeRes.status).toBe(404);
  });

  it('serves isolated plugin-assets with dynamic CSP, SHA-256 ETag, no-cache, 304, reinstall refresh, and traversal rejection', async () => {
    await setUiPluginsFlag(true);

    const listRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      headers: authHeaders(server),
    });
    const listBody = (await listRes.json()) as Envelope<{
      asset_token?: string;
      ui_plugins_enabled?: boolean;
    }>;
    expect(listBody.data.ui_plugins_enabled).toBe(true);
    const assetToken = listBody.data.asset_token!;
    expect(typeof assetToken).toBe('string');
    expect(assetToken.length).toBeGreaterThan(16);

    const outsideSecret = path.join(fixturesDir, 'outside-secret.js');
    await writeFile(outsideSecret, 'export const leaked = true;\n', 'utf8');

    const acmeDir = await writePluginFixture(
      fixturesDir,
      'acme-board-v1',
      {
        name: 'acme-board',
        version: '0.1.0',
        ui: {
          main: './dist/index.js',
          permissions: {
            network: ['https://app.example.com'],
            openExternal: true,
            kimi: ['ui:page', 'ui:panel', 'ui:session-card', 'tools:register', 'hooks:register'],
          },
          settings: [
            { key: 'endpoint', title: 'Endpoint', type: 'string', default: 'https://app.example.com' },
            { key: 'apiKey', title: 'API Key', type: 'secret' },
          ],
        },
      },
      'export const version = "0.1.0";\n',
    );

    const installRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: acmeDir }),
    });
    expect(installRes.status).toBe(200);
    const installBody = (await installRes.json()) as Envelope<{ id: string }>;
    expect(installBody.code).toBe(0);
    expect(installBody.data.id).toBe('acme-board');

    const badTokenRes = await fetch(`${baseUrl}/api/v1/plugin-assets/wrong-token/_runtime/bridge.js`);
    expect(badTokenRes.status).toBe(404);

    const bridgeRes = await fetch(`${baseUrl}/api/v1/plugin-assets/${assetToken}/_runtime/bridge.js`);
    expect(bridgeRes.status).toBe(200);
    expect(bridgeRes.headers.get('cache-control')).toBe('no-cache');
    expect(bridgeRes.headers.get('x-content-type-options')).toBe('nosniff');
    const bridgeJsText = await bridgeRes.text();
    expect(bridgeJsText).toContain('export function createKimiBridge');
    expect(bridgeJsText).toContain('export function connectKimiHost');

    const hostRes = await fetch(
      `${baseUrl}/api/v1/plugin-assets/${assetToken}/_runtime/host.html?pluginId=acme-board`,
    );
    expect(hostRes.status).toBe(200);
    expect(hostRes.headers.get('content-security-policy')).toContain(
      "connect-src 'self' https://app.example.com wss://app.example.com",
    );

    const assetUrl = `${baseUrl}/api/v1/plugin-assets/${assetToken}/acme-board/dist/index.js`;
    const assetRes1 = await fetch(assetUrl);
    expect(assetRes1.status).toBe(200);
    expect(assetRes1.headers.get('cache-control')).toBe('no-cache');
    expect(assetRes1.headers.get('x-content-type-options')).toBe('nosniff');
    const csp1 = assetRes1.headers.get('content-security-policy')!;
    expect(csp1).toBe(
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://app.example.com; font-src 'self' data:; connect-src 'self' https://app.example.com wss://app.example.com; frame-src 'self' https://app.example.com",
    );
    const etag1 = assetRes1.headers.get('etag')!;
    expect(etag1).toMatch(/^"[0-9a-f]{64}"$/);
    expect(await assetRes1.text()).toBe('export const version = "0.1.0";\n');

    const notModifiedRes = await fetch(assetUrl, {
      headers: { 'if-none-match': etag1 },
    });
    expect(notModifiedRes.status).toBe(304);

    const traversalRes = await fetch(
      `${baseUrl}/api/v1/plugin-assets/${assetToken}/acme-board/%2e%2e/outside-secret.js`,
    );
    expect([403, 404]).toContain(traversalRes.status);
    expect(await traversalRes.text()).not.toContain('leaked');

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
      `${baseUrl}/api/v1/plugin-assets/${assetToken}/acme-board/dist/symlink-escape.js`,
    );
    expect(symlinkEscapeRes.status).toBe(403);

    const disableNetRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/governance`, {
      method: 'PUT',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ disabled_capabilities: ['network'] }),
    });
    expect(disableNetRes.status).toBe(200);
    const offlineAssetRes = await fetch(assetUrl);
    expect(offlineAssetRes.status).toBe(200);
    expect(offlineAssetRes.headers.get('content-security-policy')).toContain("connect-src 'self'; frame-src 'self'");

    await fetch(`${baseUrl}/api/v1/plugins/acme-board/governance`, {
      method: 'PUT',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ disabled_capabilities: [] }),
    });

    await writeFile(
      path.join(acmeDir, 'dist', 'index.js'),
      'export const version = "0.2.0-reinstalled";\n',
      'utf8',
    );
    const reinstallRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: acmeDir }),
    });
    expect(reinstallRes.status).toBe(200);

    const freshAssetRes = await fetch(assetUrl, {
      headers: { 'if-none-match': etag1 },
    });
    expect(freshAssetRes.status).toBe(200);
    const etag2 = freshAssetRes.headers.get('etag')!;
    expect(etag2).not.toBe(etag1);
    expect(await freshAssetRes.text()).toBe('export const version = "0.2.0-reinstalled";\n');

    const disablePluginRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board:disable`, {
      method: 'POST',
      headers: authHeaders(server),
    });
    expect(disablePluginRes.status).toBe(200);
    const disabledAssetRes = await fetch(assetUrl);
    expect(disabledAssetRes.status).toBe(404);

    await fetch(`${baseUrl}/api/v1/plugins/acme-board:enable`, {
      method: 'POST',
      headers: authHeaders(server),
    });

    const moduleDataUrl = `data:text/javascript;base64,${Buffer.from(bridgeJsText, 'utf8').toString('base64')}`;
    const bridgeMod = (await import(moduleDataUrl)) as {
      createKimiBridge: (
        port: WorkerMessagePort,
        env: Record<string, unknown>,
      ) => {
        env: { pluginId: string; theme: string };
        storage: { get: (k: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<void> };
        tools: {
          register: (def: {
            name: string;
            description: string;
            parameters: Record<string, unknown>;
            execute: (args: Record<string, unknown>, ctx: { sessionId: string; agentId: string }) => Promise<string>;
          }) => { dispose: () => void };
        };
      };
    };

    const channel = new MessageChannel();
    const store = new Map<string, unknown>();
    const toolRegDeferred = deferred<string>();
    channel.port2.on('message', (msg: Record<string, unknown>) => {
      if (msg['type'] === 'rpc.request') {
        const id = msg['id'] as string;
        const method = msg['method'] as string;
        const params = (msg['params'] ?? {}) as Record<string, unknown>;
        const key = typeof params['key'] === 'string' ? params['key'] : '';
        if (method === 'storage.set') {
          store.set(key, params['value']);
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: null });
        } else if (method === 'storage.get') {
          channel.port2.postMessage({
            type: 'rpc.response',
            id,
            ok: true,
            result: store.get(key) ?? null,
          });
        } else if (method === 'tools.register') {
          channel.port2.postMessage({ type: 'rpc.response', id, ok: true, result: null });
          toolRegDeferred.resolve(typeof params['name'] === 'string' ? params['name'] : '');
        }
      }
    });
    channel.port2.start();

    try {
      const kimi = bridgeMod.createKimiBridge(channel.port1, {
        pluginId: 'acme-board',
        version: '0.2.0',
        theme: 'dark',
        locale: 'en',
      });
      expect(kimi.env.pluginId).toBe('acme-board');
      expect(kimi.env.theme).toBe('dark');
      await kimi.storage.set('count', 7);
      expect(await kimi.storage.get('count')).toBe(7);

      kimi.tools.register({
        name: 'bridge_echo',
        description: 'Echo via bridge',
        parameters: { type: 'object', properties: {} },
        execute: async (args, ctx) => {
          const text = typeof args['msg'] === 'string' ? args['msg'] : '';
          return `${ctx.agentId}:${text}`;
        },
      });
      expect(await toolRegDeferred.promise).toBe('bridge_echo');
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('masks encrypted secrets in REST governance while resolving for enabled plugins, isolates KV, and enforces MCP ownership isolation', async () => {
    await setUiPluginsFlag(true);

    const acmeMcp = fakeMcpServer('acme-mcp', {
      tools: [{ name: 'board_ping', reply: 'pong-from-acme-board' }],
    });
    const studioMcp = fakeMcpServer('studio-mcp', {
      tools: [{ name: 'studio_ping', reply: 'pong-from-canvas-studio' }],
    });

    const acmeDir = await writePluginFixture(fixturesDir, 'acme-mcp-plugin', {
      name: 'acme-board',
      version: '0.3.0',
      mcpServers: {
        boardDb: {
          command: 'node',
          args: [...acmeMcp.args],
        },
      },
      ui: {
        main: './dist/index.js',
        permissions: {
          kimi: ['ui:panel', 'tools:register', 'hooks:register', 'process:node'],
        },
        settings: [
          { key: 'endpoint', title: 'Endpoint', type: 'string', default: 'https://app.example.com' },
          { key: 'apiKey', title: 'API Key', type: 'secret' },
        ],
      },
    });

    const studioDir = await writePluginFixture(fixturesDir, 'studio-mcp-plugin', {
      name: 'canvas-studio',
      version: '0.1.0',
      mcpServers: {
        studioDb: {
          command: 'node',
          args: [...studioMcp.args],
        },
      },
      ui: {
        main: './dist/index.js',
        permissions: {
          kimi: ['ui:page', 'process:node'],
        },
      },
    });

    await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: acmeDir, grant_permissions: true }),
    });
    await fetch(`${baseUrl}/api/v1/plugins`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ source: studioDir, grant_permissions: true }),
    });

    const putSettingsRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/settings`, {
      method: 'PUT',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        values: {
          endpoint: 'https://api.example.test',
          apiKey: 'YOUR_API_KEY_ENCRYPTED',
        },
      }),
    });
    const putSettingsBody = (await putSettingsRes.json()) as Envelope<{
      settings: Record<string, unknown>;
      secret_set_keys: string[];
    }>;
    expect(putSettingsBody.code).toBe(0);
    expect(putSettingsBody.data.settings).toEqual({ endpoint: 'https://api.example.test' });
    expect(putSettingsBody.data.secret_set_keys).toEqual(['apiKey']);

    const resolveRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/settings:resolve`, {
      method: 'POST',
      headers: authHeaders(server),
    });
    const resolveBody = (await resolveRes.json()) as Envelope<{
      plugin_id: string;
      settings: Record<string, unknown>;
    }>;
    expect(resolveBody.code).toBe(0);
    expect(resolveBody.data.settings).toEqual({
      endpoint: 'https://api.example.test',
      apiKey: 'YOUR_API_KEY_ENCRYPTED',
    });

    await fetch(`${baseUrl}/api/v1/plugins/acme-board/kv/boardLayout`, {
      method: 'PUT',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ value: { zoom: 1.25 } }),
    });
    const getKvRes = await fetch(`${baseUrl}/api/v1/plugins/acme-board/kv/boardLayout`, {
      headers: authHeaders(server),
    });
    const getKvBody = (await getKvRes.json()) as Envelope<{ key: string; value: unknown }>;
    expect(getKvBody.data).toEqual({ key: 'boardLayout', value: { zoom: 1.25 } });

    const otherKvRes = await fetch(`${baseUrl}/api/v1/plugins/canvas-studio/kv/boardLayout`, {
      headers: authHeaders(server),
    });
    const otherKvBody = (await otherKvRes.json()) as Envelope<{ key: string; value: unknown }>;
    expect(otherKvBody.data).toEqual({ key: 'boardLayout', value: null });

    const ownCallRes = await fetch(
      `${baseUrl}/api/v1/plugins/acme-board/mcp/boardDb/tools/board_ping:call`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ arguments: {} }),
      },
    );
    const ownCallBody = (await ownCallRes.json()) as Envelope<{
      content: Array<{ type: string; text?: string }>;
      is_error: boolean;
    }>;
    expect(ownCallBody.code).toBe(0);
    expect(ownCallBody.data.is_error).toBe(false);
    expect(JSON.stringify(ownCallBody.data.content)).toContain('pong-from-acme-board');

    const dataDirStat = await stat(path.join(homeDir, 'plugins', 'plugin-data', 'acme-board'));
    expect(dataDirStat.isDirectory()).toBe(true);

    const crossCallRes = await fetch(
      `${baseUrl}/api/v1/plugins/acme-board/mcp/studioDb/tools/studio_ping:call`,
      {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ arguments: {} }),
      },
    );
    const crossCallBody = (await crossCallRes.json()) as Envelope<null>;
    expect(crossCallBody.code).toBe(40408);
  });

  it('registers dynamic tools and JS hooks over KAP WebSocket, invokes callbacks, and auto-unregisters on WS disconnect', async () => {
    await setUiPluginsFlag(true);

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

      const regToolRes = await sendCommand({
        type: 'plugin.tool.register',
        request_id: 'req_tool_1',
        plugin_id: 'acme-board',
        name: 'acme_ws_card',
        description: 'Fetch board card via WS',
        parameters: { type: 'object', properties: { item: { type: 'string' } } },
      });
      expect(regToolRes.code).toBe(0);

      const overwriteToolRes = await sendCommand({
        type: 'plugin.tool.register',
        request_id: 'req_tool_2',
        plugin_id: 'acme-board',
        name: 'acme_ws_card',
        overwrite: true,
        description: 'Fetch board card v2 via WS',
        parameters: { type: 'object', properties: { item: { type: 'string' } } },
      });
      expect(overwriteToolRes.code).toBe(0);

      const runtimeTools = server.core.accessor.get(IPluginRuntimeToolService);
      const entries = runtimeTools.listForSession('sess_demo');
      const wsToolEntry = entries.find((e) => e.name === 'acme_ws_card');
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
      expect(hooksRunner.hasHooksFor('UserPromptSubmit')).toBe(true);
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
      if (
        runtimeTools.listAll().length === 0 &&
        !hooksRunner.hasHooksFor('UserPromptSubmit')
      ) {
        closedDone.resolve();
      } else {
        setImmediate(checkCleaned);
      }
    };
    checkCleaned();
    await closedDone.promise;
    expect(runtimeTools.listAll()).toEqual([]);
    expect(hooksRunner.hasHooksFor('UserPromptSubmit')).toBe(false);
  });

  it('proxies whitelisted plugin net:fetch requests, rejects unwhitelisted origins/redirects with 403, and returns 404 when ui_plugins is disabled', async () => {
    await setUiPluginsFlag(true);

    const upstreamServer = createHttpServer((req, res) => {
      if (req.url === '/redirect-unallowed') {
        res.writeHead(302, { location: 'https://forbidden.example.test/leak' });
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        res.writeHead(201, 'Created', {
          'content-type': 'application/json',
          'x-upstream-echo': String(req.headers['x-plugin-header'] ?? ''),
          'x-had-origin': req.headers['origin'] ? 'yes' : 'no',
        });
        res.end(JSON.stringify({ method: req.method, url: req.url, body }));
      });
    });

    await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', () => resolve()));
    const upstreamPort = (upstreamServer.address() as AddressInfo).port;
    const allowedOrigin = `http://127.0.0.1:${upstreamPort}`;

    try {
      const netPluginDir = await writePluginFixture(fixturesDir, 'net-proxy-plugin', {
        name: 'net-proxy-plugin',
        version: '0.1.0',
        ui: {
          main: './dist/index.js',
          permissions: {
            network: [allowedOrigin],
          },
        },
      });

      const installRes = await fetch(`${baseUrl}/api/v1/plugins`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({ source: netPluginDir, grant_permissions: true }),
      });
      expect(installRes.status).toBe(200);

      const allowedRes = await fetch(`${baseUrl}/api/v1/plugins/net-proxy-plugin/net:fetch`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          url: `${allowedOrigin}/items?page=1`,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-plugin-header': 'hello-proxy',
            origin: 'null',
          },
          body: JSON.stringify({ task: 'sync' }),
        }),
      });
      expect(allowedRes.status).toBe(200);
      const allowedBody = (await allowedRes.json()) as Envelope<{
        status: number;
        status_text: string;
        headers: Record<string, string>;
        body_text: string;
      }>;
      expect(allowedBody.code).toBe(0);
      expect(allowedBody.data.status).toBe(201);
      expect(allowedBody.data.headers['x-upstream-echo']).toBe('hello-proxy');
      expect(allowedBody.data.headers['x-had-origin']).toBe('no');
      expect(JSON.parse(allowedBody.data.body_text)).toEqual({
        method: 'POST',
        url: '/items?page=1',
        body: '{"task":"sync"}',
      });

      const deniedRes = await fetch(`${baseUrl}/api/v1/plugins/net-proxy-plugin/net:fetch`, {
        method: 'POST',
        headers: authHeaders(server, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          url: 'https://unlisted.example.test/api/data',
        }),
      });
      expect(deniedRes.status).toBe(403);

      const redirectDeniedRes = await fetch(
        `${baseUrl}/api/v1/plugins/net-proxy-plugin/net:fetch`,
        {
          method: 'POST',
          headers: authHeaders(server, { 'content-type': 'application/json' }),
          body: JSON.stringify({
            url: `${allowedOrigin}/redirect-unallowed`,
          }),
        },
      );
      expect(redirectDeniedRes.status).toBe(403);

      await setUiPluginsFlag(false);
      const disabledFlagRes = await fetch(
        `${baseUrl}/api/v1/plugins/net-proxy-plugin/net:fetch`,
        {
          method: 'POST',
          headers: authHeaders(server, { 'content-type': 'application/json' }),
          body: JSON.stringify({
            url: `${allowedOrigin}/items`,
          }),
        },
      );
      expect(disabledFlagRes.status).toBe(404);
    } finally {
      await setUiPluginsFlag(true);
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
    }
  });
});
