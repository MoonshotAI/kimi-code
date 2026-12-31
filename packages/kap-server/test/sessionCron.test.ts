import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  getLiveSessionById,
  IAgentCronService,
  IAgentLifecycleService,
  ITelemetryService,
  IWireService,
  MAIN_AGENT_ID,
  type IDisposable,
  type ITelemetryAppender,
  type TelemetryProperties,
} from '@moonshot-ai/agent-core-v2';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import type { CronJobList } from '../src/protocol/rest-cron';
import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

let home: string;
let server: RunningServer | undefined;
const disposables: IDisposable[] = [];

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
  while (disposables.length > 0) disposables.pop()?.dispose();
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

function captureCronDeletedTelemetry(): TelemetryProperties[] {
  const captured: TelemetryProperties[] = [];
  const appender: ITelemetryAppender = {
    track(record) {
      if (record.event === 'cron_deleted') captured.push({ ...record.properties });
    },
  };
  const r = server as RunningServer;
  disposables.push(r.core.accessor.get(ITelemetryService).addAppender(appender));
  return captured;
}

describe('session cron routes', () => {
  it('lists and deletes live session cron jobs through the cron service', async () => {
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const telemetry = captureCronDeletedTelemetry();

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
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0]).toMatchObject({ task_id: oneShot.id });
    expect((await listJobs(sessionId)).jobs.map((job) => job.id)).toEqual([recurring.id]);
  });

  it('returns CRON_JOB_NOT_FOUND when deleting a missing job', async () => {
    const { sessionId } = await createSessionWithLiveTasks();
    const res = await inject({
      method: 'DELETE',
      url: `/api/v1/sessions/${sessionId}/cron/deadbeef`,
    });
    expect(res.json()).toMatchObject({ code: ErrorCode.CRON_JOB_NOT_FOUND });
  });

  it('returns SESSION_NOT_FOUND for sessions that are not loaded', async () => {
    const res = await inject({ method: 'GET', url: '/api/v1/sessions/not-loaded-session/cron' });
    expect(res.json()).toMatchObject({ code: ErrorCode.SESSION_NOT_FOUND });
  });

  it('validates job_id format', async () => {
    const { sessionId } = await createSessionWithLiveTasks();
    const res = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/bad-id` });
    expect(res.json()).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });
});
