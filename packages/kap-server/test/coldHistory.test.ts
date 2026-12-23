import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IAgentLifecycleService, IEventDispatcher, IWireService, resumeSessionById } from '@moonshot-ai/agent-core-v2';
import { ContextAppendMessage } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import { TurnEnded, TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { startServer } from '../src/start';
import { ensureMainAgent } from '../src/transport/mainAgent';
import { authedFetch, authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

it.each([
  ['cli', '1', true],
  ['cli', '0', false],
  ['desktop', '1', false],
  ['cli/rc', '1', true],
  ['desktop/rc', '1', false],
] as const)('serves old and recent turns after reopening %s with cold history %s', async (clientKind, flag, enabled) => {
  const homeDir = await mkdtemp(join(tmpdir(), 'history-'));
  const boot = () => startServer({
    homeDir, clientKind, hostIdentity: TEST_HOST_IDENTITY, port: 0, logLevel: 'silent',
    env: { ...process.env, KIMI_CODE_EXPERIMENTAL_RC_COLD_HISTORY: flag },
  });
  let server = await boot();
  const request = (path: string, init?: Parameters<typeof authedFetch>[3]) => authedFetch(server, `http://127.0.0.1:${server.port}`, `/api/v1/sessions${path}`, init);
  try {
    const created = await request('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ metadata: { cwd: homeDir } }) });
    const { data: { id } } = await created.json() as { data: { id: string } };
    const session = (await resumeSessionById(server.core.accessor, id))!;
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    const agentId = clientKind === 'cli/rc' ? 'agent-1' : 'main';
    const child = agentId === 'main' ? undefined : await lifecycle.create({ agentId });
    const agent = child ? lifecycle.handleOf(agentId)! : await ensureMainAgent(session);
    const dispatcher = agent.accessor.get(IEventDispatcher);
    const origin = { kind: 'user' } as const;
    for (let turnId = 1; turnId <= 25; turnId++) {
      await dispatcher.dispatch(new TurnPrompt({ agentId, turnId, origin, input: [], promptId: `p${turnId}` }));
      await dispatcher.dispatch(new ContextAppendMessage({ agentId, message: {
        role: 'user', origin, content: [{ type: 'text', text: `question ${turnId}` }],
      } }));
      await dispatcher.dispatch(new TurnEnded({ agentId, turnId, reason: 'completed' }));
    }
    await agent.accessor.get(IWireService).flush();
    const page = async (before: number) => {
      const res = await request(`/${id}/agents/${agentId}/turns?before_ordinal=${before}&page_size=2`);
      expect(await res.json()).toMatchObject({ code: 0, data: { has_more: before > 2, turns: [before - 2, before - 1].map(ordinal => ({ ordinal, items: [{ text: `question ${ordinal + 1}` }] })) } });
    };
    await page(2);
    await vi.waitFor(async () => {
      const files = await readdir(join(homeDir, 'cache'), { recursive: true }).catch(() => [] as string[]);
      expect(files.some(file => file.endsWith('normal.index'))).toBe(enabled);
      expect(files.some(file => file.endsWith('.page'))).toBe(enabled);
    });
    if (child) await lifecycle.remove(child);
    await page(2);
    expect(lifecycle.handleOf(agentId)).toBe(child ? undefined : agent);
    await server.close();
    server = await boot();
    await page(25);
    await page(6);
    await page(2);
    if (child) await verifyHandoff(server, id, agentId);
    else await verifyUndo(server, id);
  } finally {
    await server.close();
    await rm(homeDir, { recursive: true, force: true });
  }
});

async function verifyHandoff(server: Awaited<ReturnType<typeof startServer>>, id: string, agentId: string) {
  const origin = { kind: 'user' } as const;
  const restored = (await resumeSessionById(server.core.accessor, id))!.accessor.get(IAgentLifecycleService);
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`, { headers: authHeaders(server) });
  const types: string[] = [];
  ws.on('message', raw => {
    if (!Buffer.isBuffer(raw)) return;
    const { type } = JSON.parse(raw.toString()) as { type: string };
    if (/^(turn|item|notice)/.test(type)) types.push(type);
  });
  try {
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'subscribe', request_id: 'r1', session_id: id, agent_ids: [agentId] }));
    await vi.waitFor(() => expect(types).toEqual(['turns']));
    expect(restored.handleOf(agentId)).toBeUndefined();
    await restored.create({ agentId });
    const live = restored.handleOf(agentId)!.accessor.get(IEventDispatcher);
    await live.dispatch(new TurnPrompt({ agentId, turnId: 26, origin, input: [] }));
    await live.dispatch(new ContextAppendMessage({ agentId, message: {
      role: 'user', origin, content: [{ type: 'text', text: 'continued' }],
    } }));
    await vi.waitFor(() => expect(types).toContain('turn.started'));
    expect(types.filter(type => type === 'turns')).toHaveLength(1);
    expect(types).not.toContain('turns.removed');
  } finally {
    ws.close();
    await once(ws, 'close');
  }
}

async function verifyUndo(server: Awaited<ReturnType<typeof startServer>>, id: string) {
  const base = `http://127.0.0.1:${server.port}`;
  const path = `/api/v1/sessions/${id}`;
  const page = await authedFetch(server, base, `${path}/agents/main/turns?page_size=25`);
  const { data: { turns } } = await page.json() as { data: { turns: { turn_id: string }[] } };
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`, { headers: authHeaders(server) });
  const frames: { type: string; turn_ids?: string[] }[] = [];
  ws.on('message', raw => {
    if (Buffer.isBuffer(raw)) frames.push(JSON.parse(raw.toString()) as typeof frames[number]);
  });
  try {
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'subscribe', request_id: 'r1', session_id: id }));
    await vi.waitFor(() => expect(frames.some(frame => frame.type === 'turns')).toBe(true));
    const undo = await authedFetch(server, base, `${path}:undo`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ turn_id: turns[2]!.turn_id }),
    });
    const removed = turns.slice(2).map(turn => turn.turn_id);
    expect(await undo.json()).toMatchObject({ code: 0, data: { removed_turn_ids: removed } });
    await vi.waitFor(() => expect(frames.filter(frame => frame.type === 'turns.removed')).toMatchObject([{ turn_ids: removed }]));
    expect(frames.some(frame => frame.type === 'turn.started')).toBe(false);
  } finally {
    ws.close();
    await once(ws, 'close');
  }
}
