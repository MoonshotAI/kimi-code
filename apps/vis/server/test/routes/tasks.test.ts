import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tasksRoute } from '../../src/routes/tasks';
import { buildSessionFixture } from '../fixtures/build';

describe('tasks route', () => {
  let cleanup: (() => Promise<void>) | null = null;
  afterEach(async () => {
    if (cleanup) await cleanup();
    cleanup = null;
  });

  async function seed(sessionDir: string): Promise<void> {
    const dir = join(sessionDir, 'agents', 'main', 'tasks');
    await mkdir(join(dir, 'bash-12345678'), { recursive: true });
    await writeFile(
      join(dir, 'bash-12345678.json'),
      JSON.stringify({
        taskId: 'bash-12345678',
        kind: 'process',
        description: 'build',
        command: 'pnpm build',
        pid: 7,
        exitCode: 0,
        status: 'completed',
        detached: true,
        startedAt: 100,
        endedAt: 200,
      }),
    );
    await writeFile(join(dir, 'bash-12345678', 'output.log'), 'line one\nline two\n');
  }

  it('GET /:id/tasks returns entries with output metadata', async () => {
    const { home, sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    await seed(sessionDir);

    const app = tasksRoute(home);
    const res = await app.request('/session_fixture/tasks');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      sessionId: string;
      tasks: {
        task: { taskId: string };
        agentId: string;
        outputSizeBytes: number;
        outputExists: boolean;
      }[];
    };
    expect(body.sessionId).toBe('session_fixture');
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0]!.task.taskId).toBe('bash-12345678');
    expect(body.tasks[0]!.agentId).toBe('main');
    expect(body.tasks[0]!.outputExists).toBe(true);
    expect(body.tasks[0]!.outputSizeBytes).toBe('line one\nline two\n'.length);
  });

  it('GET /:id/tasks returns [] when there are no tasks', async () => {
    const { home, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const app = tasksRoute(home);
    const res = await app.request('/session_fixture/tasks');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { tasks: unknown[] }).tasks).toEqual([]);
  });

  it('GET /:id/tasks includes legacy main tasks and reports an empty output file as existing', async () => {
    const { home, sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const dir = join(sessionDir, 'tasks');
    await mkdir(join(dir, 'bash-87654321'), { recursive: true });
    await writeFile(
      join(dir, 'bash-87654321.json'),
      JSON.stringify({
        task_id: 'bash-87654321',
        command: 'legacy',
        description: 'legacy main task',
        pid: 8,
        started_at: 100,
        ended_at: 200,
        exit_code: 0,
        status: 'completed',
      }),
    );
    await writeFile(join(dir, 'bash-87654321', 'output.log'), '');

    const res = await tasksRoute(home).request('/session_fixture/tasks');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      tasks: {
        task: { taskId: string };
        agentId: string;
        outputSizeBytes: number;
        outputExists: boolean;
      }[];
    };
    expect(body.tasks).toEqual([
      expect.objectContaining({
        task: expect.objectContaining({ taskId: 'bash-87654321' }),
        agentId: 'main',
        outputSizeBytes: 0,
        outputExists: true,
      }),
    ]);
  });

  it('GET /:id/tasks/:taskId/output pages by byte window', async () => {
    const { home, sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    await seed(sessionDir);
    const app = tasksRoute(home);

    const res = await app.request('/session_fixture/tasks/bash-12345678/output?offset=0&limit=8');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      content: string;
      size: number;
      eof: boolean;
      offset: number;
      nextOffset: number;
    };
    expect(body.content).toBe('line one');
    expect(body.size).toBe(18);
    expect(body.eof).toBe(false);
    expect(body.offset).toBe(0);
    expect(body.nextOffset).toBe(8);
  });

  it('GET output falls back to the legacy session-root task log', async () => {
    const { home, sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const dir = join(sessionDir, 'tasks', 'bash-87654321');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'output.log'), 'legacy output');

    const res = await tasksRoute(home).request(
      '/session_fixture/tasks/bash-87654321/output?offset=0&limit=100',
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      size: 13,
      content: 'legacy output',
      eof: true,
    });
  });

  it('GET output returns empty window for a task with no log', async () => {
    const { home, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const app = tasksRoute(home);
    const res = await app.request('/session_fixture/tasks/bash-00000000/output');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ size: 0, content: '', eof: true });
  });

  it('rejects an unsafe task id with 400', async () => {
    const { home, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const app = tasksRoute(home);
    const res = await app.request('/session_fixture/tasks/..%2Fescape/output');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('rejects an offset or limit that is not a plain non-negative integer', async () => {
    const { home, sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    await seed(sessionDir);
    const app = tasksRoute(home);

    for (const query of ['offset=10abc', 'offset=1e3', 'offset=-1', 'limit=8px', 'limit=1.5']) {
      const res = await app.request(`/session_fixture/tasks/bash-12345678/output?${query}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'BAD_REQUEST' });
    }

    // The plain form still pages.
    const ok = await app.request('/session_fixture/tasks/bash-12345678/output?offset=0&limit=8');
    expect(ok.status).toBe(200);
  });

  it('returns 404 for a missing session', async () => {
    const { home, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const app = tasksRoute(home);
    const res = await app.request('/no-such-session/tasks');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'NOT_FOUND' });
  });
});
