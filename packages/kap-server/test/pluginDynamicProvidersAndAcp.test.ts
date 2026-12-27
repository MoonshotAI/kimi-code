import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { computeExternalSessionSyncPlan, DEFAULT_AGENT_PROFILE_NAME, IAgentLifecycleService, IAgentLoopService, IConfigService, ISessionContext, resumeSessionById } from '@moonshot-ai/agent-core-v2';
import { removeDirectory, startHttpFixture, until } from '@moonshot-ai/testkit/fixtures';
import { say, startFakeModel, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

async function writePluginDir(
  baseDir: string,
  dirName: string,
  manifest: Record<string, unknown>,
  entryCode = 'export async function activate() {}\n',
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

function buildFakeAcpAgentMjs(): string {
  return `import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const traceFile = process.env.ACP_TEST_TRACE_FILE;
const holdSignalFile = process.env.ACP_TEST_HOLD_FILE;
const cancelAckFile = process.env.ACP_TEST_CANCEL_ACK_FILE;

function recordTrace(entry) {
  if (!traceFile) return;
  appendFileSync(traceFile, JSON.stringify(entry) + '\\n', 'utf8');
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

let nextClientReqId = 1000;
const pendingClientCalls = new Map();
let activePromptHold = null;
let sessionSeq = 0;

function callClient(method, params) {
  const id = nextClientReqId++;
  return new Promise((resolve, reject) => {
    pendingClientCalls.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

async function handleRequest(id, method, params) {
  if (method === 'initialize') {
    recordTrace({
      event: 'initialize',
      pid: process.pid,
      protocolVersion: params?.protocolVersion,
      envCheck: {
        sampleToken: process.env.SAMPLE_AGENT_TOKEN ?? null,
        sampleMode: process.env.SAMPLE_AGENT_MODE ?? null,
        exactDrop: process.env.EXACT_DROP_KEY ?? null,
        preserved: process.env.PRESERVED_HOST_VAR ?? null,
        injected: process.env.ACP_CUSTOM_ENV ?? null,
      },
    });
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
        },
        agentInfo: { name: 'sample-acp-agent', version: '1.0.0' },
      },
    });
    return;
  }

  if (method === 'session/new') {
    sessionSeq += 1;
    const sessionId = 'acp_sess_' + sessionSeq;
    recordTrace({
      event: 'session/new',
      pid: process.pid,
      sessionId,
      cwd: params?.cwd,
      mcpServers: params?.mcpServers,
    });
    send({
      jsonrpc: '2.0',
      id,
      result: { sessionId },
    });
    return;
  }

  if (method === 'session/load') {
    recordTrace({
      event: 'session/load',
      pid: process.pid,
      sessionId: params?.sessionId,
      cwd: params?.cwd,
    });
    send({
      jsonrpc: '2.0',
      id,
      result: {},
    });
    return;
  }

  if (method === 'session/set_model') {
    recordTrace({
      event: 'session/set_model',
      pid: process.pid,
      sessionId: params?.sessionId,
      modelId: params?.modelId,
    });
    send({
      jsonrpc: '2.0',
      id,
      result: {},
    });
    return;
  }

  if (method === 'session/prompt') {
    const sessionId = params?.sessionId;
    const promptBlocks = Array.isArray(params?.prompt) ? params.prompt : [];
    const promptText = promptBlocks
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join(' ');
    recordTrace({
      event: 'session/prompt',
      pid: process.pid,
      sessionId,
      promptBlocks,
    });

    if (promptText.includes('HOLD_FOR_CANCEL')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Waiting before long operation...' },
          },
        },
      });
      if (holdSignalFile) {
        writeFileSync(holdSignalFile, sessionId, 'utf8');
      }
      await new Promise((resolve) => {
        activePromptHold = () => {
          activePromptHold = null;
          resolve();
        };
      });
      send({
        jsonrpc: '2.0',
        id,
        result: { stopReason: 'cancelled' },
      });
      return;
    }

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Inspecting workspace files first.' },
        },
      },
    });

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'ext_read_1',
          title: 'Read hello.txt',
          kind: 'read',
          status: 'in_progress',
          rawInput: { path: 'hello.txt' },
          locations: [{ path: 'hello.txt', line: 1 }],
        },
      },
    });

    const readOk = await callClient('fs/read_text_file', {
      sessionId,
      path: 'hello.txt',
    });

    let envBlocked = false;
    try {
      await callClient('fs/read_text_file', {
        sessionId,
        path: '.env',
      });
    } catch {
      envBlocked = true;
    }

    const permResp = await callClient('session/request_permission', {
      sessionId,
      toolCall: {
        toolCallId: 'ext_read_1',
        title: 'Execute workspace check',
        kind: 'execute',
        rawInput: { command: 'echo check' },
      },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow_always', name: 'Allow for session', kind: 'allow_always' },
        { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
      ],
    });
    recordTrace({
      event: 'permission_resolved',
      outcome: permResp?.outcome,
      envBlocked,
    });

    const approved =
      permResp?.outcome?.outcome === 'selected' &&
      String(permResp.outcome.optionId).startsWith('allow');

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'ext_read_1',
          status: approved ? 'completed' : 'failed',
          content: [
            {
              type: 'content',
              content: {
                type: 'text',
                text: approved
                  ? 'File content: ' + String(readOk?.content ?? '').trim()
                  : 'Permission rejected by user',
              },
            },
          ],
        },
      },
    });

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: approved
              ? 'ACP reply: read="' + String(readOk?.content ?? '').trim() + '", envBlocked=' + String(envBlocked)
              : 'ACP reply: denied',
          },
        },
      },
    });

    send({
      jsonrpc: '2.0',
      id,
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 42, outputTokens: 24 },
      },
    });
  }
}

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === 'session/cancel') {
    recordTrace({ event: 'session/cancel', sessionId: msg.params?.sessionId });
    if (cancelAckFile) {
      writeFileSync(cancelAckFile, String(msg.params?.sessionId ?? 'cancelled'), 'utf8');
    }
    if (activePromptHold) {
      activePromptHold();
    }
    return;
  }
  if (msg.method && Object.hasOwn(msg, 'id')) {
    void handleRequest(msg.id, msg.method, msg.params);
    return;
  }
  if (!msg.method && Object.hasOwn(msg, 'id')) {
    const pending = pendingClientCalls.get(msg.id);
    if (!pending) return;
    pendingClientCalls.delete(msg.id);
    if (msg.error) {
      pending.reject(new Error(msg.error.message || 'Client RPC error'));
    } else {
      pending.resolve(msg.result);
    }
  }
}

const decoder = new StringDecoder('utf8');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += typeof chunk === 'string' ? chunk : decoder.write(chunk);
  for (;;) {
    const nl = buf.indexOf('\\n');
    if (nl === -1) break;
    let line = buf.slice(0, nl);
    if (line.endsWith('\\r')) line = line.slice(0, -1);
    buf = buf.slice(nl + 1);
    handleLine(line);
  }
});
`;
}

describe('Plugin dynamic providers (ctx.providers.register) and built-in AcpTurnRunnerService', () => {
  let homeDir: string;
  let fixturesDir: string;
  let workspaceDir: string;
  let server: RunningServer;
  let baseUrl: string;
  let fakeHttpModel: FakeModel;
  let fakeStaticModel: FakeModel;

  beforeAll(async () => {
    homeDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-dyn-providers-home-'));
    fixturesDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-dyn-providers-src-'));
    workspaceDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-dyn-providers-ws-'));
    await writeFile(path.join(workspaceDir, 'hello.txt'), 'greetings-from-worktree\n', 'utf8');
    await writeFile(path.join(workspaceDir, '.env'), 'TOP_SECRET=do-not-leak\n', 'utf8');

    fakeHttpModel = await startFakeModel();
    fakeStaticModel = await startFakeModel();

    await writeFile(
      path.join(homeDir, 'config.toml'),
      [
        'default_model = "static-openai/base-chat"',
        '',
        '[providers.static-openai]',
        'type = "openai"',
        `base_url = "${fakeStaticModel.baseUrl}"`,
        'api_key = "static-test-key"',
        '',
        '[models."static-openai/base-chat"]',
        'provider = "static-openai"',
        'model = "base-chat-v1"',
        'max_context_size = 128000',
        '',
      ].join('\n'),
      'utf8',
    );

    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      logLevel: 'silent',
      serverVersion: '1.2.3-test',
    });
    baseUrl = `http://${server.host}:${server.port}`;

    const flagRes = await fetch(`${baseUrl}/api/v1/config`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ experimental: { cli: { ui_plugins: true } } }),
    });
    if (flagRes.status !== 200) {
      throw new Error(`Failed to enable ui_plugins flag (HTTP ${flagRes.status})`);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    try {
      fakeHttpModel.verify();
      fakeStaticModel.verify();
    } finally {
      await server.close();
      await fakeHttpModel.close();
      await fakeStaticModel.close();
      await removeDirectory(homeDir);
      await rm(fixturesDir, { recursive: true, force: true });
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });

  async function apiJson<T>(
    method: string,
    route: string,
    body?: unknown,
  ): Promise<Envelope<T>> {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: authHeaders(
        server,
        body !== undefined ? { 'content-type': 'application/json' } : undefined,
      ),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status !== 200) {
      throw new Error(`Unexpected HTTP status ${res.status} on ${method} ${route}`);
    }
    return (await res.json()) as Envelope<T>;
  }

  async function waitSessionIdle(sessionId: string): Promise<void> {
    const waitRes = await apiJson<{
      session: { activity: string };
      pending_interactions: unknown[];
      timed_out: boolean;
    }>('POST', `/api/v1/sessions/${encodeURIComponent(sessionId)}:wait`, {
      timeout_ms: 15_000,
    });
    if (waitRes.code !== 0 || waitRes.data.timed_out) {
      throw new Error(`Session ${sessionId} did not become idle (code=${waitRes.code})`);
    }
  }

  it('enforces permissions.network allowlist, keeps config.toml untouched, resolves effortWireModels per thinking effort, blocks provider hijacking, and cleans up on disable', async () => {
    const httpPluginDir = await writePluginDir(fixturesDir, 'custom-http-gateway-plugin', {
      id: 'custom-http-gateway-plugin',
      name: 'Custom HTTP Gateway Plugin',
      version: '1.0.0',
      apiVersion: 1,
      main: './dist/index.js',
      permissions: {
        network: [fakeHttpModel.origin],
        scopes: ['providers:register'],
      },
    });

    const unapprovedInstall = await apiJson<{ id: string }>('POST', '/api/v1/plugins', {
      source: httpPluginDir,
      grant_permissions: false,
    });
    expect(unapprovedInstall.code).toBe(0);

    const deniedUnapproved = await apiJson<unknown>(
      'POST',
      '/api/v1/plugins/custom-http-gateway-plugin/providers',
      {
        id: 'custom-llm-gateway',
        name: 'Custom LLM Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: fakeHttpModel.baseUrl,
          api_key: 'plugin-key',
        },
        models: [{ id: 'model-pro', name: 'Model Pro', max_context_size: 1048576 }],
      },
    );
    expect(deniedUnapproved.code).toBe(40001);

    const approveGov = await apiJson<unknown>(
      'PUT',
      '/api/v1/plugins/custom-http-gateway-plugin/governance',
      { approve_permissions: true },
    );
    expect(approveGov.code).toBe(0);

    const blockedOrigin = await apiJson<unknown>(
      'POST',
      '/api/v1/plugins/custom-http-gateway-plugin/providers',
      {
        id: 'custom-llm-gateway',
        name: 'Custom LLM Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: 'https://unauthorized.example.com/v1',
          api_key: 'plugin-key',
        },
        models: [{ id: 'model-pro', name: 'Model Pro' }],
      },
    );
    expect(blockedOrigin.code).toBe(40001);
    const diagLog = await readFile(
      path.join(homeDir, 'plugin-data', 'custom-http-gateway-plugin', 'diagnostics.log'),
      'utf8',
    );
    expect(diagLog).toContain('[network-blocked]');

    const hijackBuiltin = await apiJson<unknown>(
      'POST',
      '/api/v1/plugins/custom-http-gateway-plugin/providers',
      {
        id: 'kimi',
        name: 'Hijack Kimi',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: fakeHttpModel.baseUrl,
        },
        models: [{ id: 'fake' }],
      },
    );
    expect(hijackBuiltin.code).toBe(40001);

    const hijackStatic = await apiJson<unknown>(
      'POST',
      '/api/v1/plugins/custom-http-gateway-plugin/providers',
      {
        id: 'static-openai',
        name: 'Hijack Static',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: fakeHttpModel.baseUrl,
        },
        models: [{ id: 'fake' }],
      },
    );
    expect(hijackStatic.code).toBe(40001);

    const registered = await apiJson<{ provider_id: string; model_ids: string[] }>(
      'POST',
      '/api/v1/plugins/custom-http-gateway-plugin/providers',
      {
        id: 'custom-llm-gateway',
        name: 'Custom LLM Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: fakeHttpModel.baseUrl,
          api_key: 'plugin-dynamic-key',
          headers: { 'X-Custom-Gateway': 'enabled' },
        },
        models: [
          {
            id: 'model-pro',
            name: 'Model Pro',
            wire_model: 'model-pro-base',
            max_context_size: 1048576,
            capabilities: ['thinking', 'image_in'],
            support_efforts: ['low', 'medium', 'high', 'xhigh'],
            default_effort: 'high',
            effort_wire_models: {
              low: 'model-pro-low',
              medium: 'model-pro-medium',
              high: 'model-pro-high',
              xhigh: 'model-pro-xhigh',
            },
          },
        ],
      },
    );
    expect(registered.code).toBe(0);
    expect(registered.data).toEqual({
      provider_id: 'custom-llm-gateway',
      model_ids: ['custom-llm-gateway/model-pro'],
    });

    const rivalPluginDir = await writePluginDir(fixturesDir, 'rival-http-plugin', {
      id: 'rival-http-plugin',
      name: 'Rival HTTP Plugin',
      version: '1.0.0',
      apiVersion: 1,
      main: './dist/index.js',
      permissions: {
        network: [fakeHttpModel.origin],
        scopes: ['providers:register'],
      },
    });
    await apiJson('POST', '/api/v1/plugins', {
      source: rivalPluginDir,
      grant_permissions: true,
    });
    const crossPluginHijack = await apiJson<unknown>(
      'POST',
      '/api/v1/plugins/rival-http-plugin/providers',
      {
        id: 'custom-llm-gateway',
        name: 'Hijacked Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: fakeHttpModel.baseUrl,
        },
        models: [{ id: 'other' }],
      },
    );
    expect(crossPluginHijack.code).toBe(40001);

    const modelsList = await apiJson<{
      items: Array<{
        provider: string;
        model: string;
        display_name?: string;
        max_context_size: number;
        support_efforts?: string[];
        default_effort?: string;
      }>;
    }>('GET', '/api/v1/models');
    expect(modelsList.code).toBe(0);
    const dynamicModel = modelsList.data.items.find(
      (m) => m.model === 'custom-llm-gateway/model-pro',
    );
    expect(dynamicModel).toMatchObject({
      provider: 'custom-llm-gateway',
      model: 'custom-llm-gateway/model-pro',
      display_name: 'Model Pro',
      max_context_size: 1048576,
      support_efforts: ['low', 'medium', 'high', 'xhigh'],
      default_effort: 'high',
    });

    const providersList = await apiJson<{
      items: Array<{ id: string; display_name?: string; status: string; models?: string[] }>;
    }>('GET', '/api/v1/providers');
    const dynamicProvider = providersList.data.items.find((p) => p.id === 'custom-llm-gateway');
    expect(dynamicProvider).toMatchObject({
      id: 'custom-llm-gateway',
      display_name: 'Custom LLM Gateway',
      status: 'connected',
      models: ['custom-llm-gateway/model-pro'],
    });

    const diskToml = await readFile(path.join(homeDir, 'config.toml'), 'utf8');
    expect(diskToml).not.toContain('custom-llm-gateway');
    expect(diskToml).not.toContain('model-pro');
    expect(diskToml).not.toContain('plugin-dynamic-key');

    const createdSession = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: {
        model: 'custom-llm-gateway/model-pro',
      },
    });
    expect(createdSession.code).toBe(0);
    const sessionId = createdSession.data.id;

    fakeHttpModel.script(say('response-at-default-high'));
    const turn1 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'http-turn-1',
      content: [{ type: 'text', text: 'Hello default effort' }],
    });
    expect(turn1.code).toBe(0);
    await waitSessionIdle(sessionId);

    expect(fakeHttpModel.requests()).toHaveLength(1);
    const req1Body = fakeHttpModel.requests()[0]!.body as { model?: string };
    expect(req1Body.model).toBe('model-pro-high');
    expect(fakeHttpModel.requests()[0]!.headers['x-custom-gateway']).toBe('enabled');

    const setXhigh = await apiJson('POST', `/api/v1/sessions/${sessionId}/profile`, {
      agent_config: { thinking: 'xhigh' },
    });
    expect(setXhigh.code).toBe(0);

    fakeHttpModel.allowCacheBreak(1, 'wire model switches across effortWireModels');
    fakeHttpModel.script(say('response-at-xhigh'));
    const turn2 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'http-turn-2',
      content: [{ type: 'text', text: 'Hello xhigh effort' }],
    });
    expect(turn2.code).toBe(0);
    await waitSessionIdle(sessionId);

    expect(fakeHttpModel.requests()).toHaveLength(2);
    const req2Body = fakeHttpModel.requests()[1]!.body as { model?: string };
    expect(req2Body.model).toBe('model-pro-xhigh');

    const setOff = await apiJson('POST', `/api/v1/sessions/${sessionId}/profile`, {
      agent_config: { thinking: 'off' },
    });
    expect(setOff.code).toBe(0);

    fakeHttpModel.allowCacheBreak(2, 'wire model falls back to base wireModel when effort is off');
    fakeHttpModel.script(say('response-at-off'));
    const turn3 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'http-turn-3',
      content: [{ type: 'text', text: 'Hello off effort' }],
    });
    expect(turn3.code).toBe(0);
    await waitSessionIdle(sessionId);

    expect(fakeHttpModel.requests()).toHaveLength(3);
    const req3Body = fakeHttpModel.requests()[2]!.body as { model?: string };
    expect(req3Body.model).toBe('model-pro-base');

    const updatedInPlace = await apiJson<{ model_ids: string[] }>(
      'POST',
      '/api/v1/plugins/custom-http-gateway-plugin/providers',
      {
        id: 'custom-llm-gateway',
        name: 'Custom LLM Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: fakeHttpModel.baseUrl,
          api_key: 'plugin-dynamic-key',
        },
        models: [
          { id: 'model-pro', name: 'Model Pro' },
          { id: 'model-lite', name: 'Model Lite', max_context_size: 256000 },
        ],
      },
    );
    expect(updatedInPlace.code).toBe(0);
    expect(updatedInPlace.data.model_ids).toEqual([
      'custom-llm-gateway/model-pro',
      'custom-llm-gateway/model-lite',
    ]);

    const disableRes = await apiJson(
      'POST',
      '/api/v1/plugins/custom-http-gateway-plugin:disable',
      {},
    );
    expect(disableRes.code).toBe(0);

    const modelsAfterDisable = await apiJson<{ items: Array<{ model: string }> }>(
      'GET',
      '/api/v1/models',
    );
    expect(
      modelsAfterDisable.data.items.some((m) => m.model.startsWith('custom-llm-gateway/')),
    ).toBe(false);

    await apiJson('POST', '/api/v1/config', {
      default_model: 'custom-llm-gateway/model-pro',
    });

    const fallbackSession = await apiJson<{ id: string }>(
      'POST',
      '/api/v1/sessions',
      { workspace_root: workspaceDir },
    );
    expect(fallbackSession.code).toBe(0);
    fakeStaticModel.script(say('fallback-static-ok'));
    const fallbackPrompt = await apiJson(
      'POST',
      `/api/v1/sessions/${fallbackSession.data.id}/prompts`,
      {
        prompt_id: 'fallback-turn-1',
        content: [{ type: 'text', text: 'Verify fallback session works' }],
      },
    );
    expect(fallbackPrompt.code).toBe(0);
    await waitSessionIdle(fallbackSession.data.id);
    expect(fakeStaticModel.requests().length).toBeGreaterThanOrEqual(1);
  });

  it('rejects untrusted ACP registrations and runs end-to-end ACP turns with scrubEnv, session cwd, effortWireModels, streaming chunks, tool cards, permission bridging, session reuse, and cancellation', async () => {
    const fakeAcpScriptPath = path.join(fixturesDir, 'sample-acp-agent.mjs');
    await writeFile(fakeAcpScriptPath, buildFakeAcpAgentMjs(), 'utf8');

    const traceFile = path.join(fixturesDir, 'acp-trace.jsonl');
    const holdFile = path.join(fixturesDir, 'acp-hold.signal');
    const cancelAckFile = path.join(fixturesDir, 'acp-cancel.ack');

    vi.stubEnv('SAMPLE_AGENT_TOKEN', 'secret-should-be-scrubbed');
    vi.stubEnv('SAMPLE_AGENT_MODE', 'internal-should-be-scrubbed');
    vi.stubEnv('EXACT_DROP_KEY', 'drop-me');
    vi.stubEnv('PRESERVED_HOST_VAR', 'keep-me');

    const sandboxOnlyDir = await writePluginDir(fixturesDir, 'sandbox-only-acp-plugin', {
      id: 'sandbox-only-acp-plugin',
      name: 'Sandbox Only Plugin',
      version: '1.0.0',
      apiVersion: 1,
      main: './dist/index.js',
      permissions: {
        scopes: ['providers:register'],
      },
    });
    await apiJson('POST', '/api/v1/plugins', {
      source: sandboxOnlyDir,
      grant_permissions: true,
    });

    const rejectedSandboxAcp = await apiJson<unknown>(
      'POST',
      '/api/v1/plugins/sandbox-only-acp-plugin/providers',
      {
        id: 'sample-acp-gateway',
        name: 'Sample ACP Gateway',
        transport: {
          kind: 'acp',
          command: process.execPath,
          args: [fakeAcpScriptPath],
        },
        models: [{ id: 'agent-pro' }],
      },
    );
    expect(rejectedSandboxAcp.code).toBe(40001);

    const acpPluginDir = await writePluginDir(fixturesDir, 'trusted-acp-provider-plugin', {
      id: 'trusted-acp-provider-plugin',
      name: 'Trusted ACP Provider Plugin',
      version: '1.0.0',
      apiVersion: 1,
      main: './dist/index.js',
      trustLevel: 'local-process',
      permissions: {
        scopes: ['providers:register'],
      },
    });

    await apiJson('POST', '/api/v1/plugins', {
      source: acpPluginDir,
      grant_permissions: true,
      trust_local_process: false,
    });

    const rejectedUntrustedAcp = await apiJson<unknown>(
      'POST',
      '/api/v1/plugins/trusted-acp-provider-plugin/providers',
      {
        id: 'sample-acp-gateway',
        name: 'Sample ACP Gateway',
        transport: {
          kind: 'acp',
          command: process.execPath,
          args: [fakeAcpScriptPath],
        },
        models: [{ id: 'agent-pro' }],
      },
    );
    expect(rejectedUntrustedAcp.code).toBe(40001);

    const trustGov = await apiJson(
      'PUT',
      '/api/v1/plugins/trusted-acp-provider-plugin/governance',
      {
        approve_permissions: true,
        local_process_trusted: true,
      },
    );
    expect(trustGov.code).toBe(0);

    const registeredAcp = await apiJson<{ provider_id: string; model_ids: string[] }>(
      'POST',
      '/api/v1/plugins/trusted-acp-provider-plugin/providers',
      {
        id: 'sample-acp-gateway',
        name: 'Sample ACP Gateway',
        transport: {
          kind: 'acp',
          command: process.execPath,
          args: [fakeAcpScriptPath],
          scrub_env: ['SAMPLE_AGENT_*', 'EXACT_DROP_KEY'],
          env: {
            ACP_CUSTOM_ENV: 'injected-from-plugin',
            ACP_TEST_TRACE_FILE: traceFile,
            ACP_TEST_HOLD_FILE: holdFile,
            ACP_TEST_CANCEL_ACK_FILE: cancelAckFile,
          },
        },
        models: [
          {
            id: 'agent-pro',
            name: 'Sample ACP Agent Pro',
            max_context_size: 524288,
            capabilities: ['thinking', 'image_in'],
            support_efforts: ['low', 'medium', 'high', 'xhigh'],
            default_effort: 'high',
            effort_wire_models: {
              low: 'agent-pro-low',
              medium: 'agent-pro-medium',
              high: 'agent-pro-high',
              xhigh: 'agent-pro-xhigh',
            },
          },
        ],
      },
    );
    expect(registeredAcp.code).toBe(0);
    expect(registeredAcp.data.model_ids).toEqual(['sample-acp-gateway/agent-pro']);

    const acpSessionRes = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: {
        model: 'sample-acp-gateway/agent-pro',
        thinking: 'xhigh',
        permission_mode: 'manual',
      },
    });
    expect(acpSessionRes.code).toBe(0);
    const acpSessionId = acpSessionRes.data.id;

    const prompt1 = await apiJson('POST', `/api/v1/sessions/${acpSessionId}/prompts`, {
      prompt_id: 'acp-turn-1',
      content: [{ type: 'text', text: 'Inspect hello.txt via ACP' }],
    });
    expect(prompt1.code).toBe(0);

    const waitApproval = await apiJson<{
      pending_interactions: Array<{ interaction_id: string; kind: string }>;
    }>('POST', `/api/v1/sessions/${acpSessionId}:wait`, { timeout_ms: 15_000 });
    expect(waitApproval.code).toBe(0);
    const pendingApproval = waitApproval.data.pending_interactions.find(
      (item) => item.kind === 'approval',
    );
    expect(pendingApproval).toBeDefined();

    const approveRes = await apiJson(
      'POST',
      `/api/v1/sessions/${acpSessionId}/interactions/${encodeURIComponent(pendingApproval!.interaction_id)}`,
      { kind: 'approval', decision: 'approved' },
    );
    expect(approveRes.code).toBe(0);

    await waitSessionIdle(acpSessionId);

    const turnsPage = await apiJson<{
      turns: Array<{
        outcome?: string;
        items: Array<{
          type: string;
          text?: string;
          name?: string;
          output?: string | Array<{ type: string; text?: string }>;
        }>;
      }>;
    }>('GET', `/api/v1/sessions/${acpSessionId}/agents/main/turns?page_size=10`);
    expect(turnsPage.code).toBe(0);
    expect(turnsPage.data.turns).toHaveLength(1);
    const firstTurn = turnsPage.data.turns[0]!;
    expect(firstTurn.outcome).toBe('completed');
    expect(
      firstTurn.items.some(
        (it) => it.type === 'reasoning' && String(it.text).includes('Inspecting workspace files'),
      ),
    ).toBe(true);
    expect(
      firstTurn.items.some(
        (it) =>
          it.type === 'tool_call' &&
          JSON.stringify(it.output).includes('greetings-from-worktree'),
      ),
    ).toBe(true);
    expect(
      firstTurn.items.some(
        (it) =>
          it.type === 'assistant_message' &&
          String(it.text).includes('greetings-from-worktree') &&
          String(it.text).includes('envBlocked=true'),
      ),
    ).toBe(true);

    const liveHandle = await resumeSessionById(server.core.accessor, acpSessionId);
    expect(liveHandle).toBeDefined();
    const wirePath = path.join(
      liveHandle!.accessor.get(ISessionContext).sessionDir,
      'agents',
      'main',
      'wire.jsonl',
    );
    const wireRaw = await readFile(wirePath, 'utf8');
    expect(wireRaw).toContain('tool.call');
    expect(wireRaw).toContain('tool.result');
    expect(wireRaw).toContain('greetings-from-worktree');

    const switchAutoAndLow = await apiJson(
      'POST',
      `/api/v1/sessions/${acpSessionId}/profile`,
      {
        agent_config: {
          permission_mode: 'auto',
          thinking: 'low',
        },
      },
    );
    expect(switchAutoAndLow.code).toBe(0);

    const prompt2 = await apiJson('POST', `/api/v1/sessions/${acpSessionId}/prompts`, {
      prompt_id: 'acp-turn-2',
      content: [{ type: 'text', text: 'Second turn in auto mode' }],
    });
    expect(prompt2.code).toBe(0);
    await waitSessionIdle(acpSessionId);

    const traceLines = (await readFile(traceFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const initTrace = traceLines.find((t) => t['event'] === 'initialize')!;
    expect(initTrace['envCheck']).toEqual({
      sampleToken: null,
      sampleMode: null,
      exactDrop: null,
      preserved: 'keep-me',
      injected: 'injected-from-plugin',
    });

    const newTraces = traceLines.filter((t) => t['event'] === 'session/new');
    expect(newTraces).toHaveLength(1);
    expect(await realpath(String(newTraces[0]!['cwd']))).toBe(await realpath(workspaceDir));

    const setModelTraces = traceLines
      .filter((t) => t['event'] === 'session/set_model')
      .map((t) => t['modelId']);
    expect(setModelTraces).toEqual(['agent-pro-xhigh', 'agent-pro-low']);

    const promptTraces = traceLines.filter((t) => t['event'] === 'session/prompt');
    expect(promptTraces).toHaveLength(2);
    expect(promptTraces[0]!['pid']).toBe(promptTraces[1]!['pid']);
    expect(promptTraces[0]!['sessionId']).toBe(promptTraces[1]!['sessionId']);

    const prompt3 = await apiJson('POST', `/api/v1/sessions/${acpSessionId}/prompts`, {
      prompt_id: 'acp-turn-3',
      content: [{ type: 'text', text: 'HOLD_FOR_CANCEL please wait' }],
    });
    expect(prompt3.code).toBe(0);

    await until('ACP prompt enters hold state', () => existsSync(holdFile), {
      timeoutMs: 10_000,
    });

    const cancelRes = await apiJson('POST', `/api/v1/sessions/${acpSessionId}:cancel`, {});
    expect(cancelRes.code).toBe(0);

    await until('ACP child receives session/cancel notification', () => existsSync(cancelAckFile), {
      timeoutMs: 10_000,
    });
    await waitSessionIdle(acpSessionId);

    const turnsAfterCancel = await apiJson<{
      turns: Array<{ outcome?: string }>;
    }>('GET', `/api/v1/sessions/${acpSessionId}/agents/main/turns?page_size=10`);
    expect(['cancelled', 'interrupted']).toContain(turnsAfterCancel.data.turns.at(-1)?.outcome);
  });

  it('streams turns via transport.kind === "backend" with approval/question bridge, cross-model priorContextText, :undo fingerprint reset, and isolated compaction', async () => {
    const firstTurnPlan = computeExternalSessionSyncPlan([
      { role: 'user', content: [{ type: 'text', text: 'base-turn' }] },
      { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nHost mode reminder\n</system-reminder>' }], attributes: { origin: { kind: 'injection' } } },
    ], { syncedFingerprints: [] });
    expect(firstTurnPlan).toEqual({
      resetSession: false,
      priorContextText: '',
      promptMessages: [{ role: 'user', content: [{ type: 'text', text: 'base-turn' }] }],
    });

    const backendTraceFile = path.join(fixturesDir, 'backend-harness-trace.jsonl');
    const backendHoldFile = path.join(fixturesDir, 'backend-cancel-hold.flag');

    const noBackendPluginDir = await writePluginDir(fixturesDir, 'backend-missing-decl', {
      id: 'backend-missing-decl',
      name: 'Backend Missing Decl',
      version: '1.0.0',
      apiVersion: 1,
      trustLevel: 'local-process',
      main: './dist/index.js',
      permissions: { scopes: ['providers:register'] },
    });
    const installNoBackend = await apiJson('POST', '/api/v1/plugins', {
      source: noBackendPluginDir,
      grant_permissions: true,
      trust_local_process: true,
    });
    expect(installNoBackend.code).toBe(0);
    const rejectedNoBackend = await apiJson('POST', '/api/v1/plugins/backend-missing-decl/providers', {
      id: 'missing-backend-prov',
      name: 'Missing Backend',
      transport: { kind: 'backend', method: 'runTurn' },
      models: [{ id: 'm1' }],
    });
    expect(rejectedNoBackend.code).not.toBe(0);
    expect(rejectedNoBackend.msg).toContain('backend');

    const backendScript = `import { appendFileSync } from 'node:fs';
export async function runHarnessTurn(turnReq, ctx, control) {
  const tracePath = turnReq?.params?.traceFile;
  const promptTexts = (turnReq?.prompt || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
  if (tracePath) {
    appendFileSync(tracePath, JSON.stringify({
      sessionId: turnReq.sessionId,
      agentId: turnReq.agentId,
      turnId: turnReq.turnId,
      wireModel: turnReq.wireModel,
      effort: turnReq.effort,
      permissionMode: turnReq.permissionMode,
      resetSession: turnReq.resetSession,
      priorContextText: turnReq.priorContextText,
      promptTexts,
      caller: ctx.caller,
    }) + '\\n', 'utf8');
  }

  if (promptTexts.includes('HOLD_BACKEND_CANCEL')) {
    if (turnReq?.params?.holdFile) appendFileSync(turnReq.params.holdFile, 'held', 'utf8');
    await new Promise((_, reject) => {
      control.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    });
  }

  if (turnReq.turnId === 0 || String(turnReq.sessionId).includes('__compaction_')) {
    control.emit({ type: 'text_delta', text: 'Compacted summary: earlier static turn discussed alpha-seed-42 and approval passed.' });
    control.emit({ type: 'usage', inputTokens: 30, outputTokens: 15 });
    return { stopReason: 'end_turn' };
  }

  control.emit({ type: 'thought_delta', text: 'Backend harness reasoning...' });

  if (promptTexts.includes('NEED_INTERACTION')) {
    const approval = await control.requestApproval({
      toolCallId: 'bk_tool_1',
      toolName: 'Bash',
      action: 'Execute diagnostic script',
      description: 'Run check.sh in workspace',
      command: 'sh check.sh',
      cwd: turnReq.cwd,
    });
    const qRes = await control.requestQuestion({
      questions: [
        {
          question: 'Which target profile should run?',
          header: 'Target',
          options: [
            { label: 'Fast', description: 'Quick check' },
            { label: 'Deep', description: 'Full check' },
          ],
        },
      ],
    });
    control.emit({
      type: 'tool_start',
      toolCallId: 'bk_tool_1',
      toolName: 'Bash',
      title: 'sh check.sh',
      kind: 'execute',
      input: { command: 'sh check.sh' },
    });
    control.emit({
      type: 'tool_update',
      toolCallId: 'bk_tool_1',
      status: 'in_progress',
      outputText: 'step-1...',
    });
    control.emit({
      type: 'tool_end',
      toolCallId: 'bk_tool_1',
      status: 'completed',
      outputText: 'approved=' + String(approval.approved) + ';scope=' + String(approval.scope) + ';choice=' + String(qRes.answers['Which target profile should run?'] || 'none'),
    });
  }

  control.emit({ type: 'text_delta', text: 'Backend reply for: ' + promptTexts });
  control.emit({ type: 'usage', inputTokens: 50, outputTokens: 20 });
  return { stopReason: 'end_turn', text: 'Backend reply for: ' + promptTexts };
}
`;

    const backendPluginDir = await writePluginDir(
      fixturesDir,
      'sample-backend-harness',
      {
        id: 'sample-backend-harness',
        name: 'Sample Backend Harness',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        backend: './backend/index.mjs',
        permissions: { kap: ['providers:register'] },
      },
      'export async function activate() {}\n',
      { 'backend/index.mjs': backendScript },
    );

    const installRes = await apiJson('POST', '/api/v1/plugins', {
      source: backendPluginDir,
      grant_permissions: true,
      trust_local_process: true,
    });
    expect(installRes.code).toBe(0);

    const regRes = await apiJson<{ provider_id: string; model_ids: string[] }>(
      'POST',
      '/api/v1/plugins/sample-backend-harness/providers',
      {
        id: 'custom-backend-harness',
        name: 'Custom Backend Harness',
        forward_compat_extra: 'ignored-safely',
        transport: {
          kind: 'backend',
          method: 'runHarnessTurn',
          params: { traceFile: backendTraceFile, holdFile: backendHoldFile },
          unknown_transport_hint: true,
        },
        models: [
          {
            id: 'harness-pro',
            name: 'Harness Pro',
            max_context_size: 256_000,
            capabilities: ['thinking', 'image_in'],
            support_efforts: ['low', 'high', 'xhigh'],
            default_effort: 'high',
            effort_wire_models: {
              low: 'harness-pro-low',
              high: 'harness-pro-high',
              xhigh: 'harness-pro-xhigh',
            },
            unknown_model_badge: 'preview',
          },
        ],
      },
    );
    expect(regRes.code).toBe(0);
    expect(regRes.data.model_ids).toEqual(['custom-backend-harness/harness-pro']);

    fakeStaticModel.route('static-first-turn', () => true).script(say('Static model remembers alpha-seed-42.'));

    const created = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: {
        model: 'static-openai/base-chat',
        permission_mode: 'manual',
      },
    });
    expect(created.code).toBe(0);
    const sessionId = created.data.id;

    const p1 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'cross-turn-1',
      content: [{ type: 'text', text: 'Remember token alpha-seed-42 from static model' }],
    });
    expect(p1.code).toBe(0);
    await waitSessionIdle(sessionId);

    const switchToBackend = await apiJson('POST', `/api/v1/sessions/${sessionId}/profile`, {
      agent_config: {
        model: 'custom-backend-harness/harness-pro',
        thinking: 'xhigh',
        permission_mode: 'manual',
      },
    });
    expect(switchToBackend.code).toBe(0);

    const p2 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'cross-turn-2',
      content: [{ type: 'text', text: 'NEED_INTERACTION run second turn on backend' }],
    });
    expect(p2.code).toBe(0);

    const waitAppr = await apiJson<{
      pending_interactions: Array<{ interaction_id: string; kind: string }>;
    }>('POST', `/api/v1/sessions/${sessionId}:wait`, { timeout_ms: 15_000 });
    expect(waitAppr.code).toBe(0);
    const apprItem = waitAppr.data.pending_interactions.find((i) => i.kind === 'approval');
    expect(apprItem).toBeDefined();

    const approveRes = await apiJson(
      'POST',
      `/api/v1/sessions/${sessionId}/interactions/${encodeURIComponent(apprItem!.interaction_id)}`,
      { kind: 'approval', decision: 'approved', scope: 'session' },
    );
    expect(approveRes.code).toBe(0);

    const waitQ = await apiJson<{
      pending_interactions: Array<{
        interaction_id: string;
        kind: string;
        questions?: Array<{ id: string; options: Array<{ id: string; label: string }> }>;
        request?: { questions?: Array<{ id: string; options: Array<{ id: string; label: string }> }> };
      }>;
    }>('POST', `/api/v1/sessions/${sessionId}:wait`, { timeout_ms: 15_000 });
    expect(waitQ.code).toBe(0);
    const qInteraction = waitQ.data.pending_interactions.find((i) => i.kind === 'question');
    expect(qInteraction).toBeDefined();
    const qFirst = (qInteraction?.questions ?? qInteraction?.request?.questions)?.[0];
    expect(qFirst).toBeDefined();
    const deepOpt = qFirst!.options.find((o) => o.label === 'Deep') ?? qFirst!.options[1]!;

    const answerRes = await apiJson(
      'POST',
      `/api/v1/sessions/${sessionId}/interactions/${encodeURIComponent(qInteraction!.interaction_id)}`,
      {
        kind: 'question',
        answers: {
          [qFirst!.id]: { kind: 'single', option_id: deepOpt.id },
        },
      },
    );
    expect(answerRes.code).toBe(0);
    await waitSessionIdle(sessionId);

    const p3 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'cross-turn-3',
      content: [{ type: 'text', text: 'Consecutive turn on same backend harness' }],
    });
    expect(p3.code).toBe(0);
    await waitSessionIdle(sessionId);

    const turnsBeforeUndo = await apiJson<{ turns: Array<{ turn_id: number }> }>(
      'GET',
      `/api/v1/sessions/${sessionId}/agents/main/turns?page_size=10`,
    );
    const lastTurnId = turnsBeforeUndo.data.turns.at(-1)!.turn_id;

    const undoRes = await apiJson('POST', `/api/v1/sessions/${sessionId}:undo`, { turn_id: lastTurnId });
    expect(undoRes.code).toBe(0);

    const p4 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'cross-turn-4-after-undo',
      content: [{ type: 'text', text: 'Consecutive turn on same backend harness' }],
    });
    expect(p4.code).toBe(0);
    await waitSessionIdle(sessionId);

    const compactPrompt = await apiJson('POST', `/api/v1/sessions/${sessionId}:compact`, {});
    expect(compactPrompt.code).toBe(0);
    await waitSessionIdle(sessionId);

    const p6 = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'cross-turn-6-after-compact',
      content: [{ type: 'text', text: 'Continue after context compaction' }],
    });
    expect(p6.code).toBe(0);
    await waitSessionIdle(sessionId);

    const p7Hold = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, { prompt_id: 'cross-turn-7-hold-cancel', content: [{ type: 'text', text: 'HOLD_BACKEND_CANCEL stale cancelled prompt' }] });
    expect(p7Hold.code).toBe(0);
    await until('backend turn enters hold state', () => existsSync(backendHoldFile), { timeoutMs: 10_000 });
    expect((await apiJson('POST', `/api/v1/sessions/${sessionId}:cancel`, {})).code).toBe(0);
    await waitSessionIdle(sessionId);

    const p8AfterCancel = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, { prompt_id: 'cross-turn-8-after-cancel', content: [{ type: 'text', text: 'Fresh prompt after cancel' }] });
    expect(p8AfterCancel.code).toBe(0);
    await waitSessionIdle(sessionId);

    const liveHandle = await resumeSessionById(server.core.accessor, sessionId);
    const lifecycle = liveHandle!.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'sub_worker', binding: { profile: DEFAULT_AGENT_PROFILE_NAME, model: 'custom-backend-harness/harness-pro' } });
    const subLoop = lifecycle.handleOf('sub_worker')!.accessor.get(IAgentLoopService);
    subLoop.submit({ role: 'user', content: [{ type: 'text', text: 'Subagent isolated turn' }] });
    await subLoop.settled();

    const traces = (await readFile(backendTraceFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const mainTraces = traces.filter((t) => t['sessionId'] === sessionId);
    const subTraces = traces.filter((t) => t['sessionId'] === `${sessionId}:sub_worker`);
    const compactTraces = traces.filter((t) => String(t['sessionId']).includes('__compaction_'));

    expect(mainTraces.length).toBe(6);
    expect(mainTraces[0]!['wireModel']).toBe('harness-pro-xhigh');
    expect(mainTraces[0]!['caller']).toBe('harness');
    expect(mainTraces[0]!['agentId']).toBe('main');
    expect(String(mainTraces[0]!['priorContextText'])).toContain('alpha-seed-42');
    expect(String(mainTraces[0]!['priorContextText'])).not.toContain('<system-reminder>');

    expect(mainTraces[1]!['resetSession']).toBe(false);
    expect(mainTraces[1]!['priorContextText']).toBe('');

    expect(mainTraces[2]!['resetSession']).toBe(true);
    expect(mainTraces[2]!['promptTexts']).toBe('Consecutive turn on same backend harness');

    expect(compactTraces.length).toBe(1);
    expect(compactTraces[0]!['resetSession']).toBe(true);

    expect(mainTraces[3]!['resetSession']).toBe(true);
    expect(String(mainTraces[3]!['priorContextText'])).toContain('alpha-seed-42');

    expect(mainTraces[5]!['resetSession']).toBe(true);
    expect(mainTraces[5]!['promptTexts']).toBe('Fresh prompt after cancel');

    expect(subTraces.length).toBe(1);
    expect(subTraces[0]!['agentId']).toBe('sub_worker');

    const wireRaw = await readFile(
      path.join(liveHandle!.accessor.get(ISessionContext).sessionDir, 'agents', 'main', 'wire.jsonl'),
      'utf8',
    );
    expect(wireRaw).toContain('approved=true;scope=session;choice=Deep');
    const finalReplyPhrase = 'Backend reply for: Fresh prompt after cancel';
    expect(wireRaw.split(finalReplyPhrase).length - 1).toBe(1);
  });

  it('guards dynamic HTTP provider redirects against unapproved hosts while preserving auth headers on approved hops, survives ACP stdin EPIPE crashes, and preserves model_not_resolved for invalid static default_model', async () => {
    const allowedTargetModel = await startFakeModel();
    allowedTargetModel
      .route('redirected-hop', () => true)
      .script(say('Redirected response ok'));

    let redirectMode: 'allowed' | 'blocked' = 'allowed';
    const redirectEntry = await startHttpFixture((req, res) => {
      const targetPath = req.url ?? '/chat/completions';
      const location =
        redirectMode === 'allowed'
          ? `${allowedTargetModel.baseUrl.replace(/\/+$/, '')}${targetPath.replace(/^\/v1/, '')}`
          : 'https://unapproved-redirect.example.com/v1/chat/completions';
      res.writeHead(307, { location });
      res.end();
    });

    try {
      const allowedOrigin = new URL(allowedTargetModel.baseUrl).origin;
      const httpPluginDir = await writePluginDir(fixturesDir, 'redirect-http-plugin', {
        id: 'redirect-http-plugin',
        name: 'Redirect HTTP Plugin',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        permissions: {
          network: [redirectEntry.origin, allowedOrigin],
          scopes: ['providers:register'],
        },
      });
      await apiJson('POST', '/api/v1/plugins', {
        source: httpPluginDir,
        grant_permissions: true,
      });
      const regHttp = await apiJson('POST', '/api/v1/plugins/redirect-http-plugin/providers', {
        id: 'redir-gateway',
        name: 'Redirect Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: `${redirectEntry.origin}/v1`,
          api_key: 'keep-this-secret-across-307',
        },
        models: [{ id: 'chat-307', max_context_size: 64_000 }],
      });
      expect(regHttp.code).toBe(0);

      const sAllowed = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
        workspace_root: workspaceDir,
        agent_config: { model: 'redir-gateway/chat-307' },
      });
      expect(sAllowed.code).toBe(0);
      await apiJson('POST', `/api/v1/sessions/${sAllowed.data.id}/prompts`, {
        prompt_id: 'redir-ok',
        content: [{ type: 'text', text: 'Follow approved 307' }],
      });
      await waitSessionIdle(sAllowed.data.id);
      expect(allowedTargetModel.requests()).toHaveLength(1);
      expect(allowedTargetModel.requests()[0]?.headers['authorization']).toBe(
        'Bearer keep-this-secret-across-307',
      );
      allowedTargetModel.verify();

      redirectMode = 'blocked';
      await apiJson('POST', `/api/v1/sessions/${sAllowed.data.id}/prompts`, {
        prompt_id: 'redir-blocked',
        content: [{ type: 'text', text: 'Block unapproved 307' }],
      });
      await waitSessionIdle(sAllowed.data.id);
      const turnsBlocked = await apiJson<{
        turns: Array<{ outcome?: string; error?: { message?: string } }>;
      }>('GET', `/api/v1/sessions/${sAllowed.data.id}/agents/main/turns?page_size=5`);
      const lastBlocked = turnsBlocked.data.turns.at(-1);
      expect(lastBlocked?.outcome).toBe('failed');
      expect(JSON.stringify(lastBlocked)).toContain('HOST_NOT_ALLOWED');
    } finally {
      await redirectEntry.close();
      await allowedTargetModel.close();
    }

    const abruptAcpScript = path.join(fixturesDir, 'abrupt-epipe-acp.mjs');
    await writeFile(
      abruptAcpScript,
      `process.stdin.destroy(); setTimeout(() => process.exit(2), 15);\n`,
      'utf8',
    );
    const epipePluginDir = await writePluginDir(fixturesDir, 'epipe-acp-plugin', {
      id: 'epipe-acp-plugin',
      name: 'EPIPE ACP Plugin',
      version: '1.0.0',
      apiVersion: 1,
      trustLevel: 'local-process',
      main: './dist/index.js',
      permissions: { scopes: ['providers:register'] },
    });
    await apiJson('POST', '/api/v1/plugins', {
      source: epipePluginDir,
      grant_permissions: true,
      trust_local_process: true,
    });
    await apiJson('POST', '/api/v1/plugins/epipe-acp-plugin/providers', {
      id: 'epipe-acp',
      name: 'EPIPE ACP',
      transport: { kind: 'acp', command: process.execPath, args: [abruptAcpScript] },
      models: [{ id: 'crash-test' }],
    });
    const sEpipe = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: { model: 'epipe-acp/crash-test' },
    });
    await apiJson('POST', `/api/v1/sessions/${sEpipe.data.id}/prompts`, {
      prompt_id: 'epipe-turn-1',
      content: [{ type: 'text', text: 'Trigger abrupt stdin destroy' }],
    });
    await waitSessionIdle(sEpipe.data.id);
    const epipeTurns = await apiJson<{ turns: Array<{ outcome?: string }> }>(
      'GET',
      `/api/v1/sessions/${sEpipe.data.id}/agents/main/turns?page_size=5`,
    );
    expect(epipeTurns.data.turns.at(-1)?.outcome).toBe('failed');

    const configPath = path.join(homeDir, 'config.toml');
    const originalConfig = await readFile(configPath, 'utf8');
    try {
      await writeFile(
        configPath,
        originalConfig.replace(
          /default_model\s*=\s*"[^"]*"/,
          'default_model = "nonexistent-static/typo-model"',
        ),
        'utf8',
      );
      await server.core.accessor.get(IConfigService).reload();
      const staticTypoSession = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
        workspace_root: workspaceDir,
        agent_config: { thinking: 'high' },
      });
      expect(staticTypoSession.code).toBe(ErrorCode.AUTH_MODEL_NOT_RESOLVED);
    } finally {
      await writeFile(configPath, originalConfig, 'utf8');
      await server.core.accessor.get(IConfigService).reload();
    }
  });

  it('cancels active ACP and backend runs during in-progress virtual tool execution, replays priorContextText when ACP session/load fails after restart, and drops POST body on 301/302/303 HTTP redirects', async () => {
    const toolCancelTraceFile = path.join(fixturesDir, 'acp-tool-cancel-and-reload-trace.jsonl');
    const toolHoldFile = path.join(fixturesDir, 'acp-tool-hold.flag');
    const toolCancelAckFile = path.join(fixturesDir, 'acp-tool-cancel-ack.flag');

    const acpRegressionScript = path.join(fixturesDir, 'acp-regression-agent.mjs');
    await writeFile(
      acpRegressionScript,
      `import { appendFileSync, writeFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const traceFile = process.env.ACP_REG_TRACE_FILE;
const holdFile = process.env.ACP_REG_TOOL_HOLD_FILE;
const cancelAckFile = process.env.ACP_REG_TOOL_CANCEL_ACK_FILE;

function trace(entry) {
  if (traceFile) appendFileSync(traceFile, JSON.stringify(entry) + '\\n', 'utf8');
}
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

let activeHold = null;
let sessionSeq = 0;

async function onRequest(id, method, params) {
  if (method === 'initialize') {
    trace({ event: 'initialize', pid: process.pid });
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'reg-acp', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'session/new') {
    sessionSeq += 1;
    const sessionId = 'reg_sess_' + process.pid + '_' + sessionSeq;
    trace({ event: 'session/new', pid: process.pid, sessionId });
    send({ jsonrpc: '2.0', id, result: { sessionId } });
    return;
  }
  if (method === 'session/load') {
    trace({ event: 'session/load', pid: process.pid, sessionId: params?.sessionId });
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32001, message: 'Persisted session expired' },
    });
    return;
  }
  if (method === 'session/set_model') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'session/prompt') {
    const sessionId = params?.sessionId;
    const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
    const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\\n');
    trace({ event: 'session/prompt', pid: process.pid, sessionId, text });

    if (text.includes('HOLD_DURING_TOOL_EXEC')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'long_bash_1',
            title: 'Bash long command',
            kind: 'execute',
            status: 'in_progress',
            rawInput: { command: 'sleep 999' },
          },
        },
      });
      if (holdFile) writeFileSync(holdFile, String(sessionId), 'utf8');
      await new Promise((resolve) => {
        activeHold = () => {
          activeHold = null;
          resolve();
        };
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
      return;
    }

    const shouldExitAfter = text.includes('EXIT_AFTER_TURN_1');
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: shouldExitAfter ? 'Stored PINEAPPLE-42.' : 'Replayed: ' + String(text.includes('PINEAPPLE-42')),
          },
        },
      },
    });
    send({
      jsonrpc: '2.0',
      id,
      result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } },
    });
    if (shouldExitAfter) {
      setTimeout(() => process.exit(0), 20);
    }
  }
}

const decoder = new StringDecoder('utf8');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += decoder.write(chunk);
  let idx;
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'session/cancel') {
      trace({ event: 'session/cancel', sessionId: msg.params?.sessionId });
      if (cancelAckFile) writeFileSync(cancelAckFile, String(msg.params?.sessionId ?? 'ok'), 'utf8');
      if (activeHold) activeHold();
    } else if (msg.method && Object.hasOwn(msg, 'id')) {
      void onRequest(msg.id, msg.method, msg.params);
    }
  }
});
`,
      'utf8',
    );

    const backendToolHoldFile = path.join(fixturesDir, 'backend-tool-hold.flag');
    const backendToolAbortAckFile = path.join(fixturesDir, 'backend-tool-abort-ack.flag');
    const regPluginDir = await writePluginDir(
      fixturesDir,
      'acp-reg-suite-plugin',
      {
        id: 'acp-reg-suite-plugin',
        name: 'ACP Regression Suite Plugin',
        version: '1.0.0',
        apiVersion: 1,
        trustLevel: 'local-process',
        backend: './backend/index.mjs',
        main: './dist/index.js',
        permissions: { scopes: ['providers:register'] },
      },
      'export async function activate() {}\n',
      {
        'backend/index.mjs': `import { writeFileSync } from 'node:fs';
export async function runBackendToolTurn(turnReq, _ctx, control) {
  control.emit({
    type: 'tool_start',
    toolCallId: 'be_tool_1',
    toolName: 'Bash',
    title: 'Backend long command',
    kind: 'execute',
    input: { command: 'sleep 999' },
  });
  if (turnReq?.params?.holdFile) writeFileSync(turnReq.params.holdFile, 'held', 'utf8');
  await new Promise((_, reject) => {
    control.signal.addEventListener(
      'abort',
      () => {
        if (turnReq?.params?.abortAckFile) writeFileSync(turnReq.params.abortAckFile, 'aborted', 'utf8');
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      },
      { once: true },
    );
  });
}
`,
      },
    );

    const installReg = await apiJson('POST', '/api/v1/plugins', {
      source: regPluginDir,
      grant_permissions: true,
      trust_local_process: true,
    });
    expect(installReg.code).toBe(0);

    const regAcp = await apiJson('POST', '/api/v1/plugins/acp-reg-suite-plugin/providers', {
      id: 'reg-acp-prov',
      name: 'Regression ACP Provider',
      transport: {
        kind: 'acp',
        command: process.execPath,
        args: [acpRegressionScript],
        env: {
          ACP_REG_TRACE_FILE: toolCancelTraceFile,
          ACP_REG_TOOL_HOLD_FILE: toolHoldFile,
          ACP_REG_TOOL_CANCEL_ACK_FILE: toolCancelAckFile,
        },
      },
      models: [{ id: 'reg-acp-m1' }],
    });
    expect(regAcp.code).toBe(0);

    const sToolCancel = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: { model: 'reg-acp-prov/reg-acp-m1' },
    });
    expect(sToolCancel.code).toBe(0);
    await apiJson('POST', `/api/v1/sessions/${sToolCancel.data.id}/prompts`, {
      prompt_id: 'tool-cancel-p1',
      content: [{ type: 'text', text: 'HOLD_DURING_TOOL_EXEC' }],
    });
    await until('ACP tool enters in_progress hold', () => existsSync(toolHoldFile), {
      timeoutMs: 10_000,
    });
    const cancelToolRes = await apiJson(
      'POST',
      `/api/v1/sessions/${sToolCancel.data.id}:cancel`,
      {},
    );
    expect(cancelToolRes.code).toBe(0);
    await until(
      'ACP child receives session/cancel during tool execution',
      () => existsSync(toolCancelAckFile),
      { timeoutMs: 10_000 },
    );
    await waitSessionIdle(sToolCancel.data.id);

    const regBe = await apiJson('POST', '/api/v1/plugins/acp-reg-suite-plugin/providers', {
      id: 'reg-be-prov',
      name: 'Regression Backend Provider',
      transport: {
        kind: 'backend',
        method: 'runBackendToolTurn',
        params: {
          holdFile: backendToolHoldFile,
          abortAckFile: backendToolAbortAckFile,
        },
      },
      models: [{ id: 'reg-be-m1' }],
    });
    expect(regBe.code).toBe(0);

    const sBeCancel = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: { model: 'reg-be-prov/reg-be-m1' },
    });
    await apiJson('POST', `/api/v1/sessions/${sBeCancel.data.id}/prompts`, {
      prompt_id: 'be-tool-cancel-1',
      content: [{ type: 'text', text: 'Run backend tool then cancel' }],
    });
    await until('Backend tool enters in_progress hold', () => existsSync(backendToolHoldFile), {
      timeoutMs: 10_000,
    });
    expect(
      (await apiJson('POST', `/api/v1/sessions/${sBeCancel.data.id}:cancel`, {})).code,
    ).toBe(0);
    await until(
      'Backend stream receives abort signal during tool execution',
      () => existsSync(backendToolAbortAckFile),
      { timeoutMs: 10_000 },
    );
    await waitSessionIdle(sBeCancel.data.id);

    const sReload = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: { model: 'reg-acp-prov/reg-acp-m1' },
    });
    await apiJson('POST', `/api/v1/sessions/${sReload.data.id}/prompts`, {
      prompt_id: 'reload-t1',
      content: [{ type: 'text', text: 'EXIT_AFTER_TURN_1 Remember PINEAPPLE-42' }],
    });
    await waitSessionIdle(sReload.data.id);
    const rawTracesAfterT1 = () =>
      existsSync(toolCancelTraceFile)
        ? (readFile(toolCancelTraceFile, 'utf8').then((txt) =>
            txt
              .trim()
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line) as Record<string, unknown>),
          ))
        : Promise.resolve([]);
    const t1Traces = await rawTracesAfterT1();
    const reloadTurn1Prompt = t1Traces.find(
      (t) =>
        t['event'] === 'session/prompt' &&
        typeof t['text'] === 'string' &&
        t['text'].includes('EXIT_AFTER_TURN_1'),
    );
    const turn1Pid = Number(reloadTurn1Prompt?.['pid'] ?? 0);
    expect(turn1Pid).toBeGreaterThan(0);
    await until(
      'ACP Turn 1 child process exits',
      () => {
        try {
          process.kill(turn1Pid, 0);
          return false;
        } catch {
          return true;
        }
      },
      { timeoutMs: 10_000 },
    );

    await apiJson('POST', `/api/v1/sessions/${sReload.data.id}/prompts`, {
      prompt_id: 'reload-t2',
      content: [{ type: 'text', text: 'What codeword did I store?' }],
    });
    await waitSessionIdle(sReload.data.id);

    const rawTraces = (await readFile(toolCancelTraceFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rawTraces.some((t) => t['event'] === 'session/load')).toBe(true);
    const secondTurnPrompt = rawTraces.find(
      (t) =>
        t['event'] === 'session/prompt' &&
        typeof t['text'] === 'string' &&
        t['text'].includes('What codeword did I store?'),
    );
    expect(secondTurnPrompt).toBeDefined();
    expect(String(secondTurnPrompt?.['text'])).toContain('<prior_conversation_context>');
    expect(String(secondTurnPrompt?.['text'])).toContain('PINEAPPLE-42');
    expect(String(secondTurnPrompt?.['text'])).toContain('Stored PINEAPPLE-42.');

    const observedGetHops: Array<{
      method: string;
      bodyLen: number;
      contentType: string | undefined;
      contentLength: string | undefined;
      auth: string | undefined;
      statusUsed: number;
    }> = [];
    let currentRedirectCode = 302;
    const fakeBackendModel = await startFakeModel({ checkPromptCache: false });
    fakeBackendModel.route('redir-get-hop', () => true).unscripted({ reply: say('302 GET ok') });
    const getTarget = await startHttpFixture((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        observedGetHops.push({
          method: req.method ?? '',
          bodyLen: Buffer.concat(chunks).byteLength,
          contentType: req.headers['content-type'],
          contentLength: req.headers['content-length'],
          auth: req.headers['authorization'],
          statusUsed: currentRedirectCode,
        });
        void fetch(`${fakeBackendModel.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: 'm-302',
            stream: true,
            messages: [{ role: 'user', content: 'ok' }],
          }),
        }).then(async (upstream) => {
          res.writeHead(upstream.status, {
            'content-type': upstream.headers.get('content-type') ?? 'text/event-stream',
          });
          res.end(Buffer.from(await upstream.arrayBuffer()));
        });
      });
    });
    const postRedirector = await startHttpFixture((_req, res) => {
      res.writeHead(currentRedirectCode, { location: `${getTarget.origin}/v1/chat/completions` });
      res.end();
    });

    try {
      const redir302PluginDir = await writePluginDir(fixturesDir, 'redir-302-http-plugin', {
        id: 'redir-302-http-plugin',
        name: 'Redirect 302 HTTP Plugin',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        permissions: {
          network: [postRedirector.origin, getTarget.origin],
          scopes: ['providers:register'],
        },
      });
      await apiJson('POST', '/api/v1/plugins', {
        source: redir302PluginDir,
        grant_permissions: true,
      });
      await apiJson('POST', '/api/v1/plugins/redir-302-http-plugin/providers', {
        id: 'redir-302-gw',
        name: 'Redirect 302 Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          base_url: `${postRedirector.origin}/v1`,
          api_key: 'tok-302-check',
        },
        models: [{ id: 'm-302', max_context_size: 64_000 }],
      });

      const s302 = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
        workspace_root: workspaceDir,
        agent_config: { model: 'redir-302-gw/m-302' },
      });
      for (const code of [301, 302, 303]) {
        currentRedirectCode = code;
        await apiJson('POST', `/api/v1/sessions/${s302.data.id}/prompts`, {
          prompt_id: `redir-${code}`,
          content: [{ type: 'text', text: `Test ${code} POST to GET` }],
        });
        await waitSessionIdle(s302.data.id);
      }

      expect(observedGetHops.length).toBeGreaterThanOrEqual(3);
      for (const code of [301, 302, 303]) {
        const matching = observedGetHops.filter((hop) => hop.statusUsed === code);
        expect(matching.length).toBeGreaterThanOrEqual(1);
        for (const hop of matching) {
          expect(hop).toEqual({
            method: 'GET',
            bodyLen: 0,
            contentType: undefined,
            contentLength: undefined,
            auth: 'Bearer tok-302-check',
            statusUsed: code,
          });
        }
      }
    } finally {
      await postRedirector.close();
      await getTarget.close();
      fakeBackendModel.verify();
      await fakeBackendModel.close();
    }
  });
});
