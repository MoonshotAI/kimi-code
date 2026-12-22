import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { IAgentLifecycleService, ISessionManager } from '@moonshot-ai/agent-core-v2';
import { agentAccessOf } from '@moonshot-ai/agent-core-v2/session/agentLifecycle/agentAccess';
import { startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

it.each([
  ['kimi_code_cli', '1', true],
  ['kimi_code_cli', undefined, false],
  ['kimi_code_desktop', '1', false],
  ['test_platform', '1', false],
] as const)('only reclaims cold views for opted-in CLI Web hosts: %s flag=%s', async (platform, flag, enabled) => {
  vi.stubEnv('KIMI_CODE_SUBAGENT_SCOPE_CACHE_SIZE', '1');
  const home = await mkdtemp(join(tmpdir(), 'kimi-lease-'));
  const server = await startServer({
    hostIdentity: { ...TEST_HOST_IDENTITY, platform },
    host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent',
    env: { ...process.env, KIMI_CODE_EXPERIMENTAL_RC_SCOPE_BUDGET: flag },
  });
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`, { headers: authHeaders(server) });
  try {
    await once(ws, 'open');
    const manager = server.core.accessor.get(ISessionManager);
    const session = await manager.create({ workDir: home });
    const agents = session.accessor.get(IAgentLifecycleService);
    await agents.create({ agentId: 'main' });
    const frames: unknown[] = [];
    const decoder = new TextDecoder();
    ws.on('message', (raw) => {
      const bytes = Array.isArray(raw) ? Buffer.concat(raw) : raw;
      frames.push(JSON.parse(decoder.decode(bytes)));
    });
    for (const agentId of ['child-a', 'child-b']) {
      const child = await agents.create({ agentId });
      await agents.remove(child);
      const address = { session_id: session.id, agent_ids: [agentId] };
      ws.send(JSON.stringify({ type: 'subscribe', request_id: agentId, ...address }));
      await vi.waitFor(() => expect(frames).toContainEqual(expect.objectContaining({
        type: 'turns', agent_id: agentId, turns: [], has_more: false,
      })));
      expect(agents.get(agentId)?.generation).toBeGreaterThan(child.generation);
      expect(agentAccessOf(agents)?.held(agentId) ?? false).toBe(enabled);
      const requestId = `leave-${agentId}`;
      ws.send(JSON.stringify({ type: 'unsubscribe', request_id: requestId, ...address }));
      await vi.waitFor(() => expect(frames).toContainEqual(expect.objectContaining({ request_id: requestId, code: 0 })));
      expect(agentAccessOf(agents)?.held(agentId) ?? false).toBe(false);
    }
    if (enabled) await vi.waitFor(() => expect(agents.handleOf('child-a')).toBeUndefined());
    else expect(agents.handleOf('child-a')).toBeDefined();
    expect(agents.handleOf('child-b')).toBeDefined();
    expect(agents.handleOf('main')).toBeDefined();
  } finally {
    ws.close();
    await server.close();
    await rm(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
