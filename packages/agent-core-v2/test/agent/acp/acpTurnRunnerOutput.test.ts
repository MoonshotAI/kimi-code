import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createLoop, type LoopEmitted } from '@moonshot-ai/core/loop/index';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';

import { AcpTurnRunnerService } from '#/agent/acp/acpTurnRunnerService';
import type { RequestConfigSnapshot } from '#/agent/loop/requesterContract';
import { EventBusService } from '#/app/event/eventBusService';

const FAKE_ACP_SCRIPT = `
import { createInterface } from 'node:readline';

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
const notifyTool = (sessionUpdate, text, status) => send({
  jsonrpc: '2.0',
  method: 'session/update',
  params: {
    sessionId: 'acp-s1',
    update: {
      sessionUpdate,
      toolCallId: 'tc1',
      title: 'Build',
      kind: 'execute',
      status,
      content: [{ type: 'content', content: { type: 'text', text } }],
    },
  },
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
    const resolve = pendingClientReqs.get(req.id);
    if (resolve !== undefined) {
      pendingClientReqs.delete(req.id);
      resolve();
    }
    return;
  }
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    return;
  }
  if (req.method === 'session/new') {
    send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'acp-s1' } });
    return;
  }
  if (req.method === 'session/set_model') {
    send({ jsonrpc: '2.0', id: req.id, result: {} });
    return;
  }
  if (req.method === 'session/prompt') {
    const probePath = req.params.prompt.map((p) => p.text).find((t) => t.startsWith('PROBE:'))?.slice(6);
    notifyTool('tool_call', 'Progress 10%', 'in_progress');
    await barrier(probePath);
    notifyTool('tool_call_update', 'Progress 10% -> 40%', 'in_progress');
    await barrier(probePath);
    notifyTool('tool_call_update', 'Rewritten 80%', 'in_progress');
    await barrier(probePath);
    notifyTool('tool_call_update', 'Rewritten 80% done', 'completed');
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'acp-s1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } },
    });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
  }
});
`;

describe('AcpTurnRunnerService external tool streaming', () => {
  it('emits prefix-only tool.delta chunks and full final output across non-prefix snapshot rewrites', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'acp-rewrite-'));
    const scriptPath = join(dir, 'fake-acp.mjs');
    const probePath = join(dir, 'probe.txt');
    await writeFile(scriptPath, FAKE_ACP_SCRIPT, 'utf8');
    await writeFile(probePath, 'ok', 'utf8');
    const bus = new EventBusService();
    const runner = new AcpTurnRunnerService(
      { agentId: 'main' } as never,
      { cwd: dir, sessionId: 's1' } as never,
      { workDir: dir } as never,
      { mode: 'yolo' } as never,
      { dispatch: async () => {} } as never,
      bus,
      { clientKind: 'cli', getEnv: () => undefined } as never,
      { invokeFunction: (fn: (acc: never) => unknown) => fn({ get: () => { throw new Error('no plugin backend'); } } as never) } as never,
    );
    const model = {
      id: 'fake-acp',
      providerName: 'fake-acp-provider',
      protocol: 'acp',
      endpoint: 'stdio://fake',
      spec: { name: 'fake-acp', maxContextSize: 100_000, maxInputSize: 100_000 },
      acpTransport: { command: process.execPath, args: [scriptPath] },
    } as unknown as Model;
    const config = {
      params: { model: {} },
      resolved: { model: { maxContextSize: 100_000, maxInputSize: 100_000 }, modelAlias: 'fake' },
      systemPrompt: 'You are a test.',
    } as unknown as RequestConfigSnapshot;

    const emitted: LoopEmitted[] = [];
    const loop = createLoop({
      requester: runner.createRequester(model, config),
      executor: { execute: (call, ctx) => runner.executeToolCall(call, ctx) },
    });
    loop.subscribe((event) => emitted.push(event));
    try {
      loop.submit({ role: 'user', content: [{ type: 'text', text: `run tool PROBE:${probePath}` }] });
      await loop.waitForIdle();
    } finally {
      await loop.close();
      await runner.closeAll();
      runner.dispose();
      bus.dispose();
      await rm(dir, { recursive: true, force: true });
    }

    const deltas = emitted.filter((event) => event.type === 'tool.delta');
    const streamedText = deltas.map((event) => event.output?.text ?? '').join('');
    expect(streamedText).toBe('Progress 10% -> 40%');
    expect(deltas.some((event) => (event.fields as { output?: string } | undefined)?.output === 'Rewritten 80%')).toBe(true);
    expect(deltas.some((event) => (event.fields as { output?: string } | undefined)?.output === 'Rewritten 80% done')).toBe(true);

    const toolMessage = emitted.find((event) => event.type === 'message.appended' && event.source === 'tool');
    expect(JSON.stringify(toolMessage)).toContain('Rewritten 80% done');
    expect(emitted.at(-1)).toMatchObject({ type: 'turn.ended', outcome: { type: 'done' } });
  });
});
