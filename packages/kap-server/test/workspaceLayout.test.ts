import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IAgentLifecycleService, getLiveSessionById } from '@moonshot-ai/agent-core-v2';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { slashPathOf } from '@moonshot-ai/testkit/fixtures';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

describe('local/local on-disk layout (byte compatibility)', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let workDir: string | undefined;
  let base: string;
  const homes: string[] = [];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-layout-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-layout-work-'));
    homes.push(home, workDir);
    server = await startServer({
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      debugEndpoints: true,
      hostIdentity: TEST_HOST_IDENTITY,
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function postJson<T>(path: string, body: unknown): Promise<Envelope<T>> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(server!) },
      body: JSON.stringify(body),
    });
    return (await res.json()) as Envelope<T>;
  }

  it('persists the pre-refactor layout byte-for-byte and serves it through the snapshot reader', async () => {
    const created = await postJson<{ id: string; workspace_id: string }>('/api/v1/sessions', {
      metadata: { cwd: workDir },
    });
    expect(created.code).toBe(0);
    const sessionId = created.data.id;
    const workspaceId = created.data.workspace_id;
    const sessionDir = join(home!, 'sessions', workspaceId, sessionId);
    const sessionDirPosix = sessionDir.replaceAll('\\', '/');

    const projectsFile = JSON.parse(await readFile(join(home!, 'projects.json'), 'utf8')) as {
      schema_version: number;
      projects: Record<
        string,
        { root: string; name: string; created_at: string; last_opened_at: string }
      >;
      deleted_project_ids: string[];
    };
    expect(projectsFile.schema_version).toBe(2);
    expect(Object.keys(projectsFile.projects)).toEqual([workspaceId]);
    expect(projectsFile.projects[workspaceId]).toMatchObject({ root: slashPathOf(workDir!) });
    expect(projectsFile.deleted_project_ids).toEqual([]);

    const indexLines = (await readFile(join(home!, 'session_index.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(
        (line) => JSON.parse(line) as { sessionId: string; sessionDir: string; workDir: string },
      );
    expect(indexLines).toEqual([{ sessionId, sessionDir: sessionDirPosix!, workDir: slashPathOf(workDir!) }]);

    const metaRaw = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf8')) as {
      id: string;
    };
    expect(metaRaw.id).toBe(sessionId);

    const session = getLiveSessionById(server!.core.accessor, sessionId);
    expect(session).toBeDefined();
    await session!.accessor.get(IAgentLifecycleService).create({ agentId: 'main' });
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    await expect(stat(wirePath)).resolves.toBeDefined();
    const firstWireLine = (await readFile(wirePath, 'utf8')).split('\n')[0]!;
    expect((JSON.parse(firstWireLine) as { type: string }).type).toBe('metadata');
    const metaWithAgent = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf8')) as {
      agents: Record<string, { homedir: string }>;
    };
    expect(metaWithAgent.agents['main']?.homedir).toBe(
      join(sessionDir, 'agents', 'main').replaceAll('\\', '/'),
    );

    const transcript = await fetch(
      `${base}/api/v1/sessions/${sessionId}/transcript?agent_id=main`,
      { headers: authHeaders(server!) },
    );
    const transcriptBody = (await transcript.json()) as Envelope<{ agents: unknown[] }>;
    expect(transcriptBody.code).toBe(0);
    expect(transcriptBody.data.agents.length).toBeGreaterThan(0);

    const second = await postJson<{ id: string; workspace_id: string }>('/api/v1/sessions', {
      metadata: { cwd: workDir },
    });
    expect(second.code).toBe(0);
    expect(second.data.workspace_id).toBe(workspaceId);
    const projectsAfter = JSON.parse(await readFile(join(home!, 'projects.json'), 'utf8')) as {
      projects: Record<string, unknown>;
    };
    expect(Object.keys(projectsAfter.projects)).toEqual([workspaceId]);
    const indexAfter = (await readFile(join(home!, 'session_index.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { sessionId: string });
    expect(indexAfter.map((entry) => entry.sessionId)).toEqual([sessionId, second.data.id]);
  });
});
