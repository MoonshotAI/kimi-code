import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLoop } from '@moonshot-ai/core/loop/index';
import {
  AcpTurnRunnerService,
  IAtomicDocumentStore,
  IPluginBackendService,
  openStandaloneAcpSessionHandle,
} from '@moonshot-ai/agent-core-v2';
import { EventBusService } from '@moonshot-ai/agent-core-v2/app/event/eventBusService';
import { writeKimiConfig, mergeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { call, createFakeModel, fakeModelConfig, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';

const FAKE_ACP_SCRIPT = `
import { createInterface } from 'node:readline';
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
const notifyTool = (sessionUpdate, text, status) => send({
  jsonrpc: '2.0', method: 'session/update',
  params: { sessionId: 'acp-s1', update: { sessionUpdate, toolCallId: 'tc1', title: 'Build', kind: 'execute', status, content: [{ type: 'content', content: { type: 'text', text } }] } },
});
let nextClientReqId = 9000;
const pendingClientReqs = new Map();
const barrier = (probePath) => new Promise((resolve) => {
  const id = ++nextClientReqId;
  pendingClientReqs.set(id, resolve);
  send({ jsonrpc: '2.0', id, method: 'fs/read_text_file', params: { sessionId: 'acp-s1', path: probePath } });
});
createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id !== undefined && req.method === undefined) {
    pendingClientReqs.get(req.id)?.();
    pendingClientReqs.delete(req.id);
    return;
  }
  if (req.method === 'initialize') return send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (req.method === 'session/new') return send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'acp-s1' } });
  if (req.method === 'session/set_model') return send({ jsonrpc: '2.0', id: req.id, result: {} });
  if (req.method === 'session/cancel') return;
  if (req.method === 'session/prompt') {
    const texts = req.params.prompt.map((p) => p.text ?? '').join('\\n');
    const probePath = texts.split('PROBE:')[1]?.trim();
    if (texts.startsWith('PREFIX:')) {
      notifyTool('tool_call', 'Progress 10%', 'in_progress');
      await barrier(probePath);
      notifyTool('tool_call_update', 'Progress 10% -> 40%', 'in_progress');
      await barrier(probePath);
      notifyTool('tool_call_update', 'Progress 10% -> 40% done', 'completed');
    } else {
      notifyTool('tool_call', 'Progress 10%', 'in_progress');
      await barrier(probePath);
      notifyTool('tool_call_update', 'Progress 10% -> 40%', 'in_progress');
      await barrier(probePath);
      notifyTool('tool_call_update', 'Rewritten 80%', 'in_progress');
      await barrier(probePath);
      notifyTool('tool_call_update', 'Rewritten 80% done', 'completed');
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-s1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } } });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
  }
});
`;

describe('ACP external tool streaming deltas', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).toReversed()) await fn();
  });

  async function runExternal(kind: 'PREFIX' | 'REWRITE') {
    const dir = await mkdtemp(join(tmpdir(), 'linec-acp-ext-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const scriptPath = join(dir, 'fake-acp.mjs');
    const probePath = join(dir, 'probe.txt');
    await writeFile(scriptPath, FAKE_ACP_SCRIPT, 'utf8');
    await writeFile(probePath, 'ok', 'utf8');

    const store = { get: async () => undefined, set: async () => {}, delete: async () => {} };
    const backendSvc = {
      openAgentSession: async (input: Parameters<typeof openStandaloneAcpSessionHandle>[1]) =>
        openStandaloneAcpSessionHandle(
          { id: 'fake-acp-provider', models: [{ id: 'fake-acp' }], command: process.execPath, args: [scriptPath] },
          input,
        ),
    };
    const bus = new EventBusService();
    const runner = new AcpTurnRunnerService(
      { agentId: 'main' } as never,
      { cwd: dir, sessionId: 's1', scope: () => 'external' } as never,
      { workDir: dir } as never,
      { mode: 'auto' } as never,
      { dispatch: async () => {} } as never,
      bus,
      { args: {}, clientKind: 'cli', getEnv: () => undefined } as never,
      {
        invokeFunction: (fn: (ctx: { get: (tok: unknown) => unknown }) => unknown) =>
          fn({
            get: (tok: unknown) => {
              if (tok === IAtomicDocumentStore) return store;
              if (tok === IPluginBackendService) return backendSvc;
              throw new Error(`unexpected token ${String(tok)}`);
            },
          }),
      } as never,
    );
    cleanups.push(async () => { await runner.closeAll(); runner.dispose(); bus.dispose(); });

    const model = {
      id: 'fake-acp', providerName: 'fake-acp-provider', providerType: 'agent', ownerPluginId: 'demo', protocol: 'acp', endpoint: 'stdio://fake',
      spec: { name: 'fake-acp', maxContextSize: 100_000, maxInputSize: 100_000 },
    } as never;
    const config = {
      params: { model: {} },
      resolved: { model: { maxContextSize: 100_000, maxInputSize: 100_000 }, modelAlias: 'fake' },
      systemPrompt: 'You are a test.',
    } as never;

    const deltas: Array<{ readonly output?: { readonly text: string }; readonly fields: Readonly<Record<string, unknown>> }> = [];
    const loop = createLoop({
      requester: runner.createRequester(model, config),
      executor: { execute: (c, ctx) => runner.executeToolCall(c, ctx) },
    });
    loop.subscribe((ev) => { if (ev.type === 'tool.delta') deltas.push(ev); });
    try {
      loop.submit({ role: 'user', content: [{ type: 'text', text: `${kind}:run tool PROBE:${probePath}` }] });
      await loop.waitForIdle();
    } finally {
      await loop.close();
    }
    return deltas;
  }

  it('streams prefix-extending tool output snapshots as incremental chunks', async () => {
    const deltas = await runExternal('PREFIX');
    const chunks = deltas.map((d) => d.output?.text).filter((t): t is string => t !== undefined);
    expect(chunks).toEqual(['Progress 10%', ' -> 40%', ' done']);
    expect(deltas.at(-1)?.fields?.['output']).toBe('Progress 10% -> 40% done');
  });

  it('stops incremental writes on non-prefix snapshot rewrite without grafting later suffixes', async () => {
    const deltas = await runExternal('REWRITE');
    const chunks = deltas.map((d) => d.output?.text).filter((t): t is string => t !== undefined);
    expect(chunks).toEqual(['Progress 10%', ' -> 40%']);
    expect(chunks.join('')).not.toContain('Rewritten');
    expect(chunks.join('')).not.toContain('done');
    const snapshots = deltas.map((d) => d.fields['output']).filter((s): s is string => typeof s === 'string');
    expect(snapshots).toContain('Rewritten 80%');
    expect(snapshots.at(-1)).toBe('Rewritten 80% done');
  });
});

describe('ACP real session/update sequence', () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;
  let model: FakeModel | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    if (model !== undefined) {
      await model.close();
      model = undefined;
    }
    if (homeDir !== undefined) {
      await rm(homeDir, { recursive: true, force: true });
      homeDir = undefined;
    }
  });

  async function boot(): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'linec-acp-srv-'));
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(homeDir, mergeKimiConfig(fakeModelConfig(model, { type: 'openai' }), { defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } }));
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    client.onRequest('session/request_permission', () => ({ outcome: { outcome: 'selected', optionId: 'approve_once' } }));
    return client;
  }

  it('orders chunked tool args lazily and honours session/cancel while the model is held', async () => {
    const c = await boot();
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };

    model!.script(call('Bash', { command: 'echo linec_acp' }, { id: 'call_linec_args', argumentChunks: 3 }), say('args-done'));
    const r1 = (await c.send('session/prompt', { sessionId: created.sessionId, prompt: [{ type: 'text', text: 'run bash' }] })) as { stopReason: string };
    expect(r1.stopReason).toBe('end_turn');

    const updates = c
      .sessionUpdates()
      .map((m) => (m.params as { update?: Record<string, unknown> }).update)
      .filter((u): u is Record<string, unknown> => typeof u?.['toolCallId'] === 'string' && (u['toolCallId'] as string).endsWith(':call_linec_args'));
    expect(updates[0]).toBeDefined();
    expect(updates[0]!).toMatchObject({ sessionUpdate: 'tool_call', status: 'pending', title: 'Bash', kind: 'execute' });
    expect(updates[0]?.['rawInput']).toBeUndefined();
    expect(updates.at(-1)).toMatchObject({ sessionUpdate: 'tool_call_update', status: 'completed' });
    expect(updates.some((u) => JSON.stringify(u['rawInput'] ?? '') === JSON.stringify({ command: 'echo linec_acp' }))).toBe(true);

    model!.script(held('linec_acp_cancel', say('NEVER_SHOWN')));
    const pending = c.send('session/prompt', { sessionId: created.sessionId, prompt: [{ type: 'text', text: 'cancel me' }] }) as Promise<{ stopReason: string }>;
    await model!.hold('linec_acp_cancel').reached({ timeoutMs: 20_000 });
    c.notify('session/cancel', { sessionId: created.sessionId });
    await expect(pending).resolves.toMatchObject({ stopReason: 'cancelled' });
    model!.hold('linec_acp_cancel').release();
    expect(model!.requests('main').some((r) => JSON.stringify(r.rawBody).includes('NEVER_SHOWN'))).toBe(false);
  });
});
