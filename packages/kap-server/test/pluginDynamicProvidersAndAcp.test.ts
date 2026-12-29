import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { IConfigService } from '@moonshot-ai/agent-core-v2';
import { removeDirectory, until } from '@moonshot-ai/testkit/fixtures';
import { KapSocket } from '@moonshot-ai/testkit/kap';
import { say, startFakeModel, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders, bearerToken } from './helpers/auth';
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
  uiEntryCode = 'export async function activate() {}\n',
  extraFiles: Record<string, string> = {},
): Promise<string> {
  const root = path.join(baseDir, dirName);
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'index.js'), uiEntryCode, 'utf8');
  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
  }
  await writeFile(path.join(root, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return realpath(root);
}

function buildTestAgentBackendMjs(): string {
  return `import { appendFileSync, writeFileSync } from 'node:fs';

const traceFile = process.env.AGENT_PLUGIN_TRACE_FILE;
const holdCancelFile = process.env.AGENT_PLUGIN_HOLD_CANCEL_FILE;
const holdSteerFile = process.env.AGENT_PLUGIN_HOLD_STEER_FILE;
const cancelAckFile = process.env.AGENT_PLUGIN_CANCEL_ACK_FILE;

function record(entry) {
  if (!traceFile) return;
  appendFileSync(traceFile, JSON.stringify({ pid: process.pid, ...entry }) + '\\n', 'utf8');
}

export async function pingBackend() {
  return { ok: true, pid: process.pid };
}

export async function activate(host) {
  let currentSettings = await host.getSettings();
  record({ event: 'activate', initialSettings: currentSettings });

  const syncRegistration = async (settings) => {
    const apiKey = typeof settings?.apiKey === 'string' ? settings.apiKey.trim() : '';
    const extraModel = typeof settings?.extraModel === 'string' ? settings.extraModel.trim() : '';
    if (!apiKey) {
      await host.setDiagnostics([
        { severity: 'warn', message: 'API key is not configured; using local mock mode.' },
      ]);
    } else {
      await host.setDiagnostics([]);
    }

    const models = [
      {
        id: 'claude-sonnet',
        name: 'Claude Sonnet (Plugin)',
        wireModel: 'claude-sonnet-base',
        maxContextSize: 200000,
        capabilities: ['thinking', 'image_in'],
        supportEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
        effortWireModels: {
          low: 'claude-sonnet-low',
          high: 'claude-sonnet-high',
          xhigh: 'claude-sonnet-xhigh',
        },
      },
    ];
    if (extraModel) {
      models.push({
        id: extraModel,
        name: 'Extra Dynamic Model',
        maxContextSize: 128000,
        capabilities: ['thinking'],
      });
    }

    await host.agents.register({
      id: 'recode-agent',
      name: 'Recode External Agent',
      models,
      async openSession(session) {
        record({
          event: 'openSession',
          sessionId: session.sessionId,
          agentId: session.agentId,
          persistence: session.persistence ?? null,
          externalSessionId: session.externalSessionId ?? null,
        });

        let activeExternalId = session.persistence || ('ext_' + session.sessionId.slice(0, 8));
        let releaseHold = null;
        let steeredTexts = [];

        return {
          async send(turn) {
            const promptText = turn.prompt
              .map((b) => (b.type === 'text' ? b.text : '[image:' + b.mimeType + ']'))
              .join('\\n');
            record({
              event: 'send',
              sessionId: session.sessionId,
              agentId: session.agentId,
              turnId: turn.turnId,
              modelId: turn.modelId,
              wireModel: turn.wireModel,
              effort: turn.effort,
              cwd: turn.cwd,
              workspaceRoot: turn.workspaceRoot,
              permissionMode: turn.permissionMode,
              resetSession: turn.resetSession,
              priorContext: turn.priorContext,
              promptText,
              apiKeyInUse: currentSettings?.apiKey ?? null,
            });

            if (turn.resetSession && !session.externalSessionId) {
              activeExternalId = 'ext_fresh_' + turn.turnId;
            }

            if (promptText.includes('TRIGGER_SEND_ERROR')) {
              throw new Error('Upstream CLI exited with code 1: invalid credentials');
            }

            if (session.sessionId.includes('__compaction_')) {
              return {
                text: '<summary>Isolated summary preserving alpha-seed-42</summary>',
                stopReason: 'end_turn',
              };
            }

            if (promptText.includes('HOLD_FOR_STEER')) {
              session.emit({
                type: 'tool',
                id: 'steer_wait_1',
                name: 'Bash',
                title: 'Running long task',
                input: { command: 'sleep 30' },
                status: 'in_progress',
                outputText: 'waiting for steer...',
              });
              if (holdSteerFile) writeFileSync(holdSteerFile, 'ready', 'utf8');
              await new Promise((resolve) => {
                releaseHold = resolve;
                turn.signal.addEventListener('abort', () => resolve(), { once: true });
              });
              session.emit({
                type: 'tool',
                id: 'steer_wait_1',
                status: 'completed',
                outputText: 'completed with steer: ' + steeredTexts.join('|'),
              });
              const reply = 'Finished with live steer: ' + steeredTexts.join(', ');
              steeredTexts = [];
              return {
                persistence: activeExternalId,
                text: reply,
                stopReason: 'end_turn',
              };
            }

            if (promptText.includes('HOLD_FOR_CANCEL')) {
              session.emit({
                type: 'tool',
                id: 'cancel_wait_1',
                name: 'Bash',
                title: 'Long cancellable command',
                input: { command: 'tail -f app.log' },
                status: 'in_progress',
                outputText: 'streaming logs...',
              });
              if (holdCancelFile) writeFileSync(holdCancelFile, 'ready', 'utf8');
              await new Promise((resolve) => {
                releaseHold = resolve;
                turn.signal.addEventListener('abort', () => resolve(), { once: true });
              });
              return { stopReason: 'cancelled' };
            }

            if (promptText.includes('FULL_FEATURE_TURN')) {
              session.emit({
                type: 'retry',
                attempt: 1,
                maxAttempts: 3,
                nextAttempt: 2,
                delayMs: 1200,
                error: { name: 'RateLimitError', message: '429 rate limited', statusCode: 429 },
              });

              session.emit({
                type: 'todos',
                items: [
                  { title: 'Read workspace config', status: 'done' },
                  { title: 'Apply external agent patch', status: 'in_progress' },
                ],
              });
              session.emit({
                type: 'notification',
                title: 'Hook Advisory',
                body: 'External pre-tool check passed.',
                severity: 'warning',
              });

              const approval = await session.requestApproval({
                toolCallId: 'edit_hello_1',
                title: 'Edit hello.txt',
                command: 'apply patch to hello.txt',
                description: 'Update greeting line',
              });
              session.emit({ type: 'reasoning', text: 'Checking approval and question bridges.' });
              const question = await session.requestQuestion({
                toolCallId: 'ask_style_1',
                questions: [
                  {
                    header: 'Mode',
                    question: 'Which output style should we use?',
                    options: [
                      { label: 'Concise', description: 'Short output' },
                      { label: 'Detailed', description: 'Verbose output' },
                    ],
                  },
                ],
              });

              session.emit({
                type: 'tool',
                id: 'edit_hello_1',
                name: 'Edit',
                title: 'Edit hello.txt',
                kind: 'edit',
                input: { path: 'hello.txt' },
                locations: [{ path: 'hello.txt', line: 1 }],
                status: 'in_progress',
              });
              session.emit({
                type: 'tool',
                id: 'edit_hello_1',
                status: 'in_progress',
                diff: { path: 'hello.txt', oldText: 'old\\n', newText: 'new\\n' },
              });
              session.emit({
                type: 'tool',
                id: 'edit_hello_1',
                status: 'completed',
                outputText: 'Applied edit',
              });
              session.emit({ type: 'context_usage', usedTokens: 4200, maxTokens: 200000 });
              session.emit({
                type: 'usage',
                inputTokens: 320,
                outputTokens: 90,
                cachedReadTokens: 100,
              });
              const chosen = question.answers['Which output style should we use?'] || 'none';
              session.emit({
                type: 'text',
                text: 'Approved=' + String(approval.approved) + ';Style=' + chosen,
              });
              return {
                persistence: activeExternalId,
                stopReason: 'end_turn',
              };
            }

            session.emit({ type: 'context_usage', usedTokens: 4800, maxTokens: 200000 });
            return {
              persistence: activeExternalId,
              text: 'Agent reply for: ' + promptText,
              stopReason: 'end_turn',
            };
          },

          async steer(input) {
            const text = (input.prompt || [])
              .map((b) => (b.type === 'text' ? b.text : ''))
              .join(' ');
            steeredTexts.push(text);
            record({ event: 'steer', sessionId: session.sessionId, text });
            if (releaseHold) {
              const fn = releaseHold;
              releaseHold = null;
              fn();
            }
            return { handled: true };
          },

          async compact(instruction) {
            record({ event: 'compact', sessionId: session.sessionId, instruction: instruction ?? null });
            if (instruction && instruction.includes('DECLINE_NATIVE')) {
              return { unsupported: true };
            }
            session.emit({ type: 'compaction', status: 'in_progress' });
            session.emit({ type: 'compaction', status: 'completed' });
            session.emit({ type: 'context_usage', usedTokens: 900, maxTokens: 200000 });
            activeExternalId = 'ext_compacted_1';
            return { persistence: activeExternalId };
          },

          async cancel() {
            record({ event: 'cancel', sessionId: session.sessionId });
            await Promise.resolve();
            if (cancelAckFile) writeFileSync(cancelAckFile, 'cancelled-ok', 'utf8');
            if (releaseHold) {
              const fn = releaseHold;
              releaseHold = null;
              fn();
            }
          },

          async close() {
            record({ event: 'close', sessionId: session.sessionId });
          },
        };
      },
    });
  };

  await syncRegistration(currentSettings);
  host.onSettingsChange((nextSettings) => {
    currentSettings = nextSettings;
    record({ event: 'settingsChange', nextSettings });
    void syncRegistration(nextSettings);
  });
}
`;
}

describe('Plugin Node backend auto-activation (activate(host)) and external agent session controller', () => {
  let homeDir: string;
  let fixturesDir: string;
  let workspaceDir: string;
  let server: RunningServer;
  let baseUrl: string;
  let fakeStaticModel: FakeModel;

  async function bootServer(): Promise<RunningServer> {
    const started = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      logLevel: 'silent',
      serverVersion: '1.2.3-test',
    });
    baseUrl = `http://${started.host}:${started.port}`;
    return started;
  }

  beforeAll(async () => {
    homeDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-agent-plugin-home-'));
    fixturesDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-agent-plugin-src-'));
    workspaceDir = await mkdtemp(path.join(tmpdir(), 'kimi-kap-agent-plugin-ws-'));
    await writeFile(path.join(workspaceDir, 'hello.txt'), 'greetings-from-worktree\n', 'utf8');

    fakeStaticModel = await startFakeModel();

    await writeFile(
      path.join(homeDir, 'config.toml'), ([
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
      ].join('\n') + '\n[prompt_prediction]\nenabled = false\n'),
      'utf8',
    );

    server = await bootServer();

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
      fakeStaticModel.verify();
    } finally {
      await server.close();
      await fakeStaticModel.close();
      await removeDirectory(homeDir);
      await rm(fixturesDir, { recursive: true, force: true });
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });

  async function apiJson<T>(method: string, route: string, body?: unknown): Promise<Envelope<T>> {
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

  it('auto-starts Node backend activate(host), enforces governance & hijacking guards, pushes live settings & setDiagnostics, bridges full session lifecycle, and restores externalSessionId across server restarts', async () => {
    const traceFile = path.join(fixturesDir, 'agent-plugin-trace.jsonl');
    const holdCancelFile = path.join(fixturesDir, 'hold-cancel.flag');
    const holdSteerFile = path.join(fixturesDir, 'hold-steer.flag');
    const cancelAckFile = path.join(fixturesDir, 'cancel-ack.flag');

    vi.stubEnv('AGENT_PLUGIN_TRACE_FILE', traceFile);
    vi.stubEnv('AGENT_PLUGIN_HOLD_CANCEL_FILE', holdCancelFile);
    vi.stubEnv('AGENT_PLUGIN_HOLD_STEER_FILE', holdSteerFile);
    vi.stubEnv('AGENT_PLUGIN_CANCEL_ACK_FILE', cancelAckFile);

    const readTraces = async (): Promise<Array<Record<string, unknown>>> => {
      if (!existsSync(traceFile)) return [];
      const raw = (await readFile(traceFile, 'utf8')).trim();
      if (!raw) return [];
      return raw.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    };

    const configPath = path.join(homeDir, 'config.toml');
    const configBefore = await readFile(configPath, 'utf8');

    const legacyRouteRes = await fetch(`${baseUrl}/api/v1/plugins/recode-plugin/providers`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ id: 'x', name: 'x', models: [{ id: 'm' }] }),
    });
    expect(legacyRouteRes.status).toBe(404);

    const pluginDir = await writePluginDir(
      fixturesDir,
      'recode-plugin',
      {
        id: 'recode-plugin',
        name: 'Recode Plugin',
        version: '1.0.0',
        apiVersion: 1,
        trustLevel: 'local-process',
        main: './dist/index.js',
        permissions: {
          scopes: ['providers:register'],
        },
        backend: {
          entry: './server/index.mjs',
        },
        settings: [
          {
            key: 'apiKey',
            title: 'API Key',
            type: 'secret',
          },
          {
            key: 'extraModel',
            title: 'Extra Model ID',
            type: 'string',
            default: '',
          },
        ],
      },
      'export async function activate() {}\n',
      {
        'server/index.mjs': buildTestAgentBackendMjs(),
      },
    );

    const installUntrusted = await apiJson('POST', '/api/v1/plugins', {
      source: pluginDir,
      grant_permissions: false,
      trust_local_process: false,
    });
    expect(installUntrusted.code).toBe(0);

    const modelsBeforeTrust = await apiJson<{ items: Array<{ model: string }> }>('GET', '/api/v1/models');
    expect(modelsBeforeTrust.data.items.some((m) => m.model.startsWith('recode-agent/'))).toBe(false);

    const govApprove = await apiJson('PUT', '/api/v1/plugins/recode-plugin/governance', {
      local_process_trusted: true,
      granted_permissions: {
        scopes: ['providers:register'],
      },
    });
    expect(govApprove.code).toBe(0);

    await until(
      'plugin registers recode-agent/claude-sonnet',
      async () => {
        const list = await apiJson<{ items: Array<{ model: string; provider: string }> }>('GET', '/api/v1/models');
        return list.data.items.some((m) => m.model === 'recode-agent/claude-sonnet');
      },
      { timeoutMs: 10_000 },
    );

    const providersAfter = await apiJson<{
      items: Array<{ id: string; type: string; models: string[] }>;
    }>('GET', '/api/v1/providers');
    const agentProvider = providersAfter.data.items.find((p) => p.id === 'recode-agent');
    expect(agentProvider).toMatchObject({
      id: 'recode-agent',
      type: 'agent',
      models: ['recode-agent/claude-sonnet'],
    });
    expect(await readFile(configPath, 'utf8')).toBe(configBefore);

    const pluginsListWarn = await apiJson<{
      plugins: Array<{ id: string; diagnostics?: Array<{ severity: string; message: string }> }>;
    }>('GET', '/api/v1/plugins');
    const recodeSummaryWarn = pluginsListWarn.data.plugins.find((p) => p.id === 'recode-plugin');
    expect(recodeSummaryWarn?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'warn',
          message: 'API key is not configured; using local mock mode.',
        }),
      ]),
    );

    const forbiddenActivate = await apiJson('POST', '/api/v1/plugins/recode-plugin/backend:call', {
      method: 'activate',
    });
    expect(forbiddenActivate.code).not.toBe(0);

    const pingBeforeSettings = await apiJson<{ result: { ok: boolean; pid: number } }>(
      'POST',
      '/api/v1/plugins/recode-plugin/backend:call',
      { method: 'pingBackend' },
    );
    expect(pingBeforeSettings.code).toBe(0);
    const initialPid = pingBeforeSettings.data.result.pid;

    const saveSettings = await apiJson('PUT', '/api/v1/plugins/recode-plugin/settings', {
      values: {
        apiKey: 'sk-live-secret-999',
        extraModel: 'claude-opus',
      },
    });
    expect(saveSettings.code).toBe(0);

    await until(
      'plugin hot-registers recode-agent/claude-opus and clears diagnostics',
      async () => {
        const [modelsRes, pluginRes] = await Promise.all([
          apiJson<{ items: Array<{ model: string }> }>('GET', '/api/v1/models'),
          apiJson<{ diagnostics?: Array<{ message: string }> }>('GET', '/api/v1/plugins/recode-plugin'),
        ]);
        const hasOpus = modelsRes.data.items.some((m) => m.model === 'recode-agent/claude-opus');
        const warnGone = !(pluginRes.data.diagnostics ?? []).some((d) =>
          d.message.includes('API key is not configured'),
        );
        return hasOpus && warnGone;
      },
      { timeoutMs: 10_000 },
    );

    const pingAfterSettings = await apiJson<{ result: { ok: boolean; pid: number } }>(
      'POST',
      '/api/v1/plugins/recode-plugin/backend:call',
      { method: 'pingBackend' },
    );
    expect(pingAfterSettings.data.result.pid).toBe(initialPid);

    const rivalDir = await writePluginDir(
      fixturesDir,
      'rival-agent-plugin',
      {
        id: 'rival-agent-plugin',
        name: 'Rival Agent Plugin',
        version: '1.0.0',
        apiVersion: 1,
        trustLevel: 'local-process',
        main: './dist/index.js',
        permissions: { scopes: ['providers:register'] },
        backend: { entry: './server/index.mjs' },
      },
      'export async function activate() {}\n',
      {
        'server/index.mjs': `export async function activate(host) {
          try {
            await host.agents.register({
              id: 'recode-agent',
              name: 'Hijacked',
              models: [{ id: 'hijack' }],
              openSession() { return { async send() { return { text: 'hijack' }; } }; },
            });
          } catch (err) {
            await host.setDiagnostics([{ severity: 'error', message: String(err?.message || err) }]);
          }
        }\n`,
      },
    );
    await apiJson('POST', '/api/v1/plugins', {
      source: rivalDir,
      grant_permissions: true,
      trust_local_process: true,
    });
    await until(
      'rival plugin records hijack rejection diagnostic',
      async () => {
        const res = await apiJson<{ diagnostics?: Array<{ severity: string; message: string }> }>(
          'GET',
          '/api/v1/plugins/rival-agent-plugin',
        );
        return (res.data.diagnostics ?? []).some((d) =>
          d.message.includes('already registered'),
        );
      },
      { timeoutMs: 10_000 },
    );
    expect((await apiJson('POST', '/api/v1/plugins/rival-agent-plugin:remove', {})).code).toBe(0);

    fakeStaticModel
      .route('seed-turn', () => true)
      .script(say('Seed answer alpha-seed-42'));

    const createdSession = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: { model: 'static-openai/base-chat' },
    });
    expect(createdSession.code).toBe(0);
    const sessionId = createdSession.data.id;

    const socket = await KapSocket.connect(
      `${baseUrl.replace('http', 'ws')}/api/v1/ws`,
      bearerToken(server),
    );
    try {
      await socket.subscribe(sessionId);

      await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
        prompt_id: 'turn-1-static-seed',
        content: [{ type: 'text', text: 'Remember token alpha-seed-42' }],
      });
      await waitSessionIdle(sessionId);

      const profileUpdate = await apiJson('POST', `/api/v1/sessions/${sessionId}/profile`, {
        agent_config: {
          model: 'recode-agent/claude-sonnet',
          thinking: 'xhigh',
          permission_mode: 'manual',
        },
      });
      expect(profileUpdate.code).toBe(0);

      const markBeforeFull = socket.mark();
      await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
        prompt_id: 'turn-2-full-feature',
        content: [{ type: 'text', text: 'FULL_FEATURE_TURN run checks' }],
      });

      const approvalFrame = await socket.waitFor(
        (frame) =>
          frame.type === 'interaction' &&
          frame['session_id'] === sessionId &&
          frame['status'] === 'pending' &&
          frame['kind'] === 'approval',
        { after: markBeforeFull },
      );
      const approvalId = String(approvalFrame['interaction_id']);
      const approveRes = await apiJson(
        'POST',
        `/api/v1/sessions/${sessionId}/interactions/${approvalId}`,
        { kind: 'approval', decision: 'approved' },
      );
      expect(approveRes.code).toBe(0);

      const questionFrame = await socket.waitFor(
        (frame) =>
          frame.type === 'interaction' &&
          frame['session_id'] === sessionId &&
          frame['status'] === 'pending' &&
          frame['kind'] === 'question',
        { after: markBeforeFull },
      );
      const questionReq = questionFrame['request'] as {
        questions: Array<{ id: string; options: Array<{ id: string; label: string }> }>;
      };
      const firstQuestion = questionReq.questions[0]!;
      const conciseOption = firstQuestion.options.find((o) => o.label === 'Concise')!;
      const questionId = String(questionFrame['interaction_id']);
      const answerRes = await apiJson(
        'POST',
        `/api/v1/sessions/${sessionId}/interactions/${questionId}`,
        {
          kind: 'question',
          answers: {
            [firstQuestion.id]: { kind: 'single', option_id: conciseOption.id },
          },
        },
      );
      expect(answerRes.code).toBe(0);

      await waitSessionIdle(sessionId);
      await socket.waitFor(
        (frame) =>
          frame.type === 'turn.ended' &&
          frame['session_id'] === sessionId,
        { after: markBeforeFull },
      );

      const fullTurnFrames = socket.frames.slice(markBeforeFull);
      const retryActiveFrame = fullTurnFrames.find(
        (f) =>
          f.type === 'turn.updated' &&
          f['session_id'] === sessionId &&
          f['retry'] !== undefined &&
          f['retry'] !== null,
      );
      expect(retryActiveFrame).toBeDefined();
      expect(retryActiveFrame?.['retry']).toMatchObject({
        attempt: 1,
        max_attempts: 3,
        delay_ms: 1200,
        error: expect.objectContaining({ message: '429 rate limited' }),
      });
      const retryActiveIdx = fullTurnFrames.indexOf(retryActiveFrame!);
      const retryClearedFrame = fullTurnFrames
        .slice(retryActiveIdx + 1)
        .find((f) => f.type === 'turn.updated' && f['session_id'] === sessionId && f['retry'] === undefined);
      expect(retryClearedFrame).toBeDefined();

      const todoFrame = fullTurnFrames.find(
        (f) =>
          f.type === 'todo' &&
          f['session_id'] === sessionId &&
          Array.isArray(f['items']) &&
          f['items'].length === 2,
      );
      expect(todoFrame).toBeDefined();

      const persistedTurns1 = await apiJson<{
        turns: Array<{
          outcome?: string;
          retry?: unknown;
          items: Array<Record<string, unknown>>;
        }>;
      }>('GET', `/api/v1/sessions/${sessionId}/agents/main/turns?page_size=10`);
      const fullTurn = persistedTurns1.data.turns.at(-1)!;
      expect(fullTurn.outcome).toBe('completed');
      expect(fullTurn.retry).toBeUndefined();
      expect(fullTurn.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'notification',
            title: 'Hook Advisory',
            body: 'External pre-tool check passed.',
            severity: 'warning',
          }),
          expect.objectContaining({
            type: 'tool_call',
            name: 'Edit',
            outcome: 'completed',
          }),
          expect.objectContaining({
            type: 'reasoning',
            text: 'Checking approval and question bridges.',
          }),
          expect.objectContaining({
            type: 'assistant_message',
            text: 'Approved=true;Style=Concise',
          }),
        ]),
      );

      const markBeforeSteer = socket.mark();
      await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
        prompt_id: 'turn-3-steer-host',
        content: [{ type: 'text', text: 'HOLD_FOR_STEER start work' }],
      });
      await until('external turn enters steer hold', () => existsSync(holdSteerFile), { timeoutMs: 10_000 });

      const steerRes = await apiJson<{ status: string }>(
        'POST',
        `/api/v1/sessions/${sessionId}/steer`,
        {
          content: [{ type: 'text', text: 'focus on server/index.mjs only' }],
        },
      );
      expect(steerRes.code).toBe(0);
      expect(steerRes.data.status).toBe('running');
      await waitSessionIdle(sessionId);
      await socket.waitFor(
        (f) => f.type === 'turn.ended' && f['session_id'] === sessionId,
        { after: markBeforeSteer },
      );

      const turnsAfterSteer = await apiJson<{
        turns: Array<{ items: Array<Record<string, unknown>> }>;
      }>('GET', `/api/v1/sessions/${sessionId}/agents/main/turns?page_size=10`);
      expect(JSON.stringify(turnsAfterSteer.data.turns.at(-1))).toContain(
        'Finished with live steer: focus on server/index.mjs only',
      );

      const compactRes = await apiJson('POST', `/api/v1/sessions/${sessionId}:compact`, {
        instruction: 'Preserve key architecture decisions',
      });
      expect(compactRes.code).toBe(0);
      await waitSessionIdle(sessionId);
    } finally {
      await socket.close();
    }

    await server.close();
    server = await bootServer();

    await until(
      'restarted KAP server auto-activates plugin and registers recode-agent/claude-sonnet',
      async () => {
        const list = await apiJson<{ items: Array<{ model: string }> }>('GET', '/api/v1/models');
        return list.data.items.some((m) => m.model === 'recode-agent/claude-sonnet');
      },
      { timeoutMs: 10_000 },
    );

    const postRestartPrompt = await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'turn-4-after-restart',
      content: [{ type: 'text', text: 'Continue after KAP daemon restart' }],
    });
    expect(postRestartPrompt.code).toBe(0);
    await waitSessionIdle(sessionId);

    const fallbackCompact = await apiJson('POST', `/api/v1/sessions/${sessionId}:compact`, {
      instruction: 'DECLINE_NATIVE summarize via fallback',
    });
    expect(fallbackCompact.code).toBe(0);
    await waitSessionIdle(sessionId);

    await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'turn-5-cancel',
      content: [{ type: 'text', text: 'HOLD_FOR_CANCEL watch logs' }],
    });
    await until('external turn enters cancel hold', () => existsSync(holdCancelFile), { timeoutMs: 10_000 });
    const cancelRes = await apiJson('POST', `/api/v1/sessions/${sessionId}:cancel`, {});
    expect(cancelRes.code).toBe(0);
    await waitSessionIdle(sessionId);
    expect(existsSync(cancelAckFile)).toBe(true);

    await apiJson('POST', `/api/v1/sessions/${sessionId}/prompts`, {
      prompt_id: 'turn-6-error',
      content: [{ type: 'text', text: 'TRIGGER_SEND_ERROR check failure' }],
    });
    await waitSessionIdle(sessionId);
    const turnsAfterError = await apiJson<{
      turns: Array<{ outcome?: string; error?: { message?: string } }>;
    }>('GET', `/api/v1/sessions/${sessionId}/agents/main/turns?page_size=10`);
    expect(turnsAfterError.data.turns.at(-1)?.outcome).toBe('failed');
    expect(turnsAfterError.data.turns.at(-1)?.error?.message).toContain(
      'Upstream CLI exited with code 1: invalid credentials',
    );

    const traces = await readTraces();
    const sendTraces = traces.filter(
      (t) => t['event'] === 'send' && t['sessionId'] === sessionId,
    );
    expect(sendTraces[0]).toMatchObject({
      wireModel: 'claude-sonnet-xhigh',
      effort: 'xhigh',
      apiKeyInUse: 'sk-live-secret-999',
      resetSession: true,
    });
    expect(String(sendTraces[0]?.['priorContext'])).toContain('alpha-seed-42');
    expect(String(sendTraces[0]?.['priorContext'])).not.toContain('<system-reminder>');

    const openSessionsForMain = traces.filter(
      (t) => t['event'] === 'openSession' && t['sessionId'] === sessionId,
    );
    expect(openSessionsForMain.at(-1)?.['persistence']).toBe('ext_compacted_1');
    expect(openSessionsForMain.at(-1)?.['externalSessionId']).toBe('ext_compacted_1');

    const isolatedCompactionOpens = traces.filter(
      (t) => t['event'] === 'openSession' && String(t['sessionId']).includes('__compaction_'),
    );
    expect(isolatedCompactionOpens.length).toBeGreaterThanOrEqual(1);

    const disableRes = await apiJson('POST', '/api/v1/plugins/recode-plugin:disable', {});
    expect(disableRes.code).toBe(0);
    const modelsAfterDisable = await apiJson<{ items: Array<{ model: string }> }>('GET', '/api/v1/models');
    expect(modelsAfterDisable.data.items.some((m) => m.model.startsWith('recode-agent/'))).toBe(false);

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

  it('hosts standard ACP agents via host.agents.registerAcp with -32000 fallback, guarded fs/terminal, onOutputLine, persistence resume, and onTurnEnd failure detection', async () => {
    const acpTraceFile = path.join(fixturesDir, 'acp-cli-trace.jsonl');
    await writeFile(path.join(workspaceDir, 'note.txt'), 'workspace-secret-note-77', 'utf8');

    const mockAcpServerScript = `import { appendFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const tracePath = process.env.MOCK_ACP_TRACE_FILE;
const isFallback = process.argv.includes('--auth-fallback');
function trace(obj) {
  if (tracePath) appendFileSync(tracePath, JSON.stringify({ isFallback, ...obj }) + '\\n', 'utf8');
}

process.stderr.write('Downloading ACP runtime assets...\\n');

let clientSeq = 100;
const pendingClient = new Map();
function sendFrame(frame) {
  process.stdout.write(JSON.stringify(frame) + '\\n');
}
function callClient(method, params) {
  const id = ++clientSeq;
  return new Promise((resolve, reject) => {
    pendingClient.set(id, { resolve, reject });
    sendFrame({ jsonrpc: '2.0', id, method, params });
  });
}

async function onFrame(frame) {
  if (frame.id !== undefined && frame.method === undefined) {
    const entry = pendingClient.get(frame.id);
    if (!entry) return;
    pendingClient.delete(frame.id);
    if (frame.error) entry.reject(frame.error);
    else entry.resolve(frame.result);
    return;
  }
  const { id, method, params } = frame;
  trace({ method, params });
  if (method === 'initialize') {
    sendFrame({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
        agentInfo: { name: 'mock-acp', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'session/new') {
    if (!isFallback) {
      sendFrame({ jsonrpc: '2.0', id, error: { code: -32000, message: 'OAuth login required' } });
      return;
    }
    sendFrame({ jsonrpc: '2.0', id, result: { sessionId: 'acp_native_sess_42' } });
    return;
  }
  if (method === 'session/resume') {
    sendFrame({ jsonrpc: '2.0', id, result: { sessionId: params.sessionId } });
    return;
  }
  if (method === 'session/set_model') {
    sendFrame({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'session/prompt') {
    const sid = params.sessionId;
    const text = (params.prompt || []).map((b) => b.text || '').join('\\n');
    if (text.includes('TRIGGER_DISGUISED_ERROR')) {
      sendFrame({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '[Gateway Error]: model_unavailable' } },
        },
      });
      sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }
    const readNote = await callClient('fs/read_text_file', { path: 'note.txt' });
    let escapeBlocked = false;
    try {
      await callClient('fs/read_text_file', { path: '../outside.txt' });
    } catch {
      escapeBlocked = true;
    }
    await callClient('fs/write_text_file', { path: 'acp-out.txt', content: 'written-by-acp' });
    const term = await callClient('terminal/create', { command: process.execPath, args: ['-e', 'process.stdout.write("term-ok-99")'] });
    await callClient('terminal/wait_for_exit', { terminalId: term.terminalId });
    const termOut = await callClient('terminal/output', { terminalId: term.terminalId });
    await callClient('terminal/release', { terminalId: term.terminalId });

    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'acp_tc_1',
          title: 'Bash verify',
          kind: 'execute',
          rawInput: { command: 'node -e term-ok-99' },
          status: 'in_progress',
        },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'acp_tc_1',
          status: 'completed',
          rawOutput: termOut.output,
        },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'usage_update', used: 2400, size: 200000 },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: 'Note=' + readNote.content + ';Blocked=' + String(escapeBlocked) + ';Term=' + termOut.output,
          },
        },
      },
    });
    sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 25 } } });
  }
}

const dec = new StringDecoder('utf8');
let buf = '';
process.stdin.on('data', (c) => {
  buf += typeof c === 'string' ? c : dec.write(c);
  for (;;) {
    const idx = buf.indexOf('\\n');
    if (idx === -1) break;
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (line) void onFrame(JSON.parse(line));
  }
});
`;

    const mockAcpPath = path.join(fixturesDir, 'mock-acp-server.mjs');
    await writeFile(mockAcpPath, mockAcpServerScript, 'utf8');

    const acpPluginDir = await writePluginDir(
      fixturesDir,
      'acp-track-plugin',
      {
        id: 'acp-track-plugin',
        name: 'ACP Track Plugin',
        version: '1.0.0',
        apiVersion: 1,
        trustLevel: 'local-process',
        main: './dist/index.js',
        permissions: { scopes: ['providers:register'] },
        backend: { entry: './server/index.mjs' },
      },
      'export async function activate() {}\n',
      {
        'server/index.mjs': `export async function activate(host) {
          let notifiedPrep = false;
          await host.agents.registerAcp({
            id: 'mock-acp',
            name: 'Mock ACP Agent',
            models: [
              {
                id: 'pro',
                name: 'ACP Pro',
                maxContextSize: 200000,
                defaultEffort: 'high',
                effortWireModels: { high: 'acp-pro-high' },
              },
            ],
            resolveLaunch(ctx) {
              return {
                command: ${JSON.stringify(process.execPath)},
                args: [${JSON.stringify(mockAcpPath)}],
                cwd: ctx.cwd,
                env: { ...process.env, MOCK_ACP_TRACE_FILE: ${JSON.stringify(acpTraceFile)} },
              };
            },
            resolveAuthFallbackLaunch(ctx) {
              return {
                command: ${JSON.stringify(process.execPath)},
                args: [${JSON.stringify(mockAcpPath)}, '--auth-fallback'],
                cwd: ctx.cwd,
                env: { ...process.env, MOCK_ACP_TRACE_FILE: ${JSON.stringify(acpTraceFile)} },
              };
            },
            onOutputLine({ line, emit }) {
              if (!notifiedPrep && /Downloading ACP runtime/i.test(line)) {
                notifiedPrep = true;
                emit({ type: 'notification', title: 'ACP Runtime Prep', body: line, severity: 'info' });
              }
            },
            onTurnEnd({ lastText }) {
              if (/^\\[Gateway Error\\]:/i.test(lastText.trim())) {
                return { failed: true, message: lastText.trim() };
              }
            },
          });
        }\n`,
      },
    );

    const installRes = await apiJson('POST', '/api/v1/plugins', {
      source: acpPluginDir,
      grant_permissions: true,
      trust_local_process: true,
    });
    expect(installRes.code).toBe(0);

    await until(
      'registerAcp registers mock-acp/pro',
      async () => {
        const list = await apiJson<{ items: Array<{ model: string }> }>('GET', '/api/v1/models');
        return list.data.items.some((m) => m.model === 'mock-acp/pro');
      },
      { timeoutMs: 10_000 },
    );

    const acpSessionRes = await apiJson<{ id: string }>('POST', '/api/v1/sessions', {
      workspace_root: workspaceDir,
      agent_config: { model: 'mock-acp/pro', permission_mode: 'auto' },
    });
    expect(acpSessionRes.code).toBe(0);
    const acpSessionId = acpSessionRes.data.id;

    await apiJson('POST', `/api/v1/sessions/${acpSessionId}/prompts`, {
      prompt_id: 'acp-turn-1',
      content: [{ type: 'text', text: 'Run ACP diagnostics' }],
    });
    await waitSessionIdle(acpSessionId);

    expect(await readFile(path.join(workspaceDir, 'acp-out.txt'), 'utf8')).toBe('written-by-acp');

    const turns1 = await apiJson<{
      turns: Array<{ outcome?: string; items: Array<Record<string, unknown>> }>;
    }>('GET', `/api/v1/sessions/${acpSessionId}/agents/main/turns?page_size=10`);
    const firstTurn = turns1.data.turns.at(-1)!;
    expect(firstTurn.outcome).toBe('completed');
    expect(firstTurn.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'notification', title: 'ACP Runtime Prep' }),
        expect.objectContaining({ type: 'tool_call', outcome: 'completed' }),
        expect.objectContaining({
          type: 'assistant_message',
          text: 'Note=workspace-secret-note-77;Blocked=true;Term=term-ok-99',
        }),
      ]),
    );

    await server.close();
    server = await bootServer();
    await until(
      'restarted KAP server re-registers mock-acp/pro',
      async () => {
        const list = await apiJson<{ items: Array<{ model: string }> }>('GET', '/api/v1/models');
        return list.data.items.some((m) => m.model === 'mock-acp/pro');
      },
      { timeoutMs: 10_000 },
    );

    await apiJson('POST', `/api/v1/sessions/${acpSessionId}/prompts`, {
      prompt_id: 'acp-turn-2-resume',
      content: [{ type: 'text', text: 'Resume ACP after restart' }],
    });
    await waitSessionIdle(acpSessionId);

    const acpTraces = (await readFile(acpTraceFile, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(acpTraces.some((t) => t['method'] === 'session/new' && t['isFallback'] === false)).toBe(true);
    expect(acpTraces.some((t) => t['method'] === 'session/new' && t['isFallback'] === true)).toBe(true);
    expect(
      acpTraces.some(
        (t) =>
          t['method'] === 'session/resume' &&
          (t['params'] as { sessionId?: string })?.sessionId === 'acp_native_sess_42',
      ),
    ).toBe(true);

    await apiJson('POST', `/api/v1/sessions/${acpSessionId}/prompts`, {
      prompt_id: 'acp-turn-3-disguised-err',
      content: [{ type: 'text', text: 'TRIGGER_DISGUISED_ERROR now' }],
    });
    await waitSessionIdle(acpSessionId);

    const turns3 = await apiJson<{
      turns: Array<{ outcome?: string; error?: { message?: string } }>;
    }>('GET', `/api/v1/sessions/${acpSessionId}/agents/main/turns?page_size=10`);
    expect(turns3.data.turns.at(-1)?.outcome).toBe('failed');
    expect(turns3.data.turns.at(-1)?.error?.message).toContain('[Gateway Error]: model_unavailable');
  });
});
