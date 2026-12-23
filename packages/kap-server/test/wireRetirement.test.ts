import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { IEventDispatcher, IHostRequestHeaders, IWireService, resumeSessionById } from '@moonshot-ai/agent-core-v2';
import { ContextAppendMessage } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import { TurnEnded, TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { startServer } from '../src/start';
import { ensureMainAgent } from '../src/transport/mainAgent';
import { ConversationWindow } from '../src/services/conversation/conversationWindow';
import { authedFetch, authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import type { ConversationTurn } from '../src/protocol/conversation';

async function append(dispatcher: IEventDispatcher, turnId: number) {
  const origin = { kind: 'user' } as const;
  const agentId = 'main';
  const input = [{ type: 'text' as const, text: `example ${turnId}` }];
  await dispatcher.dispatch(new TurnPrompt({ agentId, turnId, origin, input, promptId: `p${turnId}` }));
  await dispatcher.dispatch(new ContextAppendMessage({ agentId, message: { role: 'user', origin, content: input } }));
  await dispatcher.dispatch(new TurnEnded({ agentId, turnId, reason: 'completed' }));
}

it('keeps synchronous history for hosts that supply their own services', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'custom-wire-host-'));
  const server = await startServer({
    homeDir, clientKind: 'cli', hostIdentity: TEST_HOST_IDENTITY, port: 0, logLevel: 'silent',
    seeds: [[IHostRequestHeaders, { headers: { 'User-Agent': 'example/1' } }]],
    env: { ...process.env, KIMI_CODE_EXPERIMENTAL_RC_COLD_HISTORY: '1' },
  });
  const seal = vi.spyOn(ConversationWindow, 'seal');
  try {
    const response = await authedFetch(server, `http://127.0.0.1:${server.port}`, '/api/v1/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ metadata: { cwd: homeDir } }),
    });
    const { data: { id } } = await response.json() as { data: { id: string } };
    const agent = await ensureMainAgent((await resumeSessionById(server.core.accessor, id))!);
    const dispatcher = agent.accessor.get(IEventDispatcher);
    const wire = agent.accessor.get(IWireService);
    for (let i = 1; i <= 45; i++) await append(dispatcher, i);
    await wire.flush();
    const page = await authedFetch(server, `http://127.0.0.1:${server.port}`, `/api/v1/sessions/${id}/agents/main/turns?page_size=50`);
    expect((await page.json() as { data: { turns: ConversationTurn[] } }).data.turns).toHaveLength(45);
    await vi.waitFor(async () => {
      const result = await seal.mock.results.at(-1)?.value;
      expect(result?.published?.throughSeq).toBe(wire.lineCount());
    });
    expect(wire.readJournalChain().filter(r => r.type === 'turn.ended')).toHaveLength(45);
  } finally {
    seal.mockRestore();
    await server.close();
    await rm(homeDir, { recursive: true, force: true });
  }
});

it.each(['cli', 'cli/rc'] as const)('%s replays published turns after reconnect and undo across a retired block', async clientKind => {
  const homeDir = await mkdtemp(join(tmpdir(), 'wire-host-'));
  const server = await startServer({
    homeDir, clientKind, hostIdentity: TEST_HOST_IDENTITY, port: 0, logLevel: 'silent',
    env: { ...process.env, KIMI_CODE_EXPERIMENTAL_RC_COLD_HISTORY: '1' },
  });
  const sockets: WebSocket[] = [];
  const request = async (path: string, body?: object) => {
    const response = await authedFetch(server, `http://127.0.0.1:${server.port}`, `/api/v1/sessions${path}`, body && {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return response.json();
  };
  try {
    const { data: { id } } = await request('', { metadata: { cwd: homeDir } }) as { data: { id: string } };
    const agent = await ensureMainAgent((await resumeSessionById(server.core.accessor, id))!);
    const dispatcher = agent.accessor.get(IEventDispatcher);
    const wire = agent.accessor.get(IWireService);

    const page = async () => {
      const { data } = await request(`/${id}/agents/main/turns?page_size=50`) as { data: { turns: ConversationTurn[] } };
      return data.turns;
    };
    const subscribe = async (debug: boolean) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`, { headers: authHeaders(server) });
      sockets.push(ws);
      const frames: { type: string; turns?: ConversationTurn[] }[] = [];
      ws.on('message', raw => {
        if (!Buffer.isBuffer(raw)) return;
        const frame = JSON.parse(raw.toString()) as { type: string };
        if (/^(turn|item)/.test(frame.type)) frames.push(frame);
      });
      await once(ws, 'open');
      ws.send(JSON.stringify({ type: 'subscribe', request_id: 'r', session_id: id, debug_context: debug }));
      await vi.waitFor(() => expect(frames[0]?.type).toBe('turns'));
      return { ws, frames };
    };
    for (let i = 1; i <= 45; i++) await append(dispatcher, i);
    await wire.flush();
    const turns = await page();
    expect(turns).toHaveLength(45);
    await vi.waitFor(() => expect(wire.retiredThrough).toBeGreaterThan(0));
    const first = await subscribe(true);
    first.ws.terminate();
    await append(dispatcher, 46);
    await wire.flush();
    const latest = await page();
    expect(latest.slice(0, 45)).toEqual(turns);
    const { frames } = await subscribe(false);
    expect(frames[0]?.turns?.at(-1)?.turn_id).toBe(latest.at(-1)?.turn_id);
    const removed = latest.slice(2).map(turn => turn.turn_id);
    expect(await request(`/${id}:undo`, { turn_id: turns[2]!.turn_id })).toMatchObject({ code: 0, data: { removed_turn_ids: removed } });
    await vi.waitFor(() => expect(frames[1]).toMatchObject({ type: 'turns.removed', turn_ids: removed }));
    expect(await page()).toEqual(turns.slice(0, 2));
  } finally {
    for (const socket of sockets) socket.terminate();
    await server.close();
    await rm(homeDir, { recursive: true, force: true });
  }
});
