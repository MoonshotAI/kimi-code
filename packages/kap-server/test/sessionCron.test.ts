import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AgentLifecycleService,
  IAgentCronService,
  IAgentLifecycleService,
  ISessionManager,
  IWireService,
  MAIN_AGENT_ID,
  getLiveSessionById,
  resumeSessionById,
} from '@moonshot-ai/agent-core-v2';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import type { CronJobList } from '../src/protocol/rest-cron';
import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

let home: string;
let server: RunningServer | undefined;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'kimi-server-v2-session-cron-'));
  server = await startServer({
    hostIdentity: TEST_HOST_IDENTITY,
    host: '127.0.0.1',
    port: 0,
    homeDir: home,
    logLevel: 'silent',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  try {
    await server?.close();
  } catch {
  }
  server = undefined;
  rmSync(home, { recursive: true, force: true });
});

interface Envelope<T = unknown> {
  code: number;
  msg: string;
  data: T | null;
}

function inject(req: { method: string; url: string; payload?: unknown }) {
  const r = server as RunningServer;
  const app = r.app as unknown as { inject(input: unknown): Promise<{ statusCode: number; json(): unknown }> };
  return app.inject({
    ...req,
    headers: {
      ...(req.payload === undefined ? {} : { 'content-type': 'application/json' }),
      authorization: `Bearer ${r.authTokenService.getToken()}`,
    },
  });
}

async function listJobs(sessionId: string): Promise<CronJobList> {
  const res = await inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/cron` });
  const envelope = res.json() as Envelope<CronJobList>;
  expect(envelope.code).toBe(0);
  return envelope.data!;
}

async function createSessionWithLiveTasks() {
  const r = server as RunningServer;
  const created = await inject({ method: 'POST', url: '/api/v1/sessions', payload: { metadata: { cwd: home } } });
  const sessionId = (created.json() as Envelope<{ id: string }>).data!.id;
  const session = getLiveSessionById(r.core.accessor, sessionId)!;
  await session.accessor.get(IAgentLifecycleService).create({ agentId: MAIN_AGENT_ID });
  const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
  const cron = main.accessor.get(IAgentCronService);
  const recurring = cron.addTask({ cron: '0 9 * * 1-5', prompt: 'Summarize yesterday commits', recurring: true });
  const oneShot = cron.addTask({ cron: '30 18 * * *', prompt: 'Check CI once', recurring: false });
  await main.accessor.get(IWireService).flush();
  return { sessionId, recurring, oneShot };
}

describe('session cron routes', () => {
  it('reuses the in-memory cron service for live sessions and deletes through the dispatcher', async () => {
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const listed = await listJobs(sessionId);
    expect(listed.jobs.map((job) => job.id)).toEqual([recurring.id, oneShot.id]);
    expect(listed.jobs[0]).toMatchObject({
      cron: '0 9 * * 1-5',
      prompt: 'Summarize yesterday commits',
      recurring: true,
      last_fired_at: null,
      stale: false,
    });
    expect(typeof listed.jobs[0]!.next_fire_at).toBe('string');
    expect(listed.jobs[1]!.recurring).toBe(false);

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect((await listJobs(sessionId)).jobs.map((job) => job.id)).toEqual([recurring.id]);
  });

  it('reads and deletes cold-session cron jobs from wire.jsonl without resuming the session or creating agents', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const liveSnapshot = await listJobs(sessionId);

    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();

    const resumeSpy = vi.spyOn(manager, 'resume');
    const createAgentSpy = vi.spyOn(AgentLifecycleService.prototype, 'create');

    const coldSnapshot = await listJobs(sessionId);
    expect(coldSnapshot).toEqual(liveSnapshot);
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(createAgentSpy).not.toHaveBeenCalled();

    const missing = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/01J00000000000000000000000` });
    expect((missing.json() as Envelope).code).toBe(ErrorCode.CRON_JOB_NOT_FOUND);

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(createAgentSpy).not.toHaveBeenCalled();

    const afterColdDelete = await listJobs(sessionId);
    expect(afterColdDelete.jobs.map((job) => job.id)).toEqual([recurring.id]);
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('returns 40401 for missing sessions, 40001 for malformed job ids, and no longer exposes write/trigger routes', async () => {
    const { sessionId, recurring } = await createSessionWithLiveTasks();

    const missingSession = await inject({ method: 'GET', url: '/api/v1/sessions/missing/cron' });
    expect((missingSession.json() as Envelope).code).toBe(40401);

    const missingDelete = await inject({ method: 'DELETE', url: '/api/v1/sessions/missing/cron/01J00000000000000000000000' });
    expect((missingDelete.json() as Envelope).code).toBe(40401);

    const badId = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/not-a-job` });
    expect((badId.json() as Envelope).code).toBe(40001);

    const createRes = await inject({ method: 'POST', url: `/api/v1/sessions/${sessionId}/cron`, payload: { cron: '0 9 * * *', prompt: 'x' } });
    expect((createRes.json() as Envelope).code).not.toBe(0);

    const triggerRes = await inject({ method: 'POST', url: `/api/v1/sessions/${sessionId}/cron/${recurring.id}/trigger` });
    expect((triggerRes.json() as Envelope).code).not.toBe(0);
  });
});
