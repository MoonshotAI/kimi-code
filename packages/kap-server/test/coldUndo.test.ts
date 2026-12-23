import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IEventDispatcher, IWireService, resumeSessionById } from '@moonshot-ai/agent-core-v2';
import { ContextAppendLoopEvent, ContextAppendMessage } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import { TurnEnded, TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import type { ConversationTurn } from '../src/protocol/conversation';
import { startServer } from '../src/start';
import { ensureMainAgent } from '../src/transport/mainAgent';
import { authedFetch, authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

it('retracts only the late tool result in a surviving cold turn for normal and debug subscribers', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'cold-undo-'));
  const server = await startServer({
    homeDir, clientKind: 'cli', hostIdentity: TEST_HOST_IDENTITY, port: 0, logLevel: 'silent',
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
    const agentId = 'main';
    const origin = { kind: 'user' } as const;
    for (let turnId = 1; turnId <= 25; turnId++) {
      await dispatcher.dispatch(new TurnPrompt({ agentId, turnId, origin, input: [], promptId: `p${turnId}` }));
      await dispatcher.dispatch(new ContextAppendMessage({ agentId, message: {
        role: 'user', origin, content: [{ type: 'text', text: `question ${turnId}` }],
      } }));
      if (turnId === 1) {
        await dispatcher.dispatch(new ContextAppendMessage({ agentId, message: {
          role: 'user', origin: { kind: 'injection', variant: 'plan_mode' }, content: [{ type: 'text', text: 'reminder' }],
        } }));
        await dispatcher.dispatch(new ContextAppendLoopEvent({ agentId, event: {
          type: 'tool.call', turnId: '1', step: 1, stepUuid: 's1', toolCallId: 'call', name: 'Read', args: {},
        } }));
      }
      await dispatcher.dispatch(new TurnEnded({ agentId, turnId, reason: 'completed' }));
    }
    await dispatcher.dispatch(new ContextAppendLoopEvent({ agentId, event: {
      type: 'tool.result', toolCallId: 'call', result: { output: 'late-result' },
    } }));
    await agent.accessor.get(IWireService).flush();
    const page = async () => {
      const { data } = await request(`/${id}/agents/main/turns?page_size=25`) as { data: { turns: ConversationTurn[] } };
      return data.turns;
    };
    const turns = await page();
    expect(turns[0]!.items).toContainEqual(expect.objectContaining({ item_id: 'call', output: 'late-result' }));
    await vi.waitFor(async () => {
      const files = await readdir(join(homeDir, 'cache'), { recursive: true });
      expect(files.some(file => file.endsWith('normal.index'))).toBe(true);
    });
    const streams = await Promise.all([false, true].map(async debug => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`, { headers: authHeaders(server) });
      sockets.push(ws);
      const frames: { type: string }[] = [];
      ws.on('message', raw => {
        if (!Buffer.isBuffer(raw)) return;
        const frame = JSON.parse(raw.toString()) as { type: string };
        if (/^(turn|item)/.test(frame.type)) frames.push(frame);
      });
      await once(ws, 'open');
      ws.send(JSON.stringify({ type: 'subscribe', request_id: 'r', session_id: id, debug_context: debug }));
      await vi.waitFor(() => expect(frames).toMatchObject([{ type: 'turns' }]));
      return frames;
    }));
    const removed = turns.slice(2).map(turn => turn.turn_id);
    expect(await request(`/${id}:undo`, { turn_id: turns[2]!.turn_id })).toMatchObject({ code: 0, data: { removed_turn_ids: removed } });
    const kept = await page();
    const item = kept[0]!.items.find(entry => entry.item_id === 'call');
    expect(item).toMatchObject({ type: 'tool_call', status: 'ended' });
    expect(item).not.toHaveProperty('output');
    for (const frames of streams) {
      await vi.waitFor(() => expect(frames).toMatchObject([
        { type: 'turns' },
        { type: 'turns.removed', turn_ids: removed },
        { type: 'item.ended', turn_id: kept[0]!.turn_id, item },
      ]));
      expect(frames[2]).not.toHaveProperty('item.output');
    }
  } finally {
    for (const socket of sockets) socket.terminate();
    await server.close();
    await rm(homeDir, { recursive: true, force: true });
  }
});
