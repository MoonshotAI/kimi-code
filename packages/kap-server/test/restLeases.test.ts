import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IAgentLifecycleService, ISessionManager } from '@moonshot-ai/agent-core-v2';
import { agentAccessOf } from '@moonshot-ai/agent-core-v2/session/agentLifecycle/agentAccess';
import { expect, it, vi } from 'vitest';
import { startServer } from '../src/start';
import { authedFetch } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

it('reclaims cold REST views and releases failed writes on the addressed generation', async () => {
  vi.stubEnv('KIMI_CODE_SUBAGENT_SCOPE_CACHE_SIZE', '1');
  const home = await mkdtemp(join(tmpdir(), 'kimi-rest-lease-'));
  const server = await startServer({
    hostIdentity: { ...TEST_HOST_IDENTITY, platform: 'kimi_code_cli' },
    host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent',
    env: { ...process.env, KIMI_CODE_EXPERIMENTAL_RC_SCOPE_BUDGET: '1' },
  });
  try {
    const session = await server.core.accessor.get(ISessionManager).create({ workDir: home });
    const base = `http://127.0.0.1:${server.port}/api/v1/sessions/${session.id}`;
    const agents = session.accessor.get(IAgentLifecycleService);
    await agents.create({ agentId: 'main' });
    const access = agentAccessOf(agents)!;
    const releases: string[] = [];
    access.onLastRelease(({ agentId }) => releases.push(agentId));
    for (const [agentId, path] of [['a', '/agents/a/turns'], ['b', '/context/summary?agent_id=b']] as const) {
      const child = await agents.create({ agentId });
      await agents.remove(child);
      const response = await authedFetch(server, base, path);
      expect(await response.json()).toMatchObject({ code: 0, data: agentId === 'a' ? { turns: [] } : { agent_id: 'b' } });
      expect(agents.get(agentId)?.generation).toBeGreaterThan(child.generation);
      expect(access.held(agentId)).toBe(false);
    }
    for (const [path, body] of [
      [':undo', { agent_id: 'b', turn_id: 't_missing' }],
      ['/agents/b/queue/missing:abort', {}],
      ['/prompts', { agent_id: 'b', model: 'missing', content: [{ type: 'text', text: 'sample' }] }],
    ] as const) {
      const response = await authedFetch(server, base, path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json() as { code: number };
      expect(result.code).toBeGreaterThan(0);
      expect(access.held('b')).toBe(false);
    }
    expect(releases).toEqual(['a', 'b', 'b', 'b', 'b']);
    await vi.waitFor(() => expect(agents.handleOf('a')).toBeUndefined());
  } finally {
    await server.close();
    await rm(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
