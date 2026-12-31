import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createLoop, type LoopEmitted } from '@moonshot-ai/core/loop/index';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';

import { AcpTurnRunnerService } from '#/agent/acp/acpTurnRunnerService';
import { AgentLoopService } from '#/agent/loop/loopService';
import type { RequestConfigSnapshot } from '#/agent/loop/requesterContract';
import { ToolUpdated } from '#/agent/toolExecutor/toolExecutorEvents';
import { EventBusService } from '#/app/event/eventBusService';
import { IPluginBackendService, openStandaloneAcpSessionHandle } from '#/features/plugin/app/pluginBackendService';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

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
    const store = { get: async () => undefined, set: async () => {}, delete: async () => {} };
    const backendSvc = {
      openAgentSession: async (input: Parameters<typeof openStandaloneAcpSessionHandle>[1]) =>
        openStandaloneAcpSessionHandle(
          { id: 'fake-acp-provider', models: [{ id: 'fake-acp' }], command: process.execPath, args: [scriptPath] },
          input,
        ),
    };
    const runner = new AcpTurnRunnerService(
      { agentId: 'main' } as never,
      { cwd: dir, sessionId: 's1', scope: () => 'external' } as never,
      { workDir: dir } as never,
      { mode: 'auto' } as never,
      { dispatch: async () => {} } as never,
      bus,
      { args: {}, clientKind: 'cli', getEnv: () => undefined } as never,
      {
        invokeFunction: (fn: (acc: { get: (tok: unknown) => unknown }) => unknown) =>
          fn({
            get: (tok: unknown) => {
              if (tok === IAtomicDocumentStore) return store;
              if (tok === IPluginBackendService) return backendSvc;
              throw new Error(`unexpected token ${String(tok)}`);
            },
          }),
      } as never,
    );
    const model = {
      id: 'fake-acp',
      providerName: 'fake-acp-provider',
      providerType: 'agent',
      ownerPluginId: 'demo',
      protocol: 'acp',
      endpoint: 'stdio://fake',
      spec: { name: 'fake-acp', maxContextSize: 100_000, maxInputSize: 100_000 },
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

  it('bridges external ACP tool.delta events to ToolUpdated without double-emitting built-in tools', () => {
    const dispatched: ToolUpdated[] = [];
    const dispatch = vi.fn(async (event: ToolUpdated) => {
      dispatched.push(event);
    });
    const fakeService = {
      scopeContext: { agentId: 'main' },
      dispatcher: { dispatch },
      acpTurnRunner: {
        handlerForCall: (toolCallId: string) =>
          toolCallId === 'acp-call-1' ? { taskId: 'acp-task-1' } : undefined,
      },
    };
    const bridge = (
      AgentLoopService.prototype as unknown as {
        projectExternalToolDelta(this: typeof fakeService, event: LoopEmitted): void;
      }
    ).projectExternalToolDelta;

    bridge.call(fakeService, {
      type: 'tool.delta',
      turnId: 2,
      step: 1,
      toolCallId: 'acp-call-1',
      status: 'running',
      detached: false,
      fields: {
        output: 'Rewritten 80%',
        note: 'strip-me',
        brief: 'strip-me',
        isError: false,
        spill: 'strip-me',
        truncated: true,
      },
      output: { offset: 4, text: 'chunk' },
    });
    bridge.call(fakeService, {
      type: 'tool.delta',
      turnId: 2,
      step: 1,
      toolCallId: 'builtin-call-1',
      taskId: 'builtin-task-1',
      status: 'running',
      detached: false,
      fields: { output: 'built-in' },
      output: { offset: 0, text: 'built-in' },
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatched[0]).toBeInstanceOf(ToolUpdated);
    expect(dispatched[0]).toMatchObject({
      agentId: 'main',
      origin: 'loop',
      turnId: 2,
      toolCallId: 'acp-call-1',
      taskId: 'acp-task-1',
      status: 'running',
      detached: false,
      fields: { output: 'Rewritten 80%' },
      output: { offset: 4, text: 'chunk' },
    });
  });
});
